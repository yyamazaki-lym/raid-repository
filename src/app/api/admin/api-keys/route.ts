import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { assertAdminResult } from "@/lib/server/auth";
import {
  ALL_SCOPES,
  apiError,
  issueApiKey,
  listApiKeys,
  revokeApiKey,
} from "@/lib/server/api-keys";

/**
 * 外部連携 API キーの管理 (admin のみ)。
 * 設定ダイアログの「外部連携」セクションがこの API を使う。
 * - GET    /api/admin/api-keys          一覧 (ハッシュ・平文は含まない)
 * - POST   /api/admin/api-keys          発行。平文はこの応答でのみ返る
 *     body: { label?, scopes?, expiresAt? }
 * - DELETE /api/admin/api-keys?id=<uuid> 失効
 *
 * 2026-12-23: 発行は本人の分だけ (`ownerDiscordId` に他人の ID を渡すと断る。
 * メモの書き込みが、その人の名義になっていた)。`scopes` / `expiresAt` の形が違う
 * ときは、既定 (読み取り 6 種・期限なし) に読み替えずに 400 で断る。
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireAdmin() {
  const auth = await assertAdminResult();
  return auth.ok ? auth.user : null;
}

export async function GET() {
  const user = await requireAdmin();
  if (!user) return apiError(403, "forbidden", "admin role required");
  try {
    const keys = await listApiKeys();
    return NextResponse.json(
      { data: keys.map((k) => ({ ...k, is_mine: k.owner_discord_id === user.discordId })) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[api-keys]", err);
    return apiError(500, "internal", "could not read API keys");
  }
}

export async function POST(req: NextRequest) {
  const user = await requireAdmin();
  if (!user) return apiError(403, "forbidden", "admin role required");
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return apiError(400, "bad_request", "JSON body required");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return apiError(400, "bad_request", "JSON object required");
  }
  const body = parsed as Record<string, unknown>;
  if (body.ownerDiscordId !== undefined && body.ownerDiscordId !== user.discordId) {
    return apiError(400, "bad_request", "ownerDiscordId must be your own Discord ID (or omitted)");
  }
  let scopes: string[] | undefined;
  if (body.scopes !== undefined) {
    const known = ALL_SCOPES as readonly unknown[];
    if (!Array.isArray(body.scopes) || body.scopes.length === 0 || !body.scopes.every((s) => known.includes(s))) {
      return apiError(400, "bad_request", `scopes must be a non-empty array of: ${ALL_SCOPES.join(", ")}`);
    }
    scopes = body.scopes as string[];
  }
  let expiresAt: string | null = null;
  if (body.expiresAt !== undefined && body.expiresAt !== null) {
    const ms = typeof body.expiresAt === "string" ? Date.parse(body.expiresAt) : NaN;
    if (!Number.isFinite(ms)) {
      return apiError(400, "bad_request", "expiresAt must be an ISO 8601 date-time string (or null)");
    }
    expiresAt = new Date(ms).toISOString();
  }
  try {
    const issued = await issueApiKey({
      ownerDiscordId: user.discordId,
      label: typeof body.label === "string" ? body.label.slice(0, 100) : "",
      scopes,
      expiresAt,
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
    console.error("[api-keys]", err);
    return apiError(500, "internal", "could not issue the API key");
  }
}

export async function DELETE(req: NextRequest) {
  if (!(await requireAdmin())) return apiError(403, "forbidden", "admin role required");
  const id = req.nextUrl.searchParams.get("id");
  if (!id || !UUID_RE.test(id)) return apiError(400, "bad_request", "id required");
  try {
    if (!(await revokeApiKey(id))) return apiError(404, "not_found", "API key not found");
  } catch (err) {
    console.error("[api-keys]", err);
    return apiError(500, "internal", "could not revoke the API key");
  }
  return NextResponse.json(
    { data: { id, revoked: true } },
    { headers: { "Cache-Control": "no-store" } },
  );
}
