import type { NextConfig } from "next";

const config: NextConfig = {
  // 개발 서버를 여러 개 띄울 때(검증·시연 병행) 산출물 폴더가 겹치지 않게 한다. 평소에는 .next
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // 네이티브 바이너리·워커 스레드를 쓰는 패키지는 번들에 넣지 않는다
  serverExternalPackages: ["tesseract.js", "@resvg/resvg-js", "sharp"],
  // 서류 렌더링용 글꼴과 OCR 언어 데이터를 배포 산출물에 포함한다
  outputFileTracingIncludes: {
    "/**": ["./assets/fonts/*.ttf", "./node_modules/@tesseract.js-data/*/4.0.0_best_int/*"],
  },
};

export default config;
