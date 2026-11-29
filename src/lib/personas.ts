/**
 * 시연용 가상 인물. 모두 지어낸 사람이며, 가상 진료 이력 생성기(hospital/synth.ts)의 입력이 된다.
 * 계약은 실제 우체국 상품명을 쓰되 내용은 모의다.
 * 휴대전화는 실제로 배정되지 않는 모양(010-0000-xxxx — 가운데 자리가 0으로 시작하는 번호는 배정하지 않는다고 보았다,
 * 가상 병원 전화 053-000-0xxx 와 같은 기준)으로 둔다. 실제 사람에게 연결 요청이 가는 번호처럼 보이지 않게 하려고 (v3 검토 fidelity-12).
 */
import type { PlanKey } from "./types";

/** 가상 이력 생성기가 풀어내는 건강 이야기 */
export type Condition =
  | "hypertension"      // 고혈압: 의원 정기 진료 + 약국 (소액, 대부분 공제 미만)
  | "diabetes"          // 당뇨: 의원 정기 진료 + 검사 + 약국
  | "knee_arthritis"    // 무릎 관절염: 정형외과 주사·물리치료·도수치료(비급여)
  | "cataract_surgery"  // 백내장 수술: 종합병원 입원 + 안과 외래 경과
  | "periodontal"       // 잇몸 치료: 치과 급여 + 보철(비급여, 보상 제외)
  | "pneumonia"         // 폐렴 입원
  | "dizziness_mri"     // 어지럼증: 병원 외래 + 비급여 MRI
  | "prostate"          // 전립선: 비뇨의학과 외래 + 초음파(비급여)
  | "back_manual"       // 허리 통증: 도수치료 여러 번
  | "shoulder_shockwave"// 어깨: 체외충격파
  | "nutrition_shot"    // 영양주사 (보상 제외)
  | "skin_cosmetic"     // 피부 미용 시술 (보상 제외)
  | "checkup"           // 건강검진 (보상 제외)
  | "flu_vaccine"       // 독감 예방접종 (보상 제외)
  | "thyroid"           // 갑상선: 종합병원 외래 + 초음파
  | "hip_fracture"      // 대퇴골 골절 수술 입원 (고액)
  | "dementia_followup" // 치매 초기: 신경과 외래 + 약국
  | "cold";             // 감기: 의원 + 약국 (소액)

export interface PersonaPolicy {
  id: string;
  product: string;
  plan: PlanKey;
  variant: "standard" | "select" | null;
  riders: { manual: boolean; injection: boolean; mri: boolean };
  startDate: string;
  status: "active" | "lapsed";
  endDate: string | null;
}

export interface Persona {
  id: string;
  name: string;
  birth: string;
  sex: "F" | "M";
  phone: string;
  role: "senior" | "family";
  account: string;
  /** 입구 화면에 보이는 한 줄 소개 */
  note: string;
  policy?: PersonaPolicy;
  conditions?: Condition[];
  /** 지정대리청구인으로 등록된 가족 */
  designatedProxyId?: string;
  /** 처음부터 연결돼 있는 가족: [가족 id, 관계, 권한] */
  linkedFamily?: [string, string, "view" | "claim"];
}

export const PERSONAS: Persona[] = [
  {
    id: "u_kim", name: "김영자", birth: "1948-03-12", sex: "F", phone: "010-0000-0001", role: "senior",
    account: "우체국 7014**-02-***123",
    note: "혼자 병원에 다니지만 청구는 해 본 적이 거의 없어요 · 2012년 가입",
    policy: {
      id: "p_kim", product: "무배당 우체국실손의료비보험(갱신형)", plan: "gen2a", variant: null,
      riders: { manual: false, injection: false, mri: false }, startDate: "2012-03-05", status: "active", endDate: null,
    },
    conditions: ["hypertension", "knee_arthritis", "cataract_surgery", "periodontal", "nutrition_shot", "flu_vaccine", "cold"],
  },
  {
    id: "u_lee", name: "이순돌", birth: "1944-09-02", sex: "M", phone: "010-0000-0002", role: "senior",
    account: "우체국 7002**-01-***884",
    note: "딸 최은서 님이 청구서 작성을 돕고 있어요 · 노후실손",
    policy: {
      id: "p_lee", product: "무배당 우체국노후실손의료비보험(갱신형)", plan: "senior", variant: null,
      riders: { manual: false, injection: false, mri: false }, startDate: "2016-05-20", status: "active", endDate: null,
    },
    conditions: ["diabetes", "prostate", "pneumonia", "dizziness_mri", "checkup"],
    linkedFamily: ["u_choi", "딸", "claim"],
  },
  {
    id: "u_jung", name: "정만복", birth: "1953-07-19", sex: "M", phone: "010-0000-0003", role: "senior",
    account: "우체국 7038**-02-***276",
    note: "도수치료를 자주 받아요 · 2018년 가입, 특약은 도수·MRI만",
    policy: {
      id: "p_jung", product: "무배당 우체국실손의료비보험(갱신형) 기본형(선택형)+비급여특약", plan: "gen3", variant: "select",
      riders: { manual: true, injection: false, mri: true }, startDate: "2018-06-11", status: "active", endDate: null,
    },
    conditions: ["back_manual", "shoulder_shockwave", "nutrition_shot", "hypertension", "dizziness_mri"],
  },
  {
    id: "u_han", name: "한옥분", birth: "1957-01-25", sex: "F", phone: "010-0000-0004", role: "senior",
    account: "우체국 7051**-02-***639",
    note: "보험 가입은 최근이에요 · 2022년 가입 4세대",
    policy: {
      id: "p_han", product: "무배당 우체국급여실손의료비보험(갱신형)+비급여실손의료비특약", plan: "gen4", variant: null,
      riders: { manual: true, injection: true, mri: true }, startDate: "2022-02-14", status: "active", endDate: null,
    },
    conditions: ["thyroid", "skin_cosmetic", "checkup", "flu_vaccine", "knee_arthritis", "cold"],
  },
  {
    id: "u_parkms", name: "박말순", birth: "1941-11-08", sex: "F", phone: "010-0000-0005", role: "senior",
    account: "우체국 7009**-01-***415",
    note: "휴대전화 쓰기가 어려워요 · 손녀가 지정대리청구인 · 간편실손",
    policy: {
      id: "p_parkms", product: "무배당 우체국간편실손의료비보험(갱신형)", plan: "simple", variant: null,
      riders: { manual: false, injection: false, mri: false }, startDate: "2019-09-30", status: "active", endDate: null,
    },
    conditions: ["hip_fracture", "dementia_followup", "hypertension"],
    designatedProxyId: "u_yoon",
    linkedFamily: ["u_yoon", "손녀", "claim"],
  },
  {
    id: "u_park", name: "박지훈", birth: "1977-06-21", sex: "M", phone: "010-0000-0101", role: "family",
    account: "우체국 7031**-02-***457", note: "김영자 님의 아들 · 아직 연결 전",
  },
  {
    id: "u_choi", name: "최은서", birth: "1981-11-05", sex: "F", phone: "010-0000-0102", role: "family",
    account: "우체국 7020**-02-***310", note: "이순돌 님의 딸 · 청구서 작성까지 허락받음",
  },
  {
    id: "u_yoon", name: "윤서연", birth: "1996-04-17", sex: "F", phone: "010-0000-0103", role: "family",
    account: "우체국 7044**-02-***902", note: "박말순 님의 손녀 · 지정대리청구인",
  },
];

export const persona = (id: string) => PERSONAS.find((p) => p.id === id);
