import "server-only";
import { unstable_rethrow } from "next/navigation";
import {
  createClient,
  createSupabaseServiceRoleClient,
} from "@/lib/supabase/server";
import { fetchAppSetting } from "@/lib/supabase/app-settings";
import { FFLOGS_LINK_LEASE_KEY, withSyncLease } from "./sync-lease-db";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import { findContentGroups } from "@/lib/content-groups";
import { extractDateFromTitle } from "@/lib/title-date";
import type { SessionLogEntry } from "@/lib/schedule/session-logs";
import { bridgeAllManualSessionLogsToVideos } from "./session-logs-video-bridge";
import { getValidFflogsOAuthToken } from "./fflogs-oauth";
import { parseFflogsReportCode } from "@/lib/fflogs-url";
import { parseEnglishVisibleDate } from "@/lib/fflogs-scrape-date";
import { fetchErrorReason } from "@/lib/fetch-error-reason";
import { jstYmdKey, resolveVideoJstYmd } from "@/lib/video-jst-date";
import { resolveSyncDeadline } from "@/lib/fflogs-sync-budget";
import {
  APP_UTC_OFFSET_ISO,
  APP_UTC_OFFSET_MS,
} from "@/lib/app-timezone";
import { jstYmdString } from "@/lib/jst-date";
import {
  buildFflogsReportsListUrl,
  buildFflogsScrapeHeaders,
  FFLOGS_SCRAPE_MAX_PAGES,
  FFLOGS_SCRAPE_TIMEOUT_MS,
} from "./fflogs-scrape-request";

/**
 * FFLogs v2 GraphQL wrapper.
 *
 * Endpoint:
 *   https://www.fflogs.com/api/v2/user (GraphQL POST)
 *   Authorization: Bearer <oauth_access_token>
 *
 * Returns reports the OAuth-authenticated user owns, including
 * Public + Unlisted + Private (subject to scope `view-user-profile`).
 *
 * The previous v1 REST wrapper was removed in 1.7.3 — v1 only
 * exposes Public reports and required a separate FFLOGS_API_KEY.
 * v2 OAuth is now the sole path.
 */

export type FflogsReport = {
  id: string;
  title: string;
  /** Unix millis of the first pull. */
  startMs: number;
  /** Unix millis of the last pull. */
  endMs: number;
  /** FFLogs zone id. Useful for content-name correlation later. */
  zone: number | null;
  /** FFLogs zone name (e.g. "AAC Light-heavyweight Tier"). Used to
   * verify the report content matches a video's content. */
  zoneName: string | null;
};

const FFLOGS_GRAPHQL_URL = "https://www.fflogs.com/api/v2/user";

/**
 * fflogs 同期全体の時間予算 (2026-07-12 監査 D-3)。
 *
 * cron / 手動 sync の実行関数は maxDuration=300s だが、v2 GraphQL
 * (25 頁 × 20s timeout) と HTML scrape (25 頁 × 20s) は逐次実行のため、
 * FFLogs が「全ページ遅いが応答はする」最悪ケースで理論 ~1000s に達し
 * 関数が途中 kill され得た。kill のタイミング次第では auto wipe 後・
 * relink 中に落ちて「Logs アイコンが翌日の cron まで部分欠落」する。
 *
 * 対策: 開始時に deadline を切り、各ページ取得の前に残余を確認して
 * 予算超過なら **部分結果 + truncated フラグ** で打ち切る。truncated 時は
 * auto wipe をスキップし (linkers は upsert/ignoreDuplicates + NULL 行のみ
 * 更新の追加型なので安全)、stale な auto リンクは次回の全量 sync で解消する。
 * 240s = maxDuration 300s - リンカー書き込み/診断集計の余白 60s。
 */
const FFLOGS_SYNC_TIME_BUDGET_MS = 240_000;
const FFLOGS_V1_BASE = "https://www.fflogs.com/v1";

/**
 * v1 REST fetcher — restored in 1.8.5 as the default/simplest path.
 * Requires `FFLOGS_API_KEY` env var + a display name in app_settings.
 * Returns ONLY Public reports (FFLogs API spec limit). v2 OAuth and
 * Cookie scrape are layered on top for users who need more visibility.
 */
export async function fetchFflogsReportsV1(
  username: string,
): Promise<{ ok: true; reports: FflogsReport[] } | { ok: false; reason: string }> {
  const apiKey = process.env.FFLOGS_API_KEY?.trim();
  if (!apiKey) return { ok: false, reason: "FFLOGS_API_KEY 未設定" };
  const url = new URL(
    `${FFLOGS_V1_BASE}/reports/user/${encodeURIComponent(username)}`,
  );
  url.searchParams.set("api_key", apiKey);
  try {
    const res = await fetch(url.toString(), {
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      if (res.status === 401) {
        return {
          ok: false,
          reason:
            "FFLOGS_API_KEY が無効です — fflogs.com/profile の Web API セクションで v1 Public Key を確認、Vercel に設定後 redeploy",
        };
      }
      if (res.status === 400 && /invalid user name/i.test(body)) {
        return {
          ok: false,
          reason: /^\d+$/.test(username)
            ? `数値 ID「${username}」は使えません — fflogs.com/profile の表示名（display name）を入力してください`
            : `表示名「${username}」が API に拒否されました — fflogs.com/profile と一致しているか確認`,
        };
      }
      if (res.status === 404) {
        return {
          ok: false,
          reason: `ユーザー「${username}」が見つかりません`,
        };
      }
      return {
        ok: false,
        reason: `fflogs v1 ${res.status}: ${body.slice(0, 200)}`,
      };
    }
    const data = (await res.json()) as Array<{
      id: string;
      title?: string;
      start: number;
      end: number;
      zone?: number;
    }>;
    if (!Array.isArray(data)) {
      return { ok: false, reason: "v1 レスポンス形式不正" };
    }
    return {
      ok: true,
      reports: data.map((r) => ({
        id: r.id,
        title: r.title ?? "",
        // v1 returns seconds (10 digits); convert to ms.
        startMs: r.start < 1e11 ? r.start * 1000 : r.start,
        endMs: r.end < 1e11 ? r.end * 1000 : r.end,
        zone: r.zone ?? null,
        zoneName: null, // v1 REST doesn't provide zone name
      })),
    };
  } catch (e) {
    return { ok: false, reason: "v1 fetch error: " + String(e) };
  }
}

/**
 * v2 GraphQL fetcher — uses the OAuth access token to fetch reports
 * including Unlisted / Private (subject to scope). Returns reports in
 * the same shape as `fetchFflogsReports` so the linker doesn't care
 * which API path was used.
 *
 * Note: GraphQL `reports` is paginated by ReportPagination. We fetch
 * the first ~16 pages (well over typical activity for one user) by
 * walking `has_more_pages`.
 */
/**
 * Introspect a GraphQL type's fields. Used as a diagnostic to find
 * any hidden / undocumented field that might expose Private reports
 * of the OAuth user.
 */
async function introspectType(
  accessToken: string,
  typeName: string,
): Promise<string[]> {
  try {
    const res = await fetch(FFLOGS_GRAPHQL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: `query Q($n: String!) { __type(name: $n) { name fields { name args { name type { name kind ofType { name kind } } } type { name kind ofType { name kind } } } } }`,
        variables: { n: typeName },
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: {
        __type?: {
          name?: string;
          fields?: Array<{
            name: string;
            args?: Array<{
              name: string;
              type?: { name?: string | null; kind?: string; ofType?: { name?: string | null; kind?: string } | null };
            }>;
            type?: {
              name?: string | null;
              kind?: string;
              ofType?: { name?: string | null; kind?: string } | null;
            };
          }>;
        } | null;
      };
    };
    const fields = json.data?.__type?.fields ?? [];
    return fields.map((f) => {
      const typeName =
        f.type?.name ?? f.type?.ofType?.name ?? f.type?.kind ?? "";
      const argList = (f.args ?? [])
        .map((a) => {
          const t = a.type?.name ?? a.type?.ofType?.name ?? a.type?.kind ?? "";
          return `${a.name}: ${t}`;
        })
        .join(", ");
      const argStr = argList ? `(${argList})` : "";
      return `${f.name}${argStr}${typeName ? `: ${typeName}` : ""}`;
    });
  } catch {
    return [];
  }
}

/**
 * Comprehensive introspection across types likely to contain
 * report-related fields. Returns a structured map for the diag panel.
 */
export async function introspectFflogsSchema(
  accessToken: string,
): Promise<{ user: string[]; reportData: string[]; query: string[] }> {
  const [user, reportData, query] = await Promise.all([
    introspectType(accessToken, "User"),
    introspectType(accessToken, "ReportData"),
    introspectType(accessToken, "Query"),
  ]);
  return { user, reportData, query };
}

/**
 * Fetch the authenticated user's profile (id + name). Used as the
 * first step before paginating their reports — `User` type does NOT
 * have a `reports` field per introspection, so we have to filter
 * `reportData.reports` by owner client-side.
 */
async function fetchCurrentUser(
  accessToken: string,
): Promise<
  { ok: true; id: number; name: string } | { ok: false; reason: string }
> {
  try {
    const res = await fetch(FFLOGS_GRAPHQL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: `query { userData { currentUser { id name } } }`,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (res.status === 401) {
        return {
          ok: false,
          reason:
            "FFLogs OAuth トークンが無効です — 設定で再認証してください",
        };
      }
      return {
        ok: false,
        reason: `fflogs v2 ${res.status}: ${text.slice(0, 200)}`,
      };
    }
    const json = (await res.json()) as {
      errors?: Array<{ message?: string }>;
      data?: {
        userData?: {
          currentUser?: { id?: number; name?: string } | null;
        };
      };
    };
    if (json.errors?.length) {
      return {
        ok: false,
        reason: "fflogs v2 GraphQL error: " + json.errors[0]!.message,
      };
    }
    const u = json.data?.userData?.currentUser;
    if (!u || typeof u.id !== "number") {
      return {
        ok: false,
        reason:
          "現在のユーザー情報が取得できません — OAuth scope が view-user-profile を含んでいるか確認してください",
      };
    }
    return { ok: true, id: u.id, name: u.name ?? "" };
  } catch (e) {
    return { ok: false, reason: "fetch error: " + String(e) };
  }
}

export type FflogsV2Result =
  | {
      ok: true;
      reports: FflogsReport[];
      /** Diagnostic: total reports across pages before owner filter. */
      rawCount: number;
      /** Diagnostic: how many passed `owner.id == me.id || owner.name == me.name`. */
      ownedCount: number;
      /** Diagnostic: the authenticated user identity used. */
      me: { id: number; name: string };
      /** Diagnostic: top owners of fetched reports (helps diagnose why ownedCount = 0). */
      ownersSample: Array<{ id: number | null; name: string | null; count: number }>;
      /** D-3: 時間予算超過でページングを途中打ち切りした (部分結果)。 */
      truncated?: boolean;
    }
  | { ok: false; reason: string };

/**
 * guild のレポート一覧 (W-5、2026-09-07)。
 *
 * FFLogs 上に static (guild) を作って FFLogs Uploader でそれを選んでいる
 * 固定では、guild のレポート一覧が「その固定の全ログ」になる。URL を貼る
 * 前にレポートを見つけられるので、取り込みの起点として使う。
 *
 * `fetchFflogsReportsV2` (userID 版) との違い:
 *
 *   - **1 ページだけ**引く。取り込み枠 (1 回 40 件) より多く発見しても
 *     その回では取り込めず、次回また同じ一覧の先頭を引くので、25 ページ
 *     漁る意味がない (userID 版は「動画とのひも付け」用に全件必要だった)。
 *   - owner でのフィルタをしない。guild のレポートは誰が上げても
 *     その固定のログなので、上げた人で絞ると計測担当が交代したときに
 *     取りこぼす。
 *
 * Unlisted が含まれるかは**保証しない**。`reports(userID:)` は実測で
 * Public のみだった (上の調査コメント)。guild 側の挙動は本番の guild で
 * 実測するまで断定できないので、取れた分だけ使い、取れないぶんは従来の
 * URL 貼り付け / session cookie 経路に任せる。
 */
export async function fetchFflogsGuildReports(
  accessToken: string,
  guildId: string,
  limit: number,
): Promise<
  { ok: true; reports: FflogsReport[] } | { ok: false; reason: string }
> {
  const id = Number((guildId ?? "").trim());
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, reason: "guild ID が数値ではありません" };
  }
  const query = `query ($guildID: Int!, $limit: Int!) {
    reportData {
      reports(guildID: $guildID, limit: $limit, page: 1) {
        data {
          code
          title
          startTime
          endTime
          zone { id name }
        }
      }
    }
  }`;
  try {
    const res = await fetch(FFLOGS_GRAPHQL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables: { guildID: id, limit } }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (res.status === 401) {
        return {
          ok: false,
          reason: "FFLogs OAuth トークンが無効です — 設定で再認証してください",
        };
      }
      return { ok: false, reason: `fflogs v2 ${res.status}: ${text.slice(0, 200)}` };
    }
    const json = (await res.json()) as {
      errors?: Array<{ message?: string }>;
      data?: {
        reportData?: {
          reports?: {
            data?: Array<{
              code: string;
              title?: string | null;
              startTime: number;
              endTime: number;
              zone?: { id?: number | null; name?: string | null } | null;
            }>;
          };
        };
      };
    };
    if (json.errors?.length) {
      // guild ID が違う / 権限が無いときもここに来る。文言をそのまま返して
      // 設定画面で原因が読めるようにする。
      return {
        ok: false,
        reason: "fflogs v2 GraphQL error: " + json.errors[0]!.message,
      };
    }
    const rows = json.data?.reportData?.reports?.data ?? [];
    return {
      ok: true,
      reports: rows.map((r) => ({
        id: r.code,
        title: r.title ?? "",
        startMs: r.startTime,
        endMs: r.endTime,
        zone: r.zone?.id ?? null,
        zoneName: r.zone?.name ?? null,
      })),
    };
  } catch (e) {
    return { ok: false, reason: "fetch error: " + String(e) };
  }
}

