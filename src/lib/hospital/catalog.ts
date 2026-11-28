/**
 * 병원 자체 시스템(가상)의 수가 카탈로그 · 상병 · 처방 의약품.
 *
 * ※ 모두 지어낸 값이다. 코드는 실제 수가·약가 코드와 자릿수만 닮았을 뿐 건강보험 고시 코드가 아니고,
 *   단가도 실제 상대가치점수·약가와 무관한 시연용 금액이다(10원 단위).
 *   분류(FeeCategory)만 법정 진료비 계산서·영수증의 행 이름을 그대로 따른다.
 *
 * 꼬리표(ItemTag)는 실손 표준약관이 보상하지 않거나 특약으로 떼어 낸 항목을 세부내역 줄에서 알아보기 위한 것:
 *   manual·injection·mri  3대 비급여(도수·체외충격파·증식 / 비급여 주사 / 비급여 MRI·MRA) — 3·4세대는 특약 가입자만
 *   nutrition·vaccine·checkup·cosmetic·certificate  표준약관의 '보상하지 않는 사항'(영양제, 예방접종, 건강검진, 외모개선, 제증명료)
 *   dental_noncovered  치과 치료의 비급여(급여 본인부담분만 보상)
 *   upper_room  상급병실료 차액(절반만, 1일 평균 10만원 한도)
 */
import type { FeeCategory, HospitalType, ItemTag, VisitKind } from "../types";

/** covered: 급여 일부본인부담 / full_self: 급여 전액본인부담 / noncovered: 비급여 */
export type Coverage = "covered" | "full_self" | "noncovered";

export interface CatalogItem {
  code: string;
  name: string;
  category: FeeCategory;
  /** 단가(원). 10원 단위 */
  unitPrice: number;
  coverage: Coverage;
  tag: ItemTag | null;
  /** 이 항목을 쓰는 진료과 */
  depts: string[];
  /** 종별 제한. 없으면 모든 종별 */
  types?: HospitalType[];
  /** 쓸 수 있는 진료 종류 */
  kinds: VisitKind[];
}

/** 카탈로그가 다루는 진료과 */
export const DEPTS = [
  "내과", "내분비내과", "호흡기내과", "신경과", "정형외과", "재활의학과", "안과", "치과",
  "비뇨의학과", "피부과", "건강검진", "약국",
] as const;

/** 의과 진찰료를 받는 진료과 (치과는 따로, 건강검진·약국은 진찰료가 없다) */
const MEDICAL = ["내과", "내분비내과", "호흡기내과", "신경과", "정형외과", "재활의학과", "안과", "비뇨의학과", "피부과"];
/** 제증명을 떼어 주는 곳 = 약국을 뺀 모두 */
const ALL_CLINICAL = [...MEDICAL, "치과", "건강검진"];
/** 입원 병동이 있는 과 */
const WARD = ["내과", "호흡기내과", "신경과", "정형외과", "안과"];
const BLOOD = ["내과", "내분비내과", "호흡기내과", "신경과", "정형외과", "안과", "비뇨의학과"];

const OUT: VisitKind[] = ["outpatient"];
const IN: VisitKind[] = ["inpatient"];
const BOTH: VisitKind[] = ["outpatient", "inpatient"];
const BEDS: HospitalType[] = ["hospital", "general", "tertiary"];

type Opt = { coverage?: Coverage; tag?: ItemTag; types?: HospitalType[]; kinds?: VisitKind[] };

function it(code: string, name: string, category: FeeCategory, unitPrice: number, depts: string[], opt: Opt = {}): CatalogItem {
  return {
    code, name, category, unitPrice, depts,
    coverage: opt.coverage ?? "covered",
    tag: opt.tag ?? null,
    types: opt.types,
    kinds: opt.kinds ?? BOTH,
  };
}
/** 비급여 항목 */
const non = (code: string, name: string, category: FeeCategory, unitPrice: number, depts: string[], tag?: ItemTag, opt: Opt = {}) =>
  it(code, name, category, unitPrice, depts, { ...opt, coverage: "noncovered", tag });

