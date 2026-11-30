/**
 * 도우미 질문의 의도 가르기 — 순수 함수. 안전 관문(safety.ts)을 지난 질문만 여기로 온다.
 *
 * 원칙 (6차 A01):
 *  - 의학 판단을 묻는 말(약 끊기·수술·치료 횟수)은 돈 이야기보다 먼저 '진료하신 의사 선생님께'.
 *  - 범위 밖(다른 보험·보험료·해지·날씨…)은 모른다고 한다.
 *  - 어느 규칙에도 걸리지 않으면 '받을 돈 합계'가 아니라 unknown('잘 못 알아들었어요') — 돈을 묻는 말(얼마·돈·보험금 …)일 때만 total.
 * 낱말 목록은 모의 규칙이다(실제 어르신 질문 로그로 다듬어야 함 — README '한계').
 */

export type Intent =
  | "scam" | "medical" | "human" | "phone_hard" | "family" | "account_change" | "account_owner"
  | "other_insurance" | "premium" | "policy" | "out_of_scope"
  | "payout_timing" | "deadline_expired" | "deadline_rule" | "deadline"
  | "receipt_no" | "cancel" | "progress" | "notify" | "fee" | "s24"
  | "docs_lost" | "docs_blurry" | "docs"
  | "coverage_excluded" | "skip_reason" | "estimate_why" | "find_how" | "how" | "total" | "greeting" | "unknown"
  // 특정 건을 집어 답할 때 (assistant.ts 가 건을 찾은 뒤 붙인다)
  | "case_amount" | "case_deadline" | "case_docs";

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, "");

// ───────── 의학 ─────────
const MED_TOPIC = /(수술|치료|약|처방|복용|주사|검사|진료|병원|정형외과|내과|외과|한의원|아프|아파|아픈|통증|쑤시|저리|저려|붓|부어|혈압|당뇨|콜레스테롤|무릎|허리|어깨|목이|관절|눈이|백내장|녹내장|치아|이빨|잇몸|증상|질환|병이|재활|운동|식사|음식|영양제|건강|체중|다이어트|잠이|수면|변비|소화|감기|열이|기침|두통|어지러|파스|찜질)/;
const MED_ADVICE = /(해야(할까|하나|하는지|되나|돼|될까|할지|합니까|하죠|해\?|해요\?)|받아야|다녀야|먹어야|맞아야|가야(할까|하나|돼|되나|될까|해요)|할까요|받을까|먹을까|끊을까|다닐까|갈까|맞을까|그만(먹|드|다니|다녀|받|둬|둘|해)|끊어(도|야)|줄여(도|야)|늘려(도|야)|바꿔(도|야)|먹어도|드셔도|마셔도|맞아도|받아도|다녀도|안(가|받|먹|다녀|맞)도|해도(돼|되|괜찮)|괜찮을까|괜찮아요\?|괜찮은가|좋아요\?|좋을까|좋은가|좋은지|좋은게|좋아\?|나아요|나을까|낫나|낫겠|나을지|낫는|몇(번|회|개월|달|주|일|알)(을|를|이나|정도)?(받|맞|다녀|가|먹|해|드)|위험(한가|할까|해요\?|한지)|어떻게(치료|하면낫|해야낫|해야나)|무슨병|어디가(아픈|문제)|왜아픈|부작용|같이먹|함께먹)/;
/** 보험·돈을 묻는 말 — 의학 낱말이 있어도 이것이 있으면 의학 질문으로 보지 않는다 (예: '백내장 수술한 거 얼마 나와요?') */
const INSURANCE_WORD = /(보험금|보상|청구|얼마|돈|금액|나와|나오|받을수|실손|지급|환급|서류|영수증|기한|접수|공제|특약|보장)/;

export function isMedical(q: string): boolean {
  const s = squash(q);
  return MED_TOPIC.test(s) && MED_ADVICE.test(s) && !INSURANCE_WORD.test(s);
}

// ───────── 범위 밖 ─────────
const OTHER_INSURANCE = /(진단금|진단비|암보험|사망보험|종신|자동차보험|차보험|화재보험|연금|생명보험|치아보험|간병|운전자보험|상해보험|여행자보험|다른보험|타보험|딴보험|보험사(가|를)?다른|다른회사|다른데든|국민연금|건강보험료|장기요양|입원일당|수술비(보험|특약)?)/;
const PREMIUM = /보험료/;
const POLICY = /(해지(하|할|해|되|돼|신청|금|하면)|해약|가입(하|할|해|시켜|돼|되)|갈아타|재가입|보장(내용|범위|기간)|약관|만기|갱신)/;
const MISC = /(날씨|비가오|비와|눈와|눈이와|기온|미세먼지|뉴스|주식|코인|로또|복권|노래|음악|드라마|티비|tv|요리|레시피|맛집|정치|선거|대통령|몇시|지금시간|무슨요일|생일|선물|운세|게임|축구|야구|여행|버스|지하철|택시|길좀|길을|맞춤법|번역|영어로)/;

