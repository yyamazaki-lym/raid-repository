import "server-only";
import type { NextRequest } from "next/server";
import { readApiRoute } from "@/lib/server/read-api-route";
import { getProgressSummary } from "@/lib/server/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/progress-summary?category=<slug> — カテゴリ別攻略進捗。 */
export const GET = readApiRoute("read:practice", async (req: NextRequest, principal) =>
  getProgressSummary(req.nextUrl.searchParams.get("category"), principal.ownerRoles),
);
