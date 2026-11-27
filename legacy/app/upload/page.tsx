import Link from "next/link";
import { Upload } from "@/components/Upload";
import { requireCtx } from "@/lib/session";

export default async function UploadPage() {
  const ctx = await requireCtx();
  if (!ctx.canClaim) {
    return (
      <>
        <h1>영수증 사진 올리기</h1>
        <div className="card stack">
          <p>내역 확인만 허락받은 상태라 영수증을 올릴 수 없어요.</p>
          <Link className="btn primary" href="/gaps">돌아가기</Link>
        </div>
      </>
    );
  }
  return <Upload />;
}
