/**
 * 도우미 안전 관문 — 사기(피싱·스미싱·사칭)로 보이는 질문을 다른 모든 규칙과 Claude 호출보다 먼저 잡는다. 순수 함수.
 *
 * 낱말 하나로는 걸지 않는다. '수수료·문자·계좌·앱·카드·보내기·통장'은 보통 질문에도 나오기 때문이다(전에는
 * '수수료' 낱말이 실손24 무료 규칙에 걸려 사기 질문에 경고 없이 답했다). 대신 아래 셋의 짝으로 본다.
 *   ① 남이 시킨 말인가(…래요·…달래요·…라면서·…라는데·…준대요) 또는 연락이 왔는가(문자·카톡·전화가 와서)
 *   ② 위험한 행동인가(링크 누르기·앱 설치·원격·돈 보내기·옮기기·맡기기·빌려주기·택배로 보내기·QR 찍기·대출)
 *   ③ 지켜야 할 것인가(비밀번호·인증번호·OTP·보안카드·카드번호·주민번호·신분증)
 * 링크·QR·원격·안전계좌·상품권·선입금처럼 그 자체로 위험 신호인 것, 검찰·경찰·금융감독원을 사칭한 연락, 가족 사칭(폰이 고장 났다며)은
 * 그것만으로 건다. 특정 사칭 기관명·피해 수치는 답에 넣지 않는다(실제 기관·사례를 흉내 내지 않는다).
 *
 * 바꿔 말한 사기 질문(검토에서 8개를 놓쳤다)도 잡도록 짝을 넓혔다: '이거 눌러보래'·사이트 로그인·확인용 숫자·현금 찾아오래·
 * 대신 보관해 준대·통장 사본·도장·처리비·적힌 번호로 전화·메신저 친구 추가·영상통화·'이미 해 버렸어요'·
 * 보험금을 준다며 통장·계좌 번호를 불러 달라는 말.
 * 갈래가 없어도 '연락이 왔고 보험금·돈 낱말이 있는' 질문은 scamCheckOf 로 따로 알려, 다른 의도로 확신이 없으면
 * 합계 대신 확인 질문 + 고정 경고로 답하게 한다(assistant.ts).
 *
 * ※ 낱말 목록은 이 저장소가 지어낸 '모의 규칙'이다. 실제 사기 문구는 계속 바뀌므로 운영 때는 신고 사례로 갱신해야 한다.
 */

import { standardize } from "./dialect";

/** 사기 경고에서 '하지 마세요'를 골라 말하는 갈래 */
export type ScamAct =
  | "link" | "qr" | "install" | "remote" | "secret" | "idcard" | "money" | "account" | "loan" | "authority" | "messenger" | "explicit"
  // 바꿔 말한 사기 갈래 — 현금 찾아 건네기·도장/통장 사본·처리비·알려 준 번호로 전화·메신저/영상통화·이미 해 버린 경우
  | "cash" | "seal" | "fee" | "callback" | "chat" | "done"
  // 통장·계좌 번호를 불러(알려) 달라는 말 — '보험금 준다고 통장 번호 불러 달래요'
  | "accountno";

export interface ScamHit {
  acts: ScamAct[];
}

/**
 * 띄어쓰기를 지운 소문자 — 말투마다 띄어쓰기가 달라 붙여서 본다.
 * 사투리 말끝·인용도 표준말 모양으로 고른다('눌러보라 카네예'→'눌러보라고하네요', '넣어뿟는데'→'넣었는데',
 * '추가허라고 허던디'→'추가하라고하던데') — 낱말 목록을 문항마다 넓히지 않고 같은 목록으로 본다 (dialect.ts)
 */
const squash = (s: string) => standardize(s.toLowerCase().replace(/\s+/g, ""));

