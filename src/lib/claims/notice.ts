/**
 * 알림 문구 규칙 — 청구이음의 알림에는 링크·단축 주소·전화번호·계좌번호·주민등록번호를 넣지 않는다.
 *
 * 까닭: 어르신께 '청구이음 알림에는 누를 주소도, 걸 번호도, 계좌번호도 없어요 — 있으면 사칭이에요'라고 한 줄로 알려 드릴 수 있어야 한다.
 * 알림은 '청구이음을 직접 열어 확인해 주세요'로 끝낸다. 화면 이동(href)은 앱 안의 경로라 알림 글이 아니다.
 * 가린 번호(010-****-5678, 7014**-02-***123)도 번호로 본다 — 숫자 모양만 보고도 헷갈리지 않게.
 * 실제 알림 채널(알림톡·문자)을 붙이면 발신 규칙과 이 검사를 함께 고친다.
 *
 * claims 의 알림은 모두 이 파일의 notify 를 거친다. 규칙을 어긴 글은 개발·시험에서는 오류로 멈추고(고치라고), 운영에서는 그 글을 보내지 않고
 * 안전한 문구로 바꿔 보낸다(경고 기록은 남긴다 — 전에는 운영에서 기록만 남기고 그대로 보냈다).
 *
 * 검사는 정규화한 글로 한다 — NFKC(전각 숫자·괄호), 대시·밑줄(– — _ 등)을 '-'로, 공백 여러 칸을 한 칸으로,
 * 한글로 적은 숫자 세 자 이상('공일공')을 숫자로. 사람이 고친 병원 이름(등록 기관에 풀리지 않은 이름)은 알림에 옮기지 않는다 — noticeName.
 */
import { notify as coreNotify } from "../core";

/** 주소의 꼬리 (일반·국가·사칭 문자에 흔한 새 꼬리) */
const TLDS = [
  "com", "net", "org", "kr", "co", "io", "me", "ly", "app", "link", "info", "biz", "site", "xyz", "shop", "page", "to", "gl",
  "top", "vip", "bond", "cc", "cn", "ru", "tk", "ml", "ga", "cf", "gq", "icu", "club", "online", "store", "live", "life", "fun", "buzz",
  "cyou", "sbs", "cfd", "click", "work", "art", "ink", "best", "pro", "mobi", "asia", "tv", "us", "uk", "jp", "kim", "one", "win", "today",
  "help", "support", "pay", "money", "bank", "finance", "kakao", "naver", "dev", "ai", "ws", "su",
].join("|");

