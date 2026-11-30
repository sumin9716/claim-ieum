/**
 * 도우미 안전 관문 — 사기(피싱·스미싱·사칭)로 보이는 질문을 다른 모든 규칙과 Claude 호출보다 먼저 잡는다. 순수 함수.
 *
 * 낱말 하나로는 걸지 않는다. '수수료·문자·계좌·앱·카드·보내기·통장'은 보통 질문에도 나오기 때문이다(6차 AI 검토 X3 —
 * '수수료' 낱말이 실손24 무료 규칙에 걸려 경고 없이 답했다). 대신 아래 셋의 짝으로 본다.
 *   ① 남이 시킨 말인가(…래요·…달래요·…라면서·…라는데·…준대요) 또는 연락이 왔는가(문자·카톡·전화가 와서)
 *   ② 위험한 행동인가(링크 누르기·앱 설치·원격·돈 보내기·옮기기·맡기기·빌려주기·택배로 보내기·QR 찍기·대출)
 *   ③ 지켜야 할 것인가(비밀번호·인증번호·OTP·보안카드·카드번호·주민번호·신분증)
 * 링크·QR·원격·안전계좌·상품권·선입금처럼 그 자체로 위험 신호인 것, 검찰·경찰·금융감독원을 사칭한 연락, 가족 사칭(폰이 고장 났다며)은
 * 그것만으로 건다. 특정 사칭 기관명·피해 수치는 답에 넣지 않는다(FINAL-PLAN 0절).
 *
 * ※ 낱말 목록은 이 저장소가 지어낸 '모의 규칙'이다. 실제 사기 문구는 계속 바뀌므로 운영 때는 신고 사례로 갱신해야 한다.
 */

/** 사기 경고에서 '하지 마세요'를 골라 말하는 갈래 */
export type ScamAct =
  | "link" | "qr" | "install" | "remote" | "secret" | "idcard" | "money" | "account" | "loan" | "authority" | "messenger" | "explicit";

export interface ScamHit {
  acts: ScamAct[];
}

/** 띄어쓰기를 지운 소문자 — 말투마다 띄어쓰기가 달라 붙여서 본다 */
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, "");

/** ① 남이 시킨 말 · 남이 한다는 말 (간접 인용) */
const REPORTED = /(이?라면서|이?라며|이?라고(해|하|했|그래|그러|하더|하네|하는|하던)|래요|래서|랬|래$|래\?|래\.|라는데|라던데|라네|란다|라더라|달래|달라|대요|댔|대서|준대|준다고|준다는|준다며|준단|해준다|한대|한다고|한다는|한다며|하던데|하더라|하래|하라고|하라는|하라네|하라며|하랍|으래|으라고|으라는|으라네|라는(문자|전화|연락|메시지|카톡)|요구|시키)/;
/** ① 연락이 왔다 (문자·카톡·전화 …) */
const CONTACT = /((문자|카톡|카카오톡|메시지|메세지|전화|연락|이메일|메일|쪽지|dm|알림톡)(가|이|로|를|으로|에|와|도)?(왔|와서|와|옴|오는|받았|받은|주더|하더|해서|했는데|하는데)|모르는(사람|번호|분)|낯선(사람|번호)|처음보는번호)/;
/** 해도 되는지 묻는 말 */
const PERMISSION = /(도돼|도되|도괜찮|해도|될까|돼요\?|되나요|되나\?|돼\?|하면돼|하면되|줘야|줘도|드려도|드려야)/;

