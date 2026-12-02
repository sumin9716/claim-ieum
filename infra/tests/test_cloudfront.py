"""CloudFront: 기본 동작은 web(캐시 없음), /_next/static/* 는 길게, /ops/* 없음, HSTS 만 덧붙임(CSP 는 앱이 정본)."""
from conftest import one, option_settings, resources

CACHING_DISABLED = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
CACHING_OPTIMIZED = "658327ea-f89d-4fab-a63d-7e88639e58f6"
ALL_VIEWER_AND_CF_2022 = "33f36d7e-f396-46d9-90e0-52428a34d9dc"


def _dist(main_json):
    return one(main_json, "AWS::CloudFront::Distribution")[1]["Properties"]["DistributionConfig"]


def test_default_behavior_goes_to_web_without_cache(main_json):
    d = _dist(main_json)
    b = d["DefaultCacheBehavior"]
    assert b["CachePolicyId"] == CACHING_DISABLED
    assert b["OriginRequestPolicyId"] == ALL_VIEWER_AND_CF_2022  # Host·쿠키·머리 전달
    assert b["ViewerProtocolPolicy"] == "redirect-to-https"
    assert "POST" in b["AllowedMethods"] and "DELETE" in b["AllowedMethods"]
    (origin,) = d["Origins"]
    assert "WebEnv" in str(origin["DomainName"])
    assert origin["CustomOriginConfig"]["OriginProtocolPolicy"] == "http-only"


def test_static_assets_cached_long(main_json):
    (b,) = _dist(main_json)["CacheBehaviors"]
    assert b["PathPattern"] == "/_next/static/*"
    assert b["CachePolicyId"] == CACHING_OPTIMIZED
    assert b["AllowedMethods"] == ["GET", "HEAD"]


def test_no_ops_paths_through_cloudfront(main_json):
    for b in _dist(main_json).get("CacheBehaviors", []):
        assert not b["PathPattern"].startswith("/ops")


def test_timeouts_b02(main_json):
    (origin,) = _dist(main_json)["Origins"]
    c = origin["CustomOriginConfig"]
    assert c["OriginReadTimeout"] == 60
    assert c["OriginKeepaliveTimeout"] == 60
    web = option_settings(resources(main_json, "AWS::ElasticBeanstalk::Environment")["WebEnv"])
    # ALB 유휴 시간은 CloudFront keep-alive 보다 길어야 한다 (끊긴 연결로 502 가 나지 않게)
    assert int(web[("aws:elbv2:loadbalancer", "IdleTimeout")]) > c["OriginKeepaliveTimeout"]


def test_response_headers_hsts_only_no_csp(main_json):
    _, pol = one(main_json, "AWS::CloudFront::ResponseHeadersPolicy")
    cfg = pol["Properties"]["ResponseHeadersPolicyConfig"]
    sec = cfg["SecurityHeadersConfig"]
    assert set(sec) == {"StrictTransportSecurity"}
    assert sec["StrictTransportSecurity"]["AccessControlMaxAgeSec"] == 15552000  # 앱 headers.ts 와 같은 값
    assert "CustomHeadersConfig" not in cfg


def test_web_acl_attached_from_us_east_1(main_json):
    d = _dist(main_json)
    assert "WebACLId" in d
    # crossRegionReferences: us-east-1 의 ARN 을 읽어 오는 사용자 지정 자원
    assert resources(main_json, "Custom::CrossRegionExportReader")
