import "server-only";

/**
 * Discord guild メンバーシップを bot token で検証し、結果を Supabase
 * の `auth.users.app_metadata` に書き込むためのユーティリティ。
 *
 * - メンバーシップ判定は **bot token** で `GET /guilds/{id}/members/{user_id}`
 *   を叩く方式。ユーザーの OAuth access_token (provider_token) には依存
 *   しないので、Supabase 側で Discord トークンを保管する設定が無くても
 *   動く。bot は対象 guild に join 済み + `View Server Members` 相当の
 *   intent を持っている必要がある。
 *
 * - app_metadata は service-role key でしか書き換えられないので、
 *   Supabase REST Admin API (`PUT /auth/v1/admin/users/{user_id}`) を
 *   使う。`SUPABASE_SERVICE_ROLE_KEY` がブラウザに漏れないように、
 *   このファイルは `server-only` を import している。
 */

const DISCORD_API = "https://discord.com/api/v10";

/**
 * ログイン callback 経路の外部 fetch 上限 (2026-07-12 監査 D-1)。
 * Discord API / Supabase Admin API が「遅いが生きている」状態のとき、
 * タイムアウト無しだとログイン自体が関数上限まで吊ってしまう。超過時は
 * 呼び出し側の既存エラー経路 (discord_error → /auth/denied、admin update
 * 失敗 → metadata_write_failed) に落ちる。supabase-js 内部の fetch
 * (exchangeCodeForSession / refreshSession) は本定数のスコープ外。
 */
const MEMBERSHIP_FETCH_TIMEOUT_MS = 10_000;

export type GuildMembership =
  | {
      ok: true;
      roles: string[];
      /** サーバーでの表示名 (無ければ Discord の表示名・ユーザー名)。 */
      name: string | null;
    }
  | {
      ok: false;
      reason: "missing_config" | "not_in_guild" | "discord_error";
      detail?: string;
    };

export async function fetchGuildMember(
  discordUserId: string,
): Promise<GuildMembership> {
  const botToken = process.env.DISCORD_BOT_TOKEN?.trim();
  const guildId = process.env.DISCORD_GUILD_ID?.trim();
  if (!botToken || !guildId) {
    return { ok: false, reason: "missing_config" };
  }

  let res: Response;
  try {
    res = await fetch(
      `${DISCORD_API}/guilds/${guildId}/members/${discordUserId}`,
      {
        headers: { Authorization: `Bot ${botToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(MEMBERSHIP_FETCH_TIMEOUT_MS),
      },
    );
  } catch (err) {
    // timeout / DNS / 接続断 — メンバー検証不能はログイン拒否側に倒す
    // (callback が signOut + /auth/denied へ)。
    return {
      ok: false,
      reason: "discord_error",
      detail: err instanceof Error ? err.message.slice(0, 500) : "fetch failed",
    };
  }

  if (res.status === 404) {
    return { ok: false, reason: "not_in_guild" };
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    return { ok: false, reason: "discord_error", detail: detail.slice(0, 500) };
  }

  const data = (await res.json()) as {
    roles?: string[];
    nick?: string | null;
    user?: { global_name?: string | null; username?: string | null };
  };
  return {
    ok: true,
    roles: Array.isArray(data.roles) ? data.roles : [],
    name: data.nick || data.user?.global_name || data.user?.username || null,
  };
}

export type AppMetadataUpdate = {
  discord_id: string;
  discord_guild_member: boolean;
  discord_roles: string[];
  discord_member_verified_at: string;
  /**
   * TODO #36 phase 2 (2.1+): admin かどうかの計算結果を JWT に同梱
   * させて、Postgres RLS から `auth.jwt()->'app_metadata'->>'is_admin'`
   * で参照できるようにする。`getAdminRoleIds()` の結果と `discord_roles`
   * の交差で計算する (auth.ts の userIsAdmin と同じロジック)。
   * 環境変数 `DISCORD_ADMIN_ROLE_IDS` 未設定時は fail-closed で `false`
   * (= 全員 非admin) を入れる。`userIsAdmin` が空 adminIds で false を返す
   * のと一致 (2.x で fail-open から変更、auth.ts:226-234 参照)。
   */
  is_admin: boolean;
};

/**
 * `auth.users.app_metadata` を service-role で更新する。
 * 既存の app_metadata はマージされず**完全置換**になる点に注意 (Supabase
 * Admin API の仕様。ここでは Discord 関連のキーしか積んでいないので問題
 * ないが、別目的の app_metadata を足す場合は GET → merge → PUT に変える
 * 必要がある)。
 */
export async function updateUserAppMetadata(
  userId: string,
  appMetadata: AppMetadataUpdate,
): Promise<void> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY / NEXT_PUBLIC_SUPABASE_URL が未設定",
    );
  }

  let res: Response;
  try {
    res = await fetch(`${supabaseUrl}/auth/v1/admin/users/${userId}`, {
      method: "PUT",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ app_metadata: appMetadata }),
      cache: "no-store",
      signal: AbortSignal.timeout(MEMBERSHIP_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    // timeout 等 — throw は callback 側の既存 catch (metadata_write_failed)
    // に拾わせ、明確な文言で原因を残す。
    throw new Error(
      `Supabase admin update fetch failed: ${
        err instanceof Error ? err.message : "unknown"
      }`,
    );
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `Supabase admin update failed (${res.status}): ${detail.slice(0, 500)}`,
    );
  }
}

/**
 * DB にある `app_metadata` を読む (2026-12-23)。同時に来た別のリクエストが確かめ
 * 直した結果を、待って受け取るのに使う (`membership-revalidation.ts`)。
 * 読めなければ null。
 */
export async function readUserAppMetadata(
  userId: string,
): Promise<Record<string, unknown> | null> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return null;
  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/admin/users/${userId}`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      cache: "no-store",
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      app_metadata?: Record<string, unknown> | null;
    };
    return data.app_metadata ?? null;
  } catch {
    return null;
  }
}

/**
 * ギルドから外れていると分かったときに、RLS が見る印 (`discord_guild_member` /
 * `is_admin`) を false に書き戻す (2026-10-07 セキュリティ精査 H-2)。
 *
 * それまでは `signOut()` だけで、app_metadata には `discord_guild_member: true`・
 * `is_admin: true` が残っていた。サイトを通らずに手元の refresh token で
 * トークンを取り直すと、古い印のまま RLS を通り続けた (kick された元 admin が
 * 書き込める)。RLS 側も 72 時間の鮮度を要求する (schema.sql 1 章の
 * `is_portal_member`) が、分かった時点で閉じる。
 *
 * **ギルドにいないと確定したとき (`not_in_guild`) だけ**呼ぶ。Discord の一時
 * 障害で書き戻すと、本当はメンバーの人の別の端末のセッションまで止まる。
 * 失敗しても呼び出し側の失効処理 (signOut) は続ける (best-effort。RLS の鮮度
 * 条件が最後の砦)。
 */
export async function markGuildMembershipRevoked(
  userId: string,
  discordId: string,
): Promise<void> {
  try {
    await updateUserAppMetadata(userId, {
      discord_id: discordId,
      discord_guild_member: false,
      discord_roles: [],
      discord_member_verified_at: new Date().toISOString(),
      is_admin: false,
    });
  } catch (e) {
    console.error("[membership] 失効の書き戻しに失敗", e);
  }
}