// ───────── 그 밖의 의도 ─────────
const HUMAN = /((사람|상담원|상담사|직원)(하고|과|이랑|랑|한테|에게|이)?(통화|얘기|이야기|말하|상담|연결|물어|도와)|전화(로|해서)?(물어|상담|하고싶|할래|할수|걸|문의)|전화번호|고객센터|콜센터|상담(하고|받고|원|사)|문의(하고|할|처)|창구(에|로|에서)?(가|가서|가면|가고|도와)|우체국(에|으로)?(가|가서|가면|찾아|직접)|직접(물어|가서))/;
const PHONE_HARD = /(휴대\s*(폰|전화)|핸드폰|스마트폰|폰을|폰이|폰은|전화기|앱을|앱은|기계|글씨|화면)/;
const CANNOT = /(못|어렵|힘들|없|모르|몰라|서툴|자신이없|안보여|안돼)/;
const FAMILY = /(가족|자녀|자식|아들|딸|며느리|사위|손녀|손자|손주|남편|아내|집사람|영감|대신|대리|도와|도움|맡겨|맡기|부탁)/;
const ACCOUNT_CHANGE = /(계좌|통장)(번호)?(를|을|도)?(바꾸|바꿀|바꿔|변경|등록|수정|새로)/;
const ACCOUNT_OWNER = /((자녀|자식|아들|딸|며느리|사위|손주|손자|손녀|가족|남편|아내|다른사람|남의|내가아닌)(의|분|이|가|한테|명의)?.{0,8}(통장|계좌|명의)|(어느|어떤|무슨|누구)(계좌|통장)|(계좌|통장)(으로|로|에)?.{0,6}(들어오|들어와|받|입금|넣어)|보험금(은|이)?어디로|누구(이름|명의))/;
const PAYOUT = /(얼마나걸|며칠|몇일|언제(쯤)?(들어|받|나와|나오|입금|지급|돼|되)|기간이얼마|(빨리|바로|금방|당장)(들어|받|나와|나오|지급|입금)|오래걸)/;
const EXPIRED = /((기한|시효|3년|삼년).{0,6}(지나버린|지난(건|거|것|진료)|넘어버린|넘은(건|거|것)|지나간|놓친)|(지나버린|이미지난|기한지난|기한이지난|시효지난)(건|거|것|진료))/;
const RULE3Y = /((3|삼|세)년(이|을|이나|만)?(지나|넘|되면|넘으면|넘어|안에|이내|까지)|시효(가|는)?(몇|얼마|뭐)|몇년(안에|까지|이내|지나)|오래된(것|거|건|진료)도)/;
const DEADLINE = /(기한|언제까지|늦|시효|급한|급해|급하|임박|마감|서둘|빨리해야|먼저해야|코앞|촉박|얼마안남|며칠남|남은날|날짜가|놓치)/;
const RECEIPT = /(접수번호|청구번호|접수증)/;
const CANCEL = /(취소|철회|무르|물러|없던일|되돌리|안보낼|그만할)/;
const PROGRESS = /(진행|상태|들어왔|입금(됐|되었|돼)|지급(됐|되었|돼|은|이|되)|접수(됐|되었|돼|는|가)|심사|어떻게(됐|되었|돼가|되고|됐나)|보낸(청구|거|것|건)|결과|처리(됐|되었|됐나|돼))/;
const NOTIFY = /(알림|문자로(알려|와|오|보내|받)|연락(을)?(주|와|해주|오나|와요|받)|소식|(들어오|지급되|입금되|끝나|되)면.{0,4}알려)/;
const FEE = /(수수료|비용|공짜|무료|유료|돈(이|을)?(드|들|내야|받나|받아요)|요금)/;
const S24 = /(실손24|실손이사|전산청구|전자청구|병원이(알아서|바로|직접)?(보내|전송)|자동으로(보내|청구|전송)|연결된병원)/;
const DOCS_LOST = /(잃어|분실|없어졌|버렸|못찾|안줬|안받아|안받았)/;
const DOCS_BLUR = /(흐리|흐릿|어둡|비뚤|잘안보|번졌|구겨|찢어|반만|잘렸|안나와|희미|빛반사|그림자)/;
const DOCS = /(사진|영수증|서류|찍|종이|카드\s*전표|카드전표|카드영수증|확인서|처방전|세부내역|진단서|떼|발급|올려|올리|제출|내야할|뭘내|무엇을내|준비물|챙겨)/;
const COVERAGE = /(영양주사|영양제주사|수액|비타민주사|마늘주사|백옥주사|미용|피부관리|보톡스|필러|점빼|점을빼|레이저|검진|건강검진|종합검진|예방접종|접종|백신|독감주사|임플란트|틀니|보철|라식|라섹|안경|보청기|한약|첩약|비급여|도수|체외충격파|mri|엠알아이|증식치료)/;
const COVERAGE_Q = /(나와|나오|받을|받나|받아|돼|되|보상|청구|돈|보험금|해당)/;
const SKIP = /((왜|어째서|무슨이유|이유가).{0,12}(안돼|안되|안나와|안나오|청구가?안|빠졌|없다고|없어|0원|영원|못받|대상이아|제외)|(약값|약국|약).{0,8}(왜|안돼|안되|안나와|못받|빠졌)|청구대상이아닌|건너뛴|빠진(건|거|진료))/;
const ESTIMATE_WHY = /((왜|어째서).{0,12}(대충|어림|범위|정확하지|딱안|안정해|왔다갔다|들쑥|달라|다르|바뀌)|어림(이|은)?(뭐|무슨)|범위(가|는)?(뭐|왜)|정확한금액|딱얼마)/;
const FIND_HOW = /(찾아(주|줘|줄|주나|주는)|어떻게찾|찾기(는|가|를)|찾는거|어디서찾|현금으로(낸|냈|결제)|카드로(낸|냈|결제)|목록에없)/;
const HOW = /(어떻게|방법|청구|보내|신청|절차|순서|하는법|해야돼|해야되|해야하나)/;
const TOTAL = /(얼마|금액|돈|보험금|합계|총|전부|모두|다합|다해서|몇건|건수|몇개|받을(수있는|게|거)|찾은|놓친|못받은|안받은|남은|숨은|미청구|받을돈|(뭐|무엇|뭣)(가|이)?있)/;
const GREETING = /^(안녕|반가|고마|감사|수고|잘있|좋은아침|여보세요|이음이|안녕하세요)/;

