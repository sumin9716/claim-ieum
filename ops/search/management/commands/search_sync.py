"""앱 DB → 색인 맞추기.
  search_sync                     바뀐 것만(내용 지문으로) 넣고, DB 에 없는 문서는 지운다
  search_sync --full              모두 다시 넣는다
  search_sync --user u_kim        그 사람의 건·청구서·서류만
  search_sync --loop --interval 5 5초마다 되풀이 (멈추려면 Ctrl+C / SIGTERM)
"""
import json
import signal
import time

from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections

from search import es, indexer


class Command(BaseCommand):
    help = "앱 DB 의 값으로 검색 색인을 맞춘다"

    def add_arguments(self, parser):
        parser.add_argument("--full", action="store_true")
        parser.add_argument("--user")
        parser.add_argument("--loop", action="store_true")
        parser.add_argument("--interval", type=float, default=5.0)

    def handle(self, *args, **opts):
        stop = {"now": False}

        def on_term(*_):
            stop["now"] = True

        if opts["loop"]:
            signal.signal(signal.SIGTERM, on_term)
            signal.signal(signal.SIGINT, on_term)
        first = True
        while True:
            try:
                out = indexer.sync(opts["user"], full=opts["full"] and first, trigger="loop" if opts["loop"] else "command")
                if not opts["loop"] or out["indexed"] or out["deleted"] or first:
                    self.stdout.write(json.dumps({"ok": True, **out}, ensure_ascii=False))
            except es.SearchUnavailable as e:
                if not opts["loop"]:
                    raise CommandError(e.reason) from e
                self.stderr.write(json.dumps({"ok": False, "code": e.code, "reason": e.reason}, ensure_ascii=False))
            first = False
            if not opts["loop"] or stop["now"]:
                return
            close_old_connections()
            t = time.monotonic()
            while time.monotonic() - t < opts["interval"] and not stop["now"]:
                time.sleep(0.2)
            if stop["now"]:
                return
