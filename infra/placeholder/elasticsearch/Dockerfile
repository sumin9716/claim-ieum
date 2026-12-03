# 대신 쓰는 Elasticsearch 이미지 — deploy/elasticsearch.Dockerfile(PACK)이 생기면 그것을 쓴다(cdk.json esDockerfile).
ARG ES_IMAGE=docker.elastic.co/elasticsearch/elasticsearch:8.17.0
FROM ${ES_IMAGE}
RUN bin/elasticsearch-plugin install --batch analysis-nori