/** 질문의 의도. 안전 관문(scamOf)은 이 함수 앞에서 따로 본다 */
export function intentOf(question: string): Intent {
  const s = squash(question);
  if (!s) return "unknown";
  if (isMedical(question)) return "medical";
  if (ACCOUNT_CHANGE.test(s)) return "account_change";
  if (ACCOUNT_OWNER.test(s)) return "account_owner";
  if (HUMAN.test(s)) return "human";
  if (OTHER_INSURANCE.test(s)) return "other_insurance";
  if (PREMIUM.test(s)) return "premium";
  if (POLICY.test(s)) return "policy";
  if (MISC.test(s)) return "out_of_scope";
  if (PHONE_HARD.test(s) && CANNOT.test(s) && !FAMILY.test(s)) return "phone_hard";
  if (FAMILY.test(s)) return "family";
  if (PAYOUT.test(s)) return "payout_timing";
  if (EXPIRED.test(s)) return "deadline_expired";
  if (RULE3Y.test(s)) return "deadline_rule";
  if (DEADLINE.test(s)) return "deadline";
  if (RECEIPT.test(s)) return "receipt_no";
  if (CANCEL.test(s)) return "cancel";
  if (PROGRESS.test(s)) return "progress";
  if (NOTIFY.test(s) && !DOCS.test(s)) return "notify";
  if (S24.test(s)) return "s24";
  if (FEE.test(s)) return "fee";
  if (COVERAGE.test(s) && COVERAGE_Q.test(s)) return "coverage_excluded";
  if (SKIP.test(s)) return "skip_reason";
  if (ESTIMATE_WHY.test(s)) return "estimate_why";
  if (DOCS.test(s) && DOCS_LOST.test(s)) return "docs_lost";
  if (DOCS.test(s) && DOCS_BLUR.test(s)) return "docs_blurry";
  if (DOCS.test(s)) return "docs";
  if (FIND_HOW.test(s)) return "find_how";
  if (TOTAL.test(s)) return "total";
  if (HOW.test(s)) return "how";
  if (GREETING.test(s)) return "greeting";
  return "unknown";
}

/** 모른다고 할 때 같이 내미는 '할 수 있는 일' 단추 (질문 글 그대로 다시 물을 수 있게) */
export const CAN_DO = ["받을 돈이 얼마인가요?", "기한이 급한 게 있나요?", "무슨 서류가 필요해요?"] as const;