export const CATALOG: CatalogItem[] = [
  // ── 진찰료: 종별로 단가가 다르다. 입원 중에는 입원료에 들어 있어 외래에서만 받는다 ──
  it("AA154", "초진진찰료(의원)", "진찰료", 18200, MEDICAL, { types: ["clinic"], kinds: OUT }),
  it("AA254", "재진진찰료(의원)", "진찰료", 13000, MEDICAL, { types: ["clinic"], kinds: OUT }),
  it("AA155", "초진진찰료(병원)", "진찰료", 17500, MEDICAL, { types: ["hospital"], kinds: OUT }),
  it("AA255", "재진진찰료(병원)", "진찰료", 12700, MEDICAL, { types: ["hospital"], kinds: OUT }),
  it("AA156", "초진진찰료(종합병원)", "진찰료", 19500, MEDICAL, { types: ["general"], kinds: OUT }),
  it("AA256", "재진진찰료(종합병원)", "진찰료", 14600, MEDICAL, { types: ["general"], kinds: OUT }),
  it("AA157", "초진진찰료(상급종합병원)", "진찰료", 21400, MEDICAL, { types: ["tertiary"], kinds: OUT }),
  it("AA257", "재진진찰료(상급종합병원)", "진찰료", 16600, MEDICAL, { types: ["tertiary"], kinds: OUT }),
  it("UA010", "초진진찰료(치과의원)", "진찰료", 16300, ["치과"], { kinds: OUT }),
  it("UA020", "재진진찰료(치과의원)", "진찰료", 10800, ["치과"], { kinds: OUT }),
  non("ZA900", "비급여 진찰료(미용 상담)", "진찰료", 10000, ["피부과"], "cosmetic", { kinds: OUT }),

  // ── 입원료 · 식대 ──
  it("AB100", "일반병실 입원료(4인실 이상, 병원)", "입원료", 42000, WARD, { types: ["hospital"], kinds: IN }),
  it("AB200", "일반병실 입원료(4인실 이상, 종합병원)", "입원료", 55000, WARD, { types: ["general"], kinds: IN }),
  it("AB300", "일반병실 입원료(4인실 이상, 상급종합병원)", "입원료", 68000, WARD, { types: ["tertiary"], kinds: IN }),
  non("ZB190", "상급병실료 차액(1인실)", "입원료", 150000, WARD, "upper_room", { types: BEDS, kinds: IN }),
  it("AZ010", "입원환자 식대(일반식)", "식대", 4800, WARD, { types: BEDS, kinds: IN }),

  // ── 투약 및 조제료 (입원. 외래는 원외처방이라 병원 영수증에 약값이 없다) ──
  it("AJ010", "입원환자 조제·복약지도료(1일)", "투약 및 조제료", 2300, WARD, { types: BEDS, kinds: IN }),
  it("AJ020", "입원 경구약(1일분)", "투약 및 조제료", 3200, WARD, { types: BEDS, kinds: IN }),

  // ── 주사료 ──
  it("KK010", "근육주사(진통소염제)", "주사료", 3600, ["내과", "호흡기내과", "정형외과", "재활의학과", "비뇨의학과"]),
  it("KK052", "정맥 점적주사(수액 500mL 포함)", "주사료", 12300, ["내과", "호흡기내과", "신경과", "정형외과", "안과"]),
  it("KK160", "항생제 주사(세프트리악손 2g)", "주사료", 9800, WARD, { types: BEDS, kinds: IN }),
  it("KK090", "관절강내 주사(행위료)", "주사료", 5300, ["정형외과", "재활의학과"], { kinds: OUT }),
  it("KK091", "히알루론산나트륨 관절주사액", "주사료", 18500, ["정형외과", "재활의학과"], { kinds: OUT }),
  non("ZN101", "영양주사(비타민 수액)", "주사료", 50000, ["내과"], "nutrition", { kinds: OUT }),
  non("ZN102", "영양주사(아미노산 수액)", "주사료", 60000, ["내과"], "nutrition", { kinds: OUT }),
  non("ZN103", "영양주사(마늘주사)", "주사료", 40000, ["내과"], "nutrition", { kinds: OUT }),
  // 65세 이상의 기본 독감 접종은 무료지만 고면역원성 백신을 고르면 비급여로 낸다
  non("ZV201", "인플루엔자 예방접종(고면역원성 백신)", "주사료", 55000, ["내과"], "vaccine", { kinds: OUT }),
  non("ZV202", "대상포진 예방접종", "주사료", 150000, ["내과"], "vaccine", { kinds: OUT }),
  non("ZJ301", "관절강내 주사(폴리뉴클레오티드, 비급여)", "주사료", 90000, ["정형외과", "재활의학과"], "injection", { kinds: OUT }),
  non("ZJ302", "신경주사 약제(비급여)", "주사료", 40000, ["정형외과", "재활의학과"], "injection", { kinds: OUT }),
  non("ZS204", "보툴리눔 톡신 주사(주름 개선)", "주사료", 120000, ["피부과"], "cosmetic", { kinds: OUT }),

  // ── 마취료 ──
  it("LA101", "전신마취(1시간 기준)", "마취료", 152000, ["정형외과"], { types: BEDS, kinds: IN }),
  it("LA210", "척추마취", "마취료", 98000, ["정형외과"], { types: BEDS, kinds: IN }),
  it("LA310", "구후마취", "마취료", 21500, ["안과"], { types: BEDS, kinds: IN }),
  it("LU010", "침윤마취(치과)", "마취료", 2400, ["치과"], { kinds: OUT }),

  // ── 처치 및 수술료 ──
  it("MA050", "단순처치(드레싱)", "처치 및 수술료", 3800, ["내과", "정형외과", "재활의학과", "피부과", "안과"]),
  it("MA301", "산소흡입(1일)", "처치 및 수술료", 9600, ["호흡기내과", "내과"], { types: BEDS, kinds: IN }),
  it("MA310", "네뷸라이저 흡입치료", "처치 및 수술료", 5200, ["호흡기내과", "내과"]),
  it("SA511", "수정체유화술 및 인공수정체삽입술(단안)", "처치 및 수술료", 760000, ["안과"], { types: BEDS, kinds: IN }),
  it("NA601", "인공고관절 반치환술", "처치 및 수술료", 1450000, ["정형외과"], { types: BEDS, kinds: IN }),
  it("NS120", "냉동치료(사마귀)", "처치 및 수술료", 12600, ["피부과"], { kinds: OUT }),
  it("UA210", "치석제거(전악)", "처치 및 수술료", 38000, ["치과"], { kinds: OUT }),
  it("UA220", "치주소파술(1/3악당)", "처치 및 수술료", 28700, ["치과"], { kinds: OUT }),
  it("UA230", "치근활택술(1/3악당)", "처치 및 수술료", 19800, ["치과"], { kinds: OUT }),
  non("ZD101", "잇몸 레이저 치료(비급여)", "처치 및 수술료", 50000, ["치과"], "dental_noncovered", { kinds: OUT }),
  non("ZS201", "레이저 토닝(색소 치료)", "처치 및 수술료", 80000, ["피부과"], "cosmetic", { kinds: OUT }),
  non("ZS202", "점 제거(레이저, 1부위)", "처치 및 수술료", 30000, ["피부과"], "cosmetic", { kinds: OUT }),
  non("ZS203", "피부 스케일링(필링)", "처치 및 수술료", 50000, ["피부과"], "cosmetic", { kinds: OUT }),
  // 증식치료는 주사 형태지만 3대 비급여에서는 도수·체외충격파와 한 묶음이다
  non("ZP301", "증식치료(프롤로주사)", "처치 및 수술료", 70000, ["정형외과", "재활의학과"], "manual", { kinds: OUT }),

  // ── 검사료 ──
  it("DA001", "일반혈액검사(CBC)", "검사료", 4400, BLOOD),
  it("DA220", "생화학검사(간·신장 기능 8종)", "검사료", 11600, BLOOD),
  it("DA226", "지질검사(4종)", "검사료", 9800, ["내과", "내분비내과"]),
  it("DA228", "당화혈색소(HbA1c)", "검사료", 7300, ["내과", "내분비내과"]),
  it("DA261", "혈당검사(간이)", "검사료", 1500, ["내과", "내분비내과"]),
  it("DA253", "요일반검사", "검사료", 2600, ["내과", "비뇨의학과", "정형외과", "호흡기내과"]),
  it("DA310", "C-반응성단백(CRP)", "검사료", 4900, ["내과", "호흡기내과", "정형외과"]),
  it("DA320", "갑상선기능검사(TSH·유리T4)", "검사료", 21800, ["내분비내과", "내과"]),
  it("DA330", "전립선특이항원(PSA)", "검사료", 15800, ["비뇨의학과"]),
  it("DA340", "혈액응고검사(PT·aPTT)", "검사료", 9300, WARD, { types: BEDS, kinds: IN }),
  it("DA350", "혈액형 및 교차시험", "검사료", 21000, WARD, { types: BEDS, kinds: IN }),
  it("DB410", "객담 배양검사", "검사료", 12700, ["호흡기내과", "내과"]),
  it("DB420", "혈액 배양검사", "검사료", 15400, ["호흡기내과", "내과"], { types: BEDS, kinds: IN }),
  it("DC510", "피부 진균검사(KOH)", "검사료", 5700, ["피부과"], { kinds: OUT }),
  it("EA541", "심전도검사", "검사료", 6700, ["내과", "호흡기내과", "신경과", "정형외과", "안과"]),
  it("EA610", "폐기능검사", "검사료", 15900, ["호흡기내과"]),
  it("EA720", "요류측정검사", "검사료", 8900, ["비뇨의학과"], { kinds: OUT }),
  it("EB110", "신경학적검사", "검사료", 21300, ["신경과"]),
  it("EB120", "전정기능검사(비디오안진검사)", "검사료", 42600, ["신경과"]),
  it("EB130", "간이정신상태검사(MMSE)", "검사료", 8200, ["신경과"]),
  it("EB140", "신경인지기능검사", "검사료", 65400, ["신경과"]),
  it("EC210", "세극등현미경검사", "검사료", 6100, ["안과"]),
  it("EC220", "안압측정", "검사료", 3900, ["안과"]),
  it("EC230", "정밀안저검사", "검사료", 11700, ["안과"]),
  it("EC240", "굴절 및 조절검사", "검사료", 7800, ["안과"]),
  it("EC250", "각막내피세포검사", "검사료", 12400, ["안과"]),
  // 급여 기준을 벗어난 검사는 수가는 정해져 있지만 환자가 전부 낸다(급여 전액본인부담)
  it("FA901", "비타민 D 검사(급여기준 초과분)", "검사료", 18600, ["내과", "내분비내과", "정형외과"], { coverage: "full_self" }),
  non("ZE401", "안구광학단층촬영(OCT, 비급여)", "검사료", 60000, ["안과"]),
  non("ZE402", "각막지형도검사(비급여)", "검사료", 40000, ["안과"]),
  non("ZE501", "호흡기 바이러스 PCR 검사(비급여)", "검사료", 80000, ["호흡기내과", "내과"]),
  non("ZK101", "종합건강검진(기본)", "검사료", 250000, ["건강검진"], "checkup", { kinds: OUT }),
  non("ZK102", "종합건강검진(정밀)", "검사료", 350000, ["건강검진"], "checkup", { kinds: OUT }),
  non("ZK110", "수면 위내시경(검진)", "검사료", 80000, ["건강검진"], "checkup", { kinds: OUT }),
  non("ZK120", "수면 대장내시경(검진)", "검사료", 150000, ["건강검진"], "checkup", { kinds: OUT }),

  // ── 영상진단료 · CT · MRI · 초음파 ──
  it("GA210", "흉부 X선(1매)", "영상진단료", 8300, ["내과", "호흡기내과", "정형외과", "안과", "신경과"]),
  it("GA410", "무릎 X선(2매)", "영상진단료", 9200, ["정형외과", "재활의학과"]),
  it("GA420", "요추 X선(2매)", "영상진단료", 11400, ["정형외과", "재활의학과"]),
  it("GA430", "고관절 X선(2매)", "영상진단료", 11200, ["정형외과", "재활의학과"]),
  it("GA440", "어깨 X선(2매)", "영상진단료", 9600, ["정형외과", "재활의학과"]),
  it("GU110", "치근단 X선", "영상진단료", 4900, ["치과"], { kinds: OUT }),
  it("GU120", "파노라마 X선", "영상진단료", 15200, ["치과"], { kinds: OUT }),
  it("HA451", "흉부 CT(조영제 사용)", "CT 진단료", 138000, ["호흡기내과", "내과"], { types: BEDS }),
  it("HA472", "고관절 CT", "CT 진단료", 124000, ["정형외과"], { types: BEDS }),
  non("ZM401", "뇌 MRI(비급여)", "MRI 진단료", 380000, ["신경과"], "mri", { types: BEDS }),
  non("ZM402", "뇌 MRI·MRA(비급여)", "MRI 진단료", 520000, ["신경과"], "mri", { types: BEDS }),
  non("ZM410", "요추 MRI(비급여)", "MRI 진단료", 420000, ["정형외과", "신경과"], "mri", { types: BEDS }),
  non("ZU301", "전립선 초음파(경직장, 비급여)", "초음파 진단료", 65000, ["비뇨의학과"], undefined, { kinds: OUT }),
  non("ZU302", "갑상선 초음파(비급여)", "초음파 진단료", 90000, ["내분비내과"], undefined, { kinds: OUT }),
  non("ZU303", "복부 초음파(비급여)", "초음파 진단료", 80000, ["내과"]),
  non("ZU304", "하지 정맥 초음파(비급여)", "초음파 진단료", 110000, ["정형외과"], undefined, { types: BEDS }),
  non("ZU305", "근골격 초음파(비급여)", "초음파 진단료", 50000, ["정형외과", "재활의학과"], undefined, { kinds: OUT }),
  non("ZU306", "초음파 생체계측(인공수정체 도수 계산, 비급여)", "초음파 진단료", 50000, ["안과"]),
  non("ZK130", "복부 초음파(검진)", "초음파 진단료", 90000, ["건강검진"], "checkup", { kinds: OUT }),

  // ── 치료재료대 ──
  it("TA120", "안과 수술 재료(점탄물질 등)", "치료재료대", 62000, ["안과"], { types: BEDS, kinds: IN }),
  it("TA610", "인공고관절 세트(급여)", "치료재료대", 1860000, ["정형외과"], { types: BEDS, kinds: IN }),
  it("FA910", "일회용 수술포 세트(급여 전액본인부담)", "치료재료대", 34000, ["안과", "정형외과"], { coverage: "full_self", types: BEDS, kinds: IN }),
  non("ZT121", "인공수정체(난시교정용, 비급여)", "치료재료대", 480000, ["안과"], undefined, { types: BEDS, kinds: IN }),
  non("ZT611", "수술용 유착방지제(비급여)", "치료재료대", 280000, ["정형외과"], undefined, { types: BEDS, kinds: IN }),
  non("ZT620", "보행보조기(비급여)", "치료재료대", 85000, ["정형외과", "재활의학과"]),
  non("ZT630", "무릎 보조기(비급여)", "치료재료대", 45000, ["정형외과", "재활의학과"], undefined, { kinds: OUT }),

  // ── 재활 및 물리치료료 ──
  it("MM010", "표층열치료", "재활 및 물리치료료", 1100, ["정형외과", "재활의학과"]),
  it("MM015", "심층열치료", "재활 및 물리치료료", 2100, ["정형외과", "재활의학과"]),
  it("MM070", "경피적 전기신경자극치료(TENS)", "재활 및 물리치료료", 4300, ["정형외과", "재활의학과"]),
  it("MM080", "간섭파전류치료", "재활 및 물리치료료", 3900, ["정형외과", "재활의학과"]),
  it("MM301", "단순운동치료", "재활 및 물리치료료", 4600, ["정형외과", "재활의학과"]),
  it("MM302", "복합운동치료(보행훈련)", "재활 및 물리치료료", 13800, ["정형외과", "재활의학과"]),
  // 도수치료는 시간에 따라 값이 다르다. (2026-07-01 관리급여 전환 보도가 있으나 이 모의 데이터는 비급여로 둔다)
  non("ZR121", "도수치료(30분)", "재활 및 물리치료료", 70000, ["정형외과", "재활의학과"], "manual", { kinds: OUT }),
  non("ZR122", "도수치료(45분)", "재활 및 물리치료료", 80000, ["정형외과", "재활의학과"], "manual", { kinds: OUT }),
  non("ZR123", "도수치료(60분)", "재활 및 물리치료료", 90000, ["정형외과", "재활의학과"], "manual", { kinds: OUT }),
  non("ZR211", "체외충격파치료(근골격계)", "재활 및 물리치료료", 70000, ["정형외과", "재활의학과"], "manual", { kinds: OUT }),

  // ── 보철·교정료 (치과 비급여) ──
  non("ZD201", "레진 충전(1치당, 비급여)", "보철·교정료", 100000, ["치과"], "dental_noncovered", { kinds: OUT }),
  non("ZD202", "지르코니아 크라운(비급여)", "보철·교정료", 500000, ["치과"], "dental_noncovered", { kinds: OUT }),

  // ── 제증명수수료: 실손 청구에 붙이려고 떼지만 그 값은 보상되지 않는다 ──
  non("ZC001", "일반진단서 발급", "제증명수수료", 20000, ALL_CLINICAL, "certificate"),
  non("ZC002", "통원확인서 발급", "제증명수수료", 3000, ALL_CLINICAL, "certificate", { kinds: OUT }),
  non("ZC003", "입·퇴원확인서 발급", "제증명수수료", 3000, WARD, "certificate", { types: BEDS, kinds: IN }),
  non("ZC004", "진료확인서 발급", "제증명수수료", 3000, ALL_CLINICAL, "certificate"),

  // ── 약국: 약제비 계산서·영수증의 행 (약품비는 아래 DRUGS 에서 줄을 만든다) ──
  it("PH010", "조제기본료", "조제기본료", 1500, ["약국"], { kinds: ["pharmacy"] }),
  it("PH020", "복약지도료", "복약지도료", 1000, ["약국"], { kinds: ["pharmacy"] }),
  it("PH030", "의약품관리료", "관리료", 600, ["약국"], { kinds: ["pharmacy"] }),
  it("PH101", "조제료(1~3일분)", "조제료", 1400, ["약국"], { kinds: ["pharmacy"] }),
  it("PH102", "조제료(4~7일분)", "조제료", 2100, ["약국"], { kinds: ["pharmacy"] }),
  it("PH103", "조제료(8~14일분)", "조제료", 3000, ["약국"], { kinds: ["pharmacy"] }),
  it("PH104", "조제료(15~30일분)", "조제료", 4200, ["약국"], { kinds: ["pharmacy"] }),
  it("PH105", "조제료(31~60일분)", "조제료", 5000, ["약국"], { kinds: ["pharmacy"] }),
  it("PH106", "조제료(61일분 이상)", "조제료", 5800, ["약국"], { kinds: ["pharmacy"] }),
];

