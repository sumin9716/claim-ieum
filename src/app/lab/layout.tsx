import type { Metadata } from "next";
import type { ReactNode } from "react";
import { LabShell } from "@/components/lab/Shell";
import "../consoles.css";
import "./lab.css";

export const metadata: Metadata = { title: "서류 읽기(OCR) 실험실 (가상) — 청구이음 모의" };

export default function LabLayout({ children }: { children: ReactNode }) {
  return <LabShell>{children}</LabShell>;
}
