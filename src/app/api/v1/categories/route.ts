import "server-only";
import { readApiRoute } from "@/lib/server/read-api-route";
import { listCategories } from "@/lib/server/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/categories — コンテンツ (カテゴリ) 一覧。 */
export const GET = readApiRoute("read:practice", async (_req, principal) =>
  listCategories(principal.ownerRoles),
);
