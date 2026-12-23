import "server-only";
import type { NextRequest } from "next/server";
import { readApiRoute } from "@/lib/server/read-api-route";
import { getMitigationSheet } from "@/lib/server/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/mitigation?category=<slug> — 軽減表。 */
export const GET = readApiRoute("read:mitigation", async (req: NextRequest, principal) =>
  getMitigationSheet(req.nextUrl.searchParams.get("category"), principal.ownerRoles),
);
