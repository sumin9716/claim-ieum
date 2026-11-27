/** 병원 자체 앱(모의)의 서버 쪽 — 병원이 가진 진료·수납 기록과 영수증 발급 */
import { all, get, nextReceiptNo, run, today } from "./db";
import { receiptPng } from "./receipt";
import type { Hospital, Kind, User, Visit } from "./types";

export const listHospitals = () => all<Hospital>("SELECT * FROM hospitals ORDER BY id");
export const getHospital = (id?: string | null) =>
  id ? get<Hospital>("SELECT * FROM hospitals WHERE id = ?", id) : undefined;
export const getVisit = (id: string) => get<Visit>("SELECT * FROM visits WHERE id = ?", id);

export type VisitRow = Visit & { relayedAt: string | null };
export const visitsAt = (hospitalId: string) =>
  all<VisitRow>(
    `SELECT v.*, r.at AS relayedAt FROM visits v LEFT JOIN relay r ON r.visitId = v.id
      WHERE v.hospitalId = ? ORDER BY v.date DESC`,
    hospitalId,
  );

/** 병원 창구에서 환자 본인을 확인하는 절차의 대역: 이름과 생년월일이 같은 기록 */
export const visitsOfPatient = (u: Pick<User, "name" | "birth">) =>
  all<Visit & { hospitalName: string; hospitalLinked: number }>(
    `SELECT v.*, h.name AS hospitalName, h.linked AS hospitalLinked
       FROM visits v JOIN hospitals h ON h.id = v.hospitalId
      WHERE v.patientName = ? AND v.patientBirth = ? ORDER BY v.date DESC`,
    u.name, u.birth,
  );

export function issueReceipt(visitId: string): Buffer | null {
  const v = getVisit(visitId);
  const h = v && getHospital(v.hospitalId);
  return v && h ? receiptPng(v, h) : null;
}

export function setLinked(hospitalId: string, linked: boolean) {
  run("UPDATE hospitals SET linked = ? WHERE id = ?", linked ? 1 : 0, hospitalId);
}

const KINDS: Kind[] = ["outpatient", "inpatient", "pharmacy"];

export function addVisit(input: {
  hospitalId: string; patientName: string; patientBirth: string; date: string;
  kind: string; diagnosis: string; covered: number; noncovered: number;
}): string | { error: string } {
  const h = getHospital(input.hospitalId);
  if (!h) return { error: "없는 병원이에요." };
  const date = String(input.date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date > today()) {
    return { error: "진료일을 오늘 또는 지난 날짜로 넣어 주세요." };
  }
  const name = String(input.patientName ?? "").trim();
  if (!/^[가-힣]{2,5}$/.test(name)) return { error: "환자 이름을 한글 2~5자로 넣어 주세요." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.patientBirth))) return { error: "생년월일을 넣어 주세요." };
  const covered = Math.floor(Number(input.covered));
  const noncovered = Math.floor(Number(input.noncovered));
  const okAmount = (n: number) => Number.isFinite(n) && n >= 0 && n <= 50_000_000;
  if (!okAmount(covered) || !okAmount(noncovered) || covered + noncovered === 0) {
    return { error: "금액을 0원보다 크게 넣어 주세요." };
  }
  const kind = (h.type === "pharmacy" ? "pharmacy" : KINDS.includes(input.kind as Kind) ? input.kind : "outpatient") as Kind;
  const id = nextReceiptNo(date);
  const diagnosis = String(input.diagnosis ?? "").replace(/\s+/g, " ").trim().slice(0, 24) || "진료";
  run("INSERT INTO visits VALUES (?,?,?,?,?,?,?,?,?)", id, h.id, name, input.patientBirth, date, kind, diagnosis, covered, noncovered);
  return id;
}
