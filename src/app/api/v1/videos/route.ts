import "server-only";
import type { NextRequest } from "next/server";
import { readApiRoute } from "@/lib/server/read-api-route";
import { parsePageParams } from "@/lib/read-api-input";
import { listVideos } from "@/lib/server/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/videos?category=<slug>&kind=&tag=&favorite=&q=&limit=&offset=
 * 動画集積の一覧・検索。kind 省略時は video のみ、kind=all で全 kind。
 * isRead はキー所有者本人の既読のみ。
 */
export const GET = readApiRoute("read:videos", async (req: NextRequest, principal) => {
  const params = req.nextUrl.searchParams;
  const favoriteRaw = params.get("favorite");
  return listVideos({
    categorySlug: params.get("category"),
    kind: params.get("kind"),
    tag: params.get("tag"),
    favorite:
      favoriteRaw === "true" || favoriteRaw === "1"
        ? true
        : favoriteRaw === "false" || favoriteRaw === "0"
          ? false
          : null,
    q: params.get("q"),
    ownerDiscordId: principal.ownerDiscordId,
    page: parsePageParams(params),
    viewerRoles: principal.ownerRoles,
  });
});
