"""Edge 스택 (us-east-1) — CloudFront 에 거는 AWS WAF (명세 B05).

CloudFront 용 WAF(scope=CLOUDFRONT)는 us-east-1 에만 만들 수 있어서 본 스택과 나눈다.
본 스택은 crossRegionReferences 로 이 웹 ACL 의 ARN 을 받는다.

규칙(위에서부터):
  1. 내부 경로 막기      /api/internal/*  — tick 은 스케줄러 → SSM → 인스턴스 안(127.0.0.1)으로만 부른다
  2. 가상 기관·시연 경로  기본은 막는다(앱도 DEMO_CONSOLES=off). demoAllowCidrs 를 주면 그 주소에서만 연다
  3. 크기                사진 경로가 아닌 곳의 본문 64KB 초과(앱 JSON_MAX), 머리 8KB 초과
  4. 요청 수(IP 마다 60초) 앱 RATE_DEFAULTS 와 같은 값 — 60초에 앱이 한 사람에게 허용하는 최대(perMin + burst)를 넘으면 막는다
  5. IP 마다 5분 전체 요청 수 (정적 파일 제외)
  6. AWS 관리형 규칙(공통·알려진 나쁜 입력·IP 평판) — 본문 크기 규칙(8KB)은 3번이 대신하므로 셈만 한다
"""
from __future__ import annotations

from aws_cdk import CfnOutput, Stack
from aws_cdk import aws_wafv2 as waf
from constructs import Construct

from .config import (
    APP_RATE_DEFAULTS,
    CONSOLE_API_PREFIXES,
    CONSOLE_PAGES,
    JSON_MAX,
    UPLOAD_PATHS,
    Config,
)

PATH_TX = [
    waf.CfnWebACL.TextTransformationProperty(priority=0, type="URL_DECODE"),
    waf.CfnWebACL.TextTransformationProperty(priority=1, type="NORMALIZE_PATH"),
]


def _vis(name: str) -> waf.CfnWebACL.VisibilityConfigProperty:
    return waf.CfnWebACL.VisibilityConfigProperty(
        cloud_watch_metrics_enabled=True, metric_name=name, sampled_requests_enabled=True
    )


def _uri(constraint: str, value: str) -> waf.CfnWebACL.StatementProperty:
    return waf.CfnWebACL.StatementProperty(
        byte_match_statement=waf.CfnWebACL.ByteMatchStatementProperty(
            field_to_match=waf.CfnWebACL.FieldToMatchProperty(uri_path={}),
            positional_constraint=constraint,
            search_string=value,
            text_transformations=PATH_TX,
        )
    )


def _method(m: str) -> waf.CfnWebACL.StatementProperty:
    return waf.CfnWebACL.StatementProperty(
        byte_match_statement=waf.CfnWebACL.ByteMatchStatementProperty(
            field_to_match=waf.CfnWebACL.FieldToMatchProperty(method={}),
            positional_constraint="EXACTLY",
            search_string=m,
            text_transformations=[waf.CfnWebACL.TextTransformationProperty(priority=0, type="NONE")],
        )
    )


def _or(stmts: list[waf.CfnWebACL.StatementProperty]) -> waf.CfnWebACL.StatementProperty:
    if len(stmts) == 1:
        return stmts[0]
    return waf.CfnWebACL.StatementProperty(or_statement=waf.CfnWebACL.OrStatementProperty(statements=stmts))


def _and(stmts: list[waf.CfnWebACL.StatementProperty]) -> waf.CfnWebACL.StatementProperty:
    return waf.CfnWebACL.StatementProperty(and_statement=waf.CfnWebACL.AndStatementProperty(statements=stmts))


def _not(stmt: waf.CfnWebACL.StatementProperty) -> waf.CfnWebACL.StatementProperty:
    return waf.CfnWebACL.StatementProperty(not_statement=waf.CfnWebACL.NotStatementProperty(statement=stmt))


def _block_rule(name: str, priority: int, stmt: waf.CfnWebACL.StatementProperty) -> waf.CfnWebACL.RuleProperty:
    return waf.CfnWebACL.RuleProperty(
        name=name, priority=priority, action=waf.CfnWebACL.RuleActionProperty(block={}), statement=stmt, visibility_config=_vis(name)
    )


