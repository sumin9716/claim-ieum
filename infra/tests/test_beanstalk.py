"""Elastic Beanstalk: 환경 둘, 환경변수 계약(§2·B09) 연결, 헬스 체크, 인스턴스 수, 권한."""
import re

from conftest import REPO, dumps, one, option_settings, resources, synth
from aws_cdk.assertions import Template

ENV_NS = "aws:elasticbeanstalk:application:environment"
SEC_NS = "aws:elasticbeanstalk:application:environmentsecrets"
SECRETISH = re.compile(r"(TOKEN|KEY|PASSWORD|SALT|DATABASE_URL)$")


def _envs(main_json):
    envs = resources(main_json, "AWS::ElasticBeanstalk::Environment")
    return option_settings(envs["WebEnv"]), option_settings(envs["OpsEnv"])


def _plain(opts):
    return {k[1]: v for k, v in opts.items() if k[0] == ENV_NS}


def _secret(opts):
    return {k[1]: v for k, v in opts.items() if k[0] == SEC_NS}


def test_two_docker_environments_in_one_application(main_json):
    one(main_json, "AWS::ElasticBeanstalk::Application")
    envs = resources(main_json, "AWS::ElasticBeanstalk::Environment")
    assert set(envs) == {"WebEnv", "OpsEnv"}
    for e in envs.values():
        assert "Docker" in e["Properties"]["SolutionStackName"]
        assert e["Properties"]["EnvironmentName"].startswith("claim-ieum-")


def test_health_checks_are_write_free_endpoints_not_root(main_json):
    web, ops = _envs(main_json)
    for opts, path in ((web, "/api/health"), (ops, "/ops/healthz")):
        assert opts[("aws:elasticbeanstalk:environment:process:default", "HealthCheckPath")] == path
        assert opts[("aws:elasticbeanstalk:application", "Application Healthcheck URL")] == path


def test_web_runs_multiple_instances_and_rolls_with_extra_batch(main_json):
    web, ops = _envs(main_json)
    assert int(web[("aws:autoscaling:asg", "MinSize")]) >= 2
    assert web[("aws:elasticbeanstalk:command", "DeploymentPolicy")] == "RollingWithAdditionalBatch"
    assert web[("aws:ec2:instances", "InstanceTypes")] == "t3.medium"  # B07: 4GB
    assert web[("aws:autoscaling:launchconfiguration", "DisableIMDSv1")] == "true"
    assert ops[("aws:ec2:vpc", "ELBScheme")] == "internal"
    assert web[("aws:ec2:vpc", "ELBScheme")] == "public"
    assert int(web[("aws:elbv2:loadbalancer", "IdleTimeout")]) == 120


def test_web_environment_contract(main_json):
    web, _ = _envs(main_json)
    plain, sec = _plain(web), _secret(web)
    assert plain["BLOB_STORE"] == "s3"
    assert plain["S3_BUCKET"] == {"Ref": next(k for k in main_json["Resources"] if k.startswith("DocsBucket") and main_json["Resources"][k]["Type"] == "AWS::S3::Bucket")}
    assert plain["S3_PREFIX"] == "docs/"
    assert plain["DATABASE_SCHEMA"] == "public"
    assert plain["DEMO_CONSOLES"] == "off"
    assert "OpsEnv" in dumps(plain["SEARCH_API_URL"]) and "EndpointURL" in dumps(plain["SEARCH_API_URL"])
    assert sec["DATABASE_URL"]["Ref"].startswith("WebDatabaseUrl")
    assert sec["INTERNAL_TICK_TOKEN"]["Ref"].startswith("InternalTickToken")
    assert sec["LOG_SALT"]["Ref"].startswith("LogSalt")
    assert "ANTHROPIC_API_KEY" not in sec  # 기본은 규칙 기반 도우미만


