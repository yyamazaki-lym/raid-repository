import "server-only";
import {
  fetchGuildMember,
  markGuildMembershipRevoked,
  readUserAppMetadata,
  updateUserAppMetadata,
} from "./discord-membership";
import { userIsAdmin } from "./admin-roles";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * Discord メンバーシップ / admin ロールの **定期再検証** (2026-08-05 監査 H-1)。
 *
 * ## 直した問題
 *
 * `discord_guild_member` / `discord_roles` / `is_admin` を書くのは
 * `/auth/callback` ただ一箇所で、以後 proxy も `requireDiscordMember()` も
 * JWT 内 `app_metadata` を読むだけだった。callback が書いていた
 * `discord_member_verified_at` はコード中どこからも読まれておらず、TTL 判定が
 * 存在しなかった。
 *
 * 結果、Discord 側で kick / admin ロール剥奪をしても `auth.users.app_metadata`
 * は不変のまま、refresh のたびに同じ claim を載せた JWT が再発行され、
 *   1. proxy.ts の gate
 *   2. requireDiscordMember()
 *   3. assertAdminResult()
 *   4. RLS の auth.jwt()->'app_metadata'->>'is_admin'
 * の 4 層すべてを通過し続けた。元 admin は公開 anon key + 自分の JWT で
 * PostgREST を直叩きして CASCADE 削除まで実行できた。
 *
 * ## 方針
 *
 * - **soft TTL 超過**で Discord へ再問い合わせ → app_metadata を書き戻す。
 *   proxy 側から呼ぶので `refreshSession()` で JWT (= RLS の claim) も
 *   同一リクエスト中に更新できる。
 * - **not_in_guild は即時失効**。kick された利用者はその場でサインアウト。
 * - **Discord 側の一時障害 (discord_error / missing_config) では落とさない**。
 *   `verified_at` を更新しないので次リクエストで再試行される。ただし
 *   **hard TTL** を超えてなお検証できない場合は fail-closed で失効させる
 *   (障害を装って無期限に居座られるのを防ぐ)。
 *
 * TTL は env で上書きできる。既定は soft 6h / hard 72h。
 *
 * ## RLS 側 (2026-10-07 セキュリティ精査 H-2)
 *
 * 上の 4 層のうち RLS だけは、サイトを通らない経路 (手元の refresh token で
 * トークンを取り直す) からも使われる。そこで:
 * - not_in_guild を見つけたら `markGuildMembershipRevoked` で
 *   `discord_guild_member` / `is_admin` を false に書き戻す (signOut だけでは
 *   app_metadata に true が残っていた)
 * - RLS の書き込みは `discord_member_verified_at` が `RLS_WRITE_FRESHNESS_MS`
 *   (72 時間) 以内であることも要求する (schema.sql 1 章の
 *   `is_portal_verified_member`)。読み取りは印だけを見る (開いたままのタブが
 *   黙って空にならないように)。⚠ この 72 時間は SQL に固定なので、env で TTL を
 *   長くしても DB は 72 時間で書き込みを閉じる。アプリと DB が食い違わないよう、
 *   hard TTL はこの値を上限に、soft TTL はその 3 分の 1 を上限に抑える
 *   (PR のレビューで検出: soft TTL を 72 時間以上にすると、proxy が確かめ直す前に
 *   DB が閉じる)。値を変えるときは SQL と両方を直す
 *   (scripts/check-rls-membership.mjs が突き合わせる)
 */

const DEFAULT_SOFT_TTL_MS = 6 * 60 * 60 * 1000; // 6h
const DEFAULT_HARD_TTL_MS = 72 * 60 * 60 * 1000; // 72h
/** RLS が書き込みに要求する確認の鮮度 (schema.sql 1 章の interval と同じ)。 */
export const RLS_WRITE_FRESHNESS_MS = 72 * 60 * 60 * 1000; // 72h

