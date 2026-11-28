import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ConsoleShell } from "@/components/consoles/Shell";
import "../consoles.css";

export const metadata: Metadata = { title: "우체국보험 접수 (가상) — 청구이음 모의" };

export default function InsurerLayout({ children }: { children: ReactNode }) {
  return <ConsoleShell system="ins">{children}</ConsoleShell>;
}
