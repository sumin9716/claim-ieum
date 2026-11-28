import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ConsoleShell } from "@/components/consoles/Shell";
import "../consoles.css";

export const metadata: Metadata = { title: "실손24 중계 (가상) — 청구이음 모의" };

export default function Silson24Layout({ children }: { children: ReactNode }) {
  return <ConsoleShell system="s24">{children}</ConsoleShell>;
}
