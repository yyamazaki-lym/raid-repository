import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { apiKeyOwnerStopped, checkApiKeyOwner } from "./api-key-owner";

/**
 * 外部連携 (REST API + MCP) の API キー認証。
 *
 * - キー形式: `rrk_` + base64url 32 byte。平文は発行時に一度だけ返し、
 *   DB には SHA-256 ハッシュと先頭 12 文字の prefix だけを保存する
 *   (`public.api_keys`、supabase/muse-integration.sql)。
 * - スコープは読み取り 6 種 + 書き込み 3 種 (`write:memo` / `write:videos` /
 *   `write:analysis`)。書き込みは既定発行に含めず、明示指定したキーだけが持つ。
 * - 失効 (`revoked_at`) と期限 (`expires_at`) のどちらかで即時無効。
 * - 作った人が管理者でなくなったら断る (2026-12-23、`api-key-owner.ts`)。
 * - 認証通過後もキー単位で rate limit を掛ける (proxy の IP 単位と二重)。
 */

export const READ_SCOPES = [
  "read:practice",
  "read:schedule",
  "read:mitigation",
  "read:loot",
  "read:videos",
  "read:docs",
] as const;
export type ReadScope = (typeof READ_SCOPES)[number];

/** 書き込みスコープ。既定発行には含めない (明示指定時のみ付与)。 */
export const WRITE_SCOPES = ["write:memo", "write:videos", "write:analysis"] as const;
export type WriteScope = (typeof WRITE_SCOPES)[number];

export const ALL_SCOPES = [...READ_SCOPES, ...WRITE_SCOPES] as const;
export type ApiScope = (typeof ALL_SCOPES)[number];

const KEY_PREFIX = "rrk_";
/** キー単位の上限。分析用途の定期取得でも十分な広さに取る。 */
const KEY_RATE_LIMIT = 120;
const KEY_RATE_WINDOW_MS = 60_000;

export type ApiKeyPrincipal = {
  keyId: string;
  ownerDiscordId: string;
  /** キーを作った人の Discord のロール。ロール限定のコンテンツの絞り込みに使う。 */
  ownerRoles: string[];
  /** 連携先の名前 (発行時の label)。書き込み時の author_name 等に使う。 */
  label: string;
  scopes: string[];
};

export function hashApiKey(plain: string): string {
  return createHash("sha256").update(plain, "utf8").digest("hex");
}

export function generateApiKey(): { plain: string; prefix: string; hash: string } {
  const plain = KEY_PREFIX + randomBytes(32).toString("base64url");
  return { plain, prefix: plain.slice(0, 12), hash: hashApiKey(plain) };
}

function bearerToken(req: NextRequest): string | null {
  const header = req.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token.startsWith(KEY_PREFIX) ? token : null;
}

export function apiError(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Bearer API キーを検証し、要求スコープを持つ principal を返す。
 * 失敗時はそのまま返せる NextResponse を返す (401 / 403 / 429、確かめられない
 * ときは 503)。
 * 読み取り・書き込み共通。レート制限はキー単位で共有する。
 */
export async function authorizeApiKey(
  req: NextRequest,
  // null の場合はスコープを問わず「有効なキーであること」だけ確認する
  // (MCP の initialize / tools/list 用。ツール単位の認可は call 側で行う)。
  scope: ApiScope | null,
): Promise<{ ok: true; principal: ApiKeyPrincipal } | { ok: false; response: NextResponse }> {
  const token = bearerToken(req);
  if (!token) {
    return { ok: false, response: apiError(401, "unauthorized", "Bearer API key required") };
  }
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("api_keys")
    .select(
      "id, owner_discord_id, label, key_hash, scopes, expires_at, revoked_at, owner_roles, owner_verified_at",
    )
    .eq("key_hash", hashApiKey(token))
    .maybeSingle();
  if (error) {
    // 読めないときに「無効なキー」と答えると、連携先がキーを捨てかねない。
    console.error("[api-keys] キーを読めない:", error.message);
    return { ok: false, response: apiError(503, "unavailable", "could not verify the API key; try again later") };
  }
  if (!data) {
    return { ok: false, response: apiError(401, "unauthorized", "invalid API key") };
  }
  // ハッシュ一致で引いているが、比較自体も定数時間で行う (多層防御)。
  const expected = Buffer.from(data.key_hash as string, "hex");
  const actual = Buffer.from(hashApiKey(token), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false, response: apiError(401, "unauthorized", "invalid API key") };
  }
  if (data.revoked_at) {
    return { ok: false, response: apiError(401, "revoked", "API key revoked") };
  }
  if (data.expires_at && new Date(data.expires_at as string).getTime() <= Date.now()) {
    return { ok: false, response: apiError(401, "expired", "API key expired") };
  }
  const scopes = (data.scopes as string[]) ?? [];
  if (scope !== null && !scopes.includes(scope)) {
    return { ok: false, response: apiError(403, "forbidden", `scope ${scope} required`) };
  }
  const limit = await checkRateLimit("api-v1-key", data.id as string, KEY_RATE_LIMIT, KEY_RATE_WINDOW_MS);
  if (!limit.allowed) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: { code: "rate_limited", message: "too many requests" } },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds), "Cache-Control": "no-store" } },
      ),
    };
  }
  const owner = await checkApiKeyOwner({
    id: data.id as string,
    owner_discord_id: data.owner_discord_id as string,
    owner_roles: (data.owner_roles as string[] | null) ?? null,
    owner_verified_at: (data.owner_verified_at as string | null) ?? null,
  });
  if (!owner.ok) {
    return { ok: false, response: apiError(owner.status, owner.code, owner.message) };
  }
  // last_used_at は best-effort。失敗しても応答は止めない。
  void supabase
    .from("api_keys")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", data.id as string)
    .then(() => undefined, () => undefined);
  return {
    ok: true,
    principal: {
      keyId: data.id as string,
      ownerDiscordId: data.owner_discord_id as string,
      ownerRoles: owner.roles,
      label: (data.label as string | null) ?? "",
      scopes,
    },
  };
}

