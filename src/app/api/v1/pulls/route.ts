import "server-only";
import type { NextRequest } from "next/server";
import { readApiRoute } from "@/lib/server/read-api-route";
import { parsePageParams, validDate } from "@/lib/read-api-input";
import { listPulls } from "@/lib/server/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/pulls?category=<slug>&date=YYYY-MM-DD&from=YYYY-MM-DD&to=YYYY-MM-DD&limit=&offset=
 * pull ごとの練習ログ (1 行 = 1 pull。新しい順)。戦闘時間・到達フェーズ・残り HP・
 * 死亡の時系列 (ジョブと致命技)・フェーズの切り替わり・チーム共有の注釈を返す。
 * プレイヤー名・Discord ID・個人の注釈は返さない。`date` があれば `from` / `to` より優先。
 *
 * チーム共有の注釈は、今まで `read:docs` の範囲 (`/api/v1/docs`) でだけ読めた。
 * ここでも `read:docs` を持つキーにだけ付け、無いキーには `teamNotes` /
 * `discarded` を null で返す (`read:practice` だけのキーで注釈まで読めないように)。
 */
export const GET = readApiRoute("read:practice", async (req: NextRequest, principal) => {
  const params = req.nextUrl.searchParams;
  return listPulls({
    categorySlug: params.get("category"),
    date: validDate(params.get("date"), "date"),
    from: validDate(params.get("from"), "from"),
    to: validDate(params.get("to"), "to"),
    page: parsePageParams(params),
    includeTeamNotes: principal.scopes.includes("read:docs"),
    viewerRoles: principal.ownerRoles,
  });
});