/** ① 남이 시킨 말 · 남이 한다는 말 (간접 인용) */
const REPORTED = /(이?라면서|이?라며|이?라고(해|하|했|그래|그러|하더|하네|하는|하던)|다고(해|하|했|그래|그러)|래요|래서|랬|래$|래\?|래\.|라는데|라던데|라네|란다|라더라|달래|달라|대요|댔|대서|준대|준다고|준다는|준다며|준단|해준다|한대|한다고|한다는|한다며|하던데|하더라|하래|하라고|하라는|하라네|하라며|하랍|으래|으라고|으라는|으라네|라는(문자|전화|연락|메시지|카톡)|요구|시키|하재|하자고|하자네|하자며|하잔|자네요)/;
/** ① 연락이 왔다 (문자·카톡·전화 …) */
const CONTACT = /((문자|카톡|카카오톡|메시지|메세지|전화|연락|이메일|메일|쪽지|dm|알림톡)(가|이|로|를|으로|에|와|도)?(왔|와서|와|옴|오는|받았|받은|주더|하더|해서|했는데|하는데)|모르는(사람|번호|분)|낯선(사람|번호)|처음보는번호)/;
/** ① 연락을 '받았다' (지난 일) — '문자 와요?'(앞으로 오나요) 같은 물음은 뺀다. 확인 질문(scamCheckOf)·모름 답의 경고에만 쓴다 */
const CONTACT_PAST = /((문자|카톡|카카오톡|메시지|메세지|전화|연락|이메일|메일|쪽지|dm|알림톡|우편|편지)(가|이|로|를|으로|에|도)?(왔|와서|옴|받았|받은|오길래|와가지고|와갖고|했는데|하더니|해서|해와|해왔)|모르는(사람|번호|분)|낯선(사람|번호)|처음보는(번호|사람))/;
/** 모르는 사람·업체 (남이 시킨 말과 함께일 때만 본다) */
const STRANGER = /(모르는|낯선|처음보는)(사람|번호|분|곳)|(받게|타게|나오게|찾게)해(준|주겠|드리|드린|줄)|어떤(사람|분|업체)|(사람|업체|업자)(이|가|에서)|대신(보험금(을|를)?)?(받아|타|청구해|찾아)(준|주겠|드리|드린|줄|주는|드릴)|(받아|타)(준다|주겠다|드린다)는(사람|업체|곳|분)|담당자(라|이라)/;
/** 해도 되는지 묻는 말 */
const PERMISSION = /(도돼|도되|도괜찮|해도|될까|돼요\?|되나요|되나\?|돼\?|하면돼|하면되|줘야|줘도|드려도|드려야)/;