const BY_CODE = new Map(CATALOG.map((i) => [i.code, i]));
export const catalogItem = (code: string): CatalogItem | undefined => BY_CODE.get(code);

/** 그 기관(종별·진료과)에서 쓸 수 있는 항목 */
export function catalogOf(type: HospitalType, depts: readonly string[], kind?: VisitKind): CatalogItem[] {
  return CATALOG.filter((i) =>
    i.depts.some((d) => depts.includes(d))
    && (!i.types || i.types.includes(type))
    && (!kind || i.kinds.includes(kind)));
}

/** 약국의 조제료 줄: 조제기본료 · 복약지도료 · 조제료(투약일수 구간) · 의약품관리료 */
export function dispensingFeeCodes(days: number): string[] {
  const byDays = days <= 3 ? "PH101" : days <= 7 ? "PH102" : days <= 14 ? "PH103" : days <= 30 ? "PH104" : days <= 60 ? "PH105" : "PH106";
  return ["PH010", "PH020", byDays, "PH030"];
}

// ───────────────────────── 처방 의약품 ─────────────────────────

export interface Drug {
  /** 약가 코드처럼 보이는 가상 9자리 */
  code: string;
  /** 성분명 + 함량 (실제 제품명·상표는 쓰지 않는다) */
  name: string;
  /** 1정(캡슐)당, 통 단위 약은 1병(개)당 값 */
  unitPrice: number;
  unit: "정" | "캡슐" | "병" | "개";
  /** 1: 점안액·연고처럼 통째로 주는 약 (약품비 = 단가 × 개수) */
  pack: boolean;
  /** 처방전에 찍히는 1회 투약량의 기본값 */
  dose: string;
  perDay: number;
  usage: string;
}

