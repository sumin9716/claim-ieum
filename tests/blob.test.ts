/**
 * 서류 이미지 보관 계층의 순수 규칙 (STACK-SPEC §6) — 에뮬레이터 없이 늘 돈다.
 *   설정(BLOB_STORE·S3_*), 가리킴 형식(이미지 머리와 겹치지 않음), 객체 키(<prefix><userId>/<docId>), db 보관은 바이트 그대로
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BlobError, MAX_REF_BYTES, blobDriver, blobHealth, imageKey, isBlobRef, keepImage, keyOfRef, parseImageKey, readImage, readImageSync, refOf, resetBlobs, s3Config,
} from "@/lib/blob";
import { startupCheck } from "@/lib/obs";

afterEach(() => vi.unstubAllEnvs());

describe("설정", () => {
  it("BLOB_STORE 가 없거나 db 면 db, s3 면 s3, 다른 값은 설정 오류", () => {
    vi.stubEnv("BLOB_STORE", "");
    expect(blobDriver()).toBe("db");
    vi.stubEnv("BLOB_STORE", "DB");
    expect(blobDriver()).toBe("db");
    vi.stubEnv("BLOB_STORE", "s3");
    expect(blobDriver()).toBe("s3");
    vi.stubEnv("BLOB_STORE", "gcs");
    expect(() => blobDriver()).toThrow(BlobError);
  });

  it("S3_BUCKET 은 꼭, S3_PREFIX 기본 docs/ (끝에 / 를 붙이고 앞의 / 는 뗌), 빈 접두사는 받지 않음, S3_ENDPOINT 는 있을 때만", () => {
    vi.stubEnv("S3_BUCKET", "");
    expect(() => s3Config()).toThrow("S3_BUCKET");
    vi.stubEnv("S3_BUCKET", "b");
    vi.stubEnv("S3_PREFIX", undefined as unknown as string);
    vi.stubEnv("S3_ENDPOINT", "");
    vi.stubEnv("AWS_REGION", "");
    vi.stubEnv("AWS_DEFAULT_REGION", "");
    expect(s3Config()).toEqual({ bucket: "b", prefix: "docs/", region: "ap-northeast-2", endpoint: null });
    vi.stubEnv("S3_PREFIX", "/app/docs");
    vi.stubEnv("S3_ENDPOINT", "http://127.0.0.1:55000");
    vi.stubEnv("AWS_REGION", "us-east-1");
    expect(s3Config()).toEqual({ bucket: "b", prefix: "app/docs/", region: "us-east-1", endpoint: "http://127.0.0.1:55000" });
    vi.stubEnv("S3_PREFIX", "/");
    expect(() => s3Config()).toThrow("S3_PREFIX");
  });
});

describe("가리킴과 객체 키", () => {
  it("가리킴은 'ci-blob:s3:<키>' — 이미지 머리(PNG·JPEG·WebP·GIF)·빈 값·긴 값은 가리킴이 아니다", () => {
    const ref = refOf("docs/u_kim/doc_0123456789abcd");
    expect(Buffer.from(ref).toString()).toBe("ci-blob:s3:docs/u_kim/doc_0123456789abcd");
    expect(isBlobRef(ref)).toBe(true);
    expect(keyOfRef(ref)).toBe("docs/u_kim/doc_0123456789abcd");
    for (const head of ["89504e470d0a1a0a", "ffd8ffe0", "52494646", "47494638"]) expect(isBlobRef(Buffer.from(head + "00".repeat(40), "hex"))).toBe(false);
    expect(isBlobRef(new Uint8Array(0))).toBe(false);
    expect(isBlobRef(Buffer.from("ci-blob:s3:"))).toBe(false);
    expect(isBlobRef(Buffer.from(`ci-blob:s3:${"x".repeat(MAX_REF_BYTES)}`))).toBe(false);
    expect(keyOfRef(Buffer.from("not a ref"))).toBeNull();
  });

  it("키 = <prefix><userId>/<docId>, 이상한 글자는 받지 않고, 키에서 사람·서류를 되읽는다", () => {
    expect(imageKey("u_kim", "doc_0123456789abcd", "docs/")).toBe("docs/u_kim/doc_0123456789abcd");
    expect(() => imageKey("u_kim", "../x", "docs/")).toThrow(BlobError);
    expect(() => imageKey("u/kim", "doc_1", "docs/")).toThrow(BlobError);
    expect(() => imageKey("u_kim", "", "docs/")).toThrow(BlobError);
    expect(parseImageKey("docs/u_kim/doc_1", "docs/")).toEqual({ userId: "u_kim", docId: "doc_1" });
    expect(parseImageKey("docs/README.txt", "docs/")).toBeNull();
    expect(parseImageKey("other/u_kim/doc_1", "docs/")).toBeNull();
    expect(parseImageKey("docs/u_kim/doc_1/x", "docs/")).toBeNull();
  });
});

describe("db 보관 (기본)", () => {
  it("보관할 값 = 바이트 그대로, 읽기 = 바이트 그대로, 되돌리기는 할 일 없음, 헬스 ok", async () => {
    vi.stubEnv("BLOB_STORE", "");
    const img = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const col = await keepImage("u_kim", "doc_1", img, "image/png");
    expect(col).toBe(img);
    expect(readImageSync(col)!.equals(Buffer.from(img))).toBe(true);
    expect((await readImage(col))!.equals(Buffer.from(img))).toBe(true);
    expect(await resetBlobs()).toBe(0);
    expect(await blobHealth()).toEqual({ driver: "db", ok: true });
  });

  it("설정이 틀리면 헬스는 비밀값 없이 config 오류", async () => {
    vi.stubEnv("BLOB_STORE", "s3");
    vi.stubEnv("S3_BUCKET", "");
    expect(await blobHealth()).toEqual({ driver: "s3", ok: false, error: "config" });
    vi.stubEnv("BLOB_STORE", "ftp");
    expect(await blobHealth()).toEqual({ driver: "invalid", ok: false, error: "config" });
  });
});

describe("시작 검사 (startupCheck)", () => {
  it("BLOB_STORE 가 틀리거나 s3 인데 S3_BUCKET 이 없으면 시작하지 않는다 — 없으면(기본) 아무 말 없음", () => {
    const errs = (env: Record<string, string>) => startupCheck(env).errors.filter((e) => /BLOB_STORE|S3_BUCKET/.test(e));
    expect(errs({})).toEqual([]);
    expect(errs({ BLOB_STORE: "db" })).toEqual([]);
    expect(errs({ BLOB_STORE: "s3", S3_BUCKET: "b" })).toEqual([]);
    expect(errs({ BLOB_STORE: "s3" })).toEqual(["BLOB_STORE=s3 에는 S3_BUCKET 이 필요해요."]);
    expect(errs({ BLOB_STORE: "disk" })).toHaveLength(1);
  });
});