/**
 * 接続した FFLogs アカウント自身の直近レポート (W-5、2026-09-07)。
 *
 * guild を作っていない固定 (計測担当が個人アカウントで上げている) 向けの
 * 発見元。`fetchFflogsReportsV2` と同じ `reports(userID:)` を使うが、
 * こちらは**1 ページだけ**引く (動画とのひも付けには全件が要るが、
 * 発見は直近だけで足りる)。
 *
 * 実測どおり **Public のレポートだけ**が返る。Unlisted 運用の固定では
 * 拾えないので、UI 側でその制約を明示している。
 */
export async function fetchFflogsRecentOwnReports(
  accessToken: string,
  limit: number,
): Promise<
  { ok: true; reports: FflogsReport[] } | { ok: false; reason: string }
> {
  const me = await fetchCurrentUser(accessToken);
  if (!me.ok) return { ok: false, reason: me.reason };
  const query = `query ($userID: Int!, $limit: Int!) {
    reportData {
      reports(userID: $userID, limit: $limit, page: 1) {
        data {
          code
          title
          startTime
          endTime
          zone { id name }
        }
      }
    }
  }`;
  try {
    const res = await fetch(FFLOGS_GRAPHQL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables: { userID: me.id, limit } }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, reason: `fflogs v2 ${res.status}: ${text.slice(0, 200)}` };
    }
    const json = (await res.json()) as {
      errors?: Array<{ message?: string }>;
      data?: {
        reportData?: {
          reports?: {
            data?: Array<{
              code: string;
              title?: string | null;
              startTime: number;
              endTime: number;
              zone?: { id?: number | null; name?: string | null } | null;
            }>;
          };
        };
      };
    };
    if (json.errors?.length) {
      return {
        ok: false,
        reason: "fflogs v2 GraphQL error: " + json.errors[0]!.message,
      };
    }
    const rows = json.data?.reportData?.reports?.data ?? [];
    return {
      ok: true,
      reports: rows.map((r) => ({
        id: r.code,
        title: r.title ?? "",
        startMs: r.startTime,
        endMs: r.endTime,
        zone: r.zone?.id ?? null,
        zoneName: r.zone?.name ?? null,
      })),
    };
  } catch (e) {
    return { ok: false, reason: "fetch error: " + String(e) };
  }
}

export async function fetchFflogsReportsV2(
  accessToken: string,
  deadlineAtMs?: number,
): Promise<FflogsV2Result> {
  // Step 1: identify the authenticated user.
  const me = await fetchCurrentUser(accessToken);
  if (!me.ok) return me;

  // Step 2: query `reports(userID: me.id)` — this is the API's
  // canonical way to fetch reports OWNED BY a specific user.
  //
  // 仕様 (実測で確定): `reports(userID:)` はその user の Public レポート
  // のみ返す。本人 OAuth でも Unlisted / Private は露出されない。
  //
  // 【最終結論 — 再検証不要 (2026-06-11, PR #179 で本番再実測済み)】
  // フィルタなし `reports()` (startTime で直近 2 年に絞り込み、25 ページ
  // × 25 件 = 625 件上限) も実測したが、結果は raw=625 / 自分名義=0 —
  // guild 共有の他人名義レポートだけが返り、自分の Private / Unlisted
  // は 1 件も含まれなかった。v2 API 経由で自分の非 Public レポートを
  // 一覧取得する方法は存在しない。Private / Unlisted の取得経路は
  // session cookie + HTML scrape (fetchFflogsReportsHtmlScrape) か、
  // メモポップオーバーでの手動紐づけのみ。
  const all: FflogsReport[] = [];
  const allOwners = new Map<string, { id: number | null; name: string | null; count: number }>();
  let rawCount = 0;
  // FFLogs v2 caps page at 25 ("maximum allowed page is 25 until the
  // performance of paginated queries can be improved"). With limit=25
  // per page, total cap = 25 × 25 = 625 reports, which is plenty for
  // any active group.
  const MAX_PAGES = 25;
  let truncated = false;
  for (let page = 1; page <= MAX_PAGES; page++) {
    // D-3: 時間予算超過なら部分結果で打ち切り (呼び出し側が wipe をスキップ)。
    if (deadlineAtMs !== undefined && Date.now() > deadlineAtMs) {
      truncated = true;
      break;
    }
    const query = `query ($userID: Int!, $page: Int!) {
      reportData {
        reports(userID: $userID, limit: 25, page: $page) {
          has_more_pages
          data {
            code
            title
            startTime
            endTime
            zone { id name }
            owner { id name }
          }
        }
      }
    }`;
    try {
      const res = await fetch(FFLOGS_GRAPHQL_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ query, variables: { userID: me.id, page } }),
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        if (res.status === 401) {
          return {
            ok: false,
            reason:
              "FFLogs OAuth トークンが無効です — 設定で再認証してください",
          };
        }
        return {
          ok: false,
          reason: `fflogs v2 ${res.status}: ${text.slice(0, 200)}`,
        };
      }
      const json = (await res.json()) as {
        errors?: Array<{ message?: string }>;
        data?: {
          reportData?: {
            reports?: {
              has_more_pages?: boolean;
              data?: Array<{
                code: string;
                title?: string | null;
                startTime: number;
                endTime: number;
                zone?: { id?: number | null; name?: string | null } | null;
                owner?: { id?: number | null; name?: string | null } | null;
              }>;
            };
          };
        };
      };
      if (json.errors?.length) {
        return {
          ok: false,
          reason: "fflogs v2 GraphQL error: " + json.errors[0]!.message,
        };
      }
      const reports = json.data?.reportData?.reports;
      if (!reports?.data) break;
      for (const r of reports.data) {
        rawCount += 1;
        // Track owners for diagnostic.
        const ownerKey = String(r.owner?.id ?? r.owner?.name ?? "(unknown)");
        const existing = allOwners.get(ownerKey);
        if (existing) {
          existing.count += 1;
        } else {
          allOwners.set(ownerKey, {
            id: typeof r.owner?.id === "number" ? r.owner.id : null,
            name: r.owner?.name ?? null,
            count: 1,
          });
        }
        // Sanity check: reports(userID:) should only return reports
        // owned by that user, but just in case the API changes,
        // cross-verify owner.id matches. Skip with NO match required
        // (since the userID filter already enforces ownership).
        const ownerIdStr = r.owner?.id != null ? String(r.owner.id) : null;
        if (
          ownerIdStr !== null &&
          ownerIdStr !== String(me.id) &&
          r.owner?.name !== me.name
        ) {
          // owner is provided AND differs from me — skip defensively
          continue;
        }
        // v2 GraphQL `startTime` / `endTime` are documented to return
        // Unix milliseconds. Defensive magnitude check protects
        // against future spec changes.
        const sMs = r.startTime < 1e11 ? r.startTime * 1000 : r.startTime;
        const eMs = r.endTime < 1e11 ? r.endTime * 1000 : r.endTime;
        all.push({
          id: r.code,
          title: r.title ?? "",
          startMs: sMs,
          endMs: eMs,
          zone: r.zone?.id ?? null,
          zoneName: r.zone?.name ?? null,
        });
      }
      if (!reports.has_more_pages) break;
    } catch (e) {
      return { ok: false, reason: "fetch error: " + String(e) };
    }
  }
  // Top 5 owners for the diagnostic panel.
  const ownersSample = [...allOwners.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);
  return {
    ok: true,
    reports: all,
    rawCount,
    ownedCount: all.length,
    me: { id: me.id, name: me.name },
    ownersSample,
    truncated,
  };
}

/**
 * HTML scrape fallback — fetches the public reports-list page
 * (`https://www.fflogs.com/user/reports-list/{userId}`) and parses
 * the report rows out. Used when the v2 GraphQL endpoint returns 0
 * owned reports despite OAuth auth (apparently a v2 schema limitation
 * for some users).
 *
 * Limitations:
 *   - Only fetches Public + (probably) Unlisted reports — the public
 *     web page doesn't expose Private reports without login session.
 *     Truly Private reports still need manual binding via the memo
 *     popover.
 *   - HTML parser uses regex (no cheerio dep) so it's brittle to
 *     FFLogs page redesigns. If FFLogs ships a layout change, this
 *     function will start returning 0 reports — at which point we'd
 *     either need to update the regex or return to API-only.
 */
/**
 * Extract a Unix timestamp (ms) from arbitrary HTML context. Tries
 * multiple formats because FFLogs may render dates differently per
 * locale (en / ja) or use JavaScript-friendly attributes
 * (data-timestamp, datetime). Returns null if no parseable date is
 * found.
 */
/**
 * 1.9.25 rewrite: extract timestamp from HTML context, picking the
 * date CLOSEST to `anchorPos` (the report-link position in `ctx`).
 *
 * Why the rewrite: earlier versions returned the FIRST regex hit by
 * priority. With a 3000-char context window this often picked up a
 * neighboring report's date OR the "Created by NAME on DATE" line
 * (which is the upload time, NOT the raid date). Confirmed user case:
 * "Created by Aranrhod on Sat Mar 21 2026" → matched a 2026-03-23
 * video, off by 2 days, because some 3-23 date elsewhere in the page
 * leaked into the context window.
 *
 * New algorithm:
 *   1. Scan ALL date patterns in `ctx`
 *   2. SKIP any candidate immediately preceded by `Created`/`Uploaded`/
 *      `Posted` markers within ~30 chars — these are upload/edit
 *      timestamps, not raid timestamps
 *   3. Sort surviving candidates by (priority, distance to anchorPos)
 *   4. Return the best
 *
 * Priority ranking (lower is preferred):
 *   1. Japanese visible date (年月日) — usually the rendered raid date
 *   2. English visible date (Month D, YYYY)
 *   3. ISO visible date
 *   4. <time datetime="..."> attribute
 *   5. data-timestamp / data-time attribute
 *   6. Standalone Unix timestamp
 */
function extractTimestampMs(
  ctx: string,
  anchorPos = 0,
): number | null {
  type Cand = { pos: number; ms: number; priority: number };
  const candidates: Cand[] = [];

  /** Heuristic: if the date is immediately preceded by "Created" /
   * "Uploaded" / "Posted" / "Last updated" within `lookbehind` chars,
   * it's an upload metadata timestamp and should be ignored.
   * Looks at the *raw* characters preceding the match position. */
  const isUploadMetadataAt = (pos: number) => {
    const before = ctx.slice(Math.max(0, pos - 50), pos);
    return /Created\s+by|Uploaded|Posted\s+by|Last\s+updated|Updated\s+on|Modified\s+on/i.test(
      before,
    );
  };

  const pad = (s: string) => s.padStart(2, "0");

  // 1. Japanese: 2026年4月17日 [HH:MM]
  for (const m of ctx.matchAll(
    /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*(\d{1,2}):(\d{2}))?/g,
  )) {
    if (isUploadMetadataAt(m.index!)) continue;
    const t = Date.parse(
      `${m[1]}-${pad(m[2]!)}-${pad(m[3]!)}T${pad(m[4] ?? "0")}:${pad(
        m[5] ?? "0",
      )}:00${APP_UTC_OFFSET_ISO}`,
    );
    if (Number.isFinite(t))
      candidates.push({ pos: m.index!, ms: t, priority: 1 });
  }

  // 2. English: April 17, 2026 [12:33 AM]
  //    (「Created by NAME on Sat Mar 21 2026」のようなカンマ無しの形は
  //    この正規表現に当たらない — アップロード時刻なので当たらなくてよい)
  //    2026-10-01: 解釈は parseEnglishVisibleDate に明示的に任せる。以前の
  //    `Date.parse(text + " +0900")` は時刻の無い形で NaN を返し、時刻の
  //    無い英語の日付が黙って候補から落ちていた。
  for (const m of ctx.matchAll(
    /([A-Z][a-z]+\s+\d{1,2},\s+\d{4}(?:\s+\d{1,2}:\d{2}\s*(?:AM|PM)?)?)/g,
  )) {
    if (isUploadMetadataAt(m.index!)) continue;
    const t = parseEnglishVisibleDate(m[0], APP_UTC_OFFSET_ISO);
    if (t !== null)
      candidates.push({ pos: m.index!, ms: t, priority: 2 });
  }

  // 3. ISO: 2026-04-17 / 2026/04/17 [HH:MM]
  for (const m of ctx.matchAll(
    /(?<![\d-])(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?(?![-/\d])/g,
  )) {
    if (isUploadMetadataAt(m.index!)) continue;
    const t = Date.parse(
      `${m[1]}-${pad(m[2]!)}-${pad(m[3]!)}T${pad(m[4] ?? "0")}:${pad(
        m[5] ?? "0",
      )}:00${APP_UTC_OFFSET_ISO}`,
    );
    if (Number.isFinite(t))
      candidates.push({ pos: m.index!, ms: t, priority: 3 });
  }

  // 4. <time datetime="ISO"> attribute
  for (const m of ctx.matchAll(/datetime\s*=\s*"([^"]+)"/g)) {
    if (isUploadMetadataAt(m.index!)) continue;
    const t = Date.parse(m[1]!);
    if (Number.isFinite(t))
      candidates.push({ pos: m.index!, ms: t, priority: 4 });
  }

  // 5. data-* numeric timestamp
  for (const m of ctx.matchAll(
    /data-(?:timestamp|time|start|started|datetime)\s*=\s*"(\d{10,13})"/g,
  )) {
    if (isUploadMetadataAt(m.index!)) continue;
    const n = parseInt(m[1]!, 10);
    candidates.push({
      pos: m.index!,
      ms: n > 1e11 ? n : n * 1000,
      priority: 5,
    });
  }

  // 6. Standalone Unix timestamp
  for (const m of ctx.matchAll(/\b(1[0-9]{9}|1[5-9][0-9]{11})\b/g)) {
    if (isUploadMetadataAt(m.index!)) continue;
    const n = parseInt(m[1]!, 10);
    candidates.push({
      pos: m.index!,
      ms: n > 1e11 ? n : n * 1000,
      priority: 6,
    });
  }

  if (candidates.length === 0) return null;

  // Sort: priority asc, then distance to anchor asc.
  candidates.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return Math.abs(a.pos - anchorPos) - Math.abs(b.pos - anchorPos);
  });

  return candidates[0]!.ms;
}

