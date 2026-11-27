import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "청구이음 — 놓친 보험금 찾아 드려요 (모의)",
  description: "고령 계약자의 보험금 청구공백을 막는 AI 모의 서비스",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>
        <div className="phone">{children}</div>
      </body>
    </html>
  );
}