/** 読み取り経路用の薄いラッパー (既存呼び出し互換)。 */
export function authorizeReadApi(req: NextRequest, scope: ReadScope) {
  return authorizeApiKey(req, scope);
}

/** admin 経路から呼ぶ発行。平文はこの戻り値でのみ得られる。 */
export async function issueApiKey(input: {
  ownerDiscordId: string;
  label: string;
  scopes?: string[];
  expiresAt?: string | null;
}): Promise<{ id: string; plain: string; prefix: string; scopes: string[] }> {
  // 既定は読み取り 6 種のみ。書き込みは明示指定したときだけ付く。
  const requested = input.scopes ?? [...READ_SCOPES];
  const scopes = ALL_SCOPES.filter((s) => requested.includes(s));
  if (scopes.length === 0) throw new Error("no valid scope");
  const { plain, prefix, hash } = generateApiKey();
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("api_keys")
    .insert({
      owner_discord_id: input.ownerDiscordId,
      label: input.label,
      key_prefix: prefix,
      key_hash: hash,
      scopes,
      expires_at: input.expiresAt ?? null,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`issueApiKey failed: ${error?.message ?? "no row"}`);
  return { id: data.id as string, plain, prefix, scopes };
}

/**
 * 失効させる。返り値は、呼んだ後にそのキーが失効しているか (もう失効していた
 * キーも true)。false = そのキーが無い。DB の失敗は投げる — 2026-12-23 までは
 * 失敗も false で返り、画面は確かめずに「失効しました」と出していた。
 */
export async function revokeApiKey(id: string): Promise<boolean> {
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .is("revoked_at", null)
    .select("id");
  if (error) throw new Error(`revokeApiKey failed: ${error.message}`);
  if ((data?.length ?? 0) > 0) return true;
  const { data: existing, error: readError } = await supabase
    .from("api_keys")
    .select("revoked_at")
    .eq("id", id)
    .maybeSingle();
  if (readError) throw new Error(`revokeApiKey failed: ${readError.message}`);
  return Boolean(existing?.revoked_at);
}

/** 一覧 (平文・ハッシュ・作った人のロールは含めない)。 */
export async function listApiKeys() {
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("api_keys")
    .select(
      "id, owner_discord_id, owner_name, owner_roles, owner_verified_at, label, key_prefix, scopes, created_at, last_used_at, expires_at, revoked_at",
    )
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`listApiKeys failed: ${error.message}`);
  return (data ?? []).map(({ owner_roles, owner_verified_at, ...key }) => ({
    ...key,
    /** 最後の確かめで、作った人が管理者でなかった (= 今は断っている)。 */
    owner_stopped: apiKeyOwnerStopped({
      owner_roles: owner_roles as string[] | null,
      owner_verified_at: owner_verified_at as string | null,
    }),
  }));
}
