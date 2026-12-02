#!/usr/bin/env python3
"""청구이음 운영 구성 — AWS CDK 앱 (실제 배포는 하지 않았다: infra/README.md 맨 위).

  ClaimIeumEdge  (us-east-1)      CloudFront 용 WAF 웹 ACL
  ClaimIeum      (기본 ap-northeast-2)  VPC·RDS·S3·Elasticsearch EC2·Elastic Beanstalk(web·ops)·CloudFront·Scheduler·경보

synth 는 자격 증명 없이 된다(계정 조회·AZ 조회 없음). 값은 cdk.json 의 context 나 `-c 키=값` 으로 바꾼다.
"""
import aws_cdk as cdk

from stacks.config import load_config
from stacks.edge_stack import EdgeStack
from stacks.main_stack import ClaimIeumStack


def build(app: cdk.App) -> tuple[EdgeStack | None, ClaimIeumStack]:
    cfg = load_config(app.node)
    edge = None
    if cfg.waf:
        edge = EdgeStack(
            app,
            "ClaimIeumEdge",
            cfg=cfg,
            env=cdk.Environment(account=cfg.account, region="us-east-1"),
            cross_region_references=True,
            description="claim-ieum edge: WAF web ACL for CloudFront (us-east-1)",
        )
    main = ClaimIeumStack(
        app,
        "ClaimIeum",
        cfg=cfg,
        web_acl_arn=edge.web_acl.attr_arn if edge else None,
        env=cdk.Environment(account=cfg.account, region=cfg.region),
        cross_region_references=edge is not None,
        description="claim-ieum: VPC, RDS PostgreSQL, S3, Elasticsearch EC2, Elastic Beanstalk web/ops, CloudFront",
    )
    if edge:
        main.add_stack_dependency(edge)
    for st in (edge, main):
        if st:
            cdk.Tags.of(st).add("app", cfg.prefix)
    return edge, main


if __name__ == "__main__":
    app = cdk.App()
    build(app)
    app.synth()
