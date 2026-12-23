import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ReadApiInputError, parsePageParams } from "@/lib/read-api-input";
import { listAnalysisMemos, receiveAnalysisMemo } from "@/lib/server/analysis-memos";
import { apiError, authorizeApiKey } from "@/lib/server/api-keys";
import { readApiRoute } from "@/lib/server/read-api-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/v1/analysis-memos — 練習の分析を 1 件送る (write:analysis)。
 *
 * 送る形と上限は `src/lib/analysis-memo.ts`。同じ対象 (コンテンツ・種別・日) の
 * 自分の下書きがあれば上書き、同じ内容の再送は何も書かずに今あるものを返す
 * (却下したものは再送で戻らない)。
 *
 * **公開するかどうかを、送る側は選べない。** 決めるのはポータルの設定 (自動 /
 * 管理者の承認) と、受けたときの確かめで、結果は応答の `status` (`approved` =
 * 公開した / `draft` = 承認待ち) で返す。公開の口や引数を API に足さないこと。
 * MCP には書き込みツールを出さない (REST のみ、write:memo と同方針)。
 */
export async function POST(req: NextRequest) {
  const auth = await authorizeApiKey(req, "write:analysis");
  if (!auth.ok) return auth.response;

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return apiError(400, "bad_request", "JSON body required");
  }
  try {
    const saved = await receiveAnalysisMemo(payload, auth.principal);
    if (!saved.ok) return apiError(409, saved.code, saved.message);
    const { id, status, result, warnings } = saved;
    return NextResponse.json(
      { data: { id, status, result, warnings } },
      { status: result === "created" ? 201 : 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof ReadApiInputError) return apiError(400, "bad_request", err.message);
    // DB の文は外に出さない (記録にだけ残す)。
    console.error("[api-analysis-memos] 下書きを保存できない:", err);
    return apiError(500, "internal", "could not save the analysis memo");
  }
}

/**
 * GET /api/v1/analysis-memos?category=&kind=&status=&q=&limit=&offset= (read:docs)
 *
 * 既定は公開中のもの (管理者が直した後の中身)。`status=draft` / `archived` は
 * `write:analysis` も持つキーに、自分が送った分だけを返す。
 */
export const GET = readApiRoute("read:docs", async (req: NextRequest, principal) => {
  const params = req.nextUrl.searchParams;
  return listAnalysisMemos({
    categorySlug: params.get("category"),
    kind: params.get("kind"),
    status: params.get("status"),
    q: params.get("q"),
    page: parsePageParams(params),
    principal,
  });
});
