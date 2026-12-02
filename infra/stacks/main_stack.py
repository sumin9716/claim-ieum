"""본 스택 (기본 ap-northeast-2) — 청구이음 운영 구성(명세 §1·§8·10절·11절).

  [브라우저] ─ CloudFront(+WAF, HSTS) ─┬─ /_next/static/*  길게 캐시
                                       └─ 그 밖            캐시 없음 → EB "web" 인터넷 ALB(출처: CloudFront 접두사 목록만)
  EB "web"(Docker, Next.js) ─┬─ RDS PostgreSQL 16 (격리 서브넷)
                             ├─ S3 서류 버킷 (비공개)
                             └─ EB "ops" 내부 ALB(출처: web 인스턴스만) ─ Django ─┬─ 같은 RDS
                                                                                └─ EC2 Elasticsearch(9200: web·ops 인스턴스만)
  EventBridge Scheduler(1분) → SSM Run Command → web 인스턴스 안 127.0.0.1 → POST /api/internal/tick (+ 지표 → CloudWatch)

설계 이유는 infra/README.md 에 있다.
"""
from __future__ import annotations

import json
from pathlib import Path

from aws_cdk import (
    Annotations,
    CfnOutput,
    Duration,
    Fn,
    RemovalPolicy,
    SecretValue,
    Stack,
)
from aws_cdk import aws_cloudfront as cf
from aws_cdk import aws_cloudfront_origins as origins
from aws_cdk import aws_cloudwatch as cw
from aws_cdk import aws_cloudwatch_actions as cw_actions
from aws_cdk import aws_ec2 as ec2
from aws_cdk import aws_elasticbeanstalk as eb
from aws_cdk import aws_iam as iam
from aws_cdk import aws_logs as logs
from aws_cdk import aws_rds as rds
from aws_cdk import aws_s3 as s3
from aws_cdk import aws_s3_assets as s3_assets
from aws_cdk import aws_scheduler as scheduler
from aws_cdk import aws_secretsmanager as sm
from aws_cdk import aws_sns as sns
from aws_cdk import aws_sns_subscriptions as subs
from aws_cdk import aws_ssm as ssm
from aws_cdk import custom_resources as cr
from constructs import Construct

from .config import INFRA_DIR, OPS_HEALTH_PATH, RDS_CA_PATH, WEB_HEALTH_PATH, Config

METRIC_NS = "ClaimIeum"
DOCS_PREFIX = "docs/"
WEB_PORT = "3000"
OPS_PORT = "8000"
BUNDLE_MARKERS = ("Dockerfile", "docker-compose.yml", "Dockerrun.aws.json")
BUNDLE_EXCLUDE = ["node_modules", ".next", ".next-*", ".data", ".git", ".venv", "__pycache__", "*.pyc", "infra", "cdk.out"]


def _token_secret(scope: Construct, cid: str, name: str, length: int = 48) -> sm.Secret:
    """글자·숫자만으로 된 무작위 문자열 시크릿 (JSON 이 아니라 값 하나 — EB 가 환경변수로 그대로 넣는다)."""
    return sm.Secret(
        scope,
        cid,
        secret_name=name,
        generate_secret_string=sm.SecretStringGenerator(password_length=length, exclude_punctuation=True, include_space=False),
    )


