/**
 * 병원 자체 시스템(가상)의 테이블과 시드.
 * 열 이름은 계약의 Hospital · Visit · VisitItem · RxDrug 와 같다. 다른 시스템은 이 테이블을 직접 읽지 않고
 * hospital/index.ts 의 함수만 쓴다.
 */
import { db, today } from "../db";
import type { DbModule } from "../db";
import { synthesize } from "./synth";

const SCHEMA = `
CREATE TABLE hosp_hospitals (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, type TEXT NOT NULL, dept TEXT NOT NULL,
  bizNo TEXT NOT NULL, ceo TEXT NOT NULL, phone TEXT NOT NULL, address TEXT NOT NULL, emrVendor TEXT NOT NULL,
  linkStatus TEXT NOT NULL, linkedSince TEXT, receiptForm TEXT NOT NULL,
  hasApp INTEGER NOT NULL, online INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE hosp_patients (
  hospitalId TEXT NOT NULL, name TEXT NOT NULL, birth TEXT NOT NULL, chartNo TEXT NOT NULL,
  PRIMARY KEY (hospitalId, name, birth), UNIQUE (hospitalId, chartNo)
);
CREATE TABLE hosp_visits (
  id TEXT PRIMARY KEY, hospitalId TEXT NOT NULL, receiptNo TEXT NOT NULL, chartNo TEXT NOT NULL,
  patientName TEXT NOT NULL, patientBirth TEXT NOT NULL, date TEXT NOT NULL, endDate TEXT NOT NULL,
  kind TEXT NOT NULL, dept TEXT NOT NULL, doctor TEXT NOT NULL, kcd TEXT NOT NULL, diagnosis TEXT NOT NULL,
  coveredSelf INTEGER NOT NULL, coveredInsurer INTEGER NOT NULL, fullSelf INTEGER NOT NULL, noncovered INTEGER NOT NULL,
  paidBy TEXT NOT NULL, rxNo TEXT,
  -- 시드 전용: 1 이면 "예전에 이미 청구한 것"으로 심어 둔 진료. 병원이 아는 값이 아니라서 Visit 에는 싣지 않는다
  seedClaimed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (hospitalId, receiptNo)
);
CREATE INDEX hosp_visits_by_patient ON hosp_visits (patientName, patientBirth, date);
CREATE INDEX hosp_visits_by_hospital ON hosp_visits (hospitalId, date);
CREATE INDEX hosp_visits_by_rx ON hosp_visits (rxNo);
CREATE TABLE hosp_items (
  visitId TEXT NOT NULL, seq INTEGER NOT NULL, date TEXT NOT NULL, category TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
  unitPrice INTEGER NOT NULL, qty INTEGER NOT NULL, days INTEGER NOT NULL, total INTEGER NOT NULL,
  coveredSelf INTEGER NOT NULL, coveredInsurer INTEGER NOT NULL, fullSelf INTEGER NOT NULL, noncovered INTEGER NOT NULL,
  tag TEXT,
  PRIMARY KEY (visitId, seq)
);
CREATE TABLE hosp_drugs (
  visitId TEXT NOT NULL, seq INTEGER NOT NULL, name TEXT NOT NULL, dose TEXT NOT NULL,
  perDay INTEGER NOT NULL, days INTEGER NOT NULL, usage TEXT NOT NULL,
  PRIMARY KEY (visitId, seq)
);
`;

export const INSERT_VISIT =
  "INSERT INTO hosp_visits (id,hospitalId,receiptNo,chartNo,patientName,patientBirth,date,endDate,kind,dept,doctor,kcd,diagnosis,"
  + "coveredSelf,coveredInsurer,fullSelf,noncovered,paidBy,rxNo,seedClaimed) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
export const INSERT_ITEM =
  "INSERT INTO hosp_items (visitId,seq,date,category,code,name,unitPrice,qty,days,total,coveredSelf,coveredInsurer,fullSelf,noncovered,tag)"
  + " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
export const INSERT_DRUG = "INSERT INTO hosp_drugs (visitId,seq,name,dose,perDay,days,usage) VALUES (?,?,?,?,?,?,?)";
export const INSERT_PATIENT = "INSERT INTO hosp_patients (hospitalId,name,birth,chartNo) VALUES (?,?,?,?)";

function seed() {
  const data = synthesize(today());
  const d = db();
  const hospital = d.prepare(
    "INSERT INTO hosp_hospitals (id,name,type,dept,bizNo,ceo,phone,address,emrVendor,linkStatus,linkedSince,receiptForm,hasApp,online)"
    + " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  for (const h of data.hospitals) {
    hospital.run(h.id, h.name, h.type, h.dept, h.bizNo, h.ceo, h.phone, h.address, h.emrVendor, h.linkStatus, h.linkedSince, h.receiptForm, h.hasApp, h.online);
  }
  const patient = d.prepare(INSERT_PATIENT);
  for (const p of data.patients) patient.run(p.hospitalId, p.name, p.birth, p.chartNo);

  // 줄 수가 많아 문장을 한 번만 준비해 돌려 쓴다
  const visit = d.prepare(INSERT_VISIT);
  const item = d.prepare(INSERT_ITEM);
  const drug = d.prepare(INSERT_DRUG);
  for (const { visit: v, items, drugs, seedClaimed } of data.visits) {
    visit.run(
      v.id, v.hospitalId, v.receiptNo, v.chartNo, v.patientName, v.patientBirth, v.date, v.endDate, v.kind, v.dept, v.doctor,
      v.kcd, v.diagnosis, v.coveredSelf, v.coveredInsurer, v.fullSelf, v.noncovered, v.paidBy, v.rxNo, seedClaimed ? 1 : 0,
    );
    for (const i of items) {
      item.run(i.visitId, i.seq, i.date, i.category, i.code, i.name, i.unitPrice, i.qty, i.days, i.total, i.coveredSelf, i.coveredInsurer, i.fullSelf, i.noncovered, i.tag);
    }
    for (const x of drugs) drug.run(x.visitId, x.seq, x.name, x.dose, x.perDay, x.days, x.usage);
  }
}

export const HOSPITAL_MODULE: DbModule = {
  name: "hospital",
  tables: ["hosp_hospitals", "hosp_patients", "hosp_visits", "hosp_items", "hosp_drugs"],
  schema: SCHEMA,
  seed,
  // 시드는 기준일 today() 에만 기댄다(시각·난수 없음 — 난수는 날짜로 씨를 정한다) → PostgreSQL 은 떠 둔 사본으로 되돌린다(db.ts DbModule)
  seedByDay: true,
};