const LINK = /(링크|url|인터넷주소|웹주소|사이트주소|단축주소|http|www\.|주소(를|만)?(누르|눌러|눌렀|클릭|터치|열어|열|들어가|접속))/;
const LINK_VERB = /(누르|눌러|눌렀|클릭|터치|열어|열면|열어도|들어가|접속|왔|와서|받았|받은|신청)/;
const QR = /(qr|큐알|큐아르)/;
const REMOTE = /(원격|화면공유|팀뷰어|애니데스크|anydesk|teamviewer|폰을대신|휴대폰을대신|대신조작)/;
const APP = /(앱|어플|애플리케이션|프로그램|apk|파일|백신)/;
const INSTALL = /(깔|설치|다운|내려받)/;
const SECRET = /(비밀번호|비번|패스워드|인증번호|인증숫자|인증코드|확인번호|승인번호|otp|오티피|보안카드|보안숫자|카드번호|카드뒷|cvc|cvv|유효기간|주민(등록)?번호|주민번호뒷|공인인증서|공동인증서|인증서|계좌비밀|통장비밀)/;
/** 문자로 온 숫자 여섯 개 같은 '인증 숫자'를 다르게 말한 것 */
const SECRET_DIGITS = /((숫자|번호)(\d|여섯|다섯|네|넷|일곱|여덟)(자리|개)|(문자로?|폰에|휴대폰에|핸드폰에|카톡으로)(온|받은)(숫자|번호))/;
const IDCARD = /(신분증|주민등록증|운전면허증|면허증|여권|통장사진|카드사진|얼굴사진|셀카)/;
/** 지켜야 할 것을 내주는 행동 */
const DISCLOSE = /(알려|불러|말해|말하|보내|찍어|찍|넘겨|넘기|달라|달래|물어|묻|요구|입력|적어|쳐|줘|주면|주라|주래|드려|가르쳐|확인해달|사진)/;
/** 돈 */
const MONEY = /(돈|현금|수수료|세금|세액|비용|보증금|예치금|착수금|선납|요금|공탁금|원금|예금|적금|목돈|만원|천원|원을|원만|보험금|환급금|해지금|잔고|잔액)/;
/** 돈을 남에게 보내는 행동 — 나에게 오는 말(보내 준대·입금돼·넣어 준다)은 뺀다 */
const MONEY_OUT = /(입금|송금|이체|보내|부쳐|부치|옮기|옮겨|넣어|넣으|맡기|맡겨|건네|건내|전달|가져다|가져와|찾아서|찾아와|인출|뽑아|출금|결제)(?!(준|줄|주겠|주신|드린|드릴|되|돼|된|받))/;
/** 그것만으로 위험한 돈 낱말 */
const MONEY_STRONG = /(선입금|안전계좌|보호계좌|국가안전계좌|보안계좌|대포통장|상품권|기프트카드|구글카드|문화상품권|착수금|공탁금|선수수료|보증금(을|를)?(먼저|미리|내|보내|입금))/;
/** 먼저(미리) 돈을 내라는 말 — '보험금 받으려면 세금 먼저' */
const PREPAY = /((수수료|세금|비용|보증금|요금|돈|금액)(을|를|부터)?(먼저|미리|우선)(내|보내|입금|송금|이체|결제|넣)|(보험금|환급금|지원금|대출|돈)(을|를)?(받으려면|받기전에|받기위해|받게|타려면|나오게하려면)[^?]*(수수료|세금|비용|보증금|돈)[^?]*(내|보내|입금|송금|이체|넣))/;
/** 통장·카드를 남에게 넘기는 행동 */
const ACCOUNT_OBJ = /(통장(?!사본)|체크카드|현금카드|신용카드|직불카드|계좌|유심|공인인증|폰을|휴대폰을|핸드폰을)/;
const ACCOUNT_OUT = /(맡기|맡겨|빌려|빌리|넘겨|넘기|팔|팔아|택배|퀵|양도|대여|가지러|보관)/;
const LOAN = /(대출|저금리|대환|한도조회|신용등급(을|를)?올)/;
const AUTHORITY = /(검찰|검사|경찰|수사관|수사기관|금감원|금융감독원|금융위|국세청|세무서|법원|판사)/;
/** 그 밖에 이름을 대고 연락하는 사칭 (요구가 같이 있을 때만) */
const PRETEND = /(은행|우체국|보험사|보험회사|카드사|통신사|청구이음|이음이|공단|직원|상담원|택배|배송)(이|에서|직원|이라|라)/;
const MESSENGER = /((폰|휴대폰|핸드폰|전화기|액정)(이|가)?(고장|망가|깨져|깨졌|잃어|분실|물에|안돼|안되)|번호(가)?바뀌|새번호|임시번호|다른번호로(연락|문자)|문자로만연락)/;
const FAMILY = /(아들|딸|자식|자녀|손주|손자|손녀|며느리|사위|엄마|아빠|어머니|아버지|가족|조카|동생|언니|오빠|누나|형)/;
const EXPLICIT = /(사기|피싱|스미싱|보이스|사칭|해킹|수상|의심스러|이상한(문자|전화|링크|연락|사람|앱|메시지)|가짜(문자|전화|직원|사이트|앱))/;
const VISIT = /(집으로(찾아|온다|와서|가지러)|직접가지러|가지러온|가지러간|만나서(건네|전달|주|드려))/;
/** 본인이 가족에게 부탁하는 말('아들한테 … 해 달라고 해도 돼요?') — 남이 시킨 말로 세지 않는다 */
const ASK_FAMILY = /(아들|딸|자식|자녀|손주|손자|손녀|며느리|사위|가족|남편|아내)(한테|에게|더러|보고)[^?.]*?(해)?달라고(해도|할까|하면|하려|하고싶|해야)/;