const RULES: { re: RegExp; what: string; keep?: (hit: string) => boolean }[] = [
  { re: /https?:\/\/|\bwww\.|\btel:|\bsms:/gi, what: "링크" },
  // 도메인 모양 (bit.ly/…, claim-ieum.app …, x.top …) — 금액의 소수점(1.5)이나 '…요.'와 헷갈리지 않게 영문 꼬리를 본다.
  // 꼬리 목록이 좁아 claim-ieum.top 같은 꼬리가 빠졌다 — 사칭 문자에 흔한 꼬리까지 넓히고, 꼬리가 무엇이든 뒤에 경로('/')가
  // 붙은 주소와 한글 꼬리(.한국·.닷컴·.닷넷)도 잡는다. 꼬리를 모두 잡지 않는 것은 소스의 글 조각(first.left 같은 이름)과 헷갈리지 않게다
  { re: new RegExp(`(?<![a-z0-9-])[a-z0-9][a-z0-9-]*\\.(?:${TLDS})(?![a-z0-9])`, "gi"), what: "주소" },
  { re: /(?<![a-z0-9-])[a-z0-9][a-z0-9-]*\.[a-z]{2,}\//gi, what: "주소" },
  { re: /[가-힣a-z0-9-]+\.(?:한국|닷컴|닷넷)/gi, what: "주소" },
  // 휴대전화·지역번호 (가린 것 포함)
  { re: /(?<![\d-])0\d{1,2}[-.\s]?[\d*]{3,4}[-.\s]?[\d*]{4}(?![\d-])/g, what: "전화번호" },
  // 대표번호 (1588-1900 · 1588 1900 · 15881900)
  { re: /(?<![\d-])1[5-9]\d{2}[-.\s]?\d{4}(?![\d-])/g, what: "전화번호" },
  // 숫자를 한 자씩 띄어 쓴 번호 (0 1 0 1 2 3 4 5 6 7 8) — 숫자 여덟 자 이상이 한 칸씩 떨어져 이어지면 번호로 본다
  { re: /(?<![\d-])\d(?:[\s.\-·]\d){7,}(?![\d])/g, what: "전화번호" },
  // 계좌번호: 가린 번호(7014**-02-***123)
  { re: /\d+\*+[\d*-]*|\*+\d+/g, what: "계좌번호(가린 번호 포함)" },
  // 계좌번호: 하이픈으로 이은 세 묶음 이상의 숫자이고 숫자가 10자리 이상(110-123-456789). 날짜(2024-01-12, 8자리)는 아니다
  { re: /(?<![\w-])\d{2,6}(?:-\d{2,8}){2,3}(?![\w-])/g, what: "계좌번호", keep: (hit) => hit.replace(/\D/g, "").length >= 10 },
  // 주민등록번호
  { re: /(?<!\d)\d{6}-?[1-4]\d{6}(?!\d)/g, what: "주민등록번호" },
];

/** 한글로 적은 숫자 (전화번호를 '공일공-…'처럼 적어 검사를 피하는 것을 막으려고) */
const KO_DIGIT: Record<string, string> = { 공: "0", 영: "0", 일: "1", 이: "2", 삼: "3", 사: "4", 오: "5", 육: "6", 칠: "7", 팔: "8", 구: "9" };

/**
 * 검사용 정규화: NFKC(전각 숫자·괄호·점) · 대시·밑줄·물결 모양을 '-'로 · 공백 여러 칸을 한 칸으로.
 * digits 이면 한글 숫자 세 자 이상이 이어진 곳('공일공', '일오팔팔')을 숫자로 바꾼다 — 보통 글('이순돌', '일요일')은 두 자 이하라 그대로다.
 * 한 자씩 띄어 쓴 것('공 일 공 일 이 삼 사 …', '공·일·공')도 잇는다: 한글 숫자 사이에 공백·대시·가운뎃점·쉼표·점이
 * 두 자까지 끼어도 한 덩이로 보고, 덩이 안의 사이 글자를 지워 숫자만 남긴다('공일공 일이삼사 오육칠팔' → '01012345678').
 * 한 덩이가 세 자 이상일 때만이라 '제일 이비인후과'·'오 일 정형외과'(두 자) 같은 보통 글은 그대로다.
 * 저장하는 값(병원 이름)에는 digits 없이 쓴다
 */
export function normalizeText(text: string, digits = false): string {
  let s = String(text ?? "").normalize("NFKC")
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D_~\u301C]/g, "-")
    .replace(/[\s\u00A0\u3000]+/g, " ")
    .trim();
  if (digits) {
    s = s.replace(/[공영일이삼사오육칠팔구](?:[\s\-·.,]{0,2}[공영일이삼사오육칠팔구]){2,}/g, (m) => m.replace(/[^공영일이삼사오육칠팔구]/g, "").replace(/./g, (ch) => KO_DIGIT[ch] ?? ch));
  }
  return s;
}

/** 알림 글이 규칙을 어기면 무엇을 어겼는지(예: '링크: https://'), 지키면 null. 정규화한 글로 본다 */
export function noticeProblem(text: string): string | null {
  const s = normalizeText(text, true);
  for (const { re, what, keep } of RULES) {
    for (const m of s.matchAll(re)) if (!keep || keep(m[0])) return `${what}: ${m[0]}`;
  }
  return null;
}

