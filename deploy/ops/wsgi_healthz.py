"""ops 의 WSGI 입구 — Django 앞에서 `/ops/healthz` 의 Host 만 'localhost' 로 바꾼다 (deploy 전용, ops/ 코드는 그대로).

까닭: 로드 밸런서(ALB·EB)의 헬스 체크는 Host 머리에 인스턴스 사설 IP 를 싣는다. Django 는 ALLOWED_HOSTS 에 없는
Host 를 400 으로 돌려보내므로(CommonMiddleware 의 get_host) 헬스 체크가 늘 실패한다. 사설 IP 는 미리 알 수 없어
ALLOWED_HOSTS 에 넣을 수 없고, '*' 로 열면 다른 경로의 Host 검사까지 꺼진다. 그래서 healthz 한 경로만 Host 를 고친다
— healthz 는 로그인·쓰기가 없고 Host 로 주소를 만들지 않으므로 바꿔도 잃는 것이 없다.
'localhost' 는 ALLOWED_HOSTS 에 있어야 한다(ops 기본값 'localhost,127.0.0.1', infra 의 값에도 있다).
"""
from config.wsgi import application as django_application

HEALTHZ = "/ops/healthz"


def application(environ, start_response):
    if environ.get("PATH_INFO") in (HEALTHZ, HEALTHZ + "/"):
        environ["HTTP_HOST"] = "localhost"
        environ.pop("HTTP_X_FORWARDED_HOST", None)
    return django_application(environ, start_response)
