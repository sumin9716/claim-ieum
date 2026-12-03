// docs/STACK.md 'B. 직접 실행' 을 위에서부터 그대로 따라 했을 때 막히는 곳이 없는지 — 문서의 명령 순서를 읽어 확인한다.
// (검증 VA-02·VA-03·VA-05: 문서대로 했더니 운영 콘솔 로그인 500, 시드 기준일이 실제 오늘, ops 시험에 pytest 없음)
// 실제로 돌려 본 기록은 docs/STACK.md '검증' 표에 있다. 이 시험은 문서가 다시 그 순서를 잃지 않게 지킨다.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const doc = fs.readFileSync(path.resolve(import.meta.dirname, "../docs/STACK.md"), "utf8");

/** '### B. 직접 실행' 절의 첫 ```bash 묶음을 줄 배열로 */
function directRunLines(): string[] {
  const at = doc.indexOf("### B. 직접 실행");
  expect(at, "STACK.md 에 'B. 직접 실행' 절이 있어야 한다").toBeGreaterThan(-1);
  const rest = doc.slice(at);
  const m = rest.match(/```bash\n([\s\S]*?)```/);
  expect(m, "'B. 직접 실행' 절에 bash 묶음이 있어야 한다").not.toBeNull();
  return m![1].split("\n");
}

/** 줄에서 주석을 뗀 명령 부분 */
const cmd = (line: string) => line.replace(/\s+#.*$/, "").replace(/^\s*#.*$/, "").trim();

/** i 번째 줄까지(그 줄 포함) 변수 name 이 export 되었거나 그 줄 앞에 NAME=값 으로 붙었는지 */
function varSetBy(lines: string[], i: number, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}=(\\S+)`);
  const here = cmd(lines[i]).match(re);
  if (here) return here[1];
  let value: string | null = null;
  for (let k = 0; k < i; k++) {
    const c = cmd(lines[k]);
    if (!c.startsWith("export ")) continue;
    const mm = c.match(re);
    if (mm) value = mm[1];
  }
  return value;
}

const findLine = (lines: string[], re: RegExp) => lines.findIndex((l) => re.test(cmd(l)));

describe("docs/STACK.md B. 직접 실행 — 위에서부터 그대로 따라 하면 되는가", () => {
  const lines = directRunLines();

  it("VA-03: 시드(db:init)를 web·ops 와 같은 기준일(DEMO_TODAY=2026-11-27)로 만든다", () => {
    const i = findLine(lines, /npm run db:init/);
    expect(i, "db:init 줄").toBeGreaterThan(-1);
    expect(varSetBy(lines, i, "DEMO_TODAY"), "db:init 때 DEMO_TODAY 가 없으면 시드가 실제 오늘을 기준일로 잡는다").toBe("2026-11-27");
    // web 서버도 같은 값
    const s = findLine(lines, /npm (run )?start\b/);
    expect(s).toBeGreaterThan(-1);
    expect(varSetBy(lines, s, "DEMO_TODAY")).toBe("2026-11-27");
  });

  it("VA-02: DJANGO_DEBUG=1 이 아니면 gunicorn 전에 collectstatic 을 한다(없으면 Manifest 저장소가 콘솔 로그인을 500 으로)", () => {
    const g = findLine(lines, /gunicorn\s/);
    expect(g, "gunicorn 줄").toBeGreaterThan(-1);
    if (varSetBy(lines, g, "DJANGO_DEBUG") === "1") return;
    const c = findLine(lines, /manage\.py collectstatic\b/);
    expect(c, "manage.py collectstatic 줄이 있어야 한다").toBeGreaterThan(-1);
    expect(c, "collectstatic 은 gunicorn 보다 앞").toBeLessThan(g);
  });

  it("VA-05: 시험 표의 ops pytest 를 돌릴 가상환경에 pytest(requirements-dev.txt)가 깔린다", () => {
    const row = doc.split("\n").find((l) => /^\|\s*`cd ops && [^`]*-m pytest/.test(l));
    expect(row, "시험 명령 표에 ops pytest 줄").toBeDefined();
    const venv = row!.match(/`cd ops && (\S+)\/bin\/python -m pytest/)![1];
    const installsDev = (s: string) => new RegExp(`${venv.replace(/\./g, "\\.")}/bin/pip install[^\\n|]*-r requirements-dev\\.txt`).test(s);
    const inBlock = lines.some((l) => installsDev(cmd(l)));
    expect(inBlock || installsDev(row!), `${venv} 에 requirements-dev.txt 를 까는 단계가 B 나 그 줄에 있어야 한다`).toBe(true);
  });

  it("앞 절 순서: 운영 콘솔에 로그인할 계정과 Django 비밀값을 migrate 전에 준다", () => {
    const m = findLine(lines, /manage\.py migrate\b/);
    expect(m).toBeGreaterThan(-1);
    expect(varSetBy(lines, m, "DJANGO_SECRET_KEY"), "DJANGO_SECRET_KEY").not.toBeNull();
    expect(varSetBy(lines, m, "DATABASE_URL"), "DATABASE_URL").not.toBeNull();
  });
});