/**
 * 알림에 쓰는 병원 이름: 등록된 기관으로 정해진 건(hospitalId 가 있음)만 그 이름을, 아니면 '등록되지 않은 병원'.
 * 사람이 고치거나 사진에서 읽은 이름(자유 글)은 알림으로 옮기지 않는다 — 날짜와 함께 쓰면 어느 진료인지 알 수 있다
 */
export const UNREGISTERED_NAME = "등록되지 않은 병원";
export const noticeName = (c: { hospitalId: string | null; hospitalName: string }): string => (c.hospitalId ? c.hospitalName : UNREGISTERED_NAME);

/** 운영에서 규칙을 어긴 알림 글 대신 보내는 글 */
const SAFE_TITLE = "청구이음에 새 알림이 있어요";
const SAFE_BODY = "자세한 내용은 청구이음을 열어 확인해 주세요. 청구이음 알림에는 링크·전화번호·계좌번호를 넣지 않아요.";

// ── 사람이 고친 병원 이름의 검사 (고친 이름이 화면·도우미로 옮겨 가 '안내'처럼 읽히지 않게) ──

/** 사람이 고친 병원 이름의 길이 상한 (모의 규칙 — 등록부의 가장 긴 이름보다 넉넉히) */
export const EDITED_NAME_MAX = 30;
/**
 * 이어 쓴 숫자 한 덩이의 상한 (모의 규칙 — '365'·'1004'·'24시' 같은 이름은 되고 전화·계좌번호 모양은 안 되게).
 * 한 덩이는 한글 글자나 영문 낱말(두 자 이상)로 끊기지 않고 이어진 숫자다 — 사이에 공백·대시·괄호·영문 한 글자가 끼어도 한 덩이로 센다.
 * 한글로 적은 숫자 덩이('공일공')와, 숫자가 섞인 영문 토막에서 숫자처럼 보이는 글자('O1O IZ34 S67B'의 O·I·Z·S·B)도 숫자로 센다
 */
export const EDITED_NAME_DIGITS_MAX = 4;
/** 이름 전체 숫자의 상한 (모의 규칙 — '24시 365 의원'(5자)은 되고, 한글 글자로 끊어 쓴 번호('010 가 1234')는 안 되게. 일곱 자부터 전화번호가 된다) */
export const EDITED_NAME_DIGITS_TOTAL_MAX = 6;
/** 허용 글자: 한글·영문·숫자·공백·괄호·가운뎃점 (NFKC 뒤) */
const NAME_CHARS = /^[가-힣A-Za-z0-9 ()·]+$/;
/**
 * 병원 이름에 있을 까닭이 없는 지시·돈 낱말 (사칭 문자의 단골). 띄어쓰기까지 지운 글에서 찾는다 — '보 험 금'·'계 좌 로'처럼 한 자씩 띄어 써도 막힌다.
 * 여기에는 앞뒤 두 낱말이 만나 생기기 어려운 낱말만 둔다(아래 NAME_WORDS_SPACED 와 나눈 까닭).
 * '안내'·'이음'은 넣지 않는다 — 편안내과·이음이비인후과처럼 실제 병원 이름에 흔히 들어간다.
 * '드림'(드림 치과)·'명의'(명의 한의원)·'바람'(솔바람 한의원)·'라인'·'아이디'(병원 이름에 흔함)도 넣지 않는다.
 * 돈 받는 말(수령·지급·보상금·…앞으로)은 '가상안과 현금 수령 바람'·'돈은 아드님 앞으로' 같은 명사형 지시를 막으려고 넣었다.
 * 앞뒤 낱말이 만나기 쉬운 낱말(NAME_WORDS_SPACED)도 뒤에 조사·지시 말이 붙은 꼴('통장으로'·'송금해'·'전화로' …)은 여기서 본다 —
 * '따님통 장으로'처럼 낱말 사이를 옮겨 띄어도 막히고, '소통 장 내과'·'오송 금강 내과'·'대전 화이트치과'는 그대로다
 */
