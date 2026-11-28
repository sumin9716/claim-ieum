/**
 * 전송 봉투 — 병원이 서류를 보험사만 열 수 있게 봉하고, 중계(실손24)는 봉한 채로 넘긴다.
 *
 * 실제 제도에서 전송대행기관은 서류를 열람·보관할 수 없고(보험업법 제102조의7 제5항),
 * 감독규정은 전송 구간의 암호화와 상호 식별을 요구한다. 여기서는 그 원칙만 코드로 흉내 낸다.
 *
 * 봉투 모양: IV(12바이트) | 인증 태그(16바이트) | 암호문   — AES-256-GCM
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * 보험사 키 (시연용 — 실제로는 기관별 인증서).
 * 실제라면 병원은 보험사의 공개키(인증서)로 봉하고 자기 인증서로 전자서명하며, 개인키는 보험사만 가진다.
 * 여기서는 기관 이름에서 만든 고정 대칭키로 대신한다. 비밀이 아니므로 이 키로 지킬 수 있는 것은 없다 —
 * "중계 구간에는 암호문만 지나간다"는 구조를 보여 주는 용도다.
 */
function insurerKey(insurer: string): Buffer {
  return createHash("sha256").update(`청구이음 시연용 보험사 키 — 실제 키가 아님: ${insurer}`).digest();
}

export const sha256Hex = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** 봉투가 어느 보험사로 가는 어느 서류인지. 봉투에 함께 묶여(AAD) 다른 건의 봉투와 바꿔치기할 수 없다 */
export interface EnvelopeLabel {
  insurer: string;
  hospitalId: string;
  visitId: string;
  docType: string;
}
const aad = (l: EnvelopeLabel) => Buffer.from([l.insurer, l.hospitalId, l.visitId, l.docType].join("\u001f"), "utf8");

/** 병원 쪽: 서류를 보험사 키로 봉한다 */
export function seal(plain: Buffer, label: EnvelopeLabel): Buffer {
  // IV 는 봉투마다 새로 뽑는다(같은 키로 IV 를 다시 쓰면 GCM 이 깨진다). 가상 "데이터"가 아니라 전송 행위라서 난수를 쓴다
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", insurerKey(label.insurer), iv);
  cipher.setAAD(aad(label));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

/** 보험사 쪽: 봉투를 연다. 내용이나 꼬리표가 바뀌었으면 오류가 난다 */
export function open(envelope: Buffer, label: EnvelopeLabel): Buffer {
  if (envelope.length < IV_BYTES + TAG_BYTES) throw new Error("전송 봉투가 손상되었습니다.");
  const decipher = createDecipheriv("aes-256-gcm", insurerKey(label.insurer), envelope.subarray(0, IV_BYTES));
  decipher.setAAD(aad(label));
  decipher.setAuthTag(envelope.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(envelope.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
}
