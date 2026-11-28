import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ConsoleShell } from "@/components/consoles/Shell";
import "../consoles.css";

export const metadata: Metadata = { title: "병원 자체 시스템 (가상) — 청구이음 모의" };

export default function HospitalLayout({ children }: { children: ReactNode }) {
  return <ConsoleShell system="hosp">{children}</ConsoleShell>;
}