const NAME_WORDS = new RegExp([
  "계좌|입금|보험금|보상금|환급|수수료|연락처|카톡|카카오톡|링크|클릭|누르세요|받으세요|보내세요|하세요|주세요|십시오|청구이음|비밀번호|인증번호|도우미",
  "번호|넣어|넣으|불러|알려|연락|입력|접속|수령|지급|앞으로",
  "오픈채팅|채팅|텔레그램|위챗|왓츠앱|페이스북|메신저|보험사|님께|님한테|에게",
  "통장(?:으로|에|번호)|송금(?:해|하)|현금(?:으로|만)|전화(?:로|해|하|주|번호)|이체(?:해|하)|주소(?:로|를)|문자(?:로|를|해|하)",
].join("|"));
/**
 * 앞 낱말의 끝 글자와 뒤 낱말의 첫 글자가 만나 생기기 쉬운 지시 낱말 — 띄어쓰기를 지우면 '광주 소화기내과'가 '주소', '대전 화이트치과'가 '전화',
 * '아이 체형'이 '이체', '예담 당산'이 '담당', '소통 장 내과'가 '통장', '오송 금강'이 '송금', '광화문 자연치과'가 '문자', '서현 금강'이 '현금'이 된다.
 * 그래서 이 낱말은 공백으로 나눈 낱말마다 본다: 가운뎃점·괄호·기호만 지우고 공백은 남긴 글('통·장' → '통장', '(현)(금)' → '현금'),
 * 그리고 한 글자 낱말을 뒤 낱말에 붙인 글('통 장' → '통장', '현 금' → '현금').
 * '방문'은 진료 과목에 붙은 것('방문진료'·'방문간호' …)이면 그대로, '명의'는 '…명의로'이거나 사람 말 뒤('따님 명의')일 때만 본다(명의 한의원은 그대로).
 * '앞'도 사람 말 뒤('아드님 앞')일 때만 본다(앞산 정형외과는 그대로).
 * 한 낱말 안의 예외도 그대로 둔다: '민주소아과'의 '주소', '광화문자연치과'의 '문자', '청담당당치과'의 '담당'
 */
const NAME_WORDS_SPACED = new RegExp([
  "주소(?!아과|아청소년)|전화|이체|(?<!청)담당|통장|송금|문자(?!연)|현금|대리|한테",
  "방문(?!\\s?(?:진료|간호|재활|요양|목욕|치료|의료|약료|케어|클리닉))",
  "명의(?:로|으로|앞)|(?:아들|딸|따님|아드님|자녀|자식|남편|아내|며느리|사위|손자|손녀|가족|본인|님)\\s?(?:명의|앞)",
].join("|"));
/**
 * 문장으로 끝나는 낱말 — 병원 이름의 낱말은 '…요'·'…니다'·'…시오'·'…라고'로 끝나지 않는다.
 * 낱말 목록에 없는 지시·안내 말('…로 넣어요', '…해 드려요')도 문장 끝 모양으로 막는다. '좋아요'(좋아요 치과)는 이름에 쓰는 낱말이라 뺀다
 */
const NAME_SENTENCE = /(?:(?<!좋아)요|니다|시오|라고)(?=\s|$|[()·])/;
/**
 * 명사형 지시 끝말 — '딸 명의로 받기'·'아드님께 맡기기 바람'·'현금 찾아 둘 것'·'방문 예정'·'확인 요망'·'돈 찾기'.
 * '…기'는 지시에 쓰는 움직씨 줄기(받·맡기·보내·넣·부르·알리·전하·건네·드리)에 붙은 것만 본다 — 경기·향기·아기·온기 같은 이름은 그대로.
 * '찾기'·'하기'는 앞에 지시 대상(돈·현금·통장·카드·보험금·보상금·계좌·도장·인감, 실장·팀장·직원 같은 사람)이 있을 때만 본다 —
 * '보물찾기 소아과'·'사랑하기 내과'는 그대로다(이름 끝에 오면 아래 NAME_END 가 본다).
 * '바람'은 '…기 바람'·'…함 바람'만(솔바람 한의원은 그대로), '예정'·'요망'은 앞에 다른 낱말이 있고 낱말 끝에 올 때만, '것'은 낱말 끝에 올 때만
 */
