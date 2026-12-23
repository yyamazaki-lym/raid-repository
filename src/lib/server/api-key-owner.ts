import "server-only";
import { checkRateLimit } from "@/lib/rate-limit";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { userIsAdmin } from "./admin-roles";
import { fetchGuildMember } from "./discord-membership";
import {
  membershipAgeMs,
  membershipHardTtlMs,
  membershipSoftTtlMs,
} from "./membership-revalidation";

/**
 * 外部連携の API キーを作った人が、今も管理者かを確かめる (2026-12-23)。
 *
 * キーは管理者だけが発行できるが、発行した後は誰も確かめていなかった。サーバーを
 * 抜けた・管理者を外れた人のキーが、別の管理者が気付いて失効させるまで、チームの
 * データを読み書きできた。
 *
 * 決まりはログイン (`membership-revalidation.ts`) と同じ:
 * - 最後に確かめてから 6 時間 (soft TTL) までは、覚えている結果で通す
 * - 過ぎたら Discord に聞き直す。抜けていた・管理者でなくなっていたら断る
 * - Discord が答えないときは、最後に確かめてから 72 時間 (hard TTL) までは通す。
 *   過ぎたら断る
 *
 * 断るだけで、キーは失効させない (`revoked_at` を付けない)。管理者に戻れば、
 * 次に使われたとき (覚えている結果で断るのは 1 分まで) に、また通る。
 */

export type ApiKeyOwnerRow = {
  id: string;
  owner_discord_id: string;
  owner_roles: string[] | null;
  owner_verified_at: string | null;
};

export type ApiKeyOwnerCheck =
  | { ok: true; roles: string[] }
  | { ok: false; status: 403 | 503; code: string; message: string };

/** Discord の ID の形。違うもの (前は発行 API が何でも受けた) は、いない人として扱う。 */
const DISCORD_ID_RE = /^\d{17,20}$/;

const NOT_ADMIN: ApiKeyOwnerCheck = {
  ok: false,
  status: 403,
  code: "owner_not_admin",
  message: "the owner of this API key is no longer an admin of the Discord server",
};
const UNVERIFIABLE: ApiKeyOwnerCheck = {
  ok: false,
  status: 503,
  code: "owner_unverified",
  message: "could not verify the owner of this API key; try again later",
};

/** 最後の確かめで、作った人が管理者でなかったか (一覧の表示用。まだなら false)。 */
export function apiKeyOwnerStopped(
  row: Pick<ApiKeyOwnerRow, "owner_roles" | "owner_verified_at">,
): boolean {
  return row.owner_verified_at !== null && !userIsAdmin(row.owner_roles ?? []);
}

export async function checkApiKeyOwner(
  row: ApiKeyOwnerRow,
  now: number = Date.now(),
): Promise<ApiKeyOwnerCheck> {
  const knownRoles = row.owner_roles ?? [];
  const age = membershipAgeMs(
    { discord_member_verified_at: row.owner_verified_at ?? undefined },
    now,
  );
  const known = Number.isFinite(age);
  const knownAdmin = known && userIsAdmin(knownRoles);
  if (knownAdmin && age < membershipSoftTtlMs()) return { ok: true, roles: knownRoles };

  // 聞き直せないときの答え (覚えている結果で決める)。
  const fallback: ApiKeyOwnerCheck = !known
    ? UNVERIFIABLE
    : !knownAdmin
      ? NOT_ADMIN
      : age < membershipHardTtlMs()
        ? { ok: true, roles: knownRoles }
        : UNVERIFIABLE;
  // 覚えている結果があるときの聞き直しは、キーごとに 1 分 1 回まで (Bot トークンの
  // 回数の制限を使い切って、ログインまで止めないため。ログインの再確認と同じ)。
  // 一度も確かめていないキーは、覚えている結果が無いので必ず聞く。
  if (known) {
    const turn = await checkRateLimit("api-key-owner", row.id, 1, 60_000);
    if (!turn.allowed) return fallback;
  }

  const member = DISCORD_ID_RE.test(row.owner_discord_id)
    ? await fetchGuildMember(row.owner_discord_id)
    : ({ ok: false, reason: "not_in_guild" } as const);
  if (!member.ok && member.reason !== "not_in_guild") {
    console.warn("[api-key-owner] キーの持ち主を確かめられない:", member.reason);
    return fallback;
  }

  const roles = member.ok ? member.roles : [];
  const { error } = await createSupabaseServiceRoleClient()
    .from("api_keys")
    .update({
      owner_roles: roles,
      owner_verified_at: new Date(now).toISOString(),
      ...(member.ok && member.name ? { owner_name: member.name } : {}),
    })
    .eq("id", row.id);
  // 書けなくても、今の答えで判定する (次に使われたときに聞き直すだけ)。
  if (error) console.error("[api-key-owner] 確かめた結果を書けない:", error.message);
  return userIsAdmin(roles) ? { ok: true, roles } : NOT_ADMIN;
}