const d = (code: string, name: string, unitPrice: number, unit: Drug["unit"], perDay: number, usage: string, pack = false, dose?: string): Drug =>
  ({ code, name, unitPrice, unit, pack, dose: dose ?? `1${unit}`, perDay, usage });

export const DRUGS: Drug[] = [
  d("640100010", "히드로클로로티아지드정25mg", 10, "정", 1, "아침 식후 30분"),
  d("640100020", "암로디핀베실산염정5mg", 330, "정", 1, "아침 식후 30분"),
  d("640100030", "로사르탄칼륨정50mg", 480, "정", 1, "아침 식후 30분"),
  d("640200010", "메트포르민염산염서방정500mg", 100, "정", 2, "아침·저녁 식후 즉시"),
  d("640200020", "글리메피리드정2mg", 180, "정", 1, "아침 식전 30분"),
  d("640200030", "아토르바스타틴칼슘정10mg", 620, "정", 1, "저녁 식후 30분"),
  d("640300010", "탐스로신염산염서방캡슐0.2mg", 520, "캡슐", 1, "저녁 식후 30분"),
  d("640400010", "도네페질염산염정10mg", 1580, "정", 1, "취침 전"),
  d("640400020", "베타히스틴메실산염정6mg", 60, "정", 3, "매 식후 30분"),
  d("640500010", "레보티록신나트륨정0.05mg", 40, "정", 1, "아침 식전 공복"),
  d("640600010", "아세트아미노펜정500mg", 50, "정", 3, "매 식후 30분"),
  d("640600020", "암브록솔염산염정30mg", 40, "정", 3, "매 식후 30분"),
  d("640600030", "클로르페니라민말레산염정2mg", 20, "정", 3, "매 식후 30분"),
  d("640600040", "에르도스테인캡슐300mg", 210, "캡슐", 2, "아침·저녁 식후 30분"),
  d("640600050", "레보플록사신정500mg", 1340, "정", 1, "아침 식후 30분"),
  d("640700010", "아세클로페낙정100mg", 180, "정", 2, "아침·저녁 식후 30분"),
  d("640700020", "레바미피드정100mg", 100, "정", 2, "아침·저녁 식후 30분"),
  d("640700030", "에페리손염산염정50mg", 90, "정", 3, "매 식후 30분"),
  d("640800010", "아목시실린캡슐500mg", 110, "캡슐", 3, "매 식후 30분"),
  d("640800020", "이부프로펜정400mg", 60, "정", 3, "매 식후 30분"),
  d("640900010", "레보플록사신점안액0.5%(5mL)", 2300, "병", 4, "수술한 눈에 점안", true, "1방울"),
  d("640900020", "플루오로메톨론점안액0.1%(5mL)", 1900, "병", 4, "수술한 눈에 점안", true, "1방울"),
  d("640900030", "히알루론산나트륨점안액0.1%(5mL)", 3100, "병", 4, "양쪽 눈에 점안", true, "1방울"),
  d("641000010", "무피로신연고2%(10g)", 2800, "개", 2, "환부에 얇게 바름", true, "적당량"),
  d("641000020", "테르비나핀염산염정125mg", 760, "정", 2, "아침·저녁 식후 30분"),
];

