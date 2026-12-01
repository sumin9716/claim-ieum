import Link from "next/link";
import { redirect } from "next/navigation";
import { Speak } from "@/components/Speak";
import { UploadFlow } from "@/components/cases/UploadFlow";
import { consolesEnabled } from "@/lib/limits/config";
import { demoUnlistedPhotos, looseDocs } from "@/lib/claims";
import { requireCtx } from "@/lib/session";

export default async function Upload() {
  const ctx = await requireCtx();
  const s = ctx.subject;
  if (s.role !== "senior") redirect("/family");
  // 조회 동의(처음 찾기)를 마친 뒤에 쓰는 화면이다
  if (!s.linked) redirect("/home");
  const third = !!ctx.delegation;
  const lockedWhy = ctx.canDraft ? null
    : `내역 확인만 허락받았어요. 서류 올리기는 ${s.name} 님 본인이나 '청구서 작성까지' 허락받은 가족이 할 수 있어요.`;
  const say = "찾기에 나오지 않은 진료가 있으면 영수증 사진을 올려 주세요. 현금으로 냈거나 실손24에 연결되지 않은 병원의 진료가 그래요. 사진을 올리면 읽어서 받을 돈 목록에 넣어 드려요.";

  return (
    <>
      <Link href="/gaps" className="back">‹ {third ? `${s.name} 님이 받을 돈 목록` : "받을 돈 목록"}</Link>
      <div className="row between">
        <h1>목록에 없는 진료 올리기</h1>
        <Speak text={say} />
      </div>
      {/* (반대 검토 ADV-10) 사진 찍기·고르기 단추를 제목 바로 아래로 — 큰 글씨(130%)·폭 360px 에서도 첫 화면 안에.
          '왜 목록에 없을까요'와 올리는 순서는 단추 아래 '자세히'로 접는다 */}
      <p className="lead">{third ? `${s.name} 님의 ` : ""}<strong>영수증 사진</strong>을 올리면 받을 돈 목록에 넣어 드려요.</p>

      <section className="card" aria-labelledby="up-h">
        <h2 id="up-h" className="sr">영수증 사진 올리기</h2>
        {/* loose: 아직 어느 진료에도 붙지 못한 '확인 필요' 서류 — 여기서 확인해야 건이 생기거나 건에 붙는다 (v3 5차 검토 D5-1) */}
        <UploadFlow
          canDraft={ctx.canDraft} lockedWhy={lockedWhy} unlisted={ctx.canDraft && consolesEnabled() ? demoUnlistedPhotos(ctx) : []} loose={looseDocs(ctx)}
          subjectName={s.name} demo={consolesEnabled()}
        />
      </section>

      <details className="card">
        <summary>왜 목록에 없을까요?</summary>
        <ul className="plain">
          <li>💵 <strong>현금</strong>으로 냈으면 카드 결제내역에 나오지 않아요.</li>
          <li>🏥 병원이 <strong>실손24에 연결되지 않았으면</strong> 진료내역 조회에도 나오지 않아요.</li>
        </ul>
        <p className="muted">둘 다에 해당하면 찾을 방법이 없어서, 영수증을 직접 올려 주셔야 해요.</p>
      </details>

      <details className="card">
        <summary>올리면 어떻게 되나요?</summary>
        <ol className="find-steps" aria-label="올리는 순서">
          <li className="wait"><span className="mark" aria-hidden>1</span><span><strong>영수증을 찍어 올려요</strong><br /><span className="muted">급여·비급여가 나뉘어 적힌 &lsquo;진료비 계산서·영수증&rsquo;이어야 해요</span></span></li>
          <li className="wait"><span className="mark" aria-hidden>2</span><span><strong>글자를 읽고 계산을 확인해요</strong><br /><span className="muted">한 장에 2~4초쯤 걸려요</span></span></li>
          <li className="wait"><span className="mark" aria-hidden>3</span><span><strong>새 진료가 목록에 생겨요</strong><br /><span className="muted">그 진료 화면으로 옮겨 가서 더 필요한 서류를 알려 드려요</span></span></li>
        </ol>
      </details>

      <details className="card">
        <summary>이런 서류는 쓸 수 없어요</summary>
        <ul className="plain">
          <li>✕ <strong>카드 전표</strong> — 금액만 있고 진료 내용이 없어요. 병원 수납 창구에서 영수증을 다시 받아 주세요.</li>
          <li>✕ <strong>다른 사람의 서류</strong> — {s.name} 님 이름이 적힌 서류만 올릴 수 있어요.</li>
          <li>✕ <strong>이미 올린 서류</strong> — 같은 서류는 한 번만 올리면 돼요.</li>
          <li>✕ <strong>3년이 지난 진료</strong> — 청구할 수 있는 기한이 지났어요.</li>
        </ul>
      </details>
      <p className="muted small-print">올린 사진은 {s.name} 님의 보험금 청구에만 써요. 이 화면은 모의 서비스예요.</p>
    </>
  );
}