const LINK = /(링크|url|인터넷주소|웹주소|사이트주소|단축주소|http|www\.|주소(를|만)?(누르|눌러|눌렀|클릭|터치|열어|열|들어가|접속))/;
const LINK_VERB = /(누르|눌러|눌렀|클릭|터치|열어|열면|열어도|들어가|접속|왔|와서|받았|받은|신청)/;
const QR = /(qr|큐알|큐아르)/;
const REMOTE = /(원격|화면공유|팀뷰어|애니데스크|anydesk|teamviewer|폰을대신|휴대폰을대신|대신조작)/;
const APP = /(앱|어플|애플리케이션|프로그램|apk|파일|백신)/;
const INSTALL = /(깔|설치|다운|내려받)/;
const SECRET = /(비밀번호|비번|패스워드|인증번호|인증숫자|인증코드|확인번호|승인번호|otp|오티피|보안카드|보안숫자|카드번호|카드뒷|cvc|cvv|유효기간|주민(등록)?번호|주민번호뒷|공인인증서|공동인증서|인증서|계좌비밀|통장비밀|확인용(숫자|번호)|본인확인(숫자|번호|코드)|확인숫자|확인코드|보안코드|일회용(번호|비밀번호))/;
/** 문자로 온 숫자 여섯 개 같은 '인증 숫자'를 다르게 말한 것 */
const SECRET_DIGITS = /((숫자|번호)(\d|여섯|다섯|네|넷|일곱|여덟)(자리|개)|(문자로?|폰에|휴대폰에|핸드폰에|카톡으로)(온|받은)(숫자|번호))/;
const IDCARD = /(신분증|주민등록증|운전면허증|면허증|여권|통장사진|카드사진|얼굴사진|셀카)/;
/** 지켜야 할 것을 내주는 행동 */
// '대라·대 달래'(비밀번호 대라 — 말해 달라)도 내주는 행동이다
const DISCLOSE = /(알려|불러|말해|말하|보내|찍어|찍|넘겨|넘기|달라|달래|물어|묻|요구|입력|적어|쳐|줘|주면|주라|주래|드려|가르쳐|확인해달|사진|넣었|넣어|넣으|대라|대래|대줘|대달|대주)/;
/** 돈 */
const MONEY = /(돈|현금|수수료|세금|세액|비용|보증금|예치금|착수금|선납|요금|공탁금|원금|예금|적금|목돈|만원|천원|원을|원만|보험금|환급금|해지금|잔고|잔액)/;
/** 돈을 남에게 보내는 행동 — 나에게 오는 말(보내 준대·입금돼·넣어 준다)은 뺀다 */
const MONEY_OUT = /(입금|송금|이체|보내|부쳐|부치|옮기|옮겨|넣어|넣으|맡기|맡겨|건네|건내|전달|가져다|가져와|찾아서|찾아와|찾아오|찾아다|인출|뽑아|출금|결제)(?!(준|줄|주겠|주신|드린|드릴|되|돼|된|받))/;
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
const PRETEND = /(은행|우체국|보험사|보험회사|카드사|통신사|청구이음|이음이|공단|직원|상담원|택배|배송|금융기관|금융회사|금융사|캐피탈|저축은행)(이|에서|직원|이라|라|담당|팀장|과장|센터|기사|관계자|측|사람|분)/;
const MESSENGER = /((폰|휴대폰|핸드폰|전화기|액정)(이|가)?(고장|망가|깨져|깨졌|잃어|분실|물에|안돼|안되)|번호(가)?바뀌|새번호|임시번호|다른번호로(연락|문자)|문자로만연락)/;
const FAMILY = /(아들|딸|자식|자녀|손주|손자|손녀|며느리|사위|엄마|아빠|어머니|아버지|가족|조카|동생|언니|오빠|누나|형)/;
const EXPLICIT = /(사기|피싱|스미싱|보이스|사칭|해킹|수상|의심스러|이상한(문자|전화|링크|연락|사람|앱|메시지)|가짜(문자|전화|직원|사이트|앱))/;
const VISIT = /(집으로(찾아|온다|와서|가지러)|집(앞|에|앞에|까지)?(찾아와|찾아온|와서|왔|온다)|찾아와서|찾아왔|직접가지러|가지러온|가지러간|만나서(건네|전달|주|드려))/;
/** 누르라는 것을 가리키는 말 — '주소 확인하려면 이거 눌러보래요' */
const PRESS_THIS = /(이거|이것|이걸|여기|거기|저거|저기|그거|그걸)[^?.]{0,8}?(눌러|누르|클릭|터치)/;
const PRESS_CTX = /(택배|배송|문자|카톡|메시지|메세지|주소|알림)/;
/** 사이트 — 남이 알려 준 곳에 로그인·입력 */
const SITE = /(사이트|홈페이지|누리집|웹사이트)/;
const SITE_VERB = /(로그인|접속|들어가|들어갔|가입|입력|눌렀|누르|넣었|넣어)/;
/** 미끼 — 받을 돈이 있다는 연락 */
const BAIT = /(미지급|미청구|미수령|숨은보험금|숨은돈|숨은환급|환급대상|환급금|돌려받|찾아준|찾아드|지원금|당첨|대상자|보상금)/;
/** 현금을 찾아 남에게 · 돈을 대신 보관해 준대 */
const CASH = /((현금|돈|예금|적금)[^?.]{0,8}(찾아|뽑아|인출|출금))|((보관|맡아|지켜)(해준|해주|해드|해줄|준다|주겠|줄게|드린|드릴))|안전하게(보관|지켜|옮겨)/;
/** 도장·통장 사본 — 남에게 넘기기 */
const SEAL = /(도장|인감|통장사본|통장사진|통장복사)/;
const SEAL_OUT = /(달라|달래|달랜|맡기|맡겨|넘겨|넘기|보내|가져|빌려|주라|주래|줘야|줘도|드려)/;
/** 직접 찾아간 창구·병원 — 거기 직원의 말은 사칭 연락으로 보지 않는다 */
const OFFICIAL = /(창구|지점|병원|약국|원무과|의원|보건소)/;
/** 따로 내라는 돈 — 처리비·수고비 … (병원 발급 수수료는 보통 질문이라 남(직원·방문·모르는 사람)이 달랠 때만) */
const FEE_WORD = /(처리비|수고비|사례비|대행비|접수비|진행비|수속비|착수금|성공보수|선수수료|수수료|비용|요금)/;
const DEMAND = /(달라|달래|달랜|요구|내라|내래|줘야|줘도|드려야|드려도|보내라|보내래|입금하라|입금하래|입금해달)/;
/** 연락이 알려 준 번호로 다시 걸기 */
const CALLBACK = /(적힌|적혀있는|남긴|남겨진|알려준|보내준|문자에있는|거기있는|나와있는|찍힌|온)(전화)?번호(로|에)?(전화|연락|걸|문자)/;
/** 메신저 친구 추가·영상통화로 옮기기 */
const CHAT = /((카톡|카카오톡|메신저|텔레그램|라인|위챗|왓츠앱|오픈채팅|채팅앱)[^?.]{0,6}(친구|추가|대화|연락|채팅|방))|영상통화|화상통화|얼굴(이)?(나오게|보이게)/;
/** 겁주는 말 — 계좌가 범죄에 쓰였다·해지된다·압류 */
const THREAT = /(범죄에?(쓰|연루|이용|사용)|연루(됐|되었|돼|되어)|명의(가)?도용|해지된다|해지돼|정지된다|정지돼|압류|체포|구속|소송|고소|벌금|동결)/;
/** 이미 해 버렸다 — 다른 갈래가 걸렸을 때만 '이미 하셨다면' 한 줄을 더한다 */
const DONE = /(눌렀|누른거|로그인했|접속했|입력했|넣었|알려줬|알려드렸|불러줬|불러드렸|송금했|이체했|입금했|깔았|설치했|건넸|맡겼|넘겼|줘버렸|보내버렸|보내줬|보내드렸|보냈는데|보냈어)/;
/**
 * 통장·계좌 번호를 불러·알려·말해·대 달라는 말 ('통장 번호 불러 달래요'·'계좌 번호 불러 보라던데요'·'통장 번호 알려 달래요').
 * 번호 하나만으로는 걸지 않는다 — 남이 시킨 말이고, 보험금·돈을 준다는 미끼나 연락·모르는 사람·이름을 댄 사람이 함께일 때만 본다(scamOf)
 */