function envMs(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function membershipSoftTtlMs(): number {
  // DB の鮮度 (72 時間) より十分前に確かめ直す (env で長くしても 24 時間まで)。
  return Math.min(
    envMs("DISCORD_MEMBERSHIP_TTL_MS", DEFAULT_SOFT_TTL_MS),
    RLS_WRITE_FRESHNESS_MS / 3,
  );
}

export function membershipHardTtlMs(): number {
  const soft = membershipSoftTtlMs();
  const hard = envMs("DISCORD_MEMBERSHIP_HARD_TTL_MS", DEFAULT_HARD_TTL_MS);
  // hard < soft の設定ミスで常時失効しないよう下限を soft に合わせ、
  // DB の鮮度を超えないよう上限を RLS_WRITE_FRESHNESS_MS に抑える。
  return Math.min(Math.max(hard, soft), RLS_WRITE_FRESHNESS_MS);
}

export type MembershipClaims = {
  discord_id?: string;
  discord_guild_member?: boolean;
  discord_roles?: string[];
  discord_member_verified_at?: string;
  is_admin?: boolean;
};

/** `verified_at` からの経過ミリ秒。未設定 / 壊れた値は Infinity 扱い。 */
export function membershipAgeMs(claims: MembershipClaims, now: number): number {
  const verifiedAt = Date.parse(claims.discord_member_verified_at ?? "");
  if (!Number.isFinite(verifiedAt)) return Number.POSITIVE_INFINITY;
  // 時計ずれで未来日が入っていても «新鮮» 側に倒す (負値を 0 に丸める)。
  return Math.max(0, now - verifiedAt);
}

export type RevalidationOutcome =
  /** TTL 内。何もしていない。 */
  | { status: "fresh" }
  /** 再検証して app_metadata を更新した。JWT の refresh が必要。 */
  | { status: "refreshed"; roles: string[]; isAdmin: boolean }
  /** guild から外れている / hard TTL 超過。セッションを失効させること。 */
  | { status: "revoked"; reason: "not_in_guild" | "stale_unverifiable" }
  /** Discord 側の一時障害。今回は通すが verified_at は据え置き。 */
  | { status: "deferred"; reason: string };

/**
 * claims の鮮度を見て、必要なら Discord へ再問い合わせし app_metadata を
 * 書き戻す。**cookie は触らない** ので、呼び出し側が `refreshSession()` /
 * `signOut()` を実行すること (cookie を書ける文脈でのみ呼ぶ想定)。
 */
export async function revalidateMembership(
  userId: string,
  claims: MembershipClaims,
  now: number = Date.now(),
): Promise<RevalidationOutcome> {
  const discordId = claims.discord_id;
  if (!discordId) {
    // discord_id が無い = callback を通っていない不正な状態。
    return { status: "revoked", reason: "not_in_guild" };
  }

  const age = membershipAgeMs(claims, now);
  if (age < membershipSoftTtlMs()) return { status: "fresh" };

  // 2026-10-16 セキュリティ精査: 問い合わせはユーザーごとに 1 分 1 回まで。
  // 古い (soft TTL 超えの) アクセストークンを、更新後の cookie を捨てながら
  // 送り続けると、リクエストのたびに Discord API と Supabase Admin を叩けて
  // しまい、Bot トークンのレート制限を使い切って他の人のログイン
  // (/auth/callback の fetchGuildMember) まで止められた。間引いた回は
  // deferred で通す — hard TTL を超えていれば auth.ts と RLS の鮮度の検査が
  // 別に拒否するので、ここで revoked にしない (同時に飛んだ正規の
  // リクエストを巻き込んでサインアウトさせないため)。
  //
  // 2026-12-23: hard TTL を超えているときは、先に確かめに行ったリクエストの結果を
  // 待つ。3 日ぶりに複数のタブを一度に開くと、1 本だけが確かめに行き、残りは
  // そのまま進んで「ACCESS DENIED」になっていた (開き直せば入れる)。
  const gate = await checkRateLimit("membership-reval", userId, 1, 60_000);
  if (!gate.allowed) {
    return age < membershipHardTtlMs()
      ? { status: "deferred", reason: "throttled" }
      : waitForConcurrentCheck(userId);
  }

  const membership = await fetchGuildMember(discordId);

  if (!membership.ok) {
    if (membership.reason === "not_in_guild") {
      // RLS が見る印も閉じる (signOut だけではサイトを通らない経路が残る)。
      await markGuildMembershipRevoked(userId, discordId);
      return { status: "revoked", reason: "not_in_guild" };
    }
    // discord_error / missing_config = 検証不能。hard TTL までは通す。
    if (age >= membershipHardTtlMs()) {
      return { status: "revoked", reason: "stale_unverifiable" };
    }
    return { status: "deferred", reason: membership.reason };
  }

  const isAdmin = userIsAdmin(membership.roles);
  try {
    await updateUserAppMetadata(userId, {
      discord_id: discordId,
      discord_guild_member: true,
      discord_roles: membership.roles,
      discord_member_verified_at: new Date(now).toISOString(),
      is_admin: isAdmin,
    });
  } catch (e) {
    console.error("[membership] app_metadata の更新に失敗", e);
    // 書き戻せなかった場合も hard TTL までは通す (Supabase 側の一時障害)。
    if (age >= membershipHardTtlMs()) {
      return { status: "revoked", reason: "stale_unverifiable" };
    }
    return { status: "deferred", reason: "metadata_write_failed" };
  }

  return { status: "refreshed", roles: membership.roles, isAdmin };
}

const WAIT_TRIES = 8;
const WAIT_INTERVAL_MS = 400;

/**
 * 同時に来た別のリクエストが確かめ直した結果を、DB の印で待つ (最長 3 秒ほど)。
 *
 * 新しい印が入ったら、確かめ直したのと同じ `refreshed` を返す (呼び出し側が
 * `refreshSession()` で受け取る)。入らなければ今までどおり `deferred`。
 * **メンバーでない印を見ても、ここでは失効にしない** — 前に外れたときの古い印
 * かもしれず、確かめている本人のリクエストを巻き込んでサインアウトさせるため。
 * 待つのも 1 人 1 分に 20 回まで (古いトークンの連打で Admin API を叩かせない)。
 */
async function waitForConcurrentCheck(
  userId: string,
): Promise<RevalidationOutcome> {
  const throttled = { status: "deferred", reason: "throttled" } as const;
  const turn = await checkRateLimit("membership-wait", userId, 20, 60_000);
  if (!turn.allowed) return throttled;
  for (let i = 0; i < WAIT_TRIES; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, WAIT_INTERVAL_MS));
    const meta = (await readUserAppMetadata(userId)) as MembershipClaims | null;
    if (
      meta?.discord_guild_member === true &&
      membershipAgeMs(meta, Date.now()) < membershipSoftTtlMs()
    ) {
      return {
        status: "refreshed",
        roles: meta.discord_roles ?? [],
        isAdmin: meta.is_admin === true,
      };
    }
  }
  return throttled;
}
