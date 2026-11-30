/**
 * 저장소의 TypeScript 모듈(src/lib/**)을 Next·vitest 없이 node 로 바로 불러오기 위한 모듈 찾기 고리.
 * src 는 확장자 없이 서로를 부른다('./schema-core') — node 는 확장자가 있어야 하므로 .ts·/index.ts 를 붙여 찾아 준다.
 * 쓰는 법: node --experimental-transform-types --import ./scripts/lib/ts-register.mjs 스크립트.mts
 * (src 에 매개변수 속성 같은 TS 전용 문법이 있어 --experimental-strip-types 가 아니라 transform-types 를 쓴다)
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export async function resolve(specifier, context, next) {
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[cm]?[jt]sx?$/.test(specifier) && context.parentURL?.startsWith("file:")) {
    for (const ext of [".ts", "/index.ts"]) {
      const url = new URL(specifier + ext, context.parentURL);
      if (existsSync(fileURLToPath(url))) return next(url.href, context);
    }
  }
  return next(specifier, context);
}