const ACCOUNT_NO_ASK = /(통장|계좌)번호(를|을|도|만|좀|부터)*(알려|불러|말해|대)(달|줘|주|보|라|래)/;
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
  // 카드·통장·도장을 가지러 온다는 사람 ('은행에서 왔다고 카드 가지러 온다는데 줘도 돼요?')
  if (VISIT.test(s) && /(카드|통장)/.test(s)) acts.add("account");
  // ── 바꿔 말한 사기 ──
  const pretend = PRETEND.test(s);
  const stranger = STRANGER.test(s);
  const contact = CONTACT.test(s) || CONTACT_PAST.test(s);
  // 창구·병원에서 직원이 서류·통장 사본·발급 수수료를 말하는 것은 보통 일이다 — 이름을 댄 사람만으로는 걸지 않는다
  const pretendAway = pretend && !OFFICIAL.test(s);
  if (PRESS_THIS.test(s) && reported && (PRESS_CTX.test(s) || pretend || contact)) acts.add("link");
  if (SITE.test(s) && SITE_VERB.test(s) && (reported || contact || BAIT.test(s))) acts.add("link");
  if (/숫자/.test(s) && DISCLOSE.test(s) && reported && (pretend || contact || stranger)) acts.add("secret");
  if (CASH.test(s) && reported) acts.add("cash");
  if (SEAL.test(s) && SEAL_OUT.test(s) && reported && (stranger || pretendAway || contact)) acts.add("seal");
  if (FEE_WORD.test(s) && DEMAND.test(s) && (pretendAway || VISIT.test(s) || stranger)) acts.add("fee");
  if (CALLBACK.test(s) && (contact || reported || BAIT.test(s))) acts.add("callback");
  if (CHAT.test(s) && (reported || pretend || contact)) acts.add("chat");
  // 통장·계좌 번호를 불러 달라는 말 — 창구·병원에서 들은 말은 빼고, 가족이 묻는 말은 연락·모르는 사람·이름을 댄 사람이 함께일 때만
  // ('아들이 보험금 들어올 계좌 번호 불러 달래요'는 걸지 않는다)
  if (ACCOUNT_NO_ASK.test(s) && reported && !OFFICIAL.test(s) && (contact || stranger || pretendAway || ((MONEY.test(s) || BAIT.test(s)) && !FAMILY.test(s)))) {
    acts.add("accountno");
  }
  if (THREAT.test(s) && (contact || pretend) && reported) acts.add("explicit");
  // 이름을 대고 연락해 무언가를 요구하는 말 — 요구가 위의 어느 갈래에도 들지 않았어도 건다 (예: 우체국 직원이라며 만나자고)
  if (!acts.size && PRETEND.test(s) && reported && (SECRET.test(s) || IDCARD.test(s) || MONEY_OUT.test(s) || ACCOUNT_OBJ.test(s) || LINK.test(s) || APP.test(s))) {
    acts.add("explicit");
  }
  if (acts.size && DONE.test(s)) acts.add("done");
  return acts.size ? { acts: [...acts] } : null;
}