const SCRAPE_REDIRECT_REASON =
  "FFLogs にリダイレクトされました — session cookie が期限切れか無効です。fflogs.com に再ログインして cookie を取り直してください";

type ScrapePageResult =
  | { ok: true; html: string }
  | { ok: false; reason: string };

/**
 * 2.9 (2026-06-11): scrape の HTTP 取得部を経路選択つきで切り出し。
 *
 * ポータル全ページの Node runtime 化 (#181) 直後の本番実測で、Node Lambda
 * IP からの fflogs.com scrape は Cloudflare bot 判定で**恒常的に** 403 に
 * なることが確定した (Edge IP は通る — 2.8 実測 459 件取得)。ページ側
 * runtime を Edge に戻すと cold start が再発するため、外向き fetch だけを
 * Edge route (`/api/fflogs/scrape-proxy`) に切り出して中継する。
 *
 * 経路:
 *   - Vercel 上 → Edge proxy 経由 (manual 連動 / cron の両方)。cron も
 *     元々 Node runtime なので、これで日次 scrape も Edge IP 化される
 *   - ローカル dev → 直接 fetch (IP 経路の差が無いので proxy 不要)
 *   - proxy 自体に到達できない (env 不備等) → 直接 fetch に fallback
 *     (Vercel 上では結局 403 になり得るが、「proxy 設定ミスで全停止」
 *     より failure モードが一段マシで、reason の経路表記で切り分け可能)
 */
async function fetchScrapePageHtml(
  userId: number,
  page: number,
  sessionCookie?: string | null,
): Promise<ScrapePageResult> {
  // 2.9 follow-up (2026-06-12): `VERCEL === "1"` 単独の判定だと、
  // `vercel env pull` 製の .env.local にも VERCEL="1" が含まれるため
  // ローカル dev でも proxy 経路に入ってしまう (host 未設定の warn を
  // 出して fallback で動いてはいたが、将来 env pull に
  // VERCEL_PROJECT_PRODUCTION_URL が入ると dev の scrape が本番 Edge
  // proxy を経由する footgun になる)。`next dev` では NODE_ENV が必ず
  // "development" になる (.env からの上書き不可) ことを利用して dev を
  // 確実に直接 fetch に倒す。
  if (process.env.VERCEL === "1" && process.env.NODE_ENV === "production") {
    const viaProxy = await fetchScrapePageViaEdgeProxy(
      userId,
      page,
      sessionCookie,
    );
    if (viaProxy !== null) return viaProxy;
  }
  return fetchScrapePageDirect(userId, page, sessionCookie);
}

/**
 * Edge proxy 経由の 1 ページ取得。戻り値 `null` は「proxy 経路自体が
 * 使えない / 到達できない」を意味し、呼び出し元が直接 fetch に fallback
 * する。fflogs からの 403 等は proxy が 200 JSON で中継してくるので
 * fallback せずそのまま結果として返す (Node 直叩きでも 403 になるだけ)。
 */
async function fetchScrapePageViaEdgeProxy(
  userId: number,
  page: number,
  sessionCookie?: string | null,
): Promise<ScrapePageResult | null> {
  const secret = process.env.CRON_SECRET?.trim();
  // VERCEL_PROJECT_PRODUCTION_URL は Vercel が自動注入する本番ドメイン
  // (protocol なし)。deployment URL (VERCEL_URL) と違い Deployment
  // Protection の対象外で、本番 / demo 両プロジェクトで自身を指す。
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (!secret || !host) {
    console.warn(
      "[fflogs] scrape-proxy 経路に必要な env が無い (CRON_SECRET / VERCEL_PROJECT_PRODUCTION_URL) — 直接 fetch に fallback",
    );
    return null;
  }
  try {
    const res = await fetch(`https://${host}/api/fflogs/scrape-proxy`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({
        userId,
        page,
        sessionCookie: sessionCookie?.trim() || null,
      }),
      // proxy 側の fflogs fetch タイムアウト (20s) + 中継マージン
      signal: AbortSignal.timeout(FFLOGS_SCRAPE_TIMEOUT_MS + 5_000),
      cache: "no-store",
      // 2026-10-01 監査 S-7: CRON_SECRET を載せるので、3xx で別の宛先へ
      // Authorization ごと転送させない (logs-auto-sync.ts の #397 と同じ)。
      redirect: "error",
    });
    // 2.9 follow-up (2026-06-12): 429 は proxy.ts 前段の rate limit
    // (60 req/60s)。直接 fetch に fallback しても Node IP の恒常 403 で
    // 20s × 残ページを浪費して結局失敗するだけなので、即時に明確な
    // reason で打ち切る (cron は翌日再実行、手動はユーザーが再実行)。
    if (res.status === 429) {
      return {
        ok: false,
        reason: `scrape-proxy がレート制限中 (429, page ${page}) — 連動が同時に複数走っていないか確認し、1 分ほど待って再実行してください`,
      };
    }
    if (!res.ok) {
      console.warn(
        `[fflogs] scrape-proxy が ${res.status} を返却 — 直接 fetch に fallback`,
      );
      return null;
    }
    const data = (await res.json()) as {
      status: number;
      redirected: boolean;
      html: string | null;
    };
    if (data.redirected) return { ok: false, reason: SCRAPE_REDIRECT_REASON };
    if (data.status !== 200 || typeof data.html !== "string") {
      return {
        ok: false,
        reason: `fflogs HTML scrape ${data.status} (page ${page}, edge 経由)`,
      };
    }
    return { ok: true, html: data.html };
  } catch (e) {
    console.warn("[fflogs] scrape-proxy fetch error — 直接 fetch に fallback:", e);
    return null;
  }
}

/** 直接 fetch (ローカル dev / proxy 不達時の fallback)。 */
async function fetchScrapePageDirect(
  userId: number,
  page: number,
  sessionCookie?: string | null,
): Promise<ScrapePageResult> {
  try {
    const res = await fetch(buildFflogsReportsListUrl(userId, page), {
      cache: "no-store",
      headers: buildFflogsScrapeHeaders(sessionCookie),
      signal: AbortSignal.timeout(FFLOGS_SCRAPE_TIMEOUT_MS),
      // Don't auto-follow login redirects — if the cookie is invalid
      // FFLogs will redirect to /login, and a redirect signals "not
      // really logged in". We want to detect that.
      redirect: "manual",
    });
    // Manual redirect: 3xx means cookie expired or invalid.
    if (res.status >= 300 && res.status < 400) {
      return { ok: false, reason: SCRAPE_REDIRECT_REASON };
    }
    if (!res.ok) {
      return {
        ok: false,
        reason: `fflogs HTML scrape ${res.status} (page ${page}, direct)`,
      };
    }
    return { ok: true, html: await res.text() };
  } catch (e) {
    // ⚠ String(e) を使わない: ヘッダ値が不正だと cookie がそのまま載る。
    return { ok: false, reason: "HTML scrape fetch error: " + fetchErrorReason(e) };
  }
}

async function fetchFflogsReportsHtmlScrape(
  userId: number,
  sessionCookie?: string | null,
  deadlineAtMs?: number,
): Promise<
  | {
      ok: true;
      reports: FflogsReport[];
      htmlPageSize: number;
      htmlCodesFound: number;
      /** Sample of HTML around the first detected report code — for debugging. */
      htmlSample?: string;
      /** D-3: 時間予算超過でページングを途中打ち切りした (部分結果)。 */
      truncated?: boolean;
    }
  | { ok: false; reason: string }
