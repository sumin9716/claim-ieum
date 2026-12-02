# 자리 표시 번들 — 진짜 번들(PACK: deploy/eb/web, deploy/eb/ops)이 아직 없을 때 cdk synth 가 되게만 한다.
# 이대로 배포되면 이미지 빌드가 일부러 실패해 EB 환경이 'Degraded' 로 남는다(가짜로 건강해 보이지 않게).
FROM public.ecr.aws/docker/library/busybox:1.36
RUN echo "claim-ieum: EB source bundle missing - build deploy/eb/<web|ops> (PACK) and re-run cdk synth/deploy" && exit 1