def test_ops_environment_contract(main_json):
    web, ops = _envs(main_json)
    plain, sec = _plain(ops), _secret(ops)
    assert "Elasticsearch" in dumps(plain["ELASTICSEARCH_URL"]) and "PrivateIp" in dumps(plain["ELASTICSEARCH_URL"])
    assert plain["SEARCH_INDEX_PREFIX"] == "ci"
    assert plain["DJANGO_DEBUG"] == "0"
    assert plain["DATABASE_SCHEMA"] == _plain(web)["DATABASE_SCHEMA"]
    assert sec["DATABASE_URL"]["Ref"].startswith("OpsDatabaseUrl")
    # web 의 SEARCH_API_TOKEN 과 ops 의 OPS_SERVICE_TOKEN 은 같은 시크릿
    assert sec["OPS_SERVICE_TOKEN"] == _secret(web)["SEARCH_API_TOKEN"]
    for k in ("DJANGO_SECRET_KEY", "OPS_ADMIN_PASSWORD"):
        assert k in sec


def test_secrets_never_in_plain_environment(main_json):
    for opts in _envs(main_json):
        for k in _plain(opts):
            assert not SECRETISH.search(k), f"{k} 는 environmentsecrets 로"


def test_env_var_names_match_contract_and_code(main_json):
    spec = {
        "DATABASE_URL", "DATABASE_SCHEMA", "BLOB_STORE", "S3_BUCKET", "S3_PREFIX", "AWS_REGION", "SEARCH_API_URL", "SEARCH_API_TOKEN",
        "ELASTICSEARCH_URL", "SEARCH_INDEX_PREFIX", "OPS_SERVICE_TOKEN", "DJANGO_SECRET_KEY", "DJANGO_ALLOWED_HOSTS", "DJANGO_DEBUG",
        "OPS_ADMIN_USER", "OPS_ADMIN_PASSWORD", "ANTHROPIC_API_KEY", "PORT", "NODE_ENV", "NODE_OPTIONS",
    }
    # 6차 이름(B09) — 코드에 실제로 있는 이름만
    code_names = {"DEMO_CONSOLES", "DEMO_OPERATOR_TOKEN", "INTERNAL_TICK_TOKEN", "LOG_SALT", "OCR_WORKERS"}
    src = "\n".join(p.read_text(encoding="utf-8") for p in (REPO / "src").rglob("*.ts"))
    for n in code_names:
        assert n in src, f"{n} 가 앱 코드에 없다"
    for opts in _envs(main_json):
        for n in list(_plain(opts)) + list(_secret(opts)):
            assert n in spec | code_names, n


def test_instance_roles_least_privilege(main_json):
    pols = resources(main_json, "AWS::IAM::Policy")
    web = dumps([p for k, p in pols.items() if k.startswith("WebInstanceRole")])
    ops = dumps([p for k, p in pols.items() if k.startswith("OpsInstanceRole")])
    assert "s3:PutObject" in web and "/docs/*" in web
    assert "s3:PutObject" not in ops
    assert "WebDatabaseUrl" in web and "OpsDatabaseUrl" not in web
    assert "OpsDatabaseUrl" in ops and "InternalTickToken" not in ops
    assert "DbAdminSecret" not in web + ops and "DbSecret" not in web + ops  # 마스터 계정은 인스턴스가 읽지 못한다


def test_missing_bundle_uses_placeholder_with_warning(default_synth):
    _, _, main, assembly = default_synth
    art = assembly.get_stack_artifact(main.artifact_id)
    msgs = [m.entry.data for m in art.messages]
    assert any("webBundle" in str(m) for m in msgs) and any("opsBundle" in str(m) for m in msgs)


def test_require_bundles_fails_when_missing(tmp_path):
    import pytest

    with pytest.raises(Exception, match="webBundle"):
        synth({"requireBundles": "true", "webBundle": str(tmp_path / "nope")})


def test_real_bundle_dir_is_used(tmp_path):
    (tmp_path / "Dockerfile").write_text("FROM scratch\n")
    _, _, main, assembly = synth({"webBundle": str(tmp_path), "opsBundle": str(tmp_path)})
    art = assembly.get_stack_artifact(main.artifact_id)
    assert not any("webBundle" in str(m.entry.data) for m in art.messages)
    t = Template.from_stack(main).to_json()
    assert len(resources(t, "AWS::ElasticBeanstalk::ApplicationVersion")) == 2
