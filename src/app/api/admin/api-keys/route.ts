import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { assertAdminResult } from "@/lib/server/auth";
import { apiError, issueApiKey, listApiKeys, revokeApiKey } from "@/lib/server/api-keys";

/**
 * 外部連携 API キーの管理 (admin のみ)。
 * 設定ダイアログの「外部連携」セクションがこの API を使う。
 * - GET    /api/admin/api-keys          一覧 (ハッシュ・平文は含まない)
 * - POST   /api/admin/api-keys          発行。平文はこの応答でのみ返る
 *     body: { ownerDiscordId, label?, scopes?, expiresAt? }
 * - DELETE /api/admin/api-keys?id=<uuid> 失効
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function requireAdmin() {
  const auth = await assertAdminResult();
  return auth.ok ? auth.user : null;
}

export async function GET() {
  if (!(await requireAdmin())) return apiError(403, "forbidden", "admin role required");
  return NextResponse.json(
    { data: await listApiKeys() },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest) {
  const user = await requireAdmin();
  if (!user) return apiError(403, "forbidden", "admin role required");
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return apiError(400, "bad_request", "JSON body required");
  }
  const ownerDiscordId =
    typeof body.ownerDiscordId === "string" && body.ownerDiscordId
      ? body.ownerDiscordId
      : user.discordId;
  try {
    const issued = await issueApiKey({
      ownerDiscordId,
      label: typeof body.label === "string" ? body.label.slice(0, 100) : "",
      scopes: Array.isArray(body.scopes)
        ? body.scopes.filter((s): s is string => typeof s === "string")
        : undefined,
      expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : null,
    });
    return NextResponse.json(
      {
        data: {
          id: issued.id,
          apiKey: issued.plain,
          prefix: issued.prefix,
          scopes: issued.scopes,
          note: "平文はこの応答でのみ表示されます。再表示できません。",
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return apiError(400, "bad_request", err instanceof Error ? err.message : "issue failed");
  }
}

export async function DELETE(req: NextRequest) {
  if (!(await requireAdmin())) return apiError(403, "forbidden", "admin role required");
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return apiError(400, "bad_request", "id required");
  const revoked = await revokeApiKey(id);
  return NextResponse.json(
    { data: { id, revoked } },
    { headers: { "Cache-Control": "no-store" } },
  );
}
