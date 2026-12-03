import { handler } from "@/lib/http";
import { parseTypes, search } from "@/lib/search";

/**
 * GET /api/search?q=&types=cases,claims,docs,hospitals&limit=20 — 청구이음 API (로그인·대신 보기 권한은 handler 그대로).
 * 언제나 ctx.subject 의 건·청구서·서류와 가상 병원·약국 목록에서 찾는다.
 * 200 { q, engine: builtin | elasticsearch, fallback, took, total, counts, hits: [{ type, id, title, snippet, date, score, fields, href }] }
 * 400 찾을 말이 비었거나 100자를 넘거나 낱말이 없음 · 모르는 types
 */
export const GET = handler(async (ctx, req: Request) => {
  const sp = new URL(req.url).searchParams;
  const limit = Number(sp.get("limit") ?? "");
  return search(ctx, sp.get("q") ?? "", { types: parseTypes(sp.get("types")), limit: Number.isFinite(limit) && limit > 0 ? limit : undefined });
});