const NAME_NOMINAL = new RegExp([
  "(?:받|맡|맡기|드리|보내|넣|부르|알리|전하|건네)기(?=\\s|$|[()·])",
  "(?:돈|현금|통장|카드|보험금|보상금|계좌|도장|인감|실장|팀장|과장|부장|직원|기사)(?:을|를|은|는|도)?\\s?(?:찾|하)기",
  "(?:기|함)\\s*바람(?=\\s|$|[()·])",
  "(?<=[가-힣]\\s?)(?:예정|요망)(?=\\s|$|[()·])",
  "[가-힣]\\s+것(?=\\s|$|[()·])",
].join("|"));
/**
 * 이름 끝의 지시 말 — 병원 이름은 '…바람'·'…함'·'…요망'·'…예정'·'…찾기'·'…하기'로 끝나지 않는다. 앞 낱말을 가리지 않고 막는다
 * ('가상안과 현금 수령 바람'·'가상안과 직원 방문함'·'가상안과 김실장 찾기'). 기호를 지운 글의 끝을 본다
 */
const NAME_END = /(?:바람|함|요망|예정|찾기|(?<=[가-힣])하기)$/;

/** 주소의 사이(공백 말고 'dot'·'닷'·'쩜'·'점')와 짧은 주소에 흔한 꼬리 */
const SPACED_TLD = "(?:ly|gl|co|to|me|io|kr|cc|gg|la|do|im|is|sh|st|so|top|xyz|com|net|org|link|site|app|shop|info|biz|vip|icu|club|online|kakao|naver|page)";
/** 'bit 닷 ly'·'abc dot xyz'·'smile 점 me' — 사이에 'dot·닷·쩜·점'을 넣은 주소는 언제나 막는다 */
const DOTTED_URL = new RegExp(`(?<![a-z0-9])[a-z0-9][a-z0-9-]*\\s*(?:dot|닷|쩜|점)\\s*${SPACED_TLD}(?![a-z0-9])`, "i");
/**
 * 공백만 둔 꼴('bit ly'·'naver me'·'claim ieum top')은 영어 낱말 병원 이름('Smile Me 치과'·'Medi Top 의원'·
 * 'Easy Do 한의원')과 모양이 같다 — 링크 표시가 하나 더 있을 때만 막는다: 짧은 주소·우리 이름에 흔한 첫 낱말(bit·naver·claim·ieum …),
 * 낱말로 쓰이지 않는 꼬리(ly·gl·kr·xyz·icu·naver·kakao), 뒤에 영문과 숫자가 섞인 경로 토막('3xYz').
 */
