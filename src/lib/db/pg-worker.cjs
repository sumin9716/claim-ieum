/**
 * PostgreSQL 작업 스레드 (STACK-SPEC §4). 주 스레드의 동기 API(all/get/run/tx)를 지키려고, 연결은 이 스레드가 갖고
 * 주 스레드는 Atomics.wait 로 답을 기다린다(src/lib/db/pg.ts). 번들에 넣지 않고 실행 때 경로로 연다 — 그래서 TypeScript 가 아닌 .cjs 다.
 *
 * 받는 것: { op: "query", text, values, strip, sp } · { op: "exec", text } · { op: "close" }
 * 보내는 것: { rows, rowCount, command } 또는 { error: { message, code, detail } }. 보낸 뒤 공유 깃발을 1 로 바꾸고 깨운다.
 *
 * 값의 모양은 node:sqlite 와 같게 맞춘다:
 *   bigint(int8)·numeric → number (COUNT·SUM 이 문자열로 오지 않게) · boolean → 1/0 · bytea → Buffer(주 스레드에서는 Uint8Array)
 *   숨은 순번 열 rowid 는 strip 이면 결과에서 뺀다(SELECT * 의 모양이 SQLite 와 같게)
 */
"use strict";
const { workerData } = require("node:worker_threads");
const { Client, types } = require("pg");

types.setTypeParser(20, (v) => Number(v)); // int8
types.setTypeParser(1700, (v) => Number(v)); // numeric
types.setTypeParser(16, (v) => (v === "t" ? 1 : 0)); // bool

const { url, schema, port, signal, appName } = workerData;
const flag = new Int32Array(signal);

const client = new Client({ connectionString: url, application_name: appName || "claim-ieum" });
let broken = null;
client.on("error", (e) => { broken = e; });
const ready = (async () => {
  await client.connect();
  // 문자열 대조는 표 정의의 COLLATE "C" 가 맡는다. 검색 경로는 이 연결의 스키마 하나
  await client.query(`SET search_path TO "${String(schema).replaceAll('"', '""')}"`);
  await client.query("SET TIME ZONE 'UTC'");
})();

const asParam = (v) => (v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v);

function reply(msg) {
  port.postMessage({ ...msg, id: current });
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
}

// 예상하지 못한 오류로 스레드가 죽으면 주 스레드는 답을 기다리다 시간 제한(120초)에 걸린다 — 지금 문장에 오류로 답하고 연결을 깨진 것으로 둔다
const fail = (e) => {
  broken = e instanceof Error ? e : new Error(String(e));
  reply({ error: { message: `PostgreSQL 작업 스레드 오류: ${broken.message}`, code: "WORKER" } });
};
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);

let chain = Promise.resolve();
port.on("message", (m) => {
  chain = chain.then(() => handle(m));
});
let current = 0;

// 같은 글의 문장은 이름을 붙여 한 번만 준비(parse·plan)하게 한다 — 질의마다 수십 µs 를 아낀다. 글이 너무 많아지면(동적 IN 목록 등) 이름 없이 보낸다
const names = new Map();
const MAX_NAMED = 3000;
function nameOf(text) {
  let n = names.get(text);
  if (n === undefined && names.size < MAX_NAMED) names.set(text, (n = `ci${names.size}`));
  return n;
}

async function handle(m) {
  current = m.id;
  try {
    await ready;
    if (broken) throw broken;
    if (m.op === "close") {
      await client.end();
      reply({ rows: [], rowCount: 0, command: "CLOSE" });
      port.close();
      return;
    }
    if (m.op === "exec") {
      const r = await client.query(m.text);
      const last = Array.isArray(r) ? r[r.length - 1] : r;
      reply({ rows: last?.rows ?? [], rowCount: last?.rowCount ?? 0, command: last?.command ?? "" });
      return;
    }
    // sp: 묶음 안의 문장 — 실패하면 이 문장만 무르고 묶음은 이어지게(SQLite 와 같게) SAVEPOINT 로 감싼다
    if (m.sp) await client.query("SAVEPOINT ci_stmt");
    let r;
    try {
      try {
        r = await client.query({ name: nameOf(m.text), text: m.text, values: (m.values || []).map(asParam) });
      } catch (e) {
        // 표를 다시 만든 뒤(db:reset) 결과 모양이 바뀐 준비 문장: 이름 없이 한 번 더 (같은 연결의 이름들은 버린다)
        if (!(e && e.code === "0A000" && /cached plan/.test(e.message))) throw e;
        names.clear();
        if (m.sp) await client.query("ROLLBACK TO SAVEPOINT ci_stmt");
        r = await client.query({ text: m.text, values: (m.values || []).map(asParam) });
      }
    } catch (e) {
      if (m.sp) await client.query("ROLLBACK TO SAVEPOINT ci_stmt");
      throw e;
    }
    if (m.sp) await client.query("RELEASE SAVEPOINT ci_stmt");
    let rows = r.rows || [];
    if (m.strip && rows.length && Object.prototype.hasOwnProperty.call(rows[0], "rowid")) {
      for (const row of rows) delete row.rowid;
    }
    reply({ rows, rowCount: r.rowCount ?? 0, command: r.command });
  } catch (e) {
    reply({ error: { message: e && e.message ? e.message : String(e), code: e && e.code, detail: e && e.detail } });
  }
}