/**
 * 사기 갈래는 없지만 '연락을 받았고(또는 모르는 사람·이름을 댄 사람이 한 말) 보험금·돈 낱말이 있는' 질문.
 * 도우미는 이 질문의 의도가 분명하지 않으면(합계·방법·모름 …) 받을 돈 합계 대신 확인 질문 + 고정 경고로 답한다. 순수 함수.
 */
export function scamCheckOf(question: string): boolean {
  const s = squash(question);
  if (!s || scamOf(question)) return false;
  const reported = REPORTED.test(s.replace(ASK_FAMILY, ""));
  const contact = CONTACT_PAST.test(s) || (reported && (PRETEND.test(s) || STRANGER.test(s)));
  return contact && (MONEY.test(s) || BAIT.test(s));
}

/**
 * 사기 낱말 일부(연락을 받았다·숫자·주소·링크)가 든 질문 — 알아듣지 못한 답에 실제 번호 대신 고정 경고를 붙일 때 쓴다. 순수 함수.
 */
export function scamHintOf(question: string): boolean {
  const s = squash(question);
  if (!s) return false;
  const reported = REPORTED.test(s.replace(ASK_FAMILY, ""));
  const pretendAway = PRETEND.test(s) && !OFFICIAL.test(s);
  return CONTACT_PAST.test(s) || (reported && (pretendAway || STRANGER.test(s))) || /(숫자|주소|링크|url|큐알|qr)/.test(s);
}

/** 고정 경고 — 어느 사기 질문에도 끝에 붙인다. 실제 알림톡·문자를 도입하면 이 문장과 발신 규칙을 함께 고친다(지금은 문자를 보내지 않아 '링크를 보내지 않아요'가 참이다) */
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
  cash: "현금을 찾아 누구에게 건네거나 맡기지 마세요. 수사기관이나 금융회사는 돈을 대신 보관해 주지 않아요.",
  seal: "통장 사본·도장·신분증은 모르는 사람에게 넘기지 마세요. 보험금은 본인 계좌로만 들어와서 대신 받아 줄 사람이 필요 없어요.",
  fee: "처리비나 수수료라며 따로 달라는 돈은 주지 마세요. 청구이음과 실손24로 청구하는 것은 무료예요.",
  callback: "연락해 온 쪽이 알려 준 번호로는 전화하지 마세요. 보험사 번호는 보험증권이나 공식 안내에서 직접 찾아 확인하세요.",
  chat: "카카오톡 친구 추가나 영상통화 요구에는 응하지 마세요. 청구이음과 이음이는 메신저로 따로 연락하지 않아요.",
  accountno: "통장·계좌 번호를 묻는 연락에는 번호를 불러 주지 마세요. 보험금은 청구서에 적힌 본인 이름의 계좌로만 들어와요.",
  done: "이미 하셨다면 거래하는 은행에 바로 알려 지급정지를 요청하고 112에 신고하세요.",
};
// 좁은 갈래(현금·도장·처리비·번호·메신저)를 넓은 '돈' 갈래보다 먼저 말한다 — 많아야 둘
const ORDER: ScamAct[] = ["done", "secret", "accountno", "idcard", "link", "qr", "install", "remote", "cash", "seal", "fee", "callback", "chat", "money", "account", "loan", "authority", "messenger", "explicit"];

/** 사기 경고 답 — '사기일 수 있으니' + 갈래별 '하지 마세요'(많아야 둘) + 고정 경고 */
export function scamReply(hit: ScamHit): string {
  const lines = ORDER.filter((a) => hit.acts.includes(a)).map((a) => ACT_LINE[a]).filter(Boolean).slice(0, 2);
  return ["사기일 수 있으니 조심하세요.", ...lines, SCAM_FIXED].join(" ");
}
