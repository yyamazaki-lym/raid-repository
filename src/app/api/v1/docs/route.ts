import "server-only";
import type { NextRequest } from "next/server";
import { readApiRoute } from "@/lib/server/read-api-route";
import { parsePageParams } from "@/lib/read-api-input";
import { searchDocs } from "@/lib/server/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/docs?category=<slug>&q=&limit=&offset=
 * 攻略ドキュメントの一覧・本文検索。チーム共有 pull 注釈 (scope='team')
 * も pullNotes として併記する (新しい 50 件、最初のページにだけ。全部の数は pullNotesTotal)。
 */
export const GET = readApiRoute("read:docs", async (req: NextRequest, principal) => {
  const params = req.nextUrl.searchParams;
  return searchDocs({
    categorySlug: params.get("category"),
    q: params.get("q"),
    page: parsePageParams(params),
    viewerRoles: principal.ownerRoles,
  });
});
