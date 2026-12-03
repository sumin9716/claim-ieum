"""WAF: 앱의 규칙(TS 원본)과 같은 값인지 견준다 — 앱 값이 바뀌면 이 시험이 먼저 깨진다."""
import re

from conftest import REPO, one, option_settings, resources, synth
from aws_cdk.assertions import Template
from stacks.config import APP_RATE_DEFAULTS, CONSOLE_API_PREFIXES, CONSOLE_PAGES, JSON_MAX, UPLOAD_MAX
from stacks.edge_stack import console_regexes, rate_limits

LIMITS_TS = (REPO / "src/lib/limits/config.ts").read_text(encoding="utf-8")
ROUTES_TS = (REPO / "src/lib/limits/routes.ts").read_text(encoding="utf-8")


def _rules(edge_json):
    _, acl = one(edge_json, "AWS::WAFv2::WebACL")
    return {r["Name"]: r for r in acl["Properties"]["Rules"]}, acl["Properties"]


def test_rate_defaults_match_app_source():
    block = re.search(r"RATE_DEFAULTS[^=]*=\s*\{(.*?)\};", LIMITS_TS, re.S).group(1)
    app = {m[0]: {"perMin": int(m[1]), "burst": int(m[2])} for m in re.findall(r"(\w+):\s*\{\s*perMin:\s*(\d+),\s*burst:\s*(\d+)", block)}
    assert app == APP_RATE_DEFAULTS


def test_console_paths_match_app_source():
    pages = re.search(r"CONSOLE_PAGES\s*=\s*\[(.*?)\]", ROUTES_TS).group(1)
    assert re.findall(r'"([^"]+)"', pages) == CONSOLE_PAGES
    api = re.search(r"/\^\\/api\\/\(([a-z|]+)\)\(\\/\|\$\)/,\s*console: true", ROUTES_TS).group(1).split("|")
    assert {f"/api/{x}" for x in api} | {"/api/demo"} == set(CONSOLE_API_PREFIXES)


def test_body_limits_match_app_source():
    assert "JSON_MAX = 64 * 1024" in ROUTES_TS and JSON_MAX == 64 * 1024
    assert "UPLOAD_MAX = 10 * 1024 * 1024 + 64 * 1024" in ROUTES_TS and UPLOAD_MAX == 10 * 1024 * 1024 + 64 * 1024


def test_console_regex_matches_exactly_console_paths():
    pats = [re.compile(p) for p in console_regexes()]
    hit = lambda u: any(p.match(u) for p in pats)  # noqa: E731
    for u in ["/hospital", "/hospital/x", "/silson24", "/insurer/1", "/lab", "/mydata", "/api/demo/reset", "/api/hospital/x", "/api/lab/read", "/api/insurer"]:
        assert hit(u), u
    for u in ["/", "/home", "/gaps", "/labels", "/api/docs", "/api/health", "/api/assistant", "/hospitals", "/api/demographics"]:
        assert not hit(u), u


def test_waf_rules(edge_json):
    rules, props = _rules(edge_json)
    assert props["Scope"] == "CLOUDFRONT"
    assert props["DefaultAction"] == {"Allow": {}}
    assert rules["BlockInternalApi"]["Priority"] == 0
    assert "/api/internal" in str(rules["BlockInternalApi"]["Statement"])
    assert "DemoConsolesOff" in rules
    lim = rate_limits()
    for key in ("upload", "assistant", "find"):
        r = rules[f"Rate{key.capitalize()}PerIp"]["Statement"]["RateBasedStatement"]
        assert r["EvaluationWindowSec"] == 60
        assert r["Limit"] == APP_RATE_DEFAULTS[key]["perMin"] + APP_RATE_DEFAULTS[key]["burst"] == lim[key]
    body = rules["BodyOver64KB"]["Statement"]["AndStatement"]["Statements"][0]["SizeConstraintStatement"]
    assert body["Size"] == JSON_MAX and body["FieldToMatch"]["Body"]["OversizeHandling"] == "MATCH"
    assert props["AssociationConfig"]["RequestBody"]["CLOUDFRONT"]["DefaultSizeInspectionLimit"] == "KB_64"
    common = rules["AWSManagedRulesCommonRuleSet"]["Statement"]["ManagedRuleGroupStatement"]
    assert [o["Name"] for o in common["RuleActionOverrides"]] == ["SizeRestrictions_BODY"]
    assert len({r["Priority"] for r in rules.values()}) == len(rules)


def test_demo_allow_cidrs_opens_consoles_behind_ip_set():
    _, edge, main, _ = synth({"demoAllowCidrs": "203.0.113.0/24"})
    e = Template.from_stack(edge).to_json()
    _, ipset = one(e, "AWS::WAFv2::IPSet")
    assert ipset["Properties"]["Addresses"] == ["203.0.113.0/24"]
    rules, _ = _rules(e)
    assert "DemoConsolesOutsideIpSet" in rules and "DemoConsolesOff" not in rules
    web = option_settings(resources(Template.from_stack(main).to_json(), "AWS::ElasticBeanstalk::Environment")["WebEnv"])
    assert web[("aws:elasticbeanstalk:application:environment", "DEMO_CONSOLES")] == "on"