/** 사기로 보이는 질문인가. 아니면 null */
export function scamOf(question: string): ScamHit | null {
  const s = squash(question);
  if (!s) return null;
  const reported = REPORTED.test(s.replace(ASK_FAMILY, "")) || CONTACT.test(s);
  const asks = reported || PERMISSION.test(s);
  const acts = new Set<ScamAct>();

  if (EXPLICIT.test(s)) acts.add("explicit");
  if (LINK.test(s) && (LINK_VERB.test(s) || reported)) acts.add("link");
  if (QR.test(s)) acts.add("qr");
  if (REMOTE.test(s)) acts.add("remote");
  // 앱 설치는 남이 시켰을 때만 ('청구이음 앱을 깔아야 해요?'·'아들한테 깔아 달라고 해도 돼요?'는 보통 질문)
  if (APP.test(s) && INSTALL.test(s) && reported) acts.add("install");
  if ((SECRET.test(s) || SECRET_DIGITS.test(s)) && DISCLOSE.test(s)) acts.add("secret");
  if (IDCARD.test(s) && /(사진|찍|보내|넘겨|넘기|맡기|맡겨|빌려|알려|달라|달래|복사|스캔)/.test(s) && asks) acts.add("idcard");
  // 돈을 먼저 내라는 말·돈을 보내라는 말은 남이 시켰을 때만 ('서류 발급 수수료를 먼저 내야 하나요?'는 보통 질문)
  if (MONEY_STRONG.test(s) || ((PREPAY.test(s) || (MONEY.test(s) && MONEY_OUT.test(s))) && reported)) acts.add("money");
  if (ACCOUNT_OBJ.test(s) && ACCOUNT_OUT.test(s) && (asks || /(택배|퀵|빌려|팔)/.test(s))) acts.add("account");
  if (LOAN.test(s) && (reported || /(해준|해줄|해드|받으라|받으래)/.test(s))) acts.add("loan");
  if (AUTHORITY.test(s) && reported) acts.add("authority");
  if (MESSENGER.test(s) && (reported || FAMILY.test(s))) acts.add("messenger");
  if (VISIT.test(s) && (MONEY.test(s) || ACCOUNT_OBJ.test(s) || IDCARD.test(s))) acts.add("money");
  // 이름을 대고 연락해 무언가를 요구하는 말 — 요구가 위의 어느 갈래에도 들지 않았어도 건다 (예: 우체국 직원이라며 만나자고)
  if (!acts.size && PRETEND.test(s) && reported && (SECRET.test(s) || IDCARD.test(s) || MONEY_OUT.test(s) || ACCOUNT_OBJ.test(s) || LINK.test(s) || APP.test(s))) {
    acts.add("explicit");
  }
  return acts.size ? { acts: [...acts] } : null;
}

/** 고정 경고 — 어느 사기 질문에도 끝에 붙인다 (PLAN A01). 실제 알림톡·문자를 도입하면 이 문장과 발신 규칙을 함께 고친다 (critic C08) */
export const SCAM_FIXED = "청구이음은 문자로 링크를 보내지 않아요. 누르지도, 돈을 보내지도 마세요. 이상하면 112나 금융감독원 1332에 물어보세요.";

/** 갈래별 '하지 마세요' 한 문장 */
const ACT_LINE: Record<ScamAct, string> = {
  link: "그 링크나 주소는 누르지 마세요.",
  qr: "그 QR코드는 찍지 마세요.",
  install: "모르는 앱이나 프로그램은 설치하지 마세요.",
  remote: "원격으로 휴대전화를 보게 해 주는 프로그램은 설치하지 마세요.",
  secret: "비밀번호·인증번호·카드번호 같은 번호는 누구에게도 알려 주지 마세요. 청구이음과 이음이는 이런 것을 절대 묻지 않아요.",
  idcard: "신분증이나 통장 사진은 보내지 마세요.",
  money: "돈은 보내지 마시고, 다른 계좌로 옮기지도 마세요.",
  account: "통장이나 카드는 맡기지도 빌려주지도 마세요.",
  loan: "전화나 문자로 오는 대출 권유에는 응하지 마세요.",
  authority: "검찰·경찰·금융감독원은 전화로 돈을 옮기라고 하거나 개인정보를 묻지 않아요.",
  messenger: "가족이라며 휴대전화가 고장 났다고 하면, 그 가족의 원래 번호로 직접 전화해서 먼저 확인하세요.",
  explicit: "",
};
const ORDER: ScamAct[] = ["secret", "idcard", "link", "qr", "install", "remote", "money", "account", "loan", "authority", "messenger", "explicit"];

/** 사기 경고 답 — '사기일 수 있으니' + 갈래별 '하지 마세요'(많아야 둘) + 고정 경고 */
export function scamReply(hit: ScamHit): string {
  const lines = ORDER.filter((a) => hit.acts.includes(a)).map((a) => ACT_LINE[a]).filter(Boolean).slice(0, 2);
  return ["사기일 수 있으니 조심하세요.", ...lines, SCAM_FIXED].join(" ");
}