const SPACED_URL = new RegExp(`(?<![a-z0-9])([a-z0-9][a-z0-9-]*)\\s+(${SPACED_TLD})(?![a-z0-9])(?:\\s*\\/?\\s*([a-z0-9]+))?`, "gi");
const SHORT_HOST = /^(?:bit|bitly|tinyurl|naver|kakao|goo|han|me2|url|vo|ow|buly|cutt|shorturl|lnk|claim|ieum|claimieum|ieumclaim|ieum24|cheonggu|chunggu)$/i;
const WORDLESS_TLD = /^(?:ly|gl|kr|xyz|icu|naver|kakao)$/i;
const MIXED_TOKEN = /^(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{3,}$/i;
/** 붙여 쓴 짧은 주소 이름 ('bitly 3xYz') */
const SHORT_WORD = /(?<![a-z0-9])(?:bitly|tinyurl|cuttly|shorturl|naverme|me2do|hangl|googl)(?![a-z0-9])/i;
function spacedUrl(value: string): boolean {
  if (DOTTED_URL.test(value) || SHORT_WORD.test(value)) return true;
  for (const m of value.matchAll(SPACED_URL)) {
    if (SHORT_HOST.test(m[1]) || WORDLESS_TLD.test(m[2]) || (m[3] !== undefined && MIXED_TOKEN.test(m[3]))) return true;
  }
  return false;
}

/** 한글로 적은 숫자 — 사이에 글자 아닌 것(괄호·영문·숫자·공백 …)이 두 자까지 끼어도 한 덩이로 본다 ('공일)공일)이삼)…', '공x일x공') */
const KO_RUN_LOOSE = /[공영일이삼사오육칠팔구](?:[^가-힣]{0,2}[공영일이삼사오육칠팔구]){2,}/g;
/** 숫자처럼 읽히는 낱말 — 한글 숫자 음절과 고유어 수(하나·둘 …) */
const NUMBER_SYLLABLES = /[공영일이삼사오육칠팔구]|하나|둘|셋|넷|다섯|여섯|일곱|여덟|아홉/g;
/** 숫자처럼 읽히는 낱말 수의 상한 (모의 규칙 — '공일 가 공일 나 이삼 …'처럼 두 자씩 끊어 쓴 번호를 막으려고. 보통 이름은 다섯 개를 넘지 않는다) */
export const EDITED_NAME_NUMBER_WORDS_MAX = 5;

/**
 * 숫자처럼 읽히는 낱말의 수. 낱말마다 센다 — 병원 이름에 흔한 '이비인후'의 '이'와 낱말 끝의 '이'(어린이·아이·사랑이·오케이)는 세지 않는다
 * ('구미 오케이 사랑이 어린이 치과'는 셋)
 */
function numberWords(value: string): number {
  let n = 0;
  for (const word of value.split(/[^가-힣A-Za-z0-9]+/)) {
    const w = word.replace(/이비인후/g, "").replace(/(?<=[가-힣])이$/, "");
    n += (w.match(NUMBER_SYLLABLES) ?? []).length;
  }
  return n;
}

/** 이름에 든 숫자 — 모두 몇 자이고, 이어 쓴 가장 긴 덩이가 몇 자인가 (한글로 적은 숫자 덩이도 숫자로 센다. 덩이의 뜻은 EDITED_NAME_DIGITS_MAX) */
function digitsOf(value: string): { total: number; longest: number } {
  const s = normalizeText(value, true)
    .replace(KO_RUN_LOOSE, (m) => m.replace(/[^공영일이삼사오육칠팔구]/g, "").replace(/./g, (ch) => KO_DIGIT[ch] ?? ch))
    .replace(/[A-Za-z0-9]*\d[A-Za-z0-9]*/g, (t) => t.replace(/[Oo]/g, "0").replace(/[Il]/g, "1").replace(/[Zz]/g, "2").replace(/[Ss]/g, "5").replace(/B/g, "8"));
  const count = (t: string) => (t.match(/\d/g) ?? []).length;
  const pieces = s.replace(/(?<![A-Za-z0-9])[A-Za-z]{2,}(?![A-Za-z0-9])/g, "|").split(/[가-힣|]+/);
  return { total: count(s), longest: Math.max(0, ...pieces.map(count)) };
}

/**
 * 사람이 고친 병원 이름을 정규화하고 검사한다. 통과하면 저장할 값(정규화한 이름), 아니면 까닭을 던질 글.
 * 순서: 정규화(NFKC·공백·대시) → 알림 문구 규칙(한글 숫자까지 바꿔서) → 띄어 쓴 주소 → 지시 낱말·문장 끝·명사형 끝·이름 끝 → 허용 글자 → 숫자 수 → 길이
 * 지시 낱말은 두 가지 글로 본다: 띄어쓰기까지 지운 글(NAME_WORDS — '보 험 금'·'(입)(금)'), 가운뎃점·괄호·기호만 지운 글과 한 글자 낱말을 붙인 글
 * (NAME_WORDS_SPACED — 앞뒤 낱말이 만나 생기기 쉬운 낱말, '통·장'·'통 장')
 */
export function checkEditedName(raw: string): { value: string } | { problem: string } {
  const value = normalizeText(raw);
  const plain = "서류에 적힌 병원 이름만 적어 주세요.";
  if (noticeProblem(value)) return { problem: `병원 이름에는 주소·전화번호 같은 것을 넣을 수 없어요. ${plain}` };
  if (spacedUrl(value)) return { problem: `병원 이름에는 주소·전화번호 같은 것을 넣을 수 없어요. ${plain}` };
  const kept = value.replace(/[^가-힣A-Za-z0-9 ]/g, "").replace(/ +/g, " ").trim();
  const joined = kept.replace(/ /g, "");
  const glued = kept.replace(/(?<=^|\s)([가-힣])\s(?=[가-힣])/g, "$1");
  if (
    NAME_WORDS.test(joined) || NAME_WORDS_SPACED.test(kept) || NAME_WORDS_SPACED.test(glued)
    || NAME_SENTENCE.test(value) || NAME_NOMINAL.test(value) || NAME_END.test(kept)
  ) {
    return { problem: `병원 이름에는 계좌·입금 같은 안내 글을 넣을 수 없어요. ${plain}` };
  }
  if (!NAME_CHARS.test(value)) return { problem: `병원 이름에는 한글·영문·숫자·괄호만 쓸 수 있어요 — 주소·전화번호 같은 것은 넣을 수 없어요. ${plain}` };
  const digits = digitsOf(value);
  if (digits.longest > EDITED_NAME_DIGITS_MAX || digits.total > EDITED_NAME_DIGITS_TOTAL_MAX) {
    return {
      problem: `병원 이름에는 숫자를 이어서 ${EDITED_NAME_DIGITS_MAX}자까지, 모두 ${EDITED_NAME_DIGITS_TOTAL_MAX}자까지만 쓸 수 있어요 — 주소·전화번호 같은 것은 넣을 수 없어요. ${plain}`,
    };
  }
  if (numberWords(value) > EDITED_NAME_NUMBER_WORDS_MAX) {
    return { problem: `병원 이름에 숫자처럼 읽히는 글자가 너무 많아요 — 주소·전화번호 같은 것은 넣을 수 없어요. ${plain}` };
  }
  if (value.length > EDITED_NAME_MAX) return { problem: `병원 이름은 ${EDITED_NAME_MAX}자까지 적을 수 있어요. ${plain}` };
  return { value };
}

/**
 * core.notify 와 같지만 보내기 전에 문구 규칙을 본다. at: 알림에 적을 시각(시연 시계) — 지급 알림은 실제 지급 시각을 적는다
 */
export function notify(userId: string, kind: string, title: string, body: string, href: string, at?: string): void {
  const problem = noticeProblem(`${title} ${body}`);
  if (problem) {
    const message = `알림 문구 규칙 위반(${problem.split(":")[0]}) — ${kind}`;
    if (process.env.NODE_ENV !== "production") throw new Error(`${message}: ${title}`);
    // 운영: 어긴 글은 보내지 않는다 — 제목이 규칙을 지키면 제목은 두고, 본문은 안전한 문구로 바꾼다. 기록에는 어긴 글을 옮기지 않는다
    console.warn(message);
    coreNotify(userId, kind, noticeProblem(title) ? SAFE_TITLE : title, SAFE_BODY, href, at);
    return;
  }
  coreNotify(userId, kind, title, body, href, at);
}