> {
  const all: FflogsReport[] = [];
  const seen = new Set<string>();
  let firstPageSize = 0;
  let totalCodesSeen = 0;
  let htmlSample: string | undefined;
  let truncated = false;
  for (let page = 1; page <= FFLOGS_SCRAPE_MAX_PAGES; page++) {
    // D-3: 時間予算超過なら部分結果で打ち切り。
    if (deadlineAtMs !== undefined && Date.now() > deadlineAtMs) {
      truncated = true;
      break;
    }
    // 2.9 (2026-06-11): HTTP 取得は fetchScrapePageHtml に委譲 (Vercel 上は
    // Edge proxy 経由 / dev は直接 fetch)。偽装ヘッダー・redirect 検出・
    // タイムアウトは fflogs-scrape-request.ts + ヘルパー側に集約。
    const fetched = await fetchScrapePageHtml(userId, page, sessionCookie);
    if (!fetched.ok) return fetched;
    const html = fetched.html;
    if (page === 1) firstPageSize = html.length;
    const before = all.length;
    // Permissive: scan for any `/reports/{code}` link, then look at
    // the surrounding ~3000 chars (above + below) for a date in any
    // of several formats (EN, JP, ISO, data-timestamp, datetime).
    const linkPattern =
      /\/reports\/([A-Za-z0-9]{8,})(?:[?#"\s]|$)/g;
    let m;
    while ((m = linkPattern.exec(html)) !== null) {
      const code = m[1]!;
      if (seen.has(code)) continue;
      totalCodesSeen += 1;
      // 1.9.25: tightened from ±1500 → ±400 chars (= 800 total).
      // Wider windows leak adjacent rows' dates and the page-wide
      // "Created by NAME on DATE" header, producing wrong matches.
      // 800 chars is enough to span 1 report row's HTML in most
      // FFLogs templates without bleeding into neighbors.
      const ctxStart = Math.max(0, m.index - 400);
      const ctxEnd = Math.min(html.length, m.index + 400);
      const ctx = html.slice(ctxStart, ctxEnd);
      // Anchor: the link's position WITHIN ctx (used by the closest-
      // date selection in extractTimestampMs).
      const anchorPos = m.index - ctxStart;
      if (!htmlSample) {
        htmlSample = ctx.slice(0, 800);
      }
      const tMs = extractTimestampMs(ctx, anchorPos);
      if (tMs == null) continue;
      // Title: try `<a href="/reports/CODE">TITLE</a>` form first.
      const titleMatch = ctx.match(
        new RegExp(
          `<a[^>]+href="/reports/${code}[^"]*"[^>]*>([^<]+)</a>`,
        ),
      );
      const title = titleMatch?.[1]?.replace(/\s+/g, " ").trim() ?? "";
      seen.add(code);
      all.push({
        id: code,
        title,
        startMs: tMs,
        endMs: tMs,
        zone: null,
        zoneName: null,
      });
    }
    // Stop once a page yields no new reports (end of list).
    if (all.length === before) break;
  }
  return {
    ok: true,
    reports: all,
    htmlPageSize: firstPageSize,
    htmlCodesFound: totalCodesSeen,
    htmlSample,
    truncated,
  };
}

export type FflogsLinkDetail = {
  /** Whether this match was for a video card or a past session. */
  kind: "video" | "session";
  /** Video title for `kind=video`, raw_date string for `kind=session`. */
  label: string;
  reportTitle: string;
  reportUrl: string;
  /** JST calendar date inferred from the video title or session, for
   * verifying matches at a glance. */
  videoDate?: string;
  /** JST calendar date of the FFLogs report start time. */
  reportDate?: string;
  /** Report's start time formatted in JST (YYYY-MM-DD HH:mm). Surfaces
   * the actual raid moment, not just the calendar date — lets the user
   * spot timezone / parsing bugs. */
  reportStartJst?: string;
};

export type FflogsLinkResult = {
  ok: boolean;
  reason?: string;
  /** Reports retrieved from the FFLogs API. */
  reportsScanned: number;
  /** Videos checked for matching (kind=video, logs_url IS NULL). */
  videosScanned: number;
  /** Videos that got their logs_url set this run. */
  matched: number;
  /** Past sessions checked (logs_url IS NULL). */
  sessionsScanned: number;
  /** Past sessions that got their logs_url set this run. */
  sessionsMatched: number;
  /** Native (TODO #2) sessions checked (status='DECISION', not yet linked). */
  nativeSessionsScanned: number;
  /** Native sessions that got their FFLogs URL set this run. */
  nativeSessionsMatched: number;
  /** Per-match detail for the result panel. */
  details: FflogsLinkDetail[];
  /**
   * D-3 (2026-07-12 監査): 時間予算超過でレポート取得を途中打ち切りした。
   * この run は部分同期 — auto wipe はスキップされ、追加リンクのみ実施。
   * stale な auto リンクは次回の全量 sync で解消される。
   */
  truncated?: boolean;
  /**
   * 第4ステップ (2026-07-12): 日付登録された manual session logs から
   * 同日の logs_url 未設定動画へ橋渡しした動画数。
   */
  manualLogsBridged?: number;
  /** 第4ステップ: manual log を持つ対象日数。 */
  manualLogDaysScanned?: number;
  /** Diagnostic — date range of fetched FFLogs reports (for empty-match debugging). */
  reportsDateRange?: { earliest: string; latest: string };
  /** Diagnostic — fields available on FFLogs `User` type (introspected). */
  userTypeFields?: string[];
  /** Diagnostic — fields on `ReportData` and `Query` root (introspected). */
  schemaIntrospect?: { user: string[]; reportData: string[]; query: string[] };
  /** Diagnostic — date range of unmatched videos. */
  videosDateRange?: { earliest: string; latest: string };
  /** Diagnostic — date range of unmatched sessions. */
  sessionsDateRange?: { earliest: string; latest: string };
  /** Diagnostic — sample of fetched reports (most recent first). */
  reportSamples?: Array<{ date: string; title: string; url: string }>;
  /** Diagnostic — the username actually queried (echo back to verify). */
  queriedUsername?: string;
  /** Which API path was used: v1 (display-name + key) or v2 (OAuth). */
  apiPath?: "v1" | "v2";
  /**
   * Deep diagnostic info for empty-results debugging. Surfaces what
   * each fetch attempt actually returned at the wire level so we can
   * tell if the query is hitting the API correctly but no rows pass
   * the owner filter, vs. the API itself returns nothing.
   */
  diag?: {
    /** GraphQL: total reports across all pages BEFORE owner filter. */
    v2RawCount?: number;
    /** GraphQL: reports passing the owner filter (this becomes our reports). */
    v2OwnedCount?: number;
    /** GraphQL: currentUser id + name resolved via the auth context. */
    v2Me?: { id: number; name: string };
    /** GraphQL: sample of owners from raw results (first 5 unique). */
    v2OwnersSample?: Array<{ id: number | null; name: string | null; count: number }>;
    /** HTML scrape: page 1 response size in bytes. */
    htmlPageSize?: number;
    /** HTML scrape: number of /reports/CODE links found (before any filter). */
    htmlCodesFound?: number;
    /** Whether a session cookie was applied to the HTML scrape. */
    cookieUsed?: boolean;
    /** session cookie が scrape 成功により実際に削除されたか。false なら温存中 (次回連動でも使われる)。 */
    cookieDeleted?: boolean;
    /** Reports returned by the HTML scrape pass. */
    htmlReportCount?: number;
    /** HTML scrape error reason if any. */
    htmlScrapeError?: string;
    /** Sample of HTML around the first report code — for date-format debugging. */
    htmlSample?: string;
    /** Number of videos skipped because they had no `posted_at`. */
    videosSkippedNoPostedAt?: number;
    /** Number of videos where title-date was successfully extracted. */
    titleDateHitCount?: number;
    /** Number of videos where title-date extraction FAILED (fell back to posted_at). */
    titleDateMissCount?: number;
    /** Sample of video titles where title-date extraction failed (first 10). */
    titleDateMissSample?: string[];
    /** 第4ステップ (2026-07-12): 時間予算超過で manual 橋渡しを打ち切った。 */
    manualBridgeSkippedBudget?: boolean;
  };
};

// 1.9.24: 全 ms ウィンドウ定数を撤廃。マッチは「同 JST カレンダー
// 日」のみで判定するため。 (履歴: 1.9.2 で MATCH_WINDOW_MS=±18h、
// 1.9.4 で同日厳格、1.9.15 で ±12h + 22:00 JST anchor、1.9.24 で
// シンプル化 — Log の startTime はコンテンツ挑戦日なので外れ値に
// ならない、というユーザー知見)。

/**
 * Match FFLogs reports to videos AND past sessions in one pass.
 *
 * The two linkers run independently — the same FFLogs report can be
 * claimed by both one video AND one session (a recorded raid night
 * has both: a video that got uploaded, plus the session itself).
 *
 * Match rules:
 *   - Video: report.start within ±36h of video.posted_at. Generous
 *     because videos are often uploaded the morning after.
 *   - Session: report.start within [session_start - 1h, session_start
 *     + 4h]. Tighter because raid times are scheduled.
 *
 * Each linker greedily claims the earliest unmatched report that fits
 * the target's window — same heuristic as the video↔session matching.
 *
 * 書き込みクライアントの選択 (2.8 follow-up, 2026-06-11):
 * cron 経路 (/api/cron/fflogs-sync) はユーザーセッション cookie を持たず
 * anon ロールになるため、cookie ベースの `createClient()` だと RLS の
 * admin write ポリシーで全書き込みが silent に 0 行更新されていた
 * (discord-import / schedule-snapshot は service role を使うのに本関数
 * だけ漏れていた設計不整合)。cron からは `useServiceRole: true` を渡して
 * service role で書き込む。手動 button 経路 (`linkFflogsReports`、
 * `assertAdminResult` 済み) は従来どおり cookie クライアントで RLS を通す。
 */
/** 同期が重なったときの文言 (C-5)。 */
export const FFLOGS_SYNC_BUSY_REASON =
  "別の FFLogs 同期が実行中です — 数分後にもう一度実行してください";

/**
 * FFLogs ⇔ 動画 / 日程のリンク (下の `linkFflogsReportsToVideosUnlocked`) を、
 * 同じ段が同時に 2 本走らないようロックを取ってから実行する
 * (2026-10-01 監査 C-5、`sync-lease-db.ts`)。
 */
export async function linkFflogsReportsToVideos(
  opts?: Parameters<typeof linkFflogsReportsToVideosUnlocked>[0],
): Promise<FflogsLinkResult> {
  const client = opts?.useServiceRole
    ? createSupabaseServiceRoleClient()
    : await createClient();
  return withSyncLease(
    client,
    FFLOGS_LINK_LEASE_KEY,
    () => linkFflogsReportsToVideosUnlocked(opts),
    () => ({
      ok: false,
      reason: FFLOGS_SYNC_BUSY_REASON,
      reportsScanned: 0,
      videosScanned: 0,
      matched: 0,
      sessionsScanned: 0,
      sessionsMatched: 0,
      nativeSessionsScanned: 0,
      nativeSessionsMatched: 0,
      details: [],
    }),
  );
}

async function linkFflogsReportsToVideosUnlocked(opts?: {
  /**
   * true でテーブル書き込みに service role クライアントを使う (RLS バイパス)。
   * セッション cookie を持たない cron entrypoint 専用。呼び出し元で
   * CRON_SECRET 認証 (assertCronAuth) を済ませていることが前提。
   */
  useServiceRole?: boolean;
  /**
   * 呼び出し側 (cron route) が切った「新しい外部取得を始めてよい期限」。
   * 後段の pull 取り込みと共有する (2026-10-01 監査 C-1)。省略時は
   * この関数の予算 (240s) だけで動く。
   */
  deadlineAtMs?: number;
  /**
   * false で設定画面の診断用の取得 (GraphQL スキーマの introspection 3 回) を
   * 省く (2026-10-01 監査、cron / 自動起動は画面に出さないので不要)。
   */
  diagnostics?: boolean;
}): Promise<FflogsLinkResult> {
  const newWriteClient = async () =>
    opts?.useServiceRole
      ? createSupabaseServiceRoleClient()
      : await createClient();
  // D-3 (2026-07-12 監査): 実行全体の時間予算。各フェッチャーはページ取得の
  // 前に残余を確認し、超過時は部分結果 + truncated で戻る。
  // C-1 (2026-10-01): route から共有期限が来ていれば早い方を使う。
  const deadlineAtMs = resolveSyncDeadline(
    Date.now(),
    FFLOGS_SYNC_TIME_BUDGET_MS,
    opts?.deadlineAtMs,
  );
  // 1.9.11: ONE-TIME BOOTSTRAP for `category_links.logs_url_source`. The
  // 1.9.10 schema added the column with `NOT NULL DEFAULT 'manual'`, so
  // every pre-existing logs_url row got tagged 'manual'. Flip them to
  // 'auto' once so the next sync produces a clean re-match.
  //
  // TODO #64 (2.1, 2026-05-02 part5): the schedule_past_sessions branch
  // of this bootstrap was dropped along with its `logs_url_source`
  // column — the new `schedule_past_session_logs` child table stores
  // its own `source` value at row creation time so no flip is needed.
  try {
    const flagClient = await newWriteClient();
    const { data: flagRow } = await flagClient
      .from("app_settings")
      .select("value")
      .eq("key", "fflogs_source_bootstrap_v1")
      .maybeSingle();
    if (!flagRow) {
      await flagClient
        .from("category_links")
        .update({ logs_url_source: "auto" })
        .not("logs_url", "is", null)
        .eq("logs_url_source", "manual");
      await flagClient
        .from("app_settings")
        .upsert(
          {
            key: "fflogs_source_bootstrap_v1",
            value: new Date().toISOString(),
          },
          { onConflict: "key" },
        );
    }
  } catch (e) {
    console.warn("[fflogs] 1.9.11 bootstrap flip failed", e);
  }

  // Read all sources' configuration.
  // session cookie は secrets テーブル (暗号化) だけから読む。
  //
  // 2026-10-01 監査 S-6: 以前は旧 app_settings の plaintext に fallback して
  // いた (TODO #35 の移行期)。app_settings は authenticated 全員が SELECT
  // できるので、万一 plaintext 行が作られると全メンバーに cookie が見える
  // 構造だった。書き込み側 (`setFflogsSessionCookie`) は secrets にしか
  // 書かず、schema 14 章が適用のたびに plaintext 行を消すので、fallback は
  // もう値を返さない死んだ経路だった。
  const { getSecretValue } = await import("./secret-store");
  const [username, oauthToken, sessionCookie] = await Promise.all([
    fetchAppSetting("fflogs_username"),
    getValidFflogsOAuthToken(),
    getSecretValue("fflogs_session_cookie"),
  ]);

  // At least one source must be configured.
  if (!username && !oauthToken) {
    return {
      ok: false,
      reason:
        "FFLogs ソースが設定されていません — 表示名 (v1)、OAuth、Cookie のいずれかを設定してください",
      reportsScanned: 0,
      videosScanned: 0,
      matched: 0,
      sessionsScanned: 0,
      sessionsMatched: 0,
      nativeSessionsScanned: 0,
      nativeSessionsMatched: 0,
      details: [],
    };
  }

  // Default partial accumulators for the diag panel — populated below
  // depending on which sources are active.
  let v2Result: FflogsV2Result | null = null;
  let userTypeFields: string[] = [];
  let schemaIntrospect:
    | { user: string[]; reportData: string[]; query: string[] }
    | undefined;

  // Run v1 if username configured.
  let v1Reports: FflogsReport[] = [];
  let v1Error: string | undefined;
  if (username) {
    const r = await fetchFflogsReportsV1(username);
    if (r.ok) v1Reports = r.reports;
    else v1Error = r.reason;
  }

  // Run v2 OAuth if connected.
  if (oauthToken) {
    // 2026-10-01 監査: introspection は設定画面の診断表示にしか使わないので、
    // cron / 自動起動 (diagnostics: false) では引かない (毎回 3 クエリだった)。
    if (opts?.diagnostics !== false) {
      schemaIntrospect = await introspectFflogsSchema(oauthToken);
      userTypeFields = schemaIntrospect.user;
    }
    v2Result = await fetchFflogsReportsV2(oauthToken, deadlineAtMs);
  }
  const v2Reports = v2Result && v2Result.ok ? v2Result.reports : [];
  const v2Error = v2Result && !v2Result.ok ? v2Result.reason : undefined;
  const v2Truncated = Boolean(v2Result && v2Result.ok && v2Result.truncated);

  let reports: FflogsReport[] = [];
  // ソースの組み合わせラベル (表示にしか使われないため自由形 string)。
  let usedSource = "none";
  let cookieUsed = false;
  let cookieDeleted = false;
  let htmlReportCount: number | undefined;
  let htmlScrapeError: string | undefined;
  let htmlSampleForDiag: string | undefined;
  let htmlPageSize: number | undefined;
  let htmlCodesFound: number | undefined;
  let htmlReports: FflogsReport[] = [];

  // HTML scrape — works only when we have a numeric user ID.
  // Currently we only obtain that via OAuth (currentUser.id), so
  // scrape requires v2 OAuth to be configured. With session cookie,
  // it returns Public + Unlisted + Private; without, only Public.
  cookieUsed = Boolean(sessionCookie?.trim());
  let scrapeTruncated = false;
  if (oauthToken) {
    // 2026-10-01 監査: v2 の一覧取得が既に自分の user を引いているので使い回す
    // (以前は同じ currentUser クエリを 2 回引いていた)。
    const me =
      v2Result && v2Result.ok
        ? { ok: true as const, id: v2Result.me.id, name: v2Result.me.name }
        : await fetchCurrentUser(oauthToken);
    if (me.ok) {
      const scrapeResult = await fetchFflogsReportsHtmlScrape(
        me.id,
        sessionCookie,
        deadlineAtMs,
      );
      scrapeTruncated = Boolean(scrapeResult.ok && scrapeResult.truncated);
      // TODO #45 (2.1): scrape 成功時のみ cookie を auto-delete する。
      // 旧設計では成功 / 失敗を問わず削除していたため、Cloudflare の
      // 一時的な 403 で cookie だけ消費される事故 (= 「貼り直しの無限
      // ループ」) が発生していた。失敗時は cookie 残しユーザーが
      // そのまま再試行できるようにする。
      // D-3: truncated (時間切れ部分取得) 時も cookie を残す — 次回の
      // 全量 sync が同じ cookie で Private/Unlisted を拾い直せるように。
      if (cookieUsed && scrapeResult.ok && !scrapeResult.truncated) {
        try {
          const cleanupClient = await newWriteClient();
          await cleanupClient
            .from("app_settings")
            .delete()
            .eq("key", "fflogs_session_cookie");
        } catch {
          // best-effort
        }
        try {
          const { deleteSecretValue } = await import("./secret-store");
          await deleteSecretValue("fflogs_session_cookie");
        } catch {
          // best-effort
        }
        // 診断パネル用 — scrape 成功して削除を実行した (= 消費された)
        // ことを記録。従来は scrape 失敗・未実行でも「自動削除済」と
        // 表示される嘘があった (2.8 follow-up で実態表示に修正)。
        cookieDeleted = true;
      }
      if (scrapeResult.ok) {
        htmlPageSize = scrapeResult.htmlPageSize;
        htmlCodesFound = scrapeResult.htmlCodesFound;
        htmlReportCount = scrapeResult.reports.length;
        htmlSampleForDiag = scrapeResult.htmlSample;
        htmlReports = scrapeResult.reports;
      } else {
        htmlScrapeError = scrapeResult.reason;
      }
    }
  }

  // Union all sources (v1 + v2 + HTML scrape) and dedupe by report id.
  // Priority: prefer entries with richer metadata (v2 has zone id;
  // v1 also has zone; html scrape has neither). Order of insertion
  // matters because Map preserves first-seen entry on collision.
  const byCode = new Map<string, FflogsReport>();
  for (const r of v2Reports) byCode.set(r.id, r);
  for (const r of v1Reports) if (!byCode.has(r.id)) byCode.set(r.id, r);
  for (const r of htmlReports) if (!byCode.has(r.id)) byCode.set(r.id, r);
  reports = [...byCode.values()];

  // Note (1.9.23): tried filtering "non-raid" content (group 14 =
  // Criterion / Variant) but user clarified those are challenge
  // raids the group runs and should NOT be excluded. The existing
  // `contentMismatchPenalty` already rejects cross-group same-day
  // matches (e.g. Heavy video vs Criterion report → score=Infinity)
  // so legitimate non-raid reports just sit unmatched without harm.
  // If we ever need to exclude regular instanced dungeons (which we
  // don't currently classify), add a dedicated "regular dungeon"
  // group with a hardcoded keyword list.

  // Source label tells the user which paths produced data.
  const labels: string[] = [];
  if (v1Reports.length > 0) labels.push("v1");
  if (v2Reports.length > 0) labels.push("v2-owned");
  if (htmlReports.length > 0) labels.push("html-scrape");
  usedSource = labels.length === 0 ? "none" : labels.join("+");

  // Surface fatal-style errors when nothing was retrieved.
  if (reports.length === 0) {
    const errors: string[] = [];
    if (v1Error) errors.push("v1: " + v1Error);
    if (v2Error) errors.push("v2: " + v2Error);
    if (htmlScrapeError) errors.push("scrape: " + htmlScrapeError);
    if (errors.length > 0) {
      return {
        ok: false,
        reason: errors.join(" | "),
        reportsScanned: 0,
        videosScanned: 0,
        matched: 0,
        sessionsScanned: 0,
        sessionsMatched: 0,
        nativeSessionsScanned: 0,
        nativeSessionsMatched: 0,
        details: [],
      };
    }
  }

  // 1.9.10 + 2.x (2026-06-19 監査 P2): wipe stale AUTO entries, then re-link
  // below. Manual entries (set via the memo popover or the video edit dialog)
  // are preserved — `category_links` manual rows have `logs_url_source =
  // 'manual'`; `schedule_past_session_logs` / `native_schedule_session_logs`
  // use their `source` column. Every successful sync thus produces a fresh,
  // consistent set of auto matches without requiring the user to clear first.
  //
  // ⚠ この wipe は report 取得が成功した後 (= 上の `reports.length === 0 &&
  // errors` の早期 return を通過した後) でのみ実行する。OAuth 失効 / FFLogs
  // API 障害 / scrape 403 等の一過性障害で取得 0 件のまま wipe すると、再リンク
  // されず既存の auto 紐づけが全消去され、日次 cron の度に Logs アイコンが全滅
  // する (恒久損失ではないが次回成功 sync まで欠落)。取得成功で owned 0 件・
  // errors 無しのケースは「正当に auto を空にすべき」なのでここに含める。
  //
  // D-3 (2026-07-12 監査): 時間予算超過の **部分取得 (truncated)** でも wipe
  // しない — 部分集合で wipe→relink すると取得できなかったレポート分の auto
  // リンクが消える (#243 の一過性障害ガードと同じ症状)。truncated 時は既存
  // auto を温存したまま追加リンクのみ行い (linkers は upsert ignoreDuplicates
  // + logs_url IS NULL 行のみ更新の追加型)、次回の全量 sync で整合させる。
  const truncated = v2Truncated || scrapeTruncated;
  if (!truncated) {
    try {
      const cleanupClient = await newWriteClient();
      await Promise.all([
        cleanupClient
          .from("category_links")
          .update({ logs_url: null })
          .eq("logs_url_source", "auto")
          .not("logs_url", "is", null),
        cleanupClient
          .from("schedule_past_session_logs")
          .delete()
          .eq("source", "auto"),
        cleanupClient
          .from("native_schedule_session_logs")
          .delete()
          .eq("source", "auto"),
      ]);
    } catch (e) {
      console.warn("[fflogs] auto-cleanup failed", e);
    }
  } else {
    console.warn(
      "[fflogs] time budget exceeded — partial sync (wipe skipped; stale auto links resolve on next full sync)",
      { v2Truncated, scrapeTruncated },
    );
  }

  // Run all linkers (independently — they don't share their used-set
  // because each FFLogs report legitimately maps to a video AND a sync
  // session AND a native session for the same raid night). TODO #73
  // (2.5, 2026-06-10): native session linker added in parallel.
  const supabase = await newWriteClient();
  // 2026-08-30 (08/29 二重取り込み対策): auto wipe 後に残った既存リンク
  // (= manual 由来: 動画編集 dialog / 練習ログ URL インポートの橋渡し /
  // 日付 popover 登録) のレポートコードを日毎に集計し、リンカーへ渡す。
  //   - session linker: 同日動画が既に別コードのレポートを持つ日には
  //     auto 行を追加しない (同じコードなら追加可 — 表示は dedup される)。
  //     動画とスケジュール行で別レポートが並ぶ「Logs 2 個」を防ぐ。
  //   - video linker: 同日の登録済み session log と同じコードのレポートを
  //     同点候補の中で優先し、両者が同じレポートに収束するようにする。
  const { videoCodesByDay, sessionCodesByDay } =
    await fetchExistingLogCodesByDay(supabase);
  const [videoResult, sessionResult, nativeSessionResult] = await Promise.all([
    linkReportsToVideos(supabase, reports, sessionCodesByDay),
    linkReportsToSessions(supabase, reports, videoCodesByDay),
    linkReportsToNativeSessions(supabase, reports, videoCodesByDay),
  ]);

  // 第4ステップ (2026-07-12): 日付登録された manual session logs → 同日の
  // logs_url 未設定動画への橋渡し。
  //   (a) 動画が Discord 取込 (JST 01:00) で登録の翌日に入るケース (登録
  //       時点で橋渡し先の動画行が無い) を本 cron (JST 04:00 台) が回収
  //   (b) 本機能導入前の既存 manual 登録分のバックフィル
  // を日次で自己修復する。logs_url IS NULL のみ更新 + source='manual' 書込
  // のため冪等で、auto wipe (source='auto' のみ) とも干渉しない。3 リンカー
  // の後に置くのは、コンテンツ照合済みの auto マッチが先に NULL 動画を
  // claim し、残りを manual 橋渡しが埋める精度順にするため。
  // 注意: 本ステップはレポート取得に依存しないが、FFLogs ソース未設定 /
  // 全ソース fetch 失敗の早期 return 経路では実行されない (書込時橋渡しが
  // 主経路なので許容。翌晩以降の成功 run で回収される)。
  const bridgeResult = await bridgeAllManualSessionLogsToVideos(
    supabase,
    deadlineAtMs,
  );

  // Compute report date range for diagnostics — if matched=0 the user
  // can compare this against video / session ranges to see if the
  // problem is "no overlap" (different time periods) vs "match logic
  // bug".
  const sortedReports = [...reports].sort((a, b) => a.startMs - b.startMs);
  const reportsDateRange =
    sortedReports.length > 0
      ? {
          earliest: new Date(sortedReports[0]!.startMs)
            .toISOString()
            .slice(0, 10),
          latest: new Date(sortedReports[sortedReports.length - 1]!.startMs)
            .toISOString()
            .slice(0, 10),
        }
      : undefined;

  // Sample (newest first) so the user can verify what FFLogs returned
  // — useful when the reports are surprisingly old or unfamiliar.
  const reportSamples = [...reports]
    .sort((a, b) => b.startMs - a.startMs)
    .slice(0, 10)
    .map((r) => ({
      date: jstYmdString(new Date(r.startMs)),
      // 題が空のときの代わりの文は画面の辞書で出す (`fflogsSync.untitledReport`、
      // 2026-12-10 監査 RI-8)。ここで日本語を入れると英語表示に残る。
      title: r.title || "",
      url: `https://www.fflogs.com/reports/${r.id}`,
    }));

  return {
    ok: true,
    truncated,
    reportsScanned: reports.length,
    videosScanned: videoResult.scanned,
    matched: videoResult.matched,
    sessionsScanned: sessionResult.scanned,
    sessionsMatched: sessionResult.matched,
    nativeSessionsScanned: nativeSessionResult.scanned,
    nativeSessionsMatched: nativeSessionResult.matched,
    manualLogsBridged: bridgeResult.updated,
    manualLogDaysScanned: bridgeResult.scannedDays,
    details: [
      ...videoResult.details,
      ...sessionResult.details,
      ...nativeSessionResult.details,
      ...bridgeResult.details,
    ],
    reportsDateRange,
    videosDateRange: videoResult.dateRange,
    sessionsDateRange: sessionResult.dateRange,
    reportSamples,
    queriedUsername: `(取得ソース: ${usedSource})`,
    apiPath: "v2",
    userTypeFields,
    schemaIntrospect,
    diag: {
      v2RawCount: v2Result && v2Result.ok ? v2Result.rawCount : undefined,
      v2OwnedCount: v2Result && v2Result.ok ? v2Result.ownedCount : undefined,
      v2Me: v2Result && v2Result.ok ? v2Result.me : undefined,
      v2OwnersSample:
        v2Result && v2Result.ok ? v2Result.ownersSample : undefined,
      htmlPageSize,
      htmlCodesFound,
      cookieUsed,
      cookieDeleted,
      htmlReportCount,
      htmlScrapeError,
      htmlSample: htmlSampleForDiag,
      videosSkippedNoPostedAt: videoResult.skippedNoPostedAt,
      titleDateHitCount: videoResult.titleDateHits,
      titleDateMissCount: videoResult.titleDateMisses,
      titleDateMissSample: videoResult.titleDateMissSample,
      manualBridgeSkippedBudget: bridgeResult.skippedBudget || undefined,
    },
  };
}

type SupabaseLike = Awaited<ReturnType<typeof createClient>>;

/** dayKey → codes マップへ 1 件追加する内部ヘルパー。 */
function addLogCodeForDay(
  map: Map<string, Set<string>>,
  dayKey: string | null,
  url: string | null,
) {
  if (!dayKey || !url) return;
  const code = parseFflogsReportCode(url);
  if (!code) return;
  const set = map.get(dayKey);
  if (set) set.add(code);
  else map.set(dayKey, new Set([code]));
}

/**
 * 動画 (`category_links.logs_url`) に紐づくレポートコードを JST 暦日毎に
 * 集計する。auto リンカーの競合防止と、dedupeSessionLogs (重複 Logs 整理)
 * の両方から使うため export。
 *
 * RD-4 (2026-12-08 監査): 以前は 1 回の SELECT (順序なし) で、動画が 1000 本を
 * 超えると PostgREST の上限で黙って切れていた。dedupeSessionLogs はこの集計を
 * 「同日の動画が持つレポート」として使い、そこに無い auto 行を **削除** する
 * ので、部分結果だと正しい auto 行を消し得た。id 順にページを繰って取り切り、
 * 失敗・打ち切りは `complete: false` で返す (`codesByDay` はそこまでの部分)。
 * 削除に使う側は `complete` を確かめること。
 */
export async function fetchVideoLogCodesByDay(supabase: SupabaseLike): Promise<{
  codesByDay: Map<string, Set<string>>;
  /** 全行を読めた (失敗も安全弁での打ち切りも無い)。 */
  complete: boolean;
}> {
  const codesByDay = new Map<string, Set<string>>();
  try {
    const res = await fetchAllPages(async (from, to) => {
      const { data, error } = await supabase
        .from("category_links")
        .select("id, title, posted_at, logs_url")
        .eq("kind", "video")
        .not("logs_url", "is", null)
        .order("id", { ascending: true })
        .range(from, to);
      return {
        data: data as
          | { title: string | null; posted_at: string | null; logs_url: string | null }[]
          | null,
        error,
      };
    });
    for (const v of res.rows) {
      const ymd = resolveVideoJstYmd(v.title, v.posted_at);
      addLogCodeForDay(codesByDay, ymd ? jstYmdKey(ymd) : null, v.logs_url);
    }
    if (res.error || res.truncated) {
      console.warn(
        "[fflogs] fetchVideoLogCodesByDay incomplete:",
        res.error?.message ?? "truncated",
      );
      return { codesByDay, complete: false };
    }
    return { codesByDay, complete: true };
  } catch (e) {
    console.warn("[fflogs] fetchVideoLogCodesByDay failed:", e);
    return { codesByDay, complete: false };
  }
}

/**
 * 2026-08-30 (08/29 二重取り込み対策): 既存 Logs リンクのレポートコードを
 * JST 暦日毎に集計する。auto wipe 直後に呼ぶ想定なので、残っているのは
 * manual 由来のリンクのみ (truncated run では auto も残るが、その場合も
 * 「既存リンクと矛盾する auto を足さない」方向にしか働かないので安全)。
 *
 *   - videoCodesByDay:   `category_links.logs_url` (kind='video')。
 *     暦日は表示系と同じ resolveVideoJstYmd (タイトル日付優先 →
 *     posted_at fallback)。
 *   - sessionCodesByDay: `schedule_past_session_logs` +
 *     `native_schedule_session_logs` を親の parsed_date で暦日化。
 *
 * SELECT 失敗は空 Map で graceful degrade (従来挙動のまま進む)。
 *
 * RD-4 (2026-12-08 監査): 4 表とも順序なしの 1 回読みで、1000 行を超えると
 * 黙って切れていた (自前作成式の予定は候補日も含めて全期間ぶん増え続ける)。
 * 一意な順序でページを繰って取り切る。読めなかった表は従来どおり無いものと
 * して進む (リンカーの競合ガードが効かない方向に倒れるだけで、何も消さない)。
 */
async function fetchExistingLogCodesByDay(supabase: SupabaseLike): Promise<{
  videoCodesByDay: Map<string, Set<string>>;
  sessionCodesByDay: Map<string, Set<string>>;
}> {
  const sessionCodesByDay = new Map<string, Set<string>>();
  const add = addLogCodeForDay;
  let videoCodesByDay = new Map<string, Set<string>>();
  try {
    const [videoMap, logs, parents, nlogs, nparents] = await Promise.all([
      fetchVideoLogCodesByDay(supabase),
      fetchAllPages(async (from, to) => {
        const { data, error } = await supabase
          .from("schedule_past_session_logs")
          .select("id, raw_date, url")
          .order("id", { ascending: true })
          .range(from, to);
        return { data: data as { raw_date: string; url: string }[] | null, error };
      }),
      fetchAllPages(async (from, to) => {
        const { data, error } = await supabase
          .from("schedule_past_sessions")
          .select("raw_date, parsed_date")
          .order("raw_date", { ascending: true })
          .range(from, to);
        return {
          data: data as { raw_date: string; parsed_date: string }[] | null,
          error,
        };
      }),
      fetchAllPages(async (from, to) => {
        const { data, error } = await supabase
          .from("native_schedule_session_logs")
          .select("id, native_session_id, url")
          .order("id", { ascending: true })
          .range(from, to);
        return {
          data: data as { native_session_id: string; url: string }[] | null,
          error,
        };
      }),
      fetchAllPages(async (from, to) => {
        const { data, error } = await supabase
          .from("native_schedule_sessions")
          .select("id, parsed_date")
          .order("id", { ascending: true })
          .range(from, to);
        return { data: data as { id: string; parsed_date: string }[] | null, error };
      }),
    ]);
    videoCodesByDay = videoMap.codesByDay;
    for (const [name, r] of [
      ["schedule_past_session_logs", logs],
      ["schedule_past_sessions", parents],
      ["native_schedule_session_logs", nlogs],
      ["native_schedule_sessions", nparents],
    ] as const) {
      if (r.error || r.truncated) {
        console.warn(
          `[fflogs] fetchExistingLogCodesByDay ${name} incomplete:`,
          r.error?.message ?? "truncated",
        );
      }
    }
    const parsedByRawDate = new Map(
      parents.rows.map((p) => [p.raw_date, p.parsed_date]),
    );
    for (const l of logs.rows) {
      const parsed = parsedByRawDate.get(l.raw_date);
      const ms = parsed ? new Date(parsed).getTime() : NaN;
      add(
        sessionCodesByDay,
        Number.isFinite(ms) ? jstYmdKey(jstCalendarDate(ms)) : null,
        l.url,
      );
    }
    const parsedByNativeId = new Map(
      nparents.rows.map((p) => [p.id, p.parsed_date]),
    );
    for (const l of nlogs.rows) {
      const parsed = parsedByNativeId.get(l.native_session_id);
      const ms = parsed ? new Date(parsed).getTime() : NaN;
      add(
        sessionCodesByDay,
        Number.isFinite(ms) ? jstYmdKey(jstCalendarDate(ms)) : null,
        l.url,
      );
    }
  } catch (e) {
    console.warn("[fflogs] fetchExistingLogCodesByDay failed:", e);
  }
  return { videoCodesByDay, sessionCodesByDay };
}

// 1.9.17: extractDateFromTitle moved to `@/lib/title-date.ts`. The
// import at the top of this file replaces the previous local copy so
// backfill / discord-import can reuse the same regex suite.

/** Convert a Unix ms epoch to a JST calendar date. */
function jstCalendarDate(ms: number): { y: number; m: number; d: number } {
  const dt = new Date(ms + APP_UTC_OFFSET_MS);
  return {
    y: dt.getUTCFullYear(),
    m: dt.getUTCMonth() + 1,
    d: dt.getUTCDate(),
  };
}

// 1.9.17: CONTENT_GROUPS / normalizeContentText / findContentGroups
// were moved to `@/lib/content-groups.ts` so backfill / discord-import
// can reuse the classifier for video-vs-category filtering. Re-import
// the same names here so the rest of this file's references work
// without changing call sites.

/**
 * Content-similarity check between a video's content (category name /
 * title) and a FFLogs report's content (zone name / title).
 *
 * Strategy:
 *   1. Extract content groups from each side using a curated bilingual
 *      keyword map (Japanese + English + abbrev for each FFXIV raid).
 *   2. If both sides are classified, check if any group overlaps:
 *      - shared group → 0 (confident match)
 *      - disjoint groups → 1 (confident mismatch — REJECT)
 *   3. If only one side is classified, check bigram overlap on the
 *      free-text. High overlap = match, otherwise ambiguous.
 *   4. If neither side is classified, also fall back to bigrams.
 *
 * Returns:
 *   - 0   confident same content (no penalty)
 *   - 1   confident different content (HARD REJECT in scorer)
 *   - 0.5 ambiguous (small penalty — kept matchable)
 */
function contentMismatchPenalty(
  videoCategoryName: string | null,
  videoTitle: string | null,
  reportZoneName: string | null,
  reportTitle: string | null,
): 0 | 0.5 | 1 {
  const videoText = [videoCategoryName, videoTitle]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const reportText = [reportZoneName, reportTitle]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (!videoText || !reportText) return 0.5;

  // Strip noise to avoid date/punctuation tokens disturbing matching.
  const stripNoise = (s: string) =>
    s
      .replace(/[【】\[\]（）()「」『』,.\-:：/／〜~・,]/g, " ")
      .replace(/\d{4}\s*\d{1,2}\s*\d{1,2}|\d{4}\/\d{1,2}\/\d{1,2}/g, " ")
      .replace(/day\s*\d+/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
  const v = stripNoise(videoText);
  const r = stripNoise(reportText);

  // Group classification: cross-language content matching.
  const vGroups = findContentGroups(v);
  const rGroups = findContentGroups(r);
  if (vGroups.size > 0 && rGroups.size > 0) {
    // Both classified — strict group match check.
    for (const g of vGroups) {
      if (rGroups.has(g)) return 0; // confirmed same content
    }
    // No shared group → confidently different content.
    return 1;
  }

  // 2.1 (2026-04-29) TODO #45: 旧 1.9.13 では「Video カテゴリ分類可 +
  // Report 分類不能 → REJECT」だったが、これだと HTML scrape 由来の
  // レポート (`zoneName=null` + ユーザー個人タイトル「Day 5」「練習」
  // 等で CONTENT_GROUPS に当たらない) が全件リジェクトされ、絶竜詩戦争
  // / 絶アレキサンダー / ライトヘビー級 などキーワード明示型カテゴリ
  // でも紐づきが 0 になっていた。
  //
  // 緩和方針: ユーザーが動画をそのカテゴリに登録した時点で「video の
  // コンテンツはカテゴリで確定済み」と扱う。Report が分類不能なら
  // 「曖昧 (0.5)」で残し、同日マッチで採用させる。Report が **別** の
  // グループに分類できる場合の reject (l.1240-1247) は据え置きなので、
  // 同日に LH 級と Cruiser 級両方の raid を録ったときのクロス紐づけは
  // 依然防止される (= 1.9.13 の本来の意図はキープ)。
  //
  // 残るリスク: 同日に分類不能な report と複数 tier 動画があると、
  // カテゴリが違う動画に付く可能性。実運用では稀。
  const vCatGroups = findContentGroups(videoCategoryName ?? "");
  if (vCatGroups.size > 0 && rGroups.size === 0) {
    return 0.5;
  }

  // Bigram fallback for at least one unclassified side.
  const bigrams = (s: string): Set<string> => {
    const out = new Set<string>();
    const stripped = s.replace(/\s+/g, "");
    if (stripped.length < 2) return out;
    for (let i = 0; i < stripped.length - 1; i++) {
      out.add(stripped.slice(i, i + 2));
    }
    return out;
  };
  const vBigrams = bigrams(v);
  const rBigrams = bigrams(r);
  if (vBigrams.size === 0 || rBigrams.size === 0) return 0.5;
  let shared = 0;
  for (const b of vBigrams) if (rBigrams.has(b)) shared += 1;
  const ratio = shared / Math.min(vBigrams.size, rBigrams.size);
  if (ratio >= 0.25) return 0;
  return 0.5;
}

async function linkReportsToVideos(
  supabase: SupabaseLike,
  reports: FflogsReport[],
  // 2026-08-30: 日付側に登録済みの Logs コード (JST 暦日キー → codes)。
  // 同点候補の中で「日付と同じレポート」を優先し、動画とスケジュール行が
  // 別レポートに割れて Logs アイコンが 2 個並ぶのを防ぐ。
  sessionCodesByDay?: Map<string, Set<string>>,
): Promise<{
  scanned: number;
  matched: number;
  details: FflogsLinkDetail[];
  dateRange?: { earliest: string; latest: string };
  /** Videos that had no `posted_at` and were excluded from matching. */
  skippedNoPostedAt: number;
  /** Videos where title-date was successfully extracted. */
  titleDateHits: number;
  /** Videos where title-date was NOT extracted (fell back to posted_at). */
  titleDateMisses: number;
  /** Sample of failed titles. */
  titleDateMissSample: string[];
}> {
  if (reports.length === 0)
    return {
      scanned: 0,
      matched: 0,
      details: [],
      skippedNoPostedAt: 0,
      titleDateHits: 0,
      titleDateMisses: 0,
      titleDateMissSample: [],
    };

  // Pull category info alongside each video so we can do
  // content-match (raid-name) checks during scoring.
  //
  // C-2 (2026-10-01 監査): 直前の auto wipe で auto リンクは全部 NULL に
  // 戻るので、ここは「ほぼ全動画」を読む。1 リクエスト 1000 行の上限で
  // 黙って切れると、残りの動画が毎晩 wipe されたまま再リンクされない。
  // id 順でページを繰って取り切る。
  const videosRes = await fetchAllPages(async (from, to) => {
    const { data, error } = await supabase
      .from("category_links")
      .select(
        "id, title, posted_at, created_at, logs_url, category:categories(id, name, fflogs_match_keywords)",
      )
      .eq("kind", "video")
      .is("logs_url", null)
      .order("id", { ascending: true })
      .range(from, to);
    return { data, error };
  });
  if (videosRes.error) {
    console.warn("[fflogs] video candidates fetch failed:", videosRes.error.message);
  }
  // 読み取りに失敗したら候補 0 件として扱う (従来どおり。部分結果で
  // リンクすると、読めなかった動画が「候補に無い」のと区別できない)。
  const videos = videosRes.error ? null : videosRes.rows;
  if (!videos || videos.length === 0) {
    return {
      scanned: 0,
      matched: 0,
      details: [],
      skippedNoPostedAt: 0,
      titleDateHits: 0,
      titleDateMisses: 0,
      titleDateMissSample: [],
    };
  }

  // STRICT POLICY (1.9.9): only videos with a parseable raid date in
  // their title participate in auto-matching. posted_at fallback
  // produced cascading wrong matches when consecutive raids fell in
  // each other's ±18h windows. Better to leave dateless videos
  // unmatched (user binds manually via the video edit dialog).
  let videosSkippedNoTitleDate = 0;
  let titleDateHits = 0;
  let titleDateMisses = 0;
  const titleDateMissSample: string[] = [];
  const sortedVideos = [...videos]
    .map((v) => {
      const postedAt = v.posted_at as string | null;
      const postedTMs =
        postedAt && Number.isFinite(new Date(postedAt).getTime())
          ? new Date(postedAt).getTime()
          : null;
      // 2026-10-01 監査 U-11: 年ヒントは UTC ではなくアプリの TZ の年
      // (1/1 00:00〜09:00 JST の投稿が前年に解決されていた)。
      // 2026-12-08: 暦日を渡す (年なしの日付は投稿日に最も近い年)。
      const yearHint = jstCalendarDate(postedTMs ?? Date.now());
      const vTitle = (v as { title?: string | null }).title ?? null;
      const titleDate = extractDateFromTitle(vTitle, yearHint);
      if (titleDate) {
        titleDateHits += 1;
      } else {
        titleDateMisses += 1;
        videosSkippedNoTitleDate += 1;
        if (vTitle && titleDateMissSample.length < 10) {
          titleDateMissSample.push(vTitle);
        }
        return null; // skip — no posted_at fallback in 1.9.9+
      }
      const sortKey = Date.UTC(
        titleDate.y,
        titleDate.m - 1,
        titleDate.d,
      );
      const cat = (v as { category?: unknown }).category as
        | { name?: string | null; fflogs_match_keywords?: string[] | null }
        | { name?: string | null; fflogs_match_keywords?: string[] | null }[]
        | null
        | undefined;
      const catObj = Array.isArray(cat) ? (cat[0] ?? null) : (cat ?? null);
      const categoryName = catObj?.name ?? null;
      const matchKeywords = (catObj?.fflogs_match_keywords ?? [])
        .map((s) => (s ?? "").trim().toLowerCase())
        .filter((s) => s.length > 0);
      return {
        ...v,
        tMs: postedTMs, // kept for diag display only — not used in scoring
        titleDate,
        sortKey,
        categoryName,
        matchKeywords,
      };
    })
    .filter((v): v is NonNullable<typeof v> => v !== null)
    .sort((a, b) => a.sortKey - b.sortKey);

  const details: FflogsLinkDetail[] = [];
  let matched = 0;

  // 1.9.24 simplified matcher (user-driven rearchitecture):
  // 「動画のタイトル日付 == レポートの JST カレンダー日 + コンテンツ
  // 一致」 だけで判定。±時間ウィンドウ / RAID_HOUR_JST / SMALL_PENALTY
  // 等の複雑な scoring は撤廃。日付一致が原則、同日複数候補のとき
  // のみコンテンツ照合 (別グループはリジェクト) でフィルタ。
  //
  // 2.1 (2026-04-29) TODO #45: 1 レポート → 複数動画の紐づけを許容。
  // 旧設計では `usedReports` で 1 レポート = 1 動画 にしていたが、
  // ユーザー運用 (raid セッション全体を 1 ログにまとめて記録、動画は
  // 「クリア / ふくしゅう / れんしゅう」と分けて投稿) では同日複数
  // 動画から同一 Logs URL に飛ばしたいケースが多い、というユーザー
  // 指示。各動画は依然 1 レポートにしか紐づかない (`usedVideos`)。
  const sameJstDay = (
    a: { y: number; m: number; d: number },
    b: { y: number; m: number; d: number },
  ) => a.y === b.y && a.m === b.m && a.d === b.d;
  const scoreCandidate = (
    video: {
      titleDate: { y: number; m: number; d: number };
      categoryName: string | null;
      title: string | null;
      matchKeywords: string[];
    },
    report: FflogsReport,
  ): { score: number } => {
    const reportDate = jstCalendarDate(report.startMs);
    if (!sameJstDay(video.titleDate, reportDate)) return { score: Infinity };
    // 2026-08-30: 同日の日付登録 Logs と同じレポートなら小ボーナス。
    // 信頼度ティア (確信 0 / 曖昧 1) は跨がない大きさ (-0.25) で、
    // 同ティア内の同日複数レポートから日付側と同じものを選ばせる。
    const agreeBonus = sessionCodesByDay
      ?.get(jstYmdKey(video.titleDate))
      ?.has(report.id)
      ? -0.25
      : 0;
    // 2.1 (2026-04-29) TODO #45: カスタムマッチワード override。
    // カテゴリ編集で設定したキーワードが report の zoneName / title に
    // 部分一致 (大小文字無視) すれば cross-group reject を override
    // して確信マッチ扱い。CONTENT_GROUPS 標準キーワードに当たらない
    // ユーザー独自のレポート命名 (例: 「4 層しょーか」) を救済する。
    if (video.matchKeywords.length > 0) {
      const reportText = [report.zoneName, report.title]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (video.matchKeywords.some((kw) => reportText.includes(kw))) {
        return { score: 0 + agreeBonus };
      }
    }
    const mismatch = contentMismatchPenalty(
      video.categoryName,
      video.title,
      report.zoneName,
      report.title,
    );
    if (mismatch === 1) return { score: Infinity };
    // Same JST day. Confident-match (mismatch=0) beats ambiguous (0.5).
    // Within same tier: rely on greedy global pair sort + ordering by
    // report.startMs for stability.
    return { score: (mismatch === 0.5 ? 1 : 0) + agreeBonus };
  };

  // Build all candidate (video, report) tuples and assign greedily.
  type Pair = {
    video: (typeof sortedVideos)[number];
    report: FflogsReport;
    score: number;
  };
  const pairs: Pair[] = [];
  for (const v of sortedVideos) {
    for (const r of reports) {
      const { score } = scoreCandidate(v, r);
      if (Number.isFinite(score)) {
        pairs.push({ video: v, report: r, score });
      }
    }
  }
  // Stable secondary sort: by report.startMs ascending, so when
  // multiple same-day reports exist the earliest one is picked first.
  pairs.sort(
    (a, b) => a.score - b.score || a.report.startMs - b.report.startMs,
  );
  const usedVideos = new Set<string>();
  for (const pair of pairs) {
    const vId = pair.video.id as string;
    if (usedVideos.has(vId)) continue;
    const logsUrl = `https://www.fflogs.com/reports/${pair.report.id}`;
    const { error } = await supabase
      .from("category_links")
      .update({ logs_url: logsUrl, logs_url_source: "auto" })
      .eq("id", vId)
      .is("logs_url", null);
    if (error) {
      console.warn("[fflogs-link/video] update failed", vId, error.message);
      continue;
    }
    usedVideos.add(vId);
    matched += 1;
    // Re-use the same titleDate that scoring used.
    const videoTitleDate = pair.video.titleDate;
    const reportJst = jstCalendarDate(pair.report.startMs);
    const fmt = (d: { y: number; m: number; d: number } | null) =>
      d ? `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}` : undefined;
    // Format report.startMs in JST (YYYY-MM-DD HH:mm).
    const formatJst = (ms: number) => {
      const dt = new Date(ms + APP_UTC_OFFSET_MS);
      const Y = dt.getUTCFullYear();
      const M = String(dt.getUTCMonth() + 1).padStart(2, "0");
      const D = String(dt.getUTCDate()).padStart(2, "0");
      const h = String(dt.getUTCHours()).padStart(2, "0");
      const mi = String(dt.getUTCMinutes()).padStart(2, "0");
      return `${Y}-${M}-${D} ${h}:${mi}`;
    };
    details.push({
      kind: "video",
      label: pair.video.title as string,
      reportTitle: pair.report.title || "(無題のレポート)",
      reportUrl: logsUrl,
      videoDate: videoTitleDate
        ? fmt(videoTitleDate)
        : pair.video.tMs !== null
          ? jstYmdString(new Date(pair.video.tMs)) +
            " (posted_at)"
          : undefined,
      reportDate: fmt(reportJst),
      reportStartJst: formatJst(pair.report.startMs),
    });
  }

  // dateRange uses sortKey (which is title-date when available, posted_at
  // otherwise) — not the raw tMs since some videos have null tMs.
  const dateRange =
    sortedVideos.length > 0
      ? {
          earliest: new Date(sortedVideos[0]!.sortKey)
            .toISOString()
            .slice(0, 10),
          latest: new Date(sortedVideos[sortedVideos.length - 1]!.sortKey)
            .toISOString()
            .slice(0, 10),
        }
      : undefined;

  return {
    scanned: sortedVideos.length,
    matched,
    details,
    dateRange,
    skippedNoPostedAt: videosSkippedNoTitleDate,
    titleDateHits,
    titleDateMisses,
    titleDateMissSample,
  };
}

/**
 * Session ↔ FFLogs matching の入出力で sync/native 共通化された
 * 軽量レコード。`key` は INSERT 時の FK 値 (sync=raw_date / native=UUID)、
 * `rawDate` は detail label と JST 解析の表示用に使う。
 *
 * TODO #73 (2.5, 2026-06-10): linkReportsToSessions と
 * linkReportsToNativeSessions が共有するため `MatchingSession<T>` 形で
 * 抽象化。両 wrapper は table-specific な read / insert だけ担当。
 */
type MatchingSession<T extends string> = {
  key: T;
  rawDate: string;
  tMs: number;
};

/**
 * 同 JST カレンダー日マッチ + 時間差スコアの greedy 1:1 ペアリング。
 * linkReportsToSessions / linkReportsToNativeSessions の共通 matcher。
 *
 * 1.9.24 由来の挙動を完全踏襲: 同日のみ候補化、Math.abs(report.start -
 * session.parsed_date) スコア昇順、各 session / 各 report は 1 回だけ
 * 消費される (グリーディ)。
 */
function matchReportsToSessions<T extends string>(
  reports: FflogsReport[],
  sessions: MatchingSession<T>[],
  // 2026-08-30 (08/29 二重取り込み対策): 同日動画に既に紐づいている
  // レポートコード (JST 暦日キー → codes)。その日に動画側リンクが存在する
  // 場合、**同じコードのレポートだけ** を候補にする — 別レポートを auto で
  // 足すと、日付行の Logs 候補 (動画 logsUrl + session logs の和集合) に
  // 2 個並ぶため。動画と同コードなら追加しても表示は dedup されるので許容
  // (練習ログの session_date 属性付けには引き続き有用)。
  videoCodesByDay?: Map<string, Set<string>>,
): Array<{ session: MatchingSession<T>; report: FflogsReport }> {
  const sameJstDay = (
    a: { y: number; m: number; d: number },
    b: { y: number; m: number; d: number },
  ) => a.y === b.y && a.m === b.m && a.d === b.d;
  type SPair = {
    session: MatchingSession<T>;
    report: FflogsReport;
    score: number;
  };
  const pairs: SPair[] = [];
  for (const s of sessions) {
    const sJst = jstCalendarDate(s.tMs);
    const dayVideoCodes = videoCodesByDay?.get(jstYmdKey(sJst));
    for (const r of reports) {
      const rJst = jstCalendarDate(r.startMs);
      if (!sameJstDay(sJst, rJst)) continue;
      if (dayVideoCodes && dayVideoCodes.size > 0 && !dayVideoCodes.has(r.id))
        continue;
      pairs.push({
        session: s,
        report: r,
        // Tie-breaker: prefer report closer to session.parsed_date
        // when the same date has multiple reports.
        score: Math.abs(r.startMs - s.tMs),
      });
    }
  }
  pairs.sort((a, b) => a.score - b.score);
  const usedSessionKeys = new Set<T>();
  const usedReports = new Set<string>();
  const out: Array<{ session: MatchingSession<T>; report: FflogsReport }> = [];
  for (const pair of pairs) {
    if (usedSessionKeys.has(pair.session.key)) continue;
    if (usedReports.has(pair.report.id)) continue;
    usedSessionKeys.add(pair.session.key);
    usedReports.add(pair.report.id);
    out.push({ session: pair.session, report: pair.report });
  }
  return out;
}

/**
 * session ↔ report ペアから result panel 用の FflogsLinkDetail を組み立てる
 * 共通フォーマッタ。sync / native で同じ形式を出す。
 */
function buildSessionLinkDetail<T extends string>(
  pair: { session: MatchingSession<T>; report: FflogsReport },
  logsUrl: string,
): FflogsLinkDetail {
  const sessionJst = jstCalendarDate(pair.session.tMs);
  const reportJst = jstCalendarDate(pair.report.startMs);
  const fmt = (d: { y: number; m: number; d: number }) =>
    `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
  const formatJstSession = (ms: number) => {
    const dt = new Date(ms + APP_UTC_OFFSET_MS);
    const Y = dt.getUTCFullYear();
    const M = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const D = String(dt.getUTCDate()).padStart(2, "0");
    const h = String(dt.getUTCHours()).padStart(2, "0");
    const mi = String(dt.getUTCMinutes()).padStart(2, "0");
    return `${Y}-${M}-${D} ${h}:${mi}`;
  };
  return {
    kind: "session",
    label: pair.session.rawDate,
    reportTitle: pair.report.title || "(無題のレポート)",
    reportUrl: logsUrl,
    videoDate: fmt(sessionJst),
    reportDate: fmt(reportJst),
    reportStartJst: formatJstSession(pair.report.startMs),
  };
}

async function linkReportsToSessions(
  supabase: SupabaseLike,
  reports: FflogsReport[],
  videoCodesByDay?: Map<string, Set<string>>,
): Promise<{
  scanned: number;
  matched: number;
  details: FflogsLinkDetail[];
  dateRange?: { earliest: string; latest: string };
}> {
  if (reports.length === 0) return { scanned: 0, matched: 0, details: [] };

  const { data: sessions } = await supabase
    .from("schedule_past_sessions")
    .select("raw_date, parsed_date")
    // 2.9 (2026-08-24): 過去ログから除外した日 (実施しなかった日) は
    // auto 紐づけの対象外。除外中の日付にログが付くと、解除したときに
    // 身に覚えのない FFLogs バッジが復活する。
    .is("excluded_at", null);
  if (!sessions || sessions.length === 0) {
    return { scanned: 0, matched: 0, details: [] };
  }

  // TODO #64: skip sessions that already have any entry in the new
  // `schedule_past_session_logs` table. Manual entries are preserved
  // across the auto-wipe above (only `source='auto'` rows were
  // deleted), so a session with a manual link won't be eligible for
  // an additional auto link.
  const { data: existingLogs } = await supabase
    .from("schedule_past_session_logs")
    .select("raw_date");
  const alreadyLinked = new Set(
    (existingLogs ?? []).map((r) => r.raw_date as string),
  );

  // TODO #73 (2.5, 2026-06-10): matching helper に乗せる形に refactor。
  // sync は key=raw_date (FK target も raw_date)、greedy ペアリング後に
  // schedule_past_session_logs に INSERT。
  const sortedSessions: MatchingSession<string>[] = sessions
    .filter((s) => !alreadyLinked.has(s.raw_date as string))
    .map((s) => {
      const rawDate = s.raw_date as string;
      const tMs = new Date(s.parsed_date as string).getTime();
      return Number.isFinite(tMs)
        ? ({ key: rawDate, rawDate, tMs } as MatchingSession<string>)
        : null;
    })
    .filter((s): s is MatchingSession<string> => s !== null)
    .sort((a, b) => a.tMs - b.tMs);

  const pairs = matchReportsToSessions(reports, sortedSessions, videoCodesByDay);

  const details: FflogsLinkDetail[] = [];
  let matched = 0;
  for (const pair of pairs) {
    const logsUrl = `https://www.fflogs.com/reports/${pair.report.id}`;
    // TODO #64: insert into `schedule_past_session_logs` with `source='auto'`.
    // P3-e (2026-06-19 監査): plain insert だと cron × 手動同期の競合や cron の
    // at-least-once 重複実行で UNIQUE(raw_date,url) 違反 (23505) になり、matched
    // 過少計上 + spurious error log を生んでいた。discord-import と同じ
    // upsert(ignoreDuplicates) 化で重複 skip を正常系として扱う (整合性は UNIQUE が
    // 担保)。`.select()` の返却行数で「実際に挿入できた分」だけ matched を数える。
    const { data: inserted, error } = await supabase
      .from("schedule_past_session_logs")
      .upsert(
        { raw_date: pair.session.key, url: logsUrl, source: "auto" },
        { onConflict: "raw_date,url", ignoreDuplicates: true },
      )
      .select("url");
    if (error) {
      console.warn(
        "[fflogs-link/session] upsert failed",
        pair.session.key,
        error.message,
      );
      continue;
    }
    if (!inserted || inserted.length === 0) continue; // 競合経路が先に挿入済み
    matched += 1;
    details.push(buildSessionLinkDetail(pair, logsUrl));
  }

  const dateRange =
    sortedSessions.length > 0
      ? {
          earliest: new Date(sortedSessions[0]!.tMs)
            .toISOString()
            .slice(0, 10),
          latest: new Date(sortedSessions[sortedSessions.length - 1]!.tMs)
            .toISOString()
            .slice(0, 10),
        }
      : undefined;

  return { scanned: sortedSessions.length, matched, details, dateRange };
}

/**
 * TODO #73 (2.5, 2026-06-10): native スケジュール (`native_schedule_sessions`)
 * の確定済 session に FFLogs report URL を auto-link する。
 *
 * sync の `linkReportsToSessions` と並列に呼び出される (admin が
 * 設定 dialog の「FFLogs 同期」を押した経路、`linkFflogsReportsToVideos`
 * 内の Promise.all で発火)。
 *
 * 振る舞いは sync 版と対称:
 *   - `status='DECISION'` の native session のみ対象 (CANDIDATE / CANCELLED は除外)
 *   - `source='manual'` 行を持つ session は除外 (auto wipe 後に残った manual を尊重)
 *   - 同 JST 日マッチ + 時間差スコア greedy 1:1 ペアリング
 *   - 成功時に `native_schedule_session_logs` (`source='auto'`) に INSERT
 */
async function linkReportsToNativeSessions(
  supabase: SupabaseLike,
  reports: FflogsReport[],
  videoCodesByDay?: Map<string, Set<string>>,
): Promise<{
  scanned: number;
  matched: number;
  details: FflogsLinkDetail[];
  dateRange?: { earliest: string; latest: string };
}> {
  if (reports.length === 0) return { scanned: 0, matched: 0, details: [] };

  const { data: sessions } = await supabase
    .from("native_schedule_sessions")
    .select("id, raw_date, parsed_date")
    .eq("status", "DECISION");
  if (!sessions || sessions.length === 0) {
    return { scanned: 0, matched: 0, details: [] };
  }

  const { data: existingLogs } = await supabase
    .from("native_schedule_session_logs")
    .select("native_session_id");
  const alreadyLinked = new Set(
    (existingLogs ?? []).map((r) => r.native_session_id as string),
  );

  // native は key=native_session_id (UUID PK)、rawDate は表示用に保持。
  const sortedSessions: MatchingSession<string>[] = sessions
    .filter((s) => !alreadyLinked.has(s.id as string))
    .map((s) => {
      const id = s.id as string;
      const rawDate = s.raw_date as string;
      const tMs = new Date(s.parsed_date as string).getTime();
      return Number.isFinite(tMs)
        ? ({ key: id, rawDate, tMs } as MatchingSession<string>)
        : null;
    })
    .filter((s): s is MatchingSession<string> => s !== null)
    .sort((a, b) => a.tMs - b.tMs);

  const pairs = matchReportsToSessions(reports, sortedSessions, videoCodesByDay);

  const details: FflogsLinkDetail[] = [];
  let matched = 0;
  for (const pair of pairs) {
    const logsUrl = `https://www.fflogs.com/reports/${pair.report.id}`;
    // P3-e: 競合時の二重挿入を upsert(ignoreDuplicates) で冪等化 (session 版と対称)。
    const { data: inserted, error } = await supabase
      .from("native_schedule_session_logs")
      .upsert(
        {
          native_session_id: pair.session.key,
          url: logsUrl,
          source: "auto",
        },
        { onConflict: "native_session_id,url", ignoreDuplicates: true },
      )
      .select("url");
    if (error) {
      console.warn(
        "[fflogs-link/native-session] upsert failed",
        pair.session.key,
        error.message,
      );
      continue;
    }
    if (!inserted || inserted.length === 0) continue; // 競合経路が先に挿入済み
    matched += 1;
    details.push(buildSessionLinkDetail(pair, logsUrl));
  }

  const dateRange =
    sortedSessions.length > 0
      ? {
          earliest: new Date(sortedSessions[0]!.tMs)
            .toISOString()
            .slice(0, 10),
          latest: new Date(sortedSessions[sortedSessions.length - 1]!.tMs)
            .toISOString()
            .slice(0, 10),
        }
      : undefined;

  return { scanned: sortedSessions.length, matched, details, dateRange };
}

/**
 * Server-side reader: returns a `rawDate → SessionLogEntry[]` map for
 * every past session that has at least one entry in
 * `schedule_past_session_logs`. Used by the schedule page to surface
 * Logs icons on date rows even when no matching video exists.
 *
 * TODO #64 (2.1, 2026-05-02 part5): replaces the legacy
 * `schedule_past_sessions.logs_url` (single text per row) read.
 */
export async function fetchSessionLogsByDate(): Promise<
  Record<string, SessionLogEntry[]>
> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("schedule_past_session_logs")
      .select("id, raw_date, url, source")
      .order("created_at", { ascending: true });
    if (error || !data) return {};
    const out: Record<string, SessionLogEntry[]> = {};
    for (const row of data) {
      const k = row.raw_date as string;
      const url = row.url as string | null;
      const id = row.id as string;
      const source = (row.source as string) === "auto" ? "auto" : "manual";
      if (!k || !url) continue;
      (out[k] ??= []).push({ id, url, source });
    }
    return out;
  } catch (e) {
    // 2026-10-05: Next.js の合図は投げ直す (下の native 版の catch を参照)。
    unstable_rethrow(e);
    console.warn("[fflogs] fetchSessionLogsByDate error:", e);
    return {};
  }
}

