# 청구이음 검색용 Elasticsearch — 공식 이미지 + 한국어 형태소 분석 플러그인(analysis-nori).
# 이 파일 하나만으로 빌드된다(맥락 폴더의 다른 파일을 쓰지 않는다) — 운영(EC2)에서는 infra 의 user data 가 S3 에서
# 이 파일만 받아 `docker build -t claim-ieum-es -f /opt/es/Dockerfile /opt/es` 로 빌드하고, 실행 옵션(단일 노드·힙·데이터 볼륨)도 그쪽이 준다.
#
# 빌드 인자 (모두 선택):
#   ES_IMAGE      기반 이미지. 기본 docker.elastic.co/elasticsearch/elasticsearch:8.17.0
#                 (Docker Hub 공식 이미지도 같다: elasticsearch:8.17.0, 미러 mirror.gcr.io/library/elasticsearch:8.17.0)
#   INSTALL_NORI  1(기본) 이면 analysis-nori 를 깐다 — 플러그인은 artifacts.elastic.co 에서 받는다.
#                 0 이면 깔지 않는다: ops 는 색인을 만들 때 _cat/plugins 로 nori 가 없음을 보고 대체 분석기(standard + 2~3-gram)를 쓴다.
#                 nori 를 나중에 켜면 ops 에서 `search_setup --recreate` → `search_sync --full`.
# 플러그인 판은 Elasticsearch 판과 같아야 한다 — elasticsearch-plugin 이 기반 이미지의 판에 맞는 것을 고른다.

ARG ES_IMAGE=docker.elastic.co/elasticsearch/elasticsearch:8.17.0
FROM ${ES_IMAGE}
ARG INSTALL_NORI=1
RUN if [ "$INSTALL_NORI" = "1" ]; then bin/elasticsearch-plugin install --batch analysis-nori; else echo "analysis-nori 를 깔지 않음 (INSTALL_NORI=$INSTALL_NORI)"; fi
