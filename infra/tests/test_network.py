"""보안 그룹: 들어오는 길은 정해진 출처만."""
from conftest import resources


def _sg_ids(tpl, prefix):
    return [k for k in resources(tpl, "AWS::EC2::SecurityGroup") if k.startswith(prefix)]


def _ingress_for(tpl, sg_logical):
    out = []
    for r in resources(tpl, "AWS::EC2::SecurityGroupIngress").values():
        gid = r["Properties"]["GroupId"]
        if isinstance(gid, dict) and gid.get("Fn::GetAtt", [None])[0] == sg_logical:
            out.append(r["Properties"])
    sg = tpl["Resources"][sg_logical]["Properties"]
    out += sg.get("SecurityGroupIngress", [])
    return out


def _src(rule):
    return rule.get("SourceSecurityGroupId", {}).get("Fn::GetAtt", [None])[0]


def test_elasticsearch_9200_only_from_web_and_ops_instances(main_json):
    (es,) = _sg_ids(main_json, "EsSg")
    rules = _ingress_for(main_json, es)
    assert rules, "ES 에 들어오는 규칙이 없다"
    assert all(r["FromPort"] == 9200 and r["ToPort"] == 9200 and r["IpProtocol"] == "tcp" for r in rules)
    assert all("CidrIp" not in r and "CidrIpv6" not in r and "SourcePrefixListId" not in r for r in rules)
    srcs = sorted(_src(r) for r in rules)
    assert len(srcs) == 2 and srcs[0].startswith("OpsInstanceSg") and srcs[1].startswith("WebInstanceSg")


def test_db_5432_only_from_web_and_ops_instances(main_json):
    (db,) = _sg_ids(main_json, "DbSg")
    rules = _ingress_for(main_json, db)
    assert {r["FromPort"] for r in rules} == {5432}
    assert sorted(_src(r)[:6] for r in rules) == ["OpsIns", "WebIns"]


def test_web_alb_only_from_cloudfront_prefix_list(main_json):
    (lb,) = _sg_ids(main_json, "WebLbSg")
    rules = _ingress_for(main_json, lb)
    assert len(rules) == 1
    assert rules[0]["FromPort"] == 80 and "SourcePrefixListId" in rules[0]
    # 접두사 목록 id 는 배포 때 조회 (Custom::AWS — describeManagedPrefixLists)
    assert "CloudFrontPrefixList" in str(rules[0]["SourcePrefixListId"])
    (cr_,) = [v for v in resources(main_json, "Custom::AWS").values()]
    assert "com.amazonaws.global.cloudfront.origin-facing" in str(cr_["Properties"]["Create"])


def test_ops_alb_only_from_web_instances(main_json):
    (lb,) = _sg_ids(main_json, "OpsLbSg")
    rules = _ingress_for(main_json, lb)
    assert len(rules) == 1 and _src(rules[0]).startswith("WebInstanceSg")


def test_nothing_open_to_the_world(main_json):
    for k, sg in resources(main_json, "AWS::EC2::SecurityGroup").items():
        for r in sg["Properties"].get("SecurityGroupIngress", []):
            assert r.get("CidrIp") not in ("0.0.0.0/0",) and r.get("CidrIpv6") != "::/0", k
    for r in resources(main_json, "AWS::EC2::SecurityGroupIngress").values():
        assert r["Properties"].get("CidrIp") != "0.0.0.0/0"


def test_es_instance_imdsv2_encrypted_volumes(main_json):
    (inst,) = resources(main_json, "AWS::EC2::Instance").values()
    for bd in inst["Properties"]["BlockDeviceMappings"]:
        assert bd["Ebs"]["Encrypted"] is True
    (lt,) = resources(main_json, "AWS::EC2::LaunchTemplate").values()
    assert lt["Properties"]["LaunchTemplateData"]["MetadataOptions"]["HttpTokens"] == "required"
    ud = str(inst["Properties"]["UserData"])
    assert "discovery.type=single-node" in ud and "/data/es" in ud
