import type { NextConfig } from "next";

const config: NextConfig = {
  // 개발 서버를 여러 개 띄울 때(검증·시연 병행) 산출물 폴더가 겹치지 않게 한다. 평소에는 .next
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // 응답에 'X-Powered-By: Next.js' 를 싣지 않는다 (6차 A13 · ENG-06). 보안 머리는 src/proxy.ts 가 붙인다
  poweredByHeader: false,
  // 네이티브 바이너리·워커 스레드를 쓰는 패키지는 번들에 넣지 않는다
  serverExternalPackages: ["tesseract.js", "@resvg/resvg-js", "sharp"],
  // 서류 렌더링용 글꼴과 OCR 언어 데이터를 배포 산출물에 포함한다
  outputFileTracingIncludes: {
    "/**": ["./assets/fonts/*.ttf", "./node_modules/@tesseract.js-data/*/4.0.0_best_int/*"],
  },
  experimental: {
    // proxy 가 있으면 Next 는 요청 본문을 복제해 이 크기까지만 route 에 넘긴다(기본 10MB — 넘으면 잘린 본문).
    // 가장 큰 본문 한도(사진 10MB + 머리 64KB, src/lib/limits/routes.ts 의 UPLOAD_MAX)보다 조금 크게 둔다 — 한도 검사는 proxy·handler·route 가 한다
    proxyClientMaxBodySize: 10 * 1024 * 1024 + 128 * 1024,
  },
};

export default config;