const DRUG_BY_CODE = new Map(DRUGS.map((x) => [x.code, x]));
const DRUG_BY_NAME = new Map(DRUGS.map((x) => [x.name, x]));
export const drugByCode = (code: string): Drug | undefined => DRUG_BY_CODE.get(code);
export const drugByName = (name: string): Drug | undefined => DRUG_BY_NAME.get(name);

/** 약국 영수증의 '약품비' 줄을 만들 수 있게 의약품을 카탈로그 항목 모양으로 바꾼다 (약값도 급여 일부본인부담) */
export function drugAsItem(drug: Drug): CatalogItem {
  return {
    code: drug.code, name: drug.name, category: "약품비", unitPrice: drug.unitPrice,
    coverage: "covered", tag: null, depts: ["약국"], kinds: ["pharmacy"],
  };
}

// ───────────────────────── 상병 ─────────────────────────

/** 질병분류기호(KCD 모양)와 병명. 영수증에는 찍히지 않고 처방전·확인서에 나온다 */
export interface Diagnosis { kcd: string; name: string; dept: string }

export const DIAGNOSES: Diagnosis[] = [
  { kcd: "I10", name: "본태성(원발성) 고혈압", dept: "내과" },
  { kcd: "E11.9", name: "합병증을 동반하지 않은 2형 당뇨병", dept: "내과" },
  { kcd: "J00", name: "급성 비인두염[감기]", dept: "내과" },
  { kcd: "K29.7", name: "상세불명의 위염", dept: "내과" },
  { kcd: "R53", name: "병감 및 피로", dept: "내과" },
  { kcd: "Z25.1", name: "인플루엔자에 대한 예방접종의 필요", dept: "내과" },
  { kcd: "A09.9", name: "상세불명 기원의 위장염 및 결장염", dept: "내과" },
  { kcd: "E03.9", name: "상세불명의 갑상선기능저하증", dept: "내분비내과" },
  { kcd: "J18.9", name: "상세불명의 폐렴", dept: "호흡기내과" },
  { kcd: "J20.9", name: "상세불명의 급성 기관지염", dept: "호흡기내과" },
  { kcd: "R42", name: "어지럼증 및 어지럼", dept: "신경과" },
  { kcd: "F00.1", name: "만기발병 알츠하이머병에서의 치매", dept: "신경과" },
  { kcd: "G44.2", name: "긴장형 두통", dept: "신경과" },
  { kcd: "M17.9", name: "상세불명의 무릎관절증", dept: "정형외과" },
  { kcd: "M54.5", name: "요통", dept: "정형외과" },
  { kcd: "S72.00", name: "대퇴골 경부의 골절, 폐쇄성", dept: "정형외과" },
  { kcd: "M75.1", name: "회전근개증후군", dept: "재활의학과" },
  { kcd: "Z50.1", name: "기타 물리요법", dept: "재활의학과" },
  { kcd: "H25.9", name: "상세불명의 노년백내장", dept: "안과" },
  { kcd: "H04.1", name: "눈물샘의 기타 장애(안구건조)", dept: "안과" },
  { kcd: "H10.9", name: "상세불명의 결막염", dept: "안과" },
  { kcd: "K05.3", name: "만성 치주염", dept: "치과" },
  { kcd: "K02.1", name: "상아질의 우식", dept: "치과" },
  { kcd: "N40", name: "전립선증식증", dept: "비뇨의학과" },
  { kcd: "N30.0", name: "급성 방광염", dept: "비뇨의학과" },
  { kcd: "B35.1", name: "손발톱백선", dept: "피부과" },
  { kcd: "B07", name: "바이러스사마귀", dept: "피부과" },
  { kcd: "Z41.1", name: "외모 개선을 위한 기타 시술", dept: "피부과" },
  { kcd: "Z00.0", name: "일반 건강검진", dept: "건강검진" },
];

const DX_BY_KCD = new Map(DIAGNOSES.map((x) => [x.kcd, x]));
export const diagnosisOf = (kcd: string): Diagnosis | undefined => DX_BY_KCD.get(kcd);
/** 수납 등록에서 상병을 고르지 않았을 때 쓰는 그 과의 대표 상병 */
export const defaultDiagnosis = (dept: string): Diagnosis | undefined => DIAGNOSES.find((x) => x.dept === dept);
