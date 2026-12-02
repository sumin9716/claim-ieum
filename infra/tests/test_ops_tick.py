"""때가 된 일(B01): Scheduler → SSM → 인스턴스 안 tick. 관측성(B06): 로그 지표·경보."""
import json
import shutil
import subprocess

import pytest

from conftest import REPO, dumps, one, resources

TICK_ROUTE = REPO / "src/app/api/internal/tick/route.ts"


def _script(main_json) -> str:
    _, doc = one(main_json, "AWS::SSM::Document")
    lines = []
    for l in doc["Properties"]["Content"]["mainSteps"][0]["inputs"]["runCommand"]:
        if isinstance(l, dict):
            l = "".join(x if isinstance(x, str) else "arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:x" for x in l["Fn::Join"][1])
        lines.append(l)
    return "\n".join(lines) + "\n"


def test_schedule_every_minute_to_ssm_send_command(main_json):
    _, s = one(main_json, "AWS::Scheduler::Schedule")
    p = s["Properties"]
    assert p["ScheduleExpression"] == "rate(1 minute)"
    assert p["Target"]["Arn"] == "arn:aws:scheduler:::aws-sdk:ssm:sendCommand"
    inp = dumps(p["Target"]["Input"])
    assert "tag:elasticbeanstalk:environment-name" in inp and "claim-ieum-web" in inp


def test_tick_script_calls_local_route_with_secret_token(main_json):
    text = _script(main_json)
    assert "http://127.0.0.1/api/internal/tick" in text
    assert "secretsmanager get-secret-value" in text
    assert "-H @\"$H\"" in text  # 토큰은 명령줄에 나오지 않는다
    assert "/api/health?detail=1" in text
    src = TICK_ROUTE.read_text(encoding="utf-8")
    assert "INTERNAL_TICK_TOKEN" in src and "export async function POST" in src


@pytest.mark.skipif(shutil.which("bash") is None, reason="bash 없음")
def test_tick_script_is_valid_bash(main_json, tmp_path):
    f = tmp_path / "tick.sh"
    f.write_text(_script(main_json))
    subprocess.run(["bash", "-n", str(f)], check=True)


def test_scheduler_role_can_only_target_web_instances(main_json):
    pols = resources(main_json, "AWS::IAM::Policy")
    (pol,) = [p for k, p in pols.items() if k.startswith("TickSchedulerRole")]
    stmts = pol["Properties"]["PolicyDocument"]["Statement"]
    inst = [s for s in stmts if "instance/*" in dumps(s["Resource"])]
    assert inst and inst[0]["Condition"]["StringEquals"]["ssm:resourceTag/elasticbeanstalk:environment-name"] == "claim-ieum-web"
    assert all(s["Action"] == "ssm:SendCommand" for s in stmts)


def test_metric_filters_on_app_json_log(main_json):
    mfs = resources(main_json, "AWS::Logs::MetricFilter")
    pats = {v["Properties"]["MetricTransformations"][0]["MetricName"]: v for v in mfs.values()}
    assert set(pats) == {"Web5xx", "WebRequestMs", "AssistantErrors"}
    for v in mfs.values():
        assert v["Properties"]["LogGroupName"].startswith("/aws/elasticbeanstalk/claim-ieum-web/")
        assert "WebEnv" in v["DependsOn"]
    assert '$.status >= 500' in pats["Web5xx"]["Properties"]["FilterPattern"]
    assert pats["WebRequestMs"]["Properties"]["MetricTransformations"][0]["MetricValue"] == "$.ms"


def test_alarms(main_json):
    alarms = resources(main_json, "AWS::CloudWatch::Alarm")
    names = {k.rstrip("0123456789ABCDEF") for k in alarms}
    for n in ("Web5xxAlarm", "WebP95Alarm", "AssistantErrorAlarm", "OcrWaitingAlarm", "ReviewFailedAlarm", "WebHealthAlarm", "OpsHealthAlarm"):
        assert any(x.startswith(n) for x in names), n
    p95 = next(v for k, v in alarms.items() if k.startswith("WebP95Alarm"))
    assert p95["Properties"]["ExtendedStatistic"] == "p95"
    for a in alarms.values():
        assert a["Properties"]["AlarmActions"]
