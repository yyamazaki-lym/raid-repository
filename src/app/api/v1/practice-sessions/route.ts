import "server-only";
import type { NextRequest } from "next/server";
import { readApiRoute } from "@/lib/server/read-api-route";
import { parsePageParams, validDate } from "@/lib/read-api-input";
import { listPracticeSessions } from "@/lib/server/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/practice-sessions?from=YYYY-MM-DD&to=YYYY-MM-DD&category=<slug>&limit=&offset=
 * 練習セッション一覧 (日付×カテゴリ集計: pulls / kills / 到達フェーズ / 残HP)。
 */
export const GET = readApiRoute("read:practice", async (req: NextRequest, principal) => {
  const params = req.nextUrl.searchParams;
  return listPracticeSessions({
    from: validDate(params.get("from"), "from"),
    to: validDate(params.get("to"), "to"),
    categorySlug: params.get("category"),
    page: parsePageParams(params),
    viewerRoles: principal.ownerRoles,
  });
});