def rate_limits() -> dict[str, int]:
    """앱 기본값 → 60초 창의 IP 당 한도: 60초에 앱이 한 사람에게 허용하는 최대 = perMin + burst."""
    return {k: v["perMin"] + v["burst"] for k, v in APP_RATE_DEFAULTS.items()}


def console_regexes() -> list[str]:
    pages = "|".join(p.lstrip("/") for p in CONSOLE_PAGES)
    apis = "|".join(p.removeprefix("/api/") for p in CONSOLE_API_PREFIXES)
    return [f"^/({pages})(/.*)?$", f"^/api/({apis})(/.*)?$"]


class EdgeStack(Stack):
    def __init__(self, scope: Construct, cid: str, *, cfg: Config, **kw) -> None:
        super().__init__(scope, cid, **kw)
        p = cfg.prefix
        rules: list[waf.CfnWebACL.RuleProperty] = []
        prio = 0

        # 1. 내부 경로
        rules.append(_block_rule("BlockInternalApi", prio, _uri("STARTS_WITH", "/api/internal")))
        prio += 1

        # 2. 가상 기관·실험실·시연 경로
        console_set = waf.CfnRegexPatternSet(
            self,
            "ConsolePaths",
            scope="CLOUDFRONT",
            name=f"{p}-console-paths",
            description="Demo console paths same list as the app console switch",
            regular_expression_list=console_regexes(),
        )
        console_match = waf.CfnWebACL.StatementProperty(
            regex_pattern_set_reference_statement=waf.CfnWebACL.RegexPatternSetReferenceStatementProperty(
                arn=console_set.attr_arn,
                field_to_match=waf.CfnWebACL.FieldToMatchProperty(uri_path={}),
                text_transformations=PATH_TX,
            )
        )
        if cfg.demo_consoles_on:
            ipset = waf.CfnIPSet(
                self,
                "DemoAllowIps",
                scope="CLOUDFRONT",
                name=f"{p}-demo-allow",
                ip_address_version="IPV4",
                addresses=list(cfg.demoAllowCidrs),
            )
            in_set = waf.CfnWebACL.StatementProperty(
                ip_set_reference_statement=waf.CfnWebACL.IPSetReferenceStatementProperty(arn=ipset.attr_arn)
            )
            rules.append(_block_rule("DemoConsolesOutsideIpSet", prio, _and([console_match, _not(in_set)])))
        else:
            rules.append(_block_rule("DemoConsolesOff", prio, console_match))
        prio += 1

        # 3. 크기 — 본문(사진 경로 제외)·머리
        upload_paths = _or([_uri("EXACTLY", u) for u in UPLOAD_PATHS])
        body_too_large = waf.CfnWebACL.StatementProperty(
            size_constraint_statement=waf.CfnWebACL.SizeConstraintStatementProperty(
                field_to_match=waf.CfnWebACL.FieldToMatchProperty(body=waf.CfnWebACL.BodyProperty(oversize_handling="MATCH")),
                comparison_operator="GT",
                size=JSON_MAX,
                text_transformations=[waf.CfnWebACL.TextTransformationProperty(priority=0, type="NONE")],
            )
        )
        rules.append(_block_rule("BodyOver64KB", prio, _and([body_too_large, _not(upload_paths)])))
        prio += 1
        headers_too_large = waf.CfnWebACL.StatementProperty(
            size_constraint_statement=waf.CfnWebACL.SizeConstraintStatementProperty(
                field_to_match=waf.CfnWebACL.FieldToMatchProperty(
                    headers=waf.CfnWebACL.HeadersProperty(
                        match_pattern=waf.CfnWebACL.HeaderMatchPatternProperty(all={}),
                        match_scope="ALL",
                        oversize_handling="MATCH",
                    )
                ),
                comparison_operator="GT",
                size=8192,
                text_transformations=[waf.CfnWebACL.TextTransformationProperty(priority=0, type="NONE")],
            )
        )
        rules.append(_block_rule("HeadersOver8KB", prio, headers_too_large))
        prio += 1

        # 4. 요청 수 — 앱 RATE_DEFAULTS 와 같은 묶음
        limits = rate_limits()
        rate_scopes = {
            "upload": _and([_method("POST"), _or([_uri("EXACTLY", "/api/docs")] + [_uri("EXACTLY", u) for u in UPLOAD_PATHS if u.startswith("/api/demo/")])]),
            "assistant": _and([_method("POST"), _uri("EXACTLY", "/api/assistant")]),
            "find": _and([_method("POST"), _uri("EXACTLY", "/api/gaps")]),
        }
        for key, scope_down in rate_scopes.items():
            name = f"Rate{key.capitalize()}PerIp"
            rules.append(
                waf.CfnWebACL.RuleProperty(
                    name=name,
                    priority=prio,
                    action=waf.CfnWebACL.RuleActionProperty(block={}),
                    statement=waf.CfnWebACL.StatementProperty(
                        rate_based_statement=waf.CfnWebACL.RateBasedStatementProperty(
                            aggregate_key_type="IP",
                            evaluation_window_sec=60,
                            limit=limits[key],
                            scope_down_statement=scope_down,
                        )
                    ),
                    visibility_config=_vis(name),
                )
            )
            prio += 1

        # 5. IP 마다 5분 전체 (정적 파일 제외)
        rules.append(
            waf.CfnWebACL.RuleProperty(
                name="RateAllPerIp",
                priority=prio,
                action=waf.CfnWebACL.RuleActionProperty(block={}),
                statement=waf.CfnWebACL.StatementProperty(
                    rate_based_statement=waf.CfnWebACL.RateBasedStatementProperty(
                        aggregate_key_type="IP",
                        evaluation_window_sec=300,
                        limit=cfg.wafIpRatePer5Min,
                        scope_down_statement=_not(_uri("STARTS_WITH", "/_next/static/")),
                    )
                ),
                visibility_config=_vis("RateAllPerIp"),
            )
        )
        prio += 1

        # 6. 관리형 규칙
        def managed(name: str, count_rules: list[str], scope_down=None) -> waf.CfnWebACL.RuleProperty:
            nonlocal prio
            r = waf.CfnWebACL.RuleProperty(
                name=name,
                priority=prio,
                override_action=waf.CfnWebACL.OverrideActionProperty(none={}),
                statement=waf.CfnWebACL.StatementProperty(
                    managed_rule_group_statement=waf.CfnWebACL.ManagedRuleGroupStatementProperty(
                        vendor_name="AWS",
                        name=name,
                        rule_action_overrides=[
                            waf.CfnWebACL.RuleActionOverrideProperty(name=n, action_to_use=waf.CfnWebACL.RuleActionProperty(count={}))
                            for n in count_rules
                        ]
                        or None,
                        scope_down_statement=scope_down,
                    )
                ),
                visibility_config=_vis(name),
            )
            prio += 1
            return r

        # 사진 경로는 본문이 이미지 바이트라 본문 검사 규칙이 헛걸린다 — 공통 규칙에서 뺀다(앱이 형식·크기를 검사)
        rules.append(managed("AWSManagedRulesCommonRuleSet", ["SizeRestrictions_BODY"], scope_down=_not(upload_paths)))
        rules.append(managed("AWSManagedRulesKnownBadInputsRuleSet", []))
        rules.append(managed("AWSManagedRulesAmazonIpReputationList", []))

        self.web_acl = waf.CfnWebACL(
            self,
            "WebAcl",
            name=f"{p}-web",
            scope="CLOUDFRONT",
            default_action=waf.CfnWebACL.DefaultActionProperty(allow={}),
            visibility_config=_vis(f"{p}-web"),
            rules=rules,
            # 본문 검사 한도 64KB — 앱 JSON 한도와 같게(기본 16KB 를 넘는 몫은 요청당 추가 요금)
            association_config=waf.CfnWebACL.AssociationConfigProperty(
                request_body={"CLOUDFRONT": waf.CfnWebACL.RequestBodyAssociatedResourceTypeConfigProperty(default_size_inspection_limit="KB_64")}
            ),
        )
        CfnOutput(self, "WebAclArn", value=self.web_acl.attr_arn)