/**
 * TODO #73 (2.5, 2026-06-10): native スケジュール版の Logs map reader。
 * `native_schedule_session_logs` を `native_schedule_sessions!inner(raw_date)`
 * JOIN で SELECT し、sync 版と同じ shape (`rawDate → SessionLogEntry[]`) を返す。
 *
 * UI 側 (schedule-list.tsx / schedule-past-simple.tsx) は本マップを sync
 * 版と同等に扱えるので、prop 名 / 経路は変えず page.tsx の native ブランチ
 * で本関数の戻り値を渡すだけで対応完了。
 */
export async function fetchNativeSessionLogsByDate(): Promise<
  Record<string, SessionLogEntry[]>
> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("native_schedule_session_logs")
      .select("id, url, source, native_schedule_sessions!inner(raw_date)")
      .order("created_at", { ascending: true });
    if (error || !data) return {};
    const out: Record<string, SessionLogEntry[]> = {};
    for (const row of data) {
      const url = (row as { url?: string | null }).url ?? null;
      const id = (row as { id?: string }).id;
      const sourceRaw = (row as { source?: string }).source;
      const source = sourceRaw === "auto" ? "auto" : "manual";
      // JOIN 結果: Supabase typegen で
      // `native_schedule_sessions: { raw_date: string } | { raw_date: string }[]`
      // のどちらにもなり得るので runtime narrowing。
      const joined = (
        row as {
          native_schedule_sessions:
            | { raw_date: string | null }
            | { raw_date: string | null }[]
            | null;
        }
      ).native_schedule_sessions;
      const k = Array.isArray(joined)
        ? (joined[0]?.raw_date ?? null)
        : (joined?.raw_date ?? null);
      if (!k || !url || !id) continue;
      (out[k] ??= []).push({ id, url, source });
    }
    return out;
  } catch (e) {
    // 2026-10-05: ビルド時の静的描画の試行で cookies() が投げる Next.js の合図
    // (DYNAMIC_SERVER_USAGE) を握りつぶさない。握るとビルドのログに
    // 「fetchNativeSessionLogsByDate error: Dynamic server usage」が出る。
    // 他の読み取り (categories など) と同じく投げ直す。
    unstable_rethrow(e);
    console.warn("[fflogs] fetchNativeSessionLogsByDate error:", e);
    return {};
  }
}
