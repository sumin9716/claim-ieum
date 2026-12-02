import json
from pathlib import Path

"""합성 자체: 자격 증명 없이, 조회 없이, 두 스택·리전, 네트워크 모양."""
from aws_cdk.assertions import Template
from conftest import one, resources, synth


def test_synth_without_credentials_needs_no_lookups(default_synth):
    _, edge, main, assembly = default_synth
    # 컨텍스트 조회(계정·AZ·AMI)가 하나라도 있으면 manifest 에 missing 이 생긴다
    manifest = json.loads((Path(assembly.directory) / "manifest.json").read_text())
    assert not manifest.get("missing")
    assert edge.region == "us-east-1"
    assert main.region == "ap-northeast-2"


def test_vpc_two_az_public_and_isolated_no_nat(main_json):
    assert not resources(main_json, "AWS::EC2::NatGateway")
    subnets = resources(main_json, "AWS::EC2::Subnet")
    assert len(subnets) == 4
    public = [v for v in subnets.values() if v["Properties"].get("MapPublicIpOnLaunch")]
    assert len(public) == 2
    # AZ 는 Fn::GetAZs 로 (계정 조회 없음)
    for s in subnets.values():
        assert "Fn::GetAZs" in str(s["Properties"]["AvailabilityZone"])


def test_isolated_subnets_have_no_internet_route(main_json):
    routes = resources(main_json, "AWS::EC2::Route")
    igw_tables = {str(r["Properties"]["RouteTableId"]) for r in routes.values() if "GatewayId" in r["Properties"]}
    assocs = resources(main_json, "AWS::EC2::SubnetRouteTableAssociation")
    isolated = [k for k in resources(main_json, "AWS::EC2::Subnet") if "isolated" in k]
    assert len(isolated) == 2
    for a in assocs.values():
        sid = a["Properties"]["SubnetId"]["Ref"]
        if sid in isolated:
            assert str(a["Properties"]["RouteTableId"]) not in igw_tables


def test_outputs(main_json):
    outs = set(main_json["Outputs"])
    for name in ("CloudFrontUrl", "DocsBucketName", "RdsEndpoint", "ElasticsearchPrivateUrl", "OpsInternalUrl", "DbAdminSecretArn"):
        assert name in outs


def test_no_waf_option_drops_edge_stack():
    _, edge, main, _ = synth({"waf": "false"})
    assert edge is None
    _, dist = one(Template.from_stack(main).to_json(), "AWS::CloudFront::Distribution")
    assert "WebACLId" not in dist["Properties"]["DistributionConfig"]
