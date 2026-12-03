"""색인 4개를 만든다 (있으면 그대로). --recreate 는 지우고 다시 만든다(그 뒤 search_sync --full).
nori 플러그인이 있으면 nori, 없으면 standard + 2~3-gram 으로 만든다(_cat/plugins 로 확인)."""
import json

from django.core.management.base import BaseCommand, CommandError

from search import es


class Command(BaseCommand):
    help = "Elasticsearch 색인(cases·claims·docs·hospitals)을 만든다"

    def add_arguments(self, parser):
        parser.add_argument("--recreate", action="store_true", help="있는 색인을 지우고 다시 만든다")

    def handle(self, *args, **opts):
        try:
            out = es.setup(recreate=opts["recreate"])
        except es.SearchUnavailable as e:
            raise CommandError(e.reason) from e
        self.stdout.write(json.dumps({"ok": True, **out}, ensure_ascii=False))
