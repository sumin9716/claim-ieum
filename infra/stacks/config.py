"""배포 설정 — cdk.json 의 context 값을 읽어 한 곳에 모은다.

값은 모두 `cdk synth -c <키>=<값>` 또는 cdk.json 의 "context" 로 바꿀 수 있다.
기본값은 '시연·검증 규모, 비용이 작게'(명세 §8) 다. 운영 규모로 갈 때 바꿀 값은 README 의 '운영 전 보강' 표에 있다.

자격 증명·계정 조회에 기대지 않는다: 계정은 정하지 않고(환경 비종속), AZ 는 Fn::GetAZs 로 고른다.
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from constructs import Node

INFRA_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = INFRA_DIR.parent

# 앱의 요청 수 제한 기본값(src/lib/limits/config.ts RATE_DEFAULTS)과 같은 값 — tests/test_waf.py 가 TS 원본과 견준다.
APP_RATE_DEFAULTS = {
    "upload": {"perMin": 30, "burst": 30},
    "assistant": {"perMin": 20, "burst": 10},
    "find": {"perMin": 10, "burst": 6},
}

# 앱의 가상 기관·실험실 화면 머리(src/lib/limits/routes.ts CONSOLE_PAGES)와 API 머리 — tests/test_waf.py 가 TS 원본과 견준다.
CONSOLE_PAGES = ["/hospital", "/silson24", "/insurer", "/lab", "/mydata"]
CONSOLE_API_PREFIXES = ["/api/hospital", "/api/insurer", "/api/lab", "/api/demo"]

# 앱 본문 한도(src/lib/limits/routes.ts): JSON 64KB, 사진 10MB + 64KB
JSON_MAX = 64 * 1024
UPLOAD_MAX = 10 * 1024 * 1024 + 64 * 1024
# 사진을 받는 경로 (WAF 의 64KB 본문 규칙에서 뺀다 — 앱이 직접 센다)
UPLOAD_PATHS = ["/api/docs", "/api/lab/read", "/api/demo/photo", "/api/demo/hospital-app", "/api/demo/wrong-doc"]

# 헬스 체크 주소 (명세: web /api/health, ops /ops/healthz — '/' 금지, 쓰기 0)
WEB_HEALTH_PATH = "/api/health"
OPS_HEALTH_PATH = "/ops/healthz"

# 컨테이너 안 RDS CA 묶음 경로 — PACK 의 web·ops 이미지가 이 경로에 둔다(notes_for_next)
RDS_CA_PATH = "/etc/ssl/certs/rds-global-bundle.pem"

DEFAULTS: dict[str, Any] = {
    "prefix": "claim-ieum",
    "region": "ap-northeast-2",
    # 계정을 적으면 그 계정에만 배포된다(비우면 환경 비종속 — synth 에 자격 증명이 필요 없다)
    "account": "",
    # --- 네트워크
    "vpcCidr": "10.40.0.0/16",
    "maxAzs": 2,
    # --- RDS
    # 16 의 부 버전 (자동 부 버전 올림이 켜져 있다). 배포 전에 `aws rds describe-db-engine-versions --engine postgres` 로 있는 값인지 본다
    "dbEngineVersion": "16.13",
    "dbInstanceType": "t4g.micro",
    "dbAllocatedStorageGb": 20,
    "dbMaxAllocatedStorageGb": 100,
    "dbBackupRetentionDays": 7,
    "dbMultiAz": False,
    "dbDeletionProtection": True,
    "dbName": "claimieum",
    "dbSchema": "public",
    # --- S3
    "docsNoncurrentExpireDays": 30,
    # --- Elasticsearch EC2
    "esInstanceType": "t3.small",
    "esDataVolumeGb": 20,
    "esHeap": "1g",
    "esDockerfile": "deploy/elasticsearch.Dockerfile",
    "searchIndexPrefix": "ci",
    # --- Elastic Beanstalk
    # 정확한 이름은 배포 전에 `aws elasticbeanstalk list-available-solution-stacks` 로 확인해 -c 로 준다(README)
    "ebSolutionStack": "64bit Amazon Linux 2023 v4.7.2 running Docker",
    "webBundle": "deploy/eb/web",
    "opsBundle": "deploy/eb/ops",
    "requireBundles": False,
    "webInstanceType": "t3.medium",
    "webMinInstances": 2,
    "webMaxInstances": 4,
    "webNodeMaxOldSpaceMb": 2048,
    "webOcrWorkers": 2,
    "opsInstanceType": "t3.small",
    "opsMinInstances": 1,
    "opsMaxInstances": 2,
    "opsAdminUser": "operator",
    "albIdleTimeoutSec": 120,
    "logRetentionDays": 30,
    # 가상 기관·실험실·시연 도우미: 운영 기본 off. demoAllowCidrs 를 주면 on + WAF 가 그 주소에서만 연다
    "demoAllowCidrs": [],
    # 있으면 ANTHROPIC_API_KEY 로 잇는다(미리 만들어 둔 Secrets Manager 시크릿 ARN — 문자열 하나). 없으면 앱의 규칙 기반 도우미만
    "anthropicSecretArn": "",
    # --- CloudFront·WAF
    "cloudFrontOriginReadTimeoutSec": 60,
    "cloudFrontPriceClass": "PRICE_CLASS_200",
    "waf": True,
    "wafIpRatePer5Min": 3000,
    # CloudFront 관리형 접두사 목록 id 를 알면 준다(없으면 배포 때 조회하는 사용자 지정 자원)
    "cloudFrontPrefixListId": "",
    # --- 스케줄러·경보
    "tickRate": "rate(1 minute)",
    "alarmEmail": "",
    "alarmP95Ms": 2000,
    "alarmOcrWaiting": 4,
}


def _coerce(default: Any, raw: Any) -> Any:
    """-c 로 들어온 문자열을 기본값의 타입으로 바꾼다."""
    if raw is None:
        return default
    if isinstance(default, bool):
        if isinstance(raw, bool):
            return raw
        return str(raw).strip().lower() in ("1", "true", "yes", "on")
    if isinstance(default, int) and not isinstance(default, bool):
        return int(raw)
    if isinstance(default, list):
        if isinstance(raw, list):
            return raw
        s = str(raw).strip()
        if not s:
            return []
        if s.startswith("["):
            return json.loads(s)
        return [x.strip() for x in s.split(",") if x.strip()]
    return raw if isinstance(raw, str) else str(raw)


@dataclass
class Config:
    values: dict[str, Any] = field(default_factory=dict)

    def __getattr__(self, name: str) -> Any:
        try:
            return self.values[name]
        except KeyError as e:  # pragma: no cover
            raise AttributeError(name) from e

    @property
    def demo_consoles_on(self) -> bool:
        return len(self.values["demoAllowCidrs"]) > 0

    def bundle_path(self, key: str) -> Path:
        p = Path(self.values[key])
        return p if p.is_absolute() else REPO_ROOT / p

    def repo_path(self, rel: str) -> Path:
        p = Path(rel)
        return p if p.is_absolute() else REPO_ROOT / p

    @property
    def web_env_name(self) -> str:
        return f"{self.values['prefix']}-web"

    @property
    def ops_env_name(self) -> str:
        return f"{self.values['prefix']}-ops"

    @property
    def web_log_group(self) -> str:
        # Docker(AL2023) 플랫폼이 컨테이너 표준 출력을 보내는 로그 그룹 이름 (StreamLogs=true)
        return f"/aws/elasticbeanstalk/{self.web_env_name}/var/log/eb-docker/containers/eb-current-app/stdouterr.log"


def load_config(node: Node) -> Config:
    vals: dict[str, Any] = {}
    for key, default in DEFAULTS.items():
        vals[key] = _coerce(default, node.try_get_context(key))
    # 계정은 비워 두면 CDK_DEFAULT_ACCOUNT 도 쓰지 않는다 — synth 결과가 자격 증명 유무로 달라지지 않게
    if not vals["account"]:
        vals["account"] = None
    env_region = os.environ.get("CLAIM_IEUM_REGION")
    if env_region:
        vals["region"] = env_region
    return Config(vals)
