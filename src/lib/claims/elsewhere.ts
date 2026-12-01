/**
 * (6차 A18) '이미 다른 곳에서 청구했어요' — 본인(또는 '청구서 작성까지' 허락받은 가족)이 건 하나를 표시하거나 되돌린다.
 *
 * 창구·팩스·다른 앱으로 이미 청구한 진료가 신용정보원 이력에 아직 나오지 않으면(반영이 늦을 수 있다 — 모의 규칙) 찾기는 그 진료를 받을 돈으로 센다.
 * 표시하면 그 건은 SkipReason 'claimed_elsewhere'로 청구 대상 밖에 서고(받을 돈 합계·기한 알림에서 빠짐), 다시 찾아도 그대로이며, 되돌리면 돌아온다.
 * 청구이음은 그 사실을 보험사·신용정보원에 알리지 않는다(본인의 표시일 뿐이다).
 *   403 보기만 허락받은 가족 · 404 남의 건·없는 건 · 409 청구서에 담긴 건(conflictClaimId) · 이미 보낸 건 · 청구 대상이 아닌 건 · 되돌릴 표시가 없음
 */
import { AppError, audit, type Ctx } from "../core";
import { tx } from "../db";
import { koDate } from "../format";
import { applyDocs, isDead, refreshStages, zeroText } from "./board";
import { noticeName, notify } from "./notice";
import { docsOfUser, getCase, updateCase } from "./store";
import { caseView, type CaseView } from "./view";

export function markClaimedElsewhere(ctx: Ctx, caseId: string, undo = false): CaseView {
  const subject = ctx.subject;
  const id = String(caseId ?? "");
  if (!getCase(id, subject.id)) throw new AppError("그 진료 건을 찾지 못했어요.", 404);
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 표시를 바꿀 수 없어요.", 403);
  tx(() => {
    const c = getCase(id, subject.id)!;
    const marked = c.stage === "skipped" && c.skipReason === "claimed_elsewhere";
    if (undo) {
      if (!marked) throw new AppError("되돌릴 표시가 없어요. '이미 다른 곳에서 청구했어요'로 표시한 진료가 아니에요.", 409);
      // 단계는 서류 상태에 따라 다시 정해진다 (refreshStages — 기한이 그사이 지났으면 expired 로)
      updateCase(c.id, { stage: "found", skipReason: null });
      applyDocs({ ...c, stage: "found", skipReason: null }, docsOfUser(subject.id));
    } else {
      if (marked) return;
      if (c.stage === "claimed") throw new AppError("청구이음으로 이미 보낸 진료예요. 보낸 청구는 '청구 내역'에서 볼 수 있어요.", 409);
      if (c.stage === "drafted") {
        throw new AppError("청구서에 담긴 진료예요. 청구서에서 이 진료를 뺀 뒤 표시해 주세요.", 409, c.claimId ? { conflictClaimId: c.claimId } : undefined);
      }
      if (isDead(c)) throw new AppError(`청구할 진료로 세지 않는 건이에요. ${zeroText(c.skipReason!)}`, 409);
      updateCase(c.id, { stage: "skipped", skipReason: "claimed_elsewhere" });
    }
    refreshStages(subject);
    audit(ctx.me.id, subject.id, undo ? "case.elsewhere.undo" : "case.elsewhere", c.id);
    // 가족이 바꿨으면 본인에게 알린다 (링크·전화번호·계좌번호 없는 글 — ./notice. 병원 이름은 등록 기관의 것만 — 6차 검증 ADV-01)
    if (ctx.me.id !== subject.id) {
      notify(
        subject.id, "case", undo ? `${ctx.me.name} 님이 '다른 곳에서 청구했어요' 표시를 되돌렸어요` : `${ctx.me.name} 님이 진료를 '이미 다른 곳에서 청구했어요'로 표시했어요`,
        `${koDate(c.date)} ${noticeName(c)} 진료예요. ${undo ? "다시 받을 돈으로 세요." : "받을 돈 합계에서 뺐어요. 잘못 표시했으면 되돌릴 수 있어요."}`,
        `/gaps/${c.id}`,
      );
    }
  });
  return caseView(ctx, id);
}
