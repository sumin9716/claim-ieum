/**
 * 청구이음 본체의 공개 함수 — 화면과 API 는 이 파일만 본다.
 *
 * 청구이음은 우체국보험 앱에 실리는 서비스(가상)로, 병원·실손24·마이데이터·우체국보험(모두 가상 모듈)을
 * 그 모듈의 공개 함수로만 부른다.
 *
 *   찾기      findGaps(ctx)
 *   보기      casesOf(userId) · caseView(ctx, caseId) · summaryFor(userId)
 *             (6차) CaseView.mayNotPay · waitMate · priority · batchKey · counterDocs · anomaly, Summary.waitMate · sure · maybe · mayNotPay · mayNotPayHigh
 *             · anomaly · notCounted
 *   표시      markClaimedElsewhere(ctx, caseId, undo?) — '이미 다른 곳에서 청구했어요' (6차 A18)
 *   동의      consentOf(userId) · giveConsent(ctx, scopes) · revokeConsent(ctx) — 조회 동의의 날·범위·마지막 찾기와 거두기 (6차 A18 should)
 *   서류      uploadDoc(판독까지 기다림) · startUpload(받자마자 돌려줌 — 6차 A05) · uploadProgress(진행과 결과) · confirmDoc · removeDoc
 *             · docDetail · docImage · looseDocs(건에 붙지 못한 확인 필요 서류)
 *             PAID_MISMATCH_REASONS(금액이 다른 까닭)
 *             (시연 편의) fetchFromHospitalApp · demoPhoto · demoDocTypes · demoUnlistedPhotos · demoPhotoOfVisit
 *   청구서    draftClaim(겹치면 작성 중 청구서를 고침 — 6차 A12, 다른 사람이 만든 것이면 409 — 검증 ADV-04) · removeFromDraft
 *             · sendClaim(본인만, 화면이 본 판 seen.caseIds 가 다르면 409 — 검증 ADV-04) · discardDraft · claimsOf · claimView · retryReview · flushJobs
 *   때가 된 일 settleDueClaims(now?) — 지급·담당자 확인 알림, 멈춘 검토·보내기·올리기, 기한 D-30/14/7, 미전송 재알림 (6차 A04·A14r)
 *   알림 문구  noticeProblem(text) — 링크·전화번호·계좌번호가 있으면 무엇인지 (6차 A14r)
 *
 * 접근 통제: ctx 를 받는 함수는 언제나 ctx.subject 의 자료만 다룬다(남의 건·서류·청구서는 404).
 * userId 를 받는 함수(casesOf · claimsOf · summaryFor)는 호출자가 ctx.subject.id 를 넘겨야 한다.
 */
export { findGaps, type FindResult } from "./find";
export {
  casesOf, caseView, summaryFor, summaryText, urgentText, rangeText, rangeIs, blockText, estimateNoteText,
  type CaseView, type CaseDocView, type NextAction, type Summary, type Unreachable, type PremiumView, type BelowRough, type CounterDoc,
} from "./view";
/** 6차 A02 — CaseView.mayNotPay 의 모양 (rules/maynotpay.ts) */
export type { MayNotPay, MayNotPaySource } from "../rules";
export {
  uploadDoc, startUpload, uploadProgress, confirmDoc, removeDoc, docDetail, docImage, looseDocs, TOO_MANY_TEXT, STALE_UPLOAD_TEXT,
  fetchFromHospitalApp, demoPhoto, demoDocTypes, demoUnlistedPhotos, demoPhotoOfVisit, MAX_IMAGE_BYTES, MIN_IMAGE_SIDE, MAX_IMAGE_PIXELS,
  type UploadSource, type UploadOptions, type DemoOptions, type UploadResult, type DocDetail, type Corrections, type ConfirmOptions, type UnlistedVisit,
  type UploadStart, type UploadQueued, type UploadProgress,
} from "./upload";
export {
  draftClaim, sendClaim, discardDraft, removeFromDraft, claimsOf, claimView, retryReview, flushJobs, MissingDocsError,
  READ_ATTEMPTS, SENDING_STALE_SEC, CHANGED_TEXT,
  type ClaimView, type ClaimCaseView, type SendResult, type MissingDocs, type SeenDraft,
} from "./claim";
export { READ_CONCURRENCY, READ_QUEUE_MAX, MAX_PER_PERSON, type ReadProgress, type ReadPhase } from "./gate";
export {
  settleDueClaims, DEADLINE_NOTICE_DAYS, UNSENT_REMIND_AFTER_DAYS, UNSENT_REMIND_EVERY_DAYS, UNSENT_REMIND_MAX, type SettleResult,
} from "./due";
export { noticeProblem } from "./notice";
/** (6차 A18) '이미 다른 곳에서 청구했어요' 표시·되돌리기 (POST /api/cases/{id}/elsewhere) */
export { markClaimedElsewhere } from "./elsewhere";
/** 6차 A18 — 조회 동의의 상태·거두기 ('내 정보' 화면) */
export {
  consentOf, giveConsent, revokeConsent, consentRevoked, CONSENT_SCOPES, CONSENT_LABEL,
  type ConsentInfo, type ConsentScope, type RevokeResult,
} from "./consent";
export { LEASE_MS, RENEW_MS } from "./jobs";
export { zeroText, PAID_MISMATCH_REASONS, type PaidMismatchReason, type PaidReasonRecord, type CaseEst } from "./board";
export { tagOf, TAG_LABEL, type TagHit } from "./tags";
export type { ExcludedWhy, CaseEstSnap, ReviewState, StoredParsed, ClaimState } from "./store";
