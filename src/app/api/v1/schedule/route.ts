import "server-only";
import type { NextRequest } from "next/server";
import { readApiRoute } from "@/lib/server/read-api-route";
import { validDate } from "@/lib/read-api-input";
import { getSchedule } from "@/lib/server/read-api-schedule";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/schedule?from=YYYY-MM-DD&days=30 — 今後の予定と出席。 */
export const GET = readApiRoute("read:schedule", async (req: NextRequest) => {
  const params = req.nextUrl.searchParams;
  const days = Number(params.get("days") ?? 30);
  return getSchedule({
    from: validDate(params.get("from"), "from"),
    days: Number.isFinite(days) ? days : 30,
  });
});