class ClaimIeumStack(Stack):
    def __init__(self, scope: Construct, cid: str, *, cfg: Config, web_acl_arn: str | None, **kw) -> None:
        super().__init__(scope, cid, **kw)
        self.cfg = cfg
        p = cfg.prefix

        # ── 네트워크: 2 AZ, 공용 + 격리, NAT 없음 ──────────────────────────────────────────
        vpc = ec2.Vpc(
            self,
            "Vpc",
            ip_addresses=ec2.IpAddresses.cidr(cfg.vpcCidr),
            max_azs=cfg.maxAzs,
            nat_gateways=0,
            subnet_configuration=[
                ec2.SubnetConfiguration(name="public", subnet_type=ec2.SubnetType.PUBLIC, cidr_mask=24),
                ec2.SubnetConfiguration(name="isolated", subnet_type=ec2.SubnetType.PRIVATE_ISOLATED, cidr_mask=24),
            ],
            gateway_endpoints={"S3": ec2.GatewayVpcEndpointOptions(service=ec2.GatewayVpcEndpointAwsService.S3)},
        )
        public_ids = Fn.join(",", [s.subnet_id for s in vpc.public_subnets])

        # ── 보안 그룹 ─────────────────────────────────────────────────────────────────────
        web_lb_sg = ec2.SecurityGroup(self, "WebLbSg", vpc=vpc, description="web ALB: CloudFront origin-facing only", allow_all_outbound=False)
        web_inst_sg = ec2.SecurityGroup(self, "WebInstanceSg", vpc=vpc, description="web instances (EB adds the ALB to instance rule on its own SG)")
        ops_lb_sg = ec2.SecurityGroup(self, "OpsLbSg", vpc=vpc, description="ops internal ALB: web instances only", allow_all_outbound=False)
        ops_inst_sg = ec2.SecurityGroup(self, "OpsInstanceSg", vpc=vpc, description="ops instances")
        es_sg = ec2.SecurityGroup(self, "EsSg", vpc=vpc, description="Elasticsearch 9200 from web/ops instances only")
        db_sg = ec2.SecurityGroup(self, "DbSg", vpc=vpc, description="RDS 5432 from web/ops instances only", allow_all_outbound=False)

        prefix_list_id = cfg.cloudFrontPrefixListId or self._cloudfront_prefix_list_id()
        web_lb_sg.add_ingress_rule(ec2.Peer.prefix_list(prefix_list_id), ec2.Port.tcp(80), "CloudFront origin-facing")
        web_lb_sg.add_egress_rule(web_inst_sg, ec2.Port.tcp(80), "to web instances")
        web_inst_sg.add_ingress_rule(web_lb_sg, ec2.Port.tcp(80), "from web ALB")
        ops_lb_sg.add_ingress_rule(web_inst_sg, ec2.Port.tcp(80), "search API from web instances")
        ops_lb_sg.add_egress_rule(ops_inst_sg, ec2.Port.tcp(80), "to ops instances")
        ops_inst_sg.add_ingress_rule(ops_lb_sg, ec2.Port.tcp(80), "from ops ALB")
        es_sg.add_ingress_rule(web_inst_sg, ec2.Port.tcp(9200), "web instances")
        es_sg.add_ingress_rule(ops_inst_sg, ec2.Port.tcp(9200), "ops instances")
        db_sg.add_ingress_rule(web_inst_sg, ec2.Port.tcp(5432), "web instances")
        db_sg.add_ingress_rule(ops_inst_sg, ec2.Port.tcp(5432), "ops instances")

        # ── S3: 서류 버킷 ───────────────────────────────────────────────────────────────────
        docs = s3.Bucket(
            self,
            "DocsBucket",
            block_public_access=s3.BlockPublicAccess.BLOCK_ALL,
            encryption=s3.BucketEncryption.S3_MANAGED,
            enforce_ssl=True,
            versioned=True,
            object_ownership=s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
            removal_policy=RemovalPolicy.RETAIN,
            lifecycle_rules=[
                # 지운 서류: 현재 판은 앱이 지우고(삭제 표시), 이전 판은 이 일수 뒤 사라진다 (B04·B08)
                s3.LifecycleRule(
                    id="expire-noncurrent",
                    noncurrent_version_expiration=Duration.days(cfg.docsNoncurrentExpireDays),
                    expired_object_delete_marker=True,
                ),
                s3.LifecycleRule(id="abort-multipart", abort_incomplete_multipart_upload_after=Duration.days(1)),
            ],
        )

        # ── RDS PostgreSQL 16 ─────────────────────────────────────────────────────────────
        pg = rds.DatabaseInstanceEngine.postgres(version=rds.PostgresEngineVersion.VER_16)
        params = rds.ParameterGroup(self, "DbParams", engine=pg, parameters={"rds.force_ssl": "1"})
        db = rds.DatabaseInstance(
            self,
            "Db",
            engine=pg,
            instance_type=ec2.InstanceType(cfg.dbInstanceType),
            vpc=vpc,
            vpc_subnets=ec2.SubnetSelection(subnet_type=ec2.SubnetType.PRIVATE_ISOLATED),
            security_groups=[db_sg],
            publicly_accessible=False,
            storage_encrypted=True,
            storage_type=rds.StorageType.GP3,
            allocated_storage=cfg.dbAllocatedStorageGb,
            max_allocated_storage=cfg.dbMaxAllocatedStorageGb,
            multi_az=cfg.dbMultiAz,
            database_name=cfg.dbName,
            credentials=rds.Credentials.from_generated_secret("claim_admin", secret_name=f"{p}/db/admin"),
            parameter_group=params,
            backup_retention=Duration.days(cfg.dbBackupRetentionDays),
            preferred_backup_window="17:00-18:00",  # UTC = 한국 02~03시
            preferred_maintenance_window="sun:18:30-sun:19:30",
            deletion_protection=cfg.dbDeletionProtection,
            removal_policy=RemovalPolicy.SNAPSHOT,
            auto_minor_version_upgrade=True,
            copy_tags_to_snapshot=True,
        )
        # 앱 계정(DML)·운영 계정(읽기 + Django 자기 표). 역할 자체는 처음 한 번 infra/sql/roles.sql 로 만든다(README)
        app_user = rds.DatabaseSecret(self, "DbAppUser", username="claim_app", secret_name=f"{p}/db/claim_app")
        ops_user = rds.DatabaseSecret(self, "DbOpsUser", username="claim_ops", secret_name=f"{p}/db/claim_ops")
        app_user.attach(db)
        ops_user.attach(db)

        def database_url(cid: str, user: str, secret: rds.DatabaseSecret, name: str) -> sm.Secret:
            # 비밀번호는 템플릿에 평문으로 들어가지 않는다 — CloudFormation 동적 참조({{resolve:secretsmanager:…}})로 배포 때 채운다.
            # DatabaseSecret 의 기본 제외 문자(공백 % + ~ ` # $ & * ( ) | [ ] { } : ; < > ? ! ' / @ " \)라 URL 에 그대로 넣어도 된다.
            url = Fn.join(
                "",
                [
                    f"postgresql://{user}:",
                    secret.secret_value_from_json("password").unsafe_unwrap(),
                    "@",
                    db.db_instance_endpoint_address,
                    ":",
                    db.db_instance_endpoint_port,
                    f"/{cfg.dbName}?sslmode=verify-full&sslrootcert={RDS_CA_PATH}",
                ],
            )
            return sm.Secret(self, cid, secret_name=name, secret_string_value=SecretValue.unsafe_plain_text(url))

        web_db_url = database_url("WebDatabaseUrl", "claim_app", app_user, f"{p}/web/DATABASE_URL")
        ops_db_url = database_url("OpsDatabaseUrl", "claim_ops", ops_user, f"{p}/ops/DATABASE_URL")

        # ── 비밀값 (값 하나짜리 문자열 시크릿) ───────────────────────────────────────────────
        service_token = _token_secret(self, "OpsServiceToken", f"{p}/OPS_SERVICE_TOKEN")
        tick_token = _token_secret(self, "InternalTickToken", f"{p}/web/INTERNAL_TICK_TOKEN")
        operator_token = _token_secret(self, "DemoOperatorToken", f"{p}/web/DEMO_OPERATOR_TOKEN")
        log_salt = _token_secret(self, "LogSalt", f"{p}/web/LOG_SALT", 32)
        django_key = _token_secret(self, "DjangoSecretKey", f"{p}/ops/DJANGO_SECRET_KEY", 64)
        ops_admin_pw = _token_secret(self, "OpsAdminPassword", f"{p}/ops/OPS_ADMIN_PASSWORD", 24)
        anthropic = sm.Secret.from_secret_complete_arn(self, "AnthropicKey", cfg.anthropicSecretArn) if cfg.anthropicSecretArn else None

        # ── Elasticsearch EC2 (단일 노드, Docker, nori) ──────────────────────────────────────
        es_dockerfile = cfg.repo_path(cfg.esDockerfile)
        if not es_dockerfile.is_file():
            Annotations.of(self).add_warning_v2(
                "claim-ieum:es-dockerfile",
                f"{cfg.esDockerfile} 이 아직 없어 infra/placeholder/elasticsearch/Dockerfile(공식 8.17.0 + analysis-nori)로 대신합니다.",
            )
            es_dockerfile = INFRA_DIR / "placeholder" / "elasticsearch" / "Dockerfile"
        es_asset = s3_assets.Asset(self, "EsDockerfile", path=str(es_dockerfile))
        es_role = iam.Role(
            self,
            "EsRole",
            assumed_by=iam.ServicePrincipal("ec2.amazonaws.com"),
            managed_policies=[iam.ManagedPolicy.from_aws_managed_policy_name("AmazonSSMManagedInstanceCore")],
        )
        es_asset.grant_read(es_role)
        es_ud = ec2.UserData.for_linux()
        es_ud.add_commands(
            "set -euxo pipefail",
            "dnf install -y docker",
            "systemctl enable --now docker",
            "echo 'vm.max_map_count=262144' > /etc/sysctl.d/99-elasticsearch.conf && sysctl --system",
            # 데이터 EBS(/dev/sdf — AL2023 의 amazon-ec2-utils 가 NVMe 장치에 이 이름의 링크를 만든다)
            "DEV=$(readlink -f /dev/sdf)",
            'blkid "$DEV" || mkfs.xfs "$DEV"',
            "mkdir -p /data",
            'grep -q " /data " /etc/fstab || echo "UUID=$(blkid -s UUID -o value "$DEV") /data xfs defaults,nofail 0 2" >> /etc/fstab',
            "mount -a",
            "mkdir -p /data/es /opt/es && chown 1000:0 /data/es",
        )
        es_ud.add_s3_download_command(bucket=es_asset.bucket, bucket_key=es_asset.s3_object_key, local_file="/opt/es/Dockerfile")
        es_ud.add_commands(
            "docker build -t claim-ieum-es -f /opt/es/Dockerfile /opt/es",
            "docker rm -f es || true",
            "docker run -d --name es --restart unless-stopped -p 9200:9200 "
            "-e discovery.type=single-node -e xpack.security.enabled=false "
            f'-e ES_JAVA_OPTS="-Xms{cfg.esHeap} -Xmx{cfg.esHeap}" '
            "--ulimit nofile=65535:65535 -v /data/es:/usr/share/elasticsearch/data claim-ieum-es",
        )
        es = ec2.Instance(
            self,
            "Elasticsearch",
            vpc=vpc,
            vpc_subnets=ec2.SubnetSelection(subnet_type=ec2.SubnetType.PUBLIC),
            associate_public_ip_address=True,  # NAT 없이 이미지·플러그인을 받기 위해 (들어오는 길은 보안 그룹이 9200 만, web·ops 에서만)
            instance_type=ec2.InstanceType(cfg.esInstanceType),
            machine_image=ec2.MachineImage.latest_amazon_linux2023(),
            security_group=es_sg,
            role=es_role,
            user_data=es_ud,
            require_imdsv2=True,
            block_devices=[
                ec2.BlockDevice(device_name="/dev/xvda", volume=ec2.BlockDeviceVolume.ebs(16, encrypted=True, volume_type=ec2.EbsDeviceVolumeType.GP3)),
                ec2.BlockDevice(device_name="/dev/sdf", volume=ec2.BlockDeviceVolume.ebs(cfg.esDataVolumeGb, encrypted=True, volume_type=ec2.EbsDeviceVolumeType.GP3)),
            ],
        )
        es_url = Fn.join("", ["http://", es.instance_private_ip, ":9200"])

        # ── Elastic Beanstalk ─────────────────────────────────────────────────────────────
        service_role = iam.Role(
            self,
            "EbServiceRole",
            assumed_by=iam.ServicePrincipal("elasticbeanstalk.amazonaws.com"),
            managed_policies=[
                iam.ManagedPolicy.from_aws_managed_policy_name("service-role/AWSElasticBeanstalkEnhancedHealth"),
                iam.ManagedPolicy.from_aws_managed_policy_name("AWSElasticBeanstalkManagedUpdatesCustomerRolePolicy"),
            ],
        )

        def instance_role(cid: str) -> iam.Role:
            return iam.Role(
                self,
                cid,
                assumed_by=iam.ServicePrincipal("ec2.amazonaws.com"),
                managed_policies=[
                    iam.ManagedPolicy.from_aws_managed_policy_name("AWSElasticBeanstalkWebTier"),
                    iam.ManagedPolicy.from_aws_managed_policy_name("AmazonSSMManagedInstanceCore"),
                ],
            )

        web_role = instance_role("WebInstanceRole")
        ops_role = instance_role("OpsInstanceRole")
        # web: 서류 버킷의 docs/ 아래만 읽기·쓰기·지우기·목록 (resetDemo 가 접두사 아래를 비운다)
        web_role.add_to_policy(
            iam.PolicyStatement(
                actions=["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
                resources=[docs.arn_for_objects(f"{DOCS_PREFIX}*")],
            )
        )
        web_role.add_to_policy(
            iam.PolicyStatement(
                actions=["s3:ListBucket"],
                resources=[docs.bucket_arn],
                conditions={"StringLike": {"s3:prefix": [f"{DOCS_PREFIX}*"]}},
            )
        )
        web_role.add_to_policy(
            iam.PolicyStatement(actions=["cloudwatch:PutMetricData"], resources=["*"], conditions={"StringEquals": {"cloudwatch:namespace": METRIC_NS}})
        )
        web_secrets = [web_db_url, service_token, tick_token, operator_token, log_salt] + ([anthropic] if anthropic else [])
        ops_secrets = [ops_db_url, service_token, django_key, ops_admin_pw]
        for s_ in web_secrets:
            s_.grant_read(web_role)
        for s_ in ops_secrets:
            s_.grant_read(ops_role)
        web_profile = iam.CfnInstanceProfile(self, "WebInstanceProfile", roles=[web_role.role_name])
        ops_profile = iam.CfnInstanceProfile(self, "OpsInstanceProfile", roles=[ops_role.role_name])

        app = eb.CfnApplication(self, "EbApp", application_name=p, description="청구이음 운영 구성 (web: Next.js, ops: Django)")
        web_bundle = self._bundle_asset("WebBundle", "webBundle")
        ops_bundle = self._bundle_asset("OpsBundle", "opsBundle")
        web_bundle.grant_read(web_role)
        ops_bundle.grant_read(ops_role)

        def version(cid: str, asset: s3_assets.Asset, what: str) -> eb.CfnApplicationVersion:
            v = eb.CfnApplicationVersion(
                self,
                cid,
                application_name=p,
                description=f"{what} bundle {asset.asset_hash[:12]}",
                source_bundle=eb.CfnApplicationVersion.SourceBundleProperty(s3_bucket=asset.s3_bucket_name, s3_key=asset.s3_object_key),
            )
            v.add_resource_dependency(app)
            return v

        web_ver = version("WebVersion", web_bundle, "web")
        ops_ver = version("OpsVersion", ops_bundle, "ops")

        def settings(ns_opts: list[tuple[str, str, str]]) -> list[eb.CfnEnvironment.OptionSettingProperty]:
            return [eb.CfnEnvironment.OptionSettingProperty(namespace=n, option_name=o, value=v) for n, o, v in ns_opts]

        health_doc = json.dumps(
            {
                "Version": 1,
                "CloudWatchMetrics": {"Environment": {"EnvironmentHealth": 60, "ApplicationRequests5xx": 60}, "Instance": {}},
                # 앱은 401·404·409·429 를 정상 흐름으로 돌려준다 — 4xx 로 환경 건강을 깎지 않는다
                "Rules": {"Environment": {"Application": {"ApplicationRequests4xx": {"Enabled": False}}}},
            },
            separators=(",", ":"),
        )

        def common(*, profile: iam.CfnInstanceProfile, inst_sg: ec2.SecurityGroup, lb_sg: ec2.SecurityGroup, scheme: str,
                   itype: str, min_n: int, max_n: int, health: str) -> list[tuple[str, str, str]]:
            return [
                ("aws:autoscaling:launchconfiguration", "IamInstanceProfile", profile.ref),
                ("aws:autoscaling:launchconfiguration", "SecurityGroups", inst_sg.security_group_id),
                ("aws:autoscaling:launchconfiguration", "DisableIMDSv1", "true"),
                ("aws:autoscaling:launchconfiguration", "RootVolumeType", "gp3"),
                ("aws:autoscaling:launchconfiguration", "RootVolumeSize", "30"),
                ("aws:ec2:instances", "InstanceTypes", itype),
                ("aws:autoscaling:asg", "MinSize", str(min_n)),
                ("aws:autoscaling:asg", "MaxSize", str(max_n)),
                ("aws:ec2:vpc", "VPCId", vpc.vpc_id),
                ("aws:ec2:vpc", "Subnets", public_ids),
                ("aws:ec2:vpc", "ELBSubnets", public_ids),
                ("aws:ec2:vpc", "AssociatePublicIpAddress", "true"),
                ("aws:ec2:vpc", "ELBScheme", scheme),
                ("aws:elasticbeanstalk:environment", "EnvironmentType", "LoadBalanced"),
                ("aws:elasticbeanstalk:environment", "LoadBalancerType", "application"),
                ("aws:elasticbeanstalk:environment", "ServiceRole", service_role.role_arn),
                ("aws:elbv2:loadbalancer", "SecurityGroups", lb_sg.security_group_id),
                ("aws:elbv2:loadbalancer", "ManagedSecurityGroup", lb_sg.security_group_id),
                ("aws:elbv2:loadbalancer", "IdleTimeout", str(cfg.albIdleTimeoutSec)),
                ("aws:elasticbeanstalk:environment:process:default", "HealthCheckPath", health),
                ("aws:elasticbeanstalk:environment:process:default", "Port", "80"),
                ("aws:elasticbeanstalk:environment:process:default", "Protocol", "HTTP"),
                ("aws:elasticbeanstalk:environment:process:default", "MatcherHTTPCode", "200"),
                ("aws:elasticbeanstalk:environment:process:default", "HealthCheckInterval", "15"),
                ("aws:elasticbeanstalk:environment:process:default", "HealthyThresholdCount", "3"),
                ("aws:elasticbeanstalk:environment:process:default", "UnhealthyThresholdCount", "5"),
                ("aws:elasticbeanstalk:environment:process:default", "DeregistrationDelay", "30"),
                ("aws:elasticbeanstalk:application", "Application Healthcheck URL", health),
                ("aws:elasticbeanstalk:healthreporting:system", "SystemType", "enhanced"),
                ("aws:elasticbeanstalk:healthreporting:system", "ConfigDocument", health_doc),
                ("aws:elasticbeanstalk:cloudwatch:logs", "StreamLogs", "true"),
                ("aws:elasticbeanstalk:cloudwatch:logs", "RetentionInDays", str(cfg.logRetentionDays)),
                ("aws:elasticbeanstalk:cloudwatch:logs", "DeleteOnTerminate", "false"),
                # 배포 중 옛·새 인스턴스가 함께 돈다 (10절 B01) — 한 대씩, 추가 묶음으로 용량을 지킨다
                ("aws:elasticbeanstalk:command", "DeploymentPolicy", "RollingWithAdditionalBatch"),
                ("aws:elasticbeanstalk:command", "BatchSizeType", "Fixed"),
                ("aws:elasticbeanstalk:command", "BatchSize", "1"),
                ("aws:autoscaling:updatepolicy:rollingupdate", "RollingUpdateEnabled", "true"),
                ("aws:autoscaling:updatepolicy:rollingupdate", "RollingUpdateType", "Health"),
                ("aws:elasticbeanstalk:managedactions", "ManagedActionsEnabled", "true"),
                ("aws:elasticbeanstalk:managedactions", "PreferredStartTime", "Sun:18:00"),
                ("aws:elasticbeanstalk:managedactions:platformupdate", "UpdateLevel", "minor"),
            ]

        def env_vars(plain: dict[str, str], secrets: dict[str, sm.ISecret]) -> list[tuple[str, str, str]]:
            out = [("aws:elasticbeanstalk:application:environment", k, v) for k, v in plain.items()]
            # 비밀값은 Secrets Manager ARN 으로만 (EB 가 인스턴스에서 읽어 환경변수로 넣는다 — 콘솔·템플릿에 값이 보이지 않는다)
            out += [("aws:elasticbeanstalk:application:environmentsecrets", k, s_.secret_arn) for k, s_ in secrets.items()]
            return out

        ops_plain = {
            "PORT": OPS_PORT,
            "DATABASE_SCHEMA": cfg.dbSchema,
            "ELASTICSEARCH_URL": es_url,
            "SEARCH_INDEX_PREFIX": cfg.searchIndexPrefix,
            # 내부 ALB 이름(*.elb.amazonaws.com)·SSM 포트 포워딩(localhost). ALB 헬스 체크의 Host 는 인스턴스 IP 라 ops 가 /ops/healthz 를 Host 검사에서 빼야 한다(notes)
            "DJANGO_ALLOWED_HOSTS": ".elb.amazonaws.com,localhost,127.0.0.1",
            "DJANGO_DEBUG": "0",
            "OPS_ADMIN_USER": cfg.opsAdminUser,
        }
        ops_env = eb.CfnEnvironment(
            self,
            "OpsEnv",
            application_name=p,
            environment_name=cfg.ops_env_name,
            description="청구이음 ops (Django: 검색 API·운영 콘솔(모의)·통계) — 내부 ALB",
            solution_stack_name=cfg.ebSolutionStack,
            version_label=ops_ver.ref,
            option_settings=settings(
                common(profile=ops_profile, inst_sg=ops_inst_sg, lb_sg=ops_lb_sg, scheme="internal", itype=cfg.opsInstanceType,
                       min_n=cfg.opsMinInstances, max_n=cfg.opsMaxInstances, health=OPS_HEALTH_PATH)
                + env_vars(ops_plain, {"DATABASE_URL": ops_db_url, "OPS_SERVICE_TOKEN": service_token,
                                       "DJANGO_SECRET_KEY": django_key, "OPS_ADMIN_PASSWORD": ops_admin_pw})
            ),
        )
        ops_env.add_resource_dependency(app)
        ops_url = Fn.join("", ["http://", ops_env.attr_endpoint_url])

        web_plain = {
            "NODE_ENV": "production",
            "PORT": WEB_PORT,
            "DATABASE_SCHEMA": cfg.dbSchema,
            "BLOB_STORE": "s3",
            "S3_BUCKET": docs.bucket_name,
            "S3_PREFIX": DOCS_PREFIX,
            "AWS_REGION": self.region,
            "SEARCH_API_URL": ops_url,
            "DEMO_CONSOLES": "on" if cfg.demo_consoles_on else "off",
            "OCR_WORKERS": str(cfg.webOcrWorkers),
            "NODE_OPTIONS": f"--max-old-space-size={cfg.webNodeMaxOldSpaceMb}",
        }
        web_sec: dict[str, sm.ISecret] = {
            "DATABASE_URL": web_db_url,
            "SEARCH_API_TOKEN": service_token,
            "INTERNAL_TICK_TOKEN": tick_token,
            "DEMO_OPERATOR_TOKEN": operator_token,
            "LOG_SALT": log_salt,
        }
        if anthropic:
            web_sec["ANTHROPIC_API_KEY"] = anthropic
        web_env = eb.CfnEnvironment(
            self,
            "WebEnv",
            application_name=p,
            environment_name=cfg.web_env_name,
            description="청구이음 web (Next.js) — CloudFront 뒤 인터넷 ALB",
            solution_stack_name=cfg.ebSolutionStack,
            version_label=web_ver.ref,
            option_settings=settings(
                common(profile=web_profile, inst_sg=web_inst_sg, lb_sg=web_lb_sg, scheme="public", itype=cfg.webInstanceType,
                       min_n=cfg.webMinInstances, max_n=cfg.webMaxInstances, health=WEB_HEALTH_PATH)
                + env_vars(web_plain, web_sec)
            ),
        )
        web_env.add_resource_dependency(app)
        web_env.add_resource_dependency(ops_env)

        # ── CloudFront ────────────────────────────────────────────────────────────────────
        # CSP·X-Frame-Options·nosniff·Referrer-Policy·Permissions-Policy 는 앱(src/lib/limits/headers.ts)이 정본이다(C03).
        # 앱은 HTTPS 를 직접 보지 못하므로(CloudFront → ALB 는 HTTP) HSTS 만 여기서 붙인다.
        headers_policy = cf.ResponseHeadersPolicy(
            self,
            "Hsts",
            response_headers_policy_name=f"{p}-hsts",
            comment="HSTS only - CSP and other security headers come from the app (headers.ts)",
            security_headers_behavior=cf.ResponseSecurityHeadersBehavior(
                strict_transport_security=cf.ResponseHeadersStrictTransportSecurity(
                    access_control_max_age=Duration.seconds(15552000), include_subdomains=False, override=True
                )
            ),
        )
        web_origin = origins.HttpOrigin(
            web_env.attr_endpoint_url,
            protocol_policy=cf.OriginProtocolPolicy.HTTP_ONLY,
            http_port=80,
            read_timeout=Duration.seconds(cfg.cloudFrontOriginReadTimeoutSec),
            keepalive_timeout=Duration.seconds(60),
        )
        dist = cf.Distribution(
            self,
            "Cdn",
            comment=f"{p} web",
            price_class=cf.PriceClass[cfg.cloudFrontPriceClass],
            http_version=cf.HttpVersion.HTTP2_AND_3,
            web_acl_id=web_acl_arn,
            default_behavior=cf.BehaviorOptions(
                origin=web_origin,
                viewer_protocol_policy=cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
                allowed_methods=cf.AllowedMethods.ALLOW_ALL,
                cache_policy=cf.CachePolicy.CACHING_DISABLED,
                # Host·쿠키·물음표 뒤·모든 머리를 그대로 (앱의 같은 출처 검사가 Host 를 본다)
                origin_request_policy=cf.OriginRequestPolicy.ALL_VIEWER_AND_CLOUDFRONT_2022,
                response_headers_policy=headers_policy,
                compress=True,
            ),
            additional_behaviors={
                "/_next/static/*": cf.BehaviorOptions(
                    origin=web_origin,
                    viewer_protocol_policy=cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
                    allowed_methods=cf.AllowedMethods.ALLOW_GET_HEAD,
                    cache_policy=cf.CachePolicy.CACHING_OPTIMIZED,
                    response_headers_policy=headers_policy,
                    compress=True,
                ),
                # /ops/* 는 일부러 두지 않는다 — 검색 API 는 인터넷에서 닿지 않고, 운영 콘솔은 SSM 포트 포워딩으로만 (README)
            },
        )

        # ── 때가 된 일: Scheduler → SSM Run Command → 인스턴스 안 tick ─────────────────────────
        tick_logs = logs.LogGroup(self, "TickLogs", log_group_name=f"/{p}/tick", retention=logs.RetentionDays.TWO_WEEKS, removal_policy=RemovalPolicy.DESTROY)
        tick_logs.grant_write(web_role)
        tick_doc = ssm.CfnDocument(
            self,
            "TickDocument",
            name=f"{p}-web-tick",
            document_type="Command",
            update_method="NewVersion",
            content={
                "schemaVersion": "2.2",
                "description": "POST /api/internal/tick on this web instance (127.0.0.1), then push health metrics to CloudWatch",
                "mainSteps": [
                    {
                        "action": "aws:runShellScript",
                        "name": "tick",
                        "inputs": {"timeoutSeconds": "55", "runCommand": self._tick_script(tick_token.secret_arn)},
                    }
                ],
            },
        )
        sched_role = iam.Role(self, "TickSchedulerRole", assumed_by=iam.ServicePrincipal("scheduler.amazonaws.com"))
        sched_role.add_to_policy(
            iam.PolicyStatement(
                actions=["ssm:SendCommand"],
                resources=[self.format_arn(service="ssm", resource="document", resource_name=tick_doc.ref)],
            )
        )
        sched_role.add_to_policy(
            iam.PolicyStatement(
                actions=["ssm:SendCommand"],
                resources=[self.format_arn(service="ec2", resource="instance", resource_name="*")],
                conditions={"StringEquals": {"ssm:resourceTag/elasticbeanstalk:environment-name": cfg.web_env_name}},
            )
        )
        tick_input = {
            "DocumentName": tick_doc.ref,
            "Targets": [{"Key": "tag:elasticbeanstalk:environment-name", "Values": [cfg.web_env_name]}],
            # 모든 web 인스턴스에서 차례로 — settleDueClaims 는 몇 번 불러도 같은 알림을 두 번 보내지 않는다(앱 시험)
            "MaxConcurrency": "1",
            "MaxErrors": "100%",
            "TimeoutSeconds": 60,
            "CloudWatchOutputConfig": {"CloudWatchOutputEnabled": True, "CloudWatchLogGroupName": tick_logs.log_group_name},
        }
        scheduler.CfnSchedule(
            self,
            "TickSchedule",
            name=f"{p}-tick",
            description="settleDueClaims via /api/internal/tick (Bearer INTERNAL_TICK_TOKEN), not exposed through CloudFront",
            schedule_expression=cfg.tickRate,
            flexible_time_window=scheduler.CfnSchedule.FlexibleTimeWindowProperty(mode="OFF"),
            target=scheduler.CfnSchedule.TargetProperty(
                arn="arn:aws:scheduler:::aws-sdk:ssm:sendCommand",
                role_arn=sched_role.role_arn,
                input=self.to_json_string(tick_input),
                retry_policy=scheduler.CfnSchedule.RetryPolicyProperty(maximum_retry_attempts=0, maximum_event_age_in_seconds=60),
            ),
        )

        # ── 관측성: 로그 지표·경보 (B06) ─────────────────────────────────────────────────────
        topic = sns.Topic(self, "Alarms", display_name=f"{p} alarms", enforce_ssl=True)
        if cfg.alarmEmail:
            topic.add_subscription(subs.EmailSubscription(cfg.alarmEmail))
        action = cw_actions.SnsAction(topic)

        def log_metric(cid: str, pattern: str, name: str, value: str = "1", unit: str | None = None) -> cw.Metric:
            mf = logs.CfnMetricFilter(
                self,
                cid,
                log_group_name=cfg.web_log_group,
                filter_pattern=pattern,
                metric_transformations=[
                    logs.CfnMetricFilter.MetricTransformationProperty(
                        metric_namespace=METRIC_NS, metric_name=name, metric_value=value, unit=unit
                    )
                ],
            )
            mf.add_resource_dependency(web_env)  # 로그 그룹은 EB 가 StreamLogs 로 만든다
            return cw.Metric(namespace=METRIC_NS, metric_name=name)

        def alarm(cid: str, metric: cw.Metric, threshold: float, desc: str, *, stat: str, period: int = 300, evals: int = 1,
                  op: cw.ComparisonOperator = cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD) -> None:
            a = cw.Alarm(
                self,
                cid,
                alarm_description=desc,
                metric=metric.with_(statistic=stat, period=Duration.seconds(period)),
                threshold=threshold,
                evaluation_periods=evals,
                comparison_operator=op,
                treat_missing_data=cw.TreatMissingData.NOT_BREACHING,
            )
            a.add_alarm_action(action)

        m5xx = log_metric("Web5xxFilter", '{ $.ev = "req" && $.status >= 500 }', "Web5xx")
        mlat = log_metric("WebLatencyFilter", '{ $.ev = "req" && $.ms >= 0 }', "WebRequestMs", "$.ms", "Milliseconds")
        mast = log_metric("AssistantErrorFilter", '{ $.ev = "req" && $.route = "/api/assistant" && $.status >= 500 }', "AssistantErrors")
        alarm("Web5xxAlarm", m5xx, 5, "web 5xx >= 5 in 5 min (app JSON log ev=req)", stat="Sum")
        alarm("WebP95Alarm", mlat, cfg.alarmP95Ms, f"web p95 >= {cfg.alarmP95Ms} ms for 15 min", stat="p95", evals=3)
        alarm("AssistantErrorAlarm", mast, 3, "assistant 5xx >= 3 in 5 min", stat="Sum")
        # 아래 둘은 tick 명령이 /api/health?detail=1 에서 읽어 올린다(인스턴스마다 — Maximum)
        alarm("OcrWaitingAlarm", cw.Metric(namespace=METRIC_NS, metric_name="OcrWaiting"), cfg.alarmOcrWaiting,
              f"OCR waiting >= {cfg.alarmOcrWaiting} for 5 min (~25 photos/min/instance: about 10 s wait) - split OCR worker (docs/STACK.md B02)",
              stat="Maximum", period=60, evals=5)
        alarm("ReviewFailedAlarm", cw.Metric(namespace=METRIC_NS, metric_name="ReviewFailed"), 1,
              "sent-claim document review failed (reviewState=failed) >= 1", stat="Maximum", period=300)
        for cid, env_name in (("WebHealthAlarm", cfg.web_env_name), ("OpsHealthAlarm", cfg.ops_env_name)):
            alarm(cid, cw.Metric(namespace="AWS/ElasticBeanstalk", metric_name="EnvironmentHealth", dimensions_map={"EnvironmentName": env_name}),
                  20, f"{env_name} enhanced health Degraded or worse for 5 min", stat="Maximum", period=60, evals=5)
        alarm("DbStorageAlarm", db.metric_free_storage_space(), 2 * 1024**3, "RDS free storage < 2 GiB", stat="Minimum",
              op=cw.ComparisonOperator.LESS_THAN_THRESHOLD)
        alarm("DbCpuAlarm", db.metric_cpu_utilization(), 80, "RDS CPU >= 80% for 15 min", stat="Average", evals=3)
        alarm("EsStatusAlarm", cw.Metric(namespace="AWS/EC2", metric_name="StatusCheckFailed", dimensions_map={"InstanceId": es.instance_id}),
              1, "Elasticsearch EC2 status check failed", stat="Maximum", period=60, evals=2)

        # ── 출력 ──────────────────────────────────────────────────────────────────────────
        CfnOutput(self, "CloudFrontUrl", value=Fn.join("", ["https://", dist.distribution_domain_name]))
        CfnOutput(self, "DocsBucketName", value=docs.bucket_name)
        CfnOutput(self, "RdsEndpoint", value=db.db_instance_endpoint_address)
        CfnOutput(self, "ElasticsearchPrivateUrl", value=es_url)
        CfnOutput(self, "ElasticsearchInstanceId", value=es.instance_id)
        CfnOutput(self, "OpsInternalUrl", value=ops_url)
        CfnOutput(self, "WebEnvironmentName", value=cfg.web_env_name)
        CfnOutput(self, "OpsEnvironmentName", value=cfg.ops_env_name)
        CfnOutput(self, "DbAdminSecretArn", value=db.secret.secret_arn if db.secret else "")
        CfnOutput(self, "DbAppSecretArn", value=app_user.secret_arn)
        CfnOutput(self, "DbOpsSecretArn", value=ops_user.secret_arn)
        CfnOutput(self, "OpsAdminPasswordSecretArn", value=ops_admin_pw.secret_arn)
        CfnOutput(self, "AlarmTopicArn", value=topic.topic_arn)

        self.distribution = dist
        self.docs_bucket = docs

    # ── 도우미 ──────────────────────────────────────────────────────────────────────────
    def _cloudfront_prefix_list_id(self) -> str:
        """CloudFront 'origin-facing' 관리형 접두사 목록 id — 리전마다 달라서 배포 때 조회한다(synth 에 자격 증명 불필요)."""
        call = cr.AwsSdkCall(
            service="EC2",
            action="describeManagedPrefixLists",
            parameters={"Filters": [{"Name": "prefix-list-name", "Values": ["com.amazonaws.global.cloudfront.origin-facing"]}]},
            physical_resource_id=cr.PhysicalResourceId.of("cloudfront-origin-facing-prefix-list"),
            output_paths=["PrefixLists.0.PrefixListId"],
        )
        res = cr.AwsCustomResource(
            self,
            "CloudFrontPrefixList",
            on_create=call,
            on_update=call,
            policy=cr.AwsCustomResourcePolicy.from_sdk_calls(resources=cr.AwsCustomResourcePolicy.ANY_RESOURCE),
            install_latest_aws_sdk=False,
        )
        return res.get_response_field("PrefixLists.0.PrefixListId")

    def _bundle_asset(self, cid: str, key: str) -> s3_assets.Asset:
        """EB 소스 번들 — 폴더(루트에 Dockerfile) 또는 .zip. 아직 없으면 자리 표시 번들(빌드가 일부러 실패한다)."""
        path: Path = self.cfg.bundle_path(key)
        ok = path.is_file() and path.suffix == ".zip" or path.is_dir() and any((path / m).exists() for m in BUNDLE_MARKERS)
        if not ok:
            msg = (f"{key}={self.cfg.values[key]} 에 EB 번들(루트에 Dockerfile)이 없어 자리 표시 번들로 합성합니다 — "
                   f"이대로 배포하면 그 환경의 이미지 빌드가 실패합니다. PACK 의 번들을 만든 뒤 다시 synth 하세요.")
            if self.cfg.requireBundles:
                raise ValueError(msg)
            Annotations.of(self).add_warning_v2(f"claim-ieum:{key}", msg)
            path = INFRA_DIR / "placeholder" / "eb-bundle"
        return s3_assets.Asset(self, cid, path=str(path), exclude=BUNDLE_EXCLUDE if path.is_dir() else None)

    def _tick_script(self, tick_secret_arn: str) -> list[str]:
        """web 인스턴스(호스트)에서 도는 셸. 토큰은 Secrets Manager 에서 읽어 파일 머리로만 넘긴다(명령줄·로그에 남지 않게)."""
        region = self.region
        py = (
            "import json,sys\n"
            "try:\n"
            "    m=(json.load(sys.stdin).get('metrics') or {})\n"
            "except Exception:\n"
            "    m={}\n"
            "o=m.get('ocr') or {}; r=m.get('reviews') or {}; q=m.get('requests') or {}\n"
            "d=[]\n"
            "def add(n,v,u='Count'):\n"
            "    if isinstance(v,(int,float)) and not isinstance(v,bool): d.append({'MetricName':n,'Value':v,'Unit':u})\n"
            "add('OcrWaiting',o.get('waiting')); add('OcrActive',o.get('active'))\n"
            "add('ReviewFailed',r.get('failed')); add('ReviewQueued',r.get('queued'))\n"
            "add('ProcessP95Ms',q.get('p95ms'),'Milliseconds')\n"
            "print(json.dumps(d))\n"
        )
        lines = [
            "#!/bin/bash",
            "set -euo pipefail",
            "umask 077",
            'H=$(mktemp); D=$(mktemp); trap \'rm -f "$H" "$D"\' EXIT',
            Fn.join("", [f"T=$(aws secretsmanager get-secret-value --region {region} --secret-id '", tick_secret_arn, "' --query SecretString --output text)"]),
            "printf 'Authorization: Bearer %s\\n' \"$T\" > \"$H\"; unset T",
            "curl -fsS -m 45 -X POST -H @\"$H\" -H 'Content-Type: application/json' --data '{}' http://127.0.0.1/api/internal/tick; echo",
            "M=$(curl -fsS -m 8 -H @\"$H\" 'http://127.0.0.1/api/health?detail=1') || exit 0",
            "printf '%s' \"$M\" | python3 -c \"$(cat <<'PY'",
            *py.rstrip("\n").split("\n"),
            "PY",
            ")\" > \"$D\"",
            f"if [ \"$(cat \"$D\")\" != \"[]\" ]; then aws cloudwatch put-metric-data --region {region} --namespace {METRIC_NS} --metric-data file://\"$D\"; fi",
        ]
        return lines
