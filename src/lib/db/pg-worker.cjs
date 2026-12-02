/**
 * PostgreSQL 작업 스레드 (STACK-SPEC §4). 주 스레드의 동기 API(all/get/run/tx)를 지키려고, 연결은 이 스레드가 갖고
 * 주 스레드는 Atomics.wait 로 답을 기다린다(src/lib/db/pg.ts). 번들에 넣지 않고 실행 때 경로로 연다 — 그래서 TypeScript 가 아닌 .cjs 다.
 *
 * 받는 것: { op: "query", text, values, strip, sp, retry } · { op: "exec", text, retry } · { op: "close" }
 * 보내는 것: { rows, rowCount, command } 또는 { error: { message, code, detail, connection } }. 보낸 뒤 공유 깃발을 1 로 바꾸고 깨운다.
 *
 * 연결이 끊기면(검증 VDB-1 — RDS 재부팅·장애 조치·네트워크 순단·pg_terminate_backend) 다음 요청 때 새 Client 로 다시 붙는다.
 *   묶음(트랜잭션) 밖의 문장(retry)은 끊긴 것을 아직 몰랐던 때 새 연결에서 한 번 더 한다. 묶음 안이면 다시 하지 않고 오류(connection: true)를
 *   돌려준다 — 주 스레드(pg.ts)가 그 묶음의 나머지를 새 연결에서 몰래 돌리지 않게 막는다. 다시 붙지 못하면(DB 가 내려감) 곧바로 오류로 답하고
 *   다음 요청 때 또 해 본다(연결 시간 제한 CONNECT_MS).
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

/** 새 연결을 맺는 최대 시간 — DB 가 내려가 있거나 주소가 바뀌는 중(장애 조치)이면 이만큼만 기다리고 실패한다(주 스레드의 WAIT_MS 120초 안) */
const CONNECT_MS = 10_000;

/** 연결이 죽었다는 오류인가 (이 연결로는 더 할 수 없다 — 새로 붙어야 한다) */
const CONN_CODES = new Set(["57P01", "57P02", "57P03", "ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ECONNABORTED"]);
function isConnError(e) {
  if (!e) return false;
  const code = typeof e.code === "string" ? e.code : "";
  return CONN_CODES.has(code) || code.startsWith("08")
    || /Connection terminated|connection error|not queryable|Client was closed|Connection ended|timeout expired/i.test(String(e.message || ""));
}

let client = null;
let ready = null;
/** 지금 연결이 죽었으면 그 까닭 — 다음 요청 때 새로 붙는다 */
let broken = null;
function connect() {
  const c = new Client({ connectionString: url, application_name: appName || "claim-ieum", connectionTimeoutMillis: CONNECT_MS, keepAlive: true });
  // 쉬는 동안 서버가 연결을 닫아도(유휴 중 끊김) 여기로 온다 — 그 연결이 지금 것일 때만 깨진 것으로 둔다
  c.on("error", (e) => { if (client === c) broken = e; });
  client = c;
  broken = null;
  ready = (async () => {
    await c.connect();
    // 문자열 대조는 표 정의의 COLLATE "C" 가 맡는다. 검색 경로는 이 연결의 스키마 하나
    await c.query(`SET search_path TO "${String(schema).replaceAll('"', '""')}"`);
    await c.query("SET TIME ZONE 'UTC'");
  })();
  ready.catch(() => { /* ensure() 가 받는다 — 처리하지 않은 거부로 스레드 오류(fail)가 되지 않게 */ });
}
/** 쓸 수 있는 연결을 마련한다 — 없거나 죽었으면 옛 것을 버리고 새로 붙는다 */
async function ensure() {
  if (!client || broken) {
    const old = client;
    client = null;
    if (old) old.end().catch(() => { /* 이미 죽은 연결 */ });
    connect();
  }
  try {
    await ready;
  } catch (e) {
    broken = e; // 다음 요청 때 또 해 본다
    throw e;
  }
}
connect();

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
    if (m.op === "close") {
      const c = client;
      client = null;
      if (c) await c.end().catch(() => { /* 이미 끊긴 연결 */ });
      reply({ rows: [], rowCount: 0, command: "CLOSE" });
      port.close();
      return;
    }
    // 묶음 안인데 연결이 이미 죽었다: 새 연결에서 이어 하면 묶음 밖(자동 커밋)으로 돌고, COMMIT 은 '묶음 없음' 경고로 성공한 듯 보인다 — 하지 않는다
    if (!m.retry && client && broken) {
      const e = new Error(`Connection terminated: ${broken.message || broken}`);
      e.code = "08006";
      throw e;
    }
    await ensure();
    let out;
    try {
      out = await run(m);
    } catch (e) {
      if (!isConnError(e)) throw e;
      broken = broken || e;
      // 묶음 밖이면 새 연결에서 한 번 더 (끊긴 것을 아직 몰랐던 때). 묶음 안이면 그 묶음은 이미 서버에서 물러졌다 — 다시 하지 않는다
      if (!m.retry) throw e;
      await ensure();
      out = await run(m);
    }
    reply(out);
  } catch (e) {
    reply({ error: { message: e && e.message ? e.message : String(e), code: e && e.code, detail: e && e.detail, connection: isConnError(e) } });
  }
}

/** 문장 하나를 지금 연결로 */
async function run(m) {
  if (m.op === "exec") {
    const r = await client.query(m.text);
    const last = Array.isArray(r) ? r[r.length - 1] : r;
    return { rows: last?.rows ?? [], rowCount: last?.rowCount ?? 0, command: last?.command ?? "" };
  }
  {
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
    return { rows, rowCount: r.rowCount ?? 0, command: r.command };
  }
}
