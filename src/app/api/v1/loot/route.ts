import "server-only";
import type { NextRequest } from "next/server";
import { readApiRoute } from "@/lib/server/read-api-route";
import { parsePageParams } from "@/lib/read-api-input";
import { getLootHistory } from "@/lib/server/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/loot?category=<slug>&status=<status>&limit=&offset= — ロット履歴。 */
export const GET = readApiRoute("read:loot", async (req: NextRequest, principal) => {
  const params = req.nextUrl.searchParams;
  return getLootHistory({
    categorySlug: params.get("category"),
    status: params.get("status"),
    page: parsePageParams(params),
    viewerRoles: principal.ownerRoles,
  });
});
