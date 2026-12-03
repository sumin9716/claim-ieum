/**
 * vitest.s3.config.mts 의 준비: 시험 파일마다 S3 접두사 t/<pid>-<난수>/ 를 쓴다(파일끼리 객체가 겹치지 않게 — resetDemo 가 접두사 아래를 비운다).
 * 버킷이 없으면 만든다(에뮬레이터). 끝나면 미뤄 둔 지우기를 기다리고 접두사를 비운 뒤 작업 스레드를 닫는다.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll } from "vitest";
import { clearPrefix, closeBlob, flushBlobJobs } from "@/lib/blob";

process.env.S3_PREFIX = `t/${process.pid}-${randomBytes(4).toString("hex")}/`;

beforeAll(async () => {
  const url = `${process.env.S3_ENDPOINT!.replace(/\/$/, "")}/${process.env.S3_BUCKET}`;
  const r = await fetch(url, { method: "PUT" });
  if (!r.ok && r.status !== 409) throw new Error(`버킷을 만들지 못했어요 (${r.status})`);
});

afterAll(async () => {
  await flushBlobJobs();
  try {
    await clearPrefix();
  } finally {
    closeBlob();
  }
});
