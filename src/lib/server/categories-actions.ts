"use server";

import { revalidatePath } from "next/cache";
import { runDiscordImport } from "./discord-import";
import {
  runYoutubePlaylistImport,
  type PlaylistImportResult,
} from "./youtube-playlist-import";
import { YOUTUBE_PLAYLIST_MAX, parsePlaylistId } from "@/lib/youtube-playlist";
import { countInsertedVideos, isLogsAutoSyncEnabled } from "./logs-auto-sync";
import {
  bridgeLogsUrlToSameDayVideos,
  unbridgeLogsUrlFromSameDayVideos,
} from "./session-logs-video-bridge";
import {
  backfillPostedAtFromDiscord,
  type PostedAtBackfillResult,
} from "./discord-postedat-backfill";
import {
  fetchExcludedPastSessions,
  importDiscordScheduleHistory,
  type ScheduleHistoryImportResult,
} from "./discord-schedule";
import { getScheduleSourceMode } from "@/lib/schedule/source-mode";
import { runScheduleSnapshot } from "./schedule-snapshot";
import { fetchWithSafeRedirect, readBodyWithLimit } from "./page-title";
import {
  fetchVideoLogCodesByDay,
  linkFflogsReportsToVideos,
  type FflogsLinkResult,
} from "./fflogs";
import {
  disconnectFflogsOAuth,
  getFflogsOAuthStatus,
} from "./fflogs-oauth";
import {
  fetchYouTubeMeta,
  pmap,
} from "./youtube-duration";
import { isClearTitleForCategory } from "@/lib/clear-detection";
import { videoBelongsToCategory } from "@/lib/content-groups";
import { noPermissionError, textLengthError } from "@/lib/text-length-error";
import {
  CATEGORY_DESCRIPTION_MAX,
  CATEGORY_NAME_MAX,
  LINK_DESCRIPTION_MAX,
  LINK_TITLE_MAX,
  LINK_URL_MAX,
  LOGS_URL_MAX,
  clampText,
} from "@/lib/text-limits";
import { extractDateFromTitle, titleDateToIso } from "@/lib/title-date";
import {
  createClient,
  createSupabaseServiceRoleClient,
} from "@/lib/supabase/server";
import { fetchAppSetting } from "@/lib/supabase/app-settings";
import {
  isDiscordCdnUrl,
  migrateDiscordImageToStorage,
} from "./discord-image-migrate";
import type { CategoryLinkKind } from "@/lib/supabase/types";

/**
 * 2.1 (2026-04-29): 動画の posted_at を決定する優先度ロジック。
 *   1. タイトル日付 (extractDateFromTitle, JST 22:00 ISO) — 最も信頼度高
 *   2. YouTube uploadDate (meta.uploadDate) — publisher 提供日
 *   3. null (= 既存値を維持)
 *
 * Vercel IP の bot 検出で YouTube scrape が頻繁に失敗するため、
 * タイトルから日付が取れる動画はそれを優先採用 (ユーザー要望、
 * 2026-04-29)。タイトルにも YouTube にも日付が無い場合は既存値を
 * いじらない (Discord 時刻フォールバックは別経路で残している)。
 */
function resolvePostedAt(
  title: string,
  meta: { uploadDate: string | null },
  existing: string | null,
): string | null {
  // Year-less タイトル ("4/1" 等) のための fallbackYear: YouTube 値があれば
  // それ、無ければ既存 posted_at の年。
  // 2026-10-01 監査 U-11: 年はアプリの TZ (JST) で読む。UTC 年だと
  // 1/1 00:00〜09:00 JST の投稿が前年に解決され、TOP の表示
  // (video-jst-date.ts) と食い違っていた。
  // 2026-12-08: 年だけでなく暦日を渡し、年なしの日付は投稿日に最も近い年で
  // 読む (12/31 の練習を 1/1 に上げると翌年の 12/31 になっていた)。
  const youtubeYmd = meta.uploadDate
    ? toJstYmd(new Date(meta.uploadDate).getTime())
    : null;
  const existingYmd = existing
    ? toJstYmd(new Date(existing).getTime())
    : null;
  const yearHint = youtubeYmd ?? existingYmd ?? undefined;
  const titleIso = titleDateToIso(title, yearHint);
  if (titleIso) return titleIso;
  if (meta.uploadDate) return meta.uploadDate;
  return null;
}

/** 2 つの日時が、日本時間で同じ日か (2026-12-29)。 */
function isSameJstDay(a: string, b: string): boolean {
  return jstYmdKey(toJstYmd(Date.parse(a))) === jstYmdKey(toJstYmd(Date.parse(b)));
}

/**
 * 2 つの日時が同じ瞬間か (2026-12-25)。DB の返す `…+00:00` と JS の `….000Z` は
 * 同じ時刻でも文字が違うので、`===` で比べない (変わっていない行を「更新した」と
 * 数え、同じ値を書き直していた)。
 */
function isSameInstant(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return Date.parse(a) === Date.parse(b);
}
import {
  fetchGuildRoles,
  type DiscordGuildRole,
} from "./discord-roles";
import { assertAdminResult } from "./auth";
import { dbError } from "./db-error";
import { invalidateMissingPracticeDays } from "./practice-log-missing-days";
import {
  MAX_REGISTERED_SCHEDULES,
  MAX_SCHEDULE_NAME_LENGTH,
  newScheduleId,
  parseRegisteredSchedules,
  serializeRegisteredSchedules,
  type RegisteredSchedule,
} from "@/lib/schedule/registered-schedules";
import {
  SCHEDULE_URL_KEY,
  SCHEDULE_URLS_KEY,
} from "@/lib/schedule/settings-keys";
import { extractScheduleName, isMissingSchedulePage } from "@/lib/schedule/source-title";
import { getActiveNativeScheduleId } from "@/lib/schedule/native-active";
import { isPublicHttpUrl } from "@/lib/url-safe";
import {
  DIFFICULTY_LABEL_MAX_LENGTH,
  isProgressModel,
} from "@/lib/content-model";
import { fflogsLogDedupeKey, parseFflogsReportCode } from "@/lib/fflogs-url";
import { isValidCategorySlug } from "@/lib/category-slug";
import { chunk, fetchAllPages } from "@/lib/fetch-all-pages";
import {
  detectMitigationIcons,
  type MitigationIconResult,
} from "./mitigation-icons";
import { jstYmdKey, toJstYmd } from "@/lib/video-jst-date";
import { timeToClear } from "@/lib/video-challenge-time";
import {
  rowToCategory,
  type Category,
  type CategoryRow,
  type CategoryStatus,
} from "@/lib/supabase/types";

/** Postgres の一意制約の違反 (23505) か。 */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "23505"
  );
}

/**
 * Postgres の「上限を超えた」(54000 = program_limit_exceeded) か。
 *
 * 2026-12-10 (監査 RH-4): `category_links` の UNIQUE (category_id, kind, url) は
 * btree の索引で、**索引の 1 行は約 2,700 バイトまで** (8kB のページの 1/3)。
 * 入力の上限 (`LINK_URL_MAX` = 4096 字) より手前にあるので、2,700 バイトを
 * 超えて、かつ圧縮の効かない URL (図の中身を丸ごと URL に入れる共有リンクなど)
 * は `index row size … exceeds btree … maximum` で弾かれる。以前はこれが
 * 「リンク作成に失敗しました」としか出ず、原因が分からなかった。
 *
 * ⚠ 机上の計算と Postgres の仕様からの対応で、**実 DB では起こしていない**
 * (共有 DB に書かずに再現できない)。上限そのものを上げるには索引の作り直し
 * (schema の変更) が要る。
 */
function isIndexRowTooLarge(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "54000"
  );
}

/** {@link isIndexRowTooLarge} のときに返す文。 */
const URL_TOO_LONG_FOR_INDEX =
  "URL が長すぎて登録できませんでした（短い URL にしてください）";

/**
 * Server Action: fetch the Discord guild's role list for the category
 * edit dialog. Returns an empty array when bot/guild env vars are
 * missing, so the UI degrades gracefully (the role section just hides
 * its options instead of crashing).
 */
export async function fetchAvailableGuildRoles(): Promise<DiscordGuildRole[]> {
  // 2026-10-07 セキュリティ精査 M-1: 認可が一切無く、メンバー (公開デモでは
  // 匿名ゲストも) が bot token で Discord の API を回数の制限なしに叩けた
  // (結果に guild の全ロールも返していた)。ロール欄はカテゴリの編集ダイアログ
  // (admin 専用) にしか出ないので admin に限る。admin でなければ空配列
  // (= ロール欄を出さない、docstring の劣化と同じ)。
  // 2026-12-10: 設定の「通知の mention のロール」が今もあるかの確かめ
  // (native-discord-notify-section.tsx) もこれを呼ぶ。こちらも admin の画面。
  const auth = await assertAdminResult();
  if (!auth.ok) return [];
  return fetchGuildRoles();
}

// =============================================================
// Categories CRUD Server Actions (admin-gated, TODO #21)
// =============================================================
//
// 旧来は `src/lib/categories-client.ts` から anon key で直接 supabase に
// 書き込んでいたが、Discord ロール (DISCORD_ADMIN_ROLE_IDS) で書き込みを
// 制限するため Server Action 経由に変えた。`assertAdminResult()` で
// auth check → 通過時のみ supabase server client (= cookie 経由で auth
// context を持つ) で実行。env 未設定なら全員通る (= 後方互換)。
//
// なお Supabase RLS は依然 anon フル open のままなので、決定的な攻撃者は
// REST API を直接叩いて bypass できる。本番で本気のセキュリティが必要
// なら後続で RLS を `auth.uid() で admin role 持ち以外は INSERT/UPDATE/
// DELETE 拒否` に締める PR を別途立てること。

export type CategoryWriteResult =
  | { ok: true }
  | { ok: false; reason: string };

export type CategoryCreateInput = {
  slug: string;
  name: string;
  status?: CategoryStatus;
};

export type CategoryUpdatePatch = Partial<{
  name: string;
  slug: string;
  status: CategoryStatus;
  loot_sheet_url: string | null;
  mitigation_sheet_url: string | null;
  discord_strategy_channel_id: string | null;
  discord_video_channel_id: string | null;
  discord_import_enabled: boolean;
  /** 2026-10-02: 動画を取り込む YouTube の再生リスト ID。NULL = 取り込まない。 */
  youtube_playlist_ids: string[] | null;
  first_clear_at: string | null;
  background_image_url: string | null;
  /**
   * 2026-09-03: 背景画像の焦点 (`object-position` の 0-100 %)。
   * NULL = 中央 (50)。範囲外は保存側でクランプする。
   */
  background_pos_x: number | null;
  background_pos_y: number | null;
  required_role_ids: string[] | null;
  /** TODO #26 (2.1): 自由記述の説明文。空文字 → null として保存。 */
  description: string | null;
  /** TODO #25 (2.1): 手動入力のクリアまでの累計時間 (秒)。NULL = 自動計算優先。 */
  manual_time_to_clear_seconds: number | null;
  /**
   * TODO #45 (2.1): FFLogs auto-link カスタムマッチワード。配列内の
   * いずれかが report.title / zoneName に部分一致 (大小文字無視) すれば
   * cross-group reject を override して確信マッチ扱い。空配列 / NULL =
   * 従来挙動。重複・空白文字列は呼び出し側で除去想定。
   */
  fflogs_match_keywords: string[] | null;
  /**
   * Phase 13 (2.1, 2026-05-13): Discord 取り込みフィルタ (video / strategy 別)。
   * カンマ区切り入力を UI 層で string[] に正規化 (trim・空除去・重複排除) してから
   * 渡す。空配列ではなく NULL を保存することで「フィルタ無効 (従来通り全件)」を表す。
   */
  discord_video_filter_keywords: string[] | null;
  discord_strategy_filter_keywords: string[] | null;
  /**
   * Phase 14 (2.x, 2026-05-13): 攻略リンクのサムネイル表示 ON/OFF
   * (カテゴリ単位)。true で thumbnail_url の入っている攻略リンクに
   * og:image / YouTube サムネイルをカード上部に表示する。
   */
  show_strategy_thumbnails: boolean;
  /**
   * Phase 17 (2026-05-13): カテゴリカードから category 詳細に遷移する
   * ときの既定タブ。SUB_TABS の id (mitigation / loot / strategy /
   * videos / macros) のいずれか。DB の CHECK で値域が縛られている。
   */
  default_tab: string;
  /**
   * Phase 17 (2026-05-13): SubTabs の表示 ON/OFF とラベル上書き。
   * `{<tabId>: {enabled?: boolean, label?: string|null}}`。
   * 既存値を完全置換する patch (差分マージはしない)。
   */
  tab_config: Record<string, { enabled?: boolean; label?: string | null }>;
  /**
   * W-33 ① (2026-09-07): 表示用の難易度ラベル (自由記述、24 文字)。
   * 空文字列は NULL に正規化 (= 名前から推測)。8.0「白銀のワンダラー」の
   * 新難易度は 2026-09 時点で名称未発表なので、enum ではなく自由記述で
   * 受ける (調査ノート第 4 回 W-33)。
   */
  difficulty_label: string | null;
  /**
   * W-33 ① (2026-09-07): 練習ログの進行モデル。'auto' (名前から推測 =
   * 従来) / 'floors' (層管理) / 'phases' (フェーズ管理)。名前が辞書に
   * 無いコンテンツを人が直せるようにするための上書き。
   */
  progress_model: string;
}>;

/**
 * 2.1 (2026-04-29) hot-fix: server-side cache を invalidate するヘルパー。
 *
 * 旧来は anon key の direct write で Supabase Realtime が postgres_changes
 * を browser に流していた。Server Action 経由になっても Realtime 自体は
 * 動くはずだが、ユーザー報告で「更新後ページ更新しないと UI 反映されない」
 * 事象があるため、念のため Next.js の server-side data cache も叩いて
 * RSC を再実行できるよう /category と / を revalidate する。
 *
 * 実際の UI 反映は client 側の `router.refresh()` (dialog onSubmit) と
 * Realtime の二重で担保される。
 */
function revalidateCategoryPages() {
  try {
    revalidatePath("/category");
    revalidatePath("/");
  } catch {
    // best-effort
  }
}

export async function createCategoryAction(
  input: CategoryCreateInput,
): Promise<
  | { ok: true; category: Category }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: auth.reason };
  // 2026-10-01 監査 U-7: 長さの上限 (DB の categories_text_sane と同じ値)。
  const tooLong = textLengthError([
    { field: "name", value: input.name, max: CATEGORY_NAME_MAX },
  ]);
  if (tooLong) return { ok: false, reason: tooLong };
  // 2026-12-09 監査 RF-5: slug は `/category/<slug>` の URL になる。形の検査が
  // 画面にしか無く、直接呼べば `/` や空白を含む slug も作れた (そのページを
  // 開けなくなる)。画面と同じ式で見る。
  if (!isValidCategorySlug(input?.slug)) {
    return {
      ok: false,
      reason:
        "URL識別子は半角英数字とハイフン (a-z 0-9 -) で、2〜42文字で入力してください",
    };
  }

  const supabase = await createClient();
  // 2.x (2026-06-09) TODO #10: sort_order は schema 側 RPC
  // `next_category_sort_order()` で計算 (2026-09-09 から SECURITY INVOKER。
  // categories はメンバー全員が全行を読めるので、INVOKER でも最新の max が
  // 返る)。1 round-trip 化。INSERT との完全な atomic 化ではないが、JS 側で
  // SELECT してから INSERT する従来パターンよりは race window が短い。
  const { data: nextOrderData, error: rpcErr } = await supabase.rpc(
    "next_category_sort_order",
  );
  if (rpcErr) {
    return { ok: false, reason: dbError("並び順計算", rpcErr) };
  }
  const nextOrder = typeof nextOrderData === "number" ? nextOrderData : 0;

  const { data, error } = await supabase
    .from("categories")
    .insert({
      slug: input.slug,
      name: input.name,
      status: input.status ?? "未着手",
      sort_order: nextOrder,
    })
    .select("*")
    .single();
  if (error || !data) {
    // 2026-12-09 監査 RH-5: slug の重複 (UNIQUE 違反) は、それと分かる理由で
    // 返す。画面は理由に "duplicate" を見て「このURL識別子は既に使用されて
    // います」を出すが、`dbError` が丸めた文言には含まれず、その案内が出る
    // ことは無かった。
    if (isUniqueViolation(error)) return { ok: false, reason: "duplicate slug" };
    return { ok: false, reason: dbError("カテゴリ作成", error) };
  }
  revalidateCategoryPages();
  return { ok: true, category: rowToCategory(data as CategoryRow) };
}

/**
 * `updateCategoryAction` が UPDATE に流してよい列 (2026-10-01 監査 S-5)。
 * `CategoryUpdatePatch` のキーと過不足なく一致することを下の型検査が保証する
 * (型に列を足してここに足し忘れると tsc が落ちる)。
 */
const CATEGORY_UPDATE_KEYS = [
  "name",
  "slug",
  "status",
  "loot_sheet_url",
  "mitigation_sheet_url",
  "discord_strategy_channel_id",
  "discord_video_channel_id",
  "discord_import_enabled",
  "youtube_playlist_ids",
  "first_clear_at",
  "background_image_url",
  "background_pos_x",
  "background_pos_y",
  "required_role_ids",
  "description",
  "manual_time_to_clear_seconds",
  "fflogs_match_keywords",
  "discord_video_filter_keywords",
  "discord_strategy_filter_keywords",
  "show_strategy_thumbnails",
  "default_tab",
  "tab_config",
  "difficulty_label",
  "progress_model",
] as const satisfies readonly (keyof CategoryUpdatePatch)[];
type CategoryUpdateKeysMissing = Exclude<
  keyof CategoryUpdatePatch,
  (typeof CATEGORY_UPDATE_KEYS)[number]
>;
const categoryUpdateKeysComplete: [CategoryUpdateKeysMissing] extends [never]
  ? true
  : CategoryUpdateKeysMissing = true;
void categoryUpdateKeysComplete;

/** 宣言済みの列だけを写す (存在しないキー・宣言外のキーは落とす)。 */
function pickCategoryUpdatePatch(patch: CategoryUpdatePatch): CategoryUpdatePatch {
  const src = (patch ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of CATEGORY_UPDATE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = src[key];
  }
  return out as CategoryUpdatePatch;
}

export async function updateCategoryAction(
  id: string,
  patch: CategoryUpdatePatch,
): Promise<CategoryWriteResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: auth.reason };
  // 2026-10-01 監査 U-7: 長さの上限 (DB の categories_text_sane と同じ値)。
  const tooLong = textLengthError([
    { field: "name", value: patch?.name, max: CATEGORY_NAME_MAX },
    { field: "description", value: patch?.description, max: CATEGORY_DESCRIPTION_MAX },
  ]);
  if (tooLong) return { ok: false, reason: tooLong };

  // W-33 ① (2026-09-07): 難易度 / 進行モデルは自由記述と 3 値なので、
  // DB の CHECK に頼る前にここで正規化する (client からの直呼びもあり得る)。
  //
  // 2026-10-01 監査 S-5: 以前は `{ ...patch }` で受けた全キーを UPDATE に
  // 流していた。型は実行時に消えるので、Server Action を直接呼べば宣言外の
  // 列 (`id` / `created_at` / 今後足す列) も書けた。宣言済みのキーだけを
  // 写す (2026-08-05 L-12 で他の action に入れたのと同じ allow-list)。
  const normalized = pickCategoryUpdatePatch(patch);
  // 2026-12-09 監査 RF-5: slug を変えるときも作成と同じ形に限る。
  if (normalized.slug !== undefined && !isValidCategorySlug(normalized.slug)) {
    return {
      ok: false,
      reason:
        "URL識別子は半角英数字とハイフン (a-z 0-9 -) で、2〜42文字で入力してください",
    };
  }
  if (normalized.difficulty_label !== undefined) {
    const v = (normalized.difficulty_label ?? "").trim();
    if (v.length > DIFFICULTY_LABEL_MAX_LENGTH) {
      return {
        ok: false,
        reason: `難易度ラベルは ${DIFFICULTY_LABEL_MAX_LENGTH} 文字以内です`,
      };
    }
    normalized.difficulty_label = v || null;
  }
  if (normalized.progress_model !== undefined) {
    if (!isProgressModel(normalized.progress_model)) {
      return { ok: false, reason: "進行モデルの指定が不正です" };
    }
  }
  // 2026-10-02: 再生リスト ID は YouTube Data API のクエリに入るので、形を
  // 検査して ID の形に揃える (client からの直呼びもあり得る)。
  if (normalized.youtube_playlist_ids !== undefined) {
    const raw: unknown = normalized.youtube_playlist_ids ?? [];
    if (!Array.isArray(raw)) {
      return { ok: false, reason: "再生リストの指定が不正です" };
    }
    const ids: string[] = [];
    for (const v of raw) {
      const id = typeof v === "string" ? parsePlaylistId(v) : null;
      if (!id) return { ok: false, reason: "再生リストの指定が不正です" };
      if (!ids.includes(id)) ids.push(id);
    }
    if (ids.length > YOUTUBE_PLAYLIST_MAX) {
      return { ok: false, reason: "登録できる再生リストの数を超えています" };
    }
    normalized.youtube_playlist_ids = ids.length > 0 ? ids : null;
  }

  // 変える列が 1 つも無いときは何もしない (空の更新は 0 行で返るので、
  // 下の「0 行は失敗」に当てない)。
  if (Object.values(normalized).every((v) => v === undefined)) return { ok: true };

  const supabase = await createClient();
  // 2026-12-10 (監査 RG-12): `.select("id")` で実際に変わった行を数える。
  // PostgREST は、対象が消えていても・DB 側の権限 (RLS) で弾かれても、
  // UPDATE / DELETE を**エラーにせず 0 行**で返す。数えないと、何も変わって
  // いないのに「更新しました」と出ていた (このファイルの下の更新・削除も同じ)。
  const { data: updated, error } = await supabase
    .from("categories")
    .update(normalized)
    .eq("id", id)
    .select("id");
  if (error) {
    if (isUniqueViolation(error)) return { ok: false, reason: "duplicate slug" };
    return { ok: false, reason: dbError("カテゴリ更新", error) };
  }
  if (!updated || updated.length === 0) {
    return { ok: false, reason: noPermissionError("update") };
  }
  revalidateCategoryPages();
  return { ok: true };
}

/**
 * カテゴリ行が参照する URL のうち、自プロジェクトの Storage public URL
 * だけを (bucket → path[]) に解決する (2026-07-12 監査 B-6)。
 * prefix 厳密一致 + bucket 名固定で外部 URL (YouTube サムネ / lh3 直リンク /
 * 他プロジェクト) を誤って削除対象にしない。
 */
const STORAGE_CLEANUP_BUCKETS = [
  "category-backgrounds",
  "category-strategy-images",
] as const;

function collectOwnedStorageObjects(
  urls: Array<string | null | undefined>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  if (!base) return out;
  for (const bucket of STORAGE_CLEANUP_BUCKETS) {
    const prefix = `${base}/storage/v1/object/public/${bucket}/`;
    for (const u of urls) {
      if (!u || !u.startsWith(prefix)) continue;
      const rawPath = u.slice(prefix.length).split("?")[0];
      if (!rawPath) continue;
      let path: string;
      try {
        path = decodeURIComponent(rawPath);
      } catch {
        continue;
      }
      // Storage `remove()` は bucket 内 key の完全一致で解決し path 正規化を
      // しないため実害は無いが、念のため traversal を含む値は掃除対象から
      // 外す (defense-in-depth)。
      if (path.includes("../")) continue;
      const list = out.get(bucket) ?? [];
      list.push(path);
      out.set(bucket, list);
    }
  }
  return out;
}

export async function deleteCategoryAction(
  id: string,
): Promise<CategoryWriteResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: auth.reason };

  const supabase = await createClient();

  // 2026-07-12 監査 B-6: CASCADE 削除は DB 行しか消さず Storage オブジェクト
  // (背景画像 / 攻略タブのアップロード画像) が恒久残置されていた。削除前に
  // 参照 URL を控え、行削除の成功後に best-effort で後始末する (失敗しても
  // カテゴリ削除自体は成功扱い — 掃除失敗は warn ログのみ)。
  let storageCleanup = new Map<string, string[]>();
  try {
    // kind='image' に加え 'gphoto' も対象 — updateCategoryLinkAction が
    // gphoto 行の Discord CDN 画像を category-strategy-images へ移行して
    // url / thumbnail_url に保存するため (両カラムを collect)。image 行は
    // thumbnail_url を使わないが select しても collect 側の bucket/prefix
    // 判定で無関係な値は弾かれる。
    const [catRes, imageLinksRes] = await Promise.all([
      supabase
        .from("categories")
        .select("background_image_url")
        .eq("id", id)
        .maybeSingle(),
      supabase
        .from("category_links")
        .select("url, thumbnail_url")
        .eq("category_id", id)
        .in("kind", ["image", "gphoto"]),
    ]);
    storageCleanup = collectOwnedStorageObjects([
      (catRes.data as { background_image_url?: string | null } | null)
        ?.background_image_url,
      ...((imageLinksRes.data ?? []) as Array<{
        url: string | null;
        thumbnail_url: string | null;
      }>).flatMap((r) => [r.url, r.thumbnail_url]),
    ]);
  } catch (e) {
    console.warn("[category-delete] storage url collect failed:", e);
  }

  const { data: deleted, error } = await supabase
    .from("categories")
    .delete()
    .eq("id", id)
    .select("id");
  if (error) return { ok: false, reason: dbError("カテゴリ削除", error) };
  // 2026-12-10 (監査 RG-12): 行が消えていないなら、画像の後始末へ進まない。
  // 以前は削除が 0 行でも「成功」として下の掃除まで走った (行は残っている
  // のに、その行が指す画像だけが消える)。
  if (!deleted || deleted.length === 0) {
    return { ok: false, reason: noPermissionError("delete") };
  }

  if (storageCleanup.size > 0) {
    try {
      const svc = createSupabaseServiceRoleClient();
      for (const [bucket, paths] of storageCleanup) {
        const { error: rmErr } = await svc.storage.from(bucket).remove(paths);
        if (rmErr) {
          console.warn(
            "[category-delete] storage cleanup failed:",
            bucket,
            rmErr.message,
          );
        }
      }
    } catch (e) {
      // service role 未設定の fork 等 — 従来挙動 (残置) に degrade。
      console.warn("[category-delete] storage cleanup skipped:", e);
    }
  }

  revalidateCategoryPages();
  return { ok: true };
}

export async function setCategoryOrderAction(
  orderedIds: string[],
): Promise<CategoryWriteResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: auth.reason };

  const supabase = await createClient();
  // Postgres has no native multi-row reorder; issue updates in parallel.
  const updates = orderedIds.map((id, index) =>
    supabase.from("categories").update({ sort_order: index }).eq("id", id),
  );
  const results = await Promise.all(updates);
  const failed = results.find((r) => r.error);
  if (failed?.error) {
    return { ok: false, reason: dbError("並び替え", failed.error) };
  }
  revalidateCategoryPages();
  return { ok: true };
}

export async function updateCategoryStatusAction(
  id: string,
  status: CategoryStatus,
): Promise<CategoryWriteResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: auth.reason };

  const supabase = await createClient();
  const { data: updated, error } = await supabase
    .from("categories")
    .update({ status })
    .eq("id", id)
    .select("id");
  if (error) return { ok: false, reason: dbError("ステータス更新", error) };
  if (!updated || updated.length === 0) {
    return { ok: false, reason: noPermissionError("update") };
  }
  revalidateCategoryPages();
  return { ok: true };
}

/**
 * Race-safe NULL→value setter for `first_clear_at`.
 *
 * 2.x (2026-06-09): admin gate を追加。`userIsAdmin` を fail-closed 化
 * した結果、非 admin が呼ぶと RLS で UPDATE が空振りして UI 上は
 * 「Server Action が成功っぽく返ったが何も起きない」になり混乱を招く。
 * 明示的に 403 を返して toast でわかるようにする。クリア動画追加自体は
 * admin が手動でやる運用 (Discord import 経路は cron service role で別
 * 経路) なので影響は限定的。
 */
export async function maybeSetFirstClearAtAction(
  categoryId: string,
  isoTimestamp: string,
): Promise<{ updated: boolean; reason?: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { updated: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const { data, error: selErr } = await supabase
    .from("categories")
    .select("first_clear_at")
    .eq("id", categoryId)
    .maybeSingle();
  if (selErr) return { updated: false, reason: dbError("クリア日確認", selErr) };
  if (data?.first_clear_at) return { updated: false }; // already set
  const { error: updErr } = await supabase
    .from("categories")
    .update({ first_clear_at: isoTimestamp })
    .eq("id", categoryId)
    .is("first_clear_at", null);
  if (updErr) return { updated: false, reason: dbError("クリア日更新", updErr) };
  return { updated: true };
}

export type ImportNowItem = {
  category: string;
  // Phase 15 (2.x, 2026-05-13): kind 型を CategoryLinkKind に揃える。
  // Discord import は image を生成しないが、上流 ImportResult.kind が
  // CategoryLinkKind なので型整合のため拡張 (実行時は strategy/video のみ)。
  kind: CategoryLinkKind;
  ok: boolean;
  scanned: number;
  duplicates: number;
  inserted: number;
  failed: number;
  reason?: string;
  skipped?: "disabled" | "deadline";
  /**
   * 2026-10-01 監査 C-6: 1 チャンネルの上限か持ち時間のせいで今回は取り込まず
   * 次回へ回した新規 URL の件数 (`ImportResult.deferred`)。
   */
  deferred?: number;
  /**
   * Phase 13.1 (2.1, 2026-05-13): フィルタ判定前にメッセージから抽出された
   * ユニーク URL 数。フィルタ未設定カテゴリでは scanned と同値。フィルタ設定済で
   * `scanned === 0 && prefilteredCount > 0` のときは「フィルタが効きすぎて全件
   * 除外された」状態であり、Bot 権限不足ではない旨を UI で表示する。
   */
  prefilteredCount?: number;
  /**
   * Phase 13.3 (2.1, 2026-05-13): enrichment 段階でタイトル取得に成功した URL 数。
   * フィルタ全件除外時にユーザーが「タイトル取得失敗が原因か / ワード不一致が原因か」
   * を切り分けられるよう、portal の取り込み結果パネルに表示する。
   */
  titleFetchedCount?: number;
};

/**
 * Server Action: trigger the Discord import on demand from the UI.
 *
 * Runs server-side so credentials never leave the server. Returns a
 * detailed per-(category, kind) breakdown so the UI can show exactly
 * what happened — useful when scanned=0 hints at bot permission issues
 * vs duplicates>0/inserted=0 hints at idempotent re-runs.
 *
 * 2026-09-28: `logsAutoSync` が true のとき、画面側は続けて Logs 同期
 * (`linkFflogsReports` → `syncFflogsFightsAfterImportAction`) を呼ぶ。
 * 同じ Server Action 内で続けると 300s を超えるので、別の呼び出しに分ける
 * (`src/lib/server/logs-auto-sync.ts`)。
 */
export async function importDiscordNow(): Promise<{
  ok: boolean;
  reason?: string;
  totalScanned: number;
  totalInserted: number;
  totalFailed: number;
  items: ImportNowItem[];
  /** 動画が 1 件以上入り、日次自動連動トグルが OFF でない。 */
  logsAutoSync?: boolean;
}> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      totalScanned: 0,
      totalInserted: 0,
      totalFailed: 0,
      items: [],
    };
  }
  const result = await runDiscordImport();
  if (!result.ok) {
    return {
      ok: false,
      reason: result.reason,
      totalScanned: 0,
      totalInserted: 0,
      totalFailed: 0,
      items: [],
    };
  }
  let totalScanned = 0;
  let totalInserted = 0;
  let totalFailed = 0;
  const items: ImportNowItem[] = [];
  for (const r of result.results) {
    totalScanned += r.scanned ?? 0;
    totalInserted += r.inserted ?? 0;
    totalFailed += r.failed ?? 0;
    items.push({
      category: r.category,
      kind: r.kind,
      ok: r.ok,
      scanned: r.scanned ?? 0,
      duplicates: r.duplicates ?? 0,
      inserted: r.inserted ?? 0,
      failed: r.failed ?? 0,
      reason: r.reason ?? r.failReason,
      skipped: r.skipped,
      prefilteredCount: r.prefilteredCount,
      titleFetchedCount: r.titleFetchedCount,
      deferred: r.deferred,
    });
  }
  const logsAutoSync =
    countInsertedVideos(result.results) > 0 && (await isLogsAutoSyncEnabled());
  return {
    ok: true,
    totalScanned,
    totalInserted,
    totalFailed,
    items,
    logsAutoSync,
  };
}

/** 2026-10-02: 「YouTube 再生リストから取り込む」の結果 1 行 (再生リスト 1 本)。 */
export type PlaylistImportNowItem = PlaylistImportResult;

/**
 * Server Action: YouTube の再生リストからの取り込みを今すぐ実行する
 * (2026-10-02)。毎晩の cron でも Discord 取り込みと並べて走る
 * (`/api/cron/import-discord`)。
 *
 * 動画が入ったら、Discord の「今すぐ取り込む」と同じく画面側が続けて
 * Logs 同期を呼ぶ (`logsAutoSync`、同じ呼び出しで続けると 300s を超え得る)。
 */
export async function importYoutubePlaylistsNow(): Promise<{
  ok: boolean;
  reason?: string;
  totalInserted: number;
  totalFailed: number;
  items: PlaylistImportNowItem[];
  /** 動画が 1 件以上入り、日次自動連動トグルが OFF でない。 */
  logsAutoSync?: boolean;
}> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      totalInserted: 0,
      totalFailed: 0,
      items: [],
    };
  }
  const result = await runYoutubePlaylistImport();
  if (!result.ok) {
    return {
      ok: false,
      reason: result.reason,
      totalInserted: 0,
      totalFailed: 0,
      items: [],
    };
  }
  let totalInserted = 0;
  let totalFailed = 0;
  for (const r of result.results) {
    if (r.ok) totalInserted += r.inserted ?? 0;
    totalFailed += r.failed ?? 0;
  }
  const logsAutoSync = totalInserted > 0 && (await isLogsAutoSyncEnabled());
  return {
    ok: true,
    totalInserted,
    totalFailed,
    items: result.results,
    logsAutoSync,
  };
}

export type BackfillResult = {
  ok: boolean;
  reason?: string;
  /** Categories that already had a value — left untouched. */
  alreadySet: number;
  /** Categories that got a new first_clear_at value. */
  filled: number;
  /** Categories with no clear-flagged video — left as NULL. */
  noMatch: number;
  /** Per-category detail for any categories that were updated. */
  filledDetails: Array<{
    slug: string;
    isoDate: string;
    videoTitle: string;
    /**
     * 1.9.17: indicate where the timestamp came from (title-extracted
     * date vs `posted_at` / `created_at`) so the user can see at a
     * glance whether the clear-day matches their video title.
     */
    source: "title" | "posted_at" | "created_at";
    /**
     * Sum of `duration_seconds` for videos in this category between
     * the practice start (1層練習 for Savage; earliest video for
     * Ultimate / 4-person) and the chosen clear timestamp. Same
     * semantics as `fetchTimeToClearByCategory` but computed inline
     * during the backfill so the user sees the resulting time on the
     * action result panel without round-tripping to the cards.
     */
    timeToClearSeconds: number;
    /** Number of foreign-content videos filtered out for this category. */
    excludedForeignCount: number;
    /**
     * 1.9.19: # of videos in the practice→clear window that don't have
     * `duration_seconds` filled. When >0 it means the time-to-clear
     * total is incomplete and the user should run the
     * 「動画時間 + 投稿日時を取得」 action.
     */
    videosWithoutDurationCount: number;
  }>;
  /**
   * 1.9.19: per-category diagnostic for entries that failed to find a
   * clear-flagged video. Lets the user see whether the category had
   * no videos at all, all foreign-content, no 4層クリア title, etc —
   * without having to inspect the DB.
   */
  noMatchDetails: Array<{
    slug: string;
    /** "no-videos" | "all-foreign" | "no-final-floor" | "no-clear-keyword" | "missing-name" */
    reason:
      | "no-videos"
      | "all-foreign"
      | "no-final-floor"
      | "no-clear-keyword"
      | "missing-name";
    videoCount: number;
    inCategoryCount: number;
    /** Up to 5 in-category video titles for visual inspection. */
    titleSamples: string[];
  }>;
};

/**
 * Server Action: scan all existing video links and back-fill
 * `categories.first_clear_at`. The chosen timestamp is the earliest
 * matching video's `posted_at` (Discord message time / YouTube upload
 * date), falling back to `created_at` only if `posted_at` is NULL.
 *
 * @param opts.overwrite  When true, recompute even for categories that
 *   already have a value set. Use this after running the duration
 *   backfill (which fills `posted_at`) to repair previously-wrong dates
 *   that came from a single batch import sharing one created_at. Default
 *   is false — NULL only — so casual re-runs don't clobber manual edits.
 *
 * Idempotent for the default case. Race-safe: the UPDATE is guarded by
 * `first_clear_at IS NULL` (or unguarded in overwrite mode).
 */
export async function backfillFirstClearFromExistingVideos(
  opts: { overwrite?: boolean } = {},
): Promise<BackfillResult> {
  // 2.x (2026-06-09): admin gate を追加。`overwrite=true` で全カテゴリの
  // first_clear_at を再計算する破壊的操作なので、RLS 任せにせず action
  // 入口で明示的に 403 を返す。
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      alreadySet: 0,
      filled: 0,
      noMatch: 0,
      filledDetails: [],
      noMatchDetails: [],
    };
  }
  const supabase = await createClient();
  const overwrite = opts.overwrite === true;

  const { data: cats, error: catErr } = await supabase
    .from("categories")
    .select("id, slug, name, first_clear_at");
  if (catErr || !cats) {
    return {
      ok: false,
      reason: dbError("カテゴリ取得", catErr),
      alreadySet: 0,
      filled: 0,
      noMatch: 0,
      filledDetails: [],
      noMatchDetails: [],
    };
  }

  let alreadySet = 0;
  let filled = 0;
  let noMatch = 0;
  const filledDetails: BackfillResult["filledDetails"] = [];
  const noMatchDetails: BackfillResult["noMatchDetails"] = [];

  for (const cat of cats) {
    if (cat.first_clear_at && !overwrite) {
      alreadySet += 1;
      continue;
    }
    // Pull all videos in the category. Need duration_seconds so we
    // can compute time-to-clear inline (1.9.17 — used to be a
    // separate render-time aggregation, now surfaced in the action
    // result panel).
    const { data: videos, error: vErr } = await supabase
      .from("category_links")
      // 2026-10-07: id と url も読む (同じ練習の動画を 1 本にまとめる
      // `challengeTime` が使う)。
      .select("id, title, url, posted_at, created_at, duration_seconds")
      .eq("category_id", cat.id)
      .eq("kind", "video");
    if (vErr || !videos) {
      noMatch += 1;
      noMatchDetails.push({
        slug: cat.slug as string,
        reason: "no-videos",
        videoCount: 0,
        inCategoryCount: 0,
        titleSamples: [],
      });
      continue;
    }
    const categoryName = (cat as { name?: string | null }).name ?? null;
    const totalVideoCount = videos.length;

    // 1.9.17: filter out videos that classify to a *different* content
    // group than the category. Catches LH-級 videos accidentally added
    // to the Cruiser category etc. Unclassified-on-either-side stays
    // in (lenient — generic titles like "練習会" don't get rejected).
    let excludedForeignCount = 0;
    const inCategory = videos.filter((v) => {
      if (videoBelongsToCategory(v.title as string, categoryName)) return true;
      excludedForeignCount += 1;
      return false;
    });

    // 1.9.17: prefer title-extracted date over `posted_at`. Posts often
    // happen days after the actual raid, so titles like "【2024 08 22】
    // 4層クリア" are a far better signal than the upload time. Fall
    // back to posted_at → created_at for titles without a parseable date.
    type SortedVideo = (typeof inCategory)[number] & {
      effectiveIso: string;
      source: "title" | "posted_at" | "created_at";
    };
    const annotated: SortedVideo[] = inCategory.map((v) => {
      const postedAt = (v.posted_at as string | null) ?? null;
      const createdAt = v.created_at as string;
      // 2026-10-01 監査 U-11: 年ヒントはアプリの TZ (JST) の年。
      // 2026-12-08: 暦日を渡す (年なしの日付は投稿日に最も近い年)。
      const yearHint = toJstYmd(new Date(postedAt ?? createdAt).getTime());
      const titleD = extractDateFromTitle(v.title as string, yearHint);
      if (titleD) {
        // 22:00 JST = 13:00 UTC — pick a stable raid-hour so two
        // videos posted on the same day sort consistently against
        // posted_at fallbacks.
        const iso = new Date(
          Date.UTC(titleD.y, titleD.m - 1, titleD.d, 13, 0, 0),
        ).toISOString();
        return { ...v, effectiveIso: iso, source: "title" as const };
      }
      if (postedAt) {
        return { ...v, effectiveIso: postedAt, source: "posted_at" as const };
      }
      return { ...v, effectiveIso: createdAt, source: "created_at" as const };
    });
    const sorted = [...annotated].sort((a, b) =>
      a.effectiveIso.localeCompare(b.effectiveIso),
    );

    // 1.9.16: tier-aware clear detection. Savage tiers require both a
    // final-floor marker (e.g. "4 層" / "M4S") AND the clear keyword,
    // so a 1-3 層クリア video doesn't prematurely set the date.
    const firstClear = sorted.find((v) =>
      isClearTitleForCategory(v.title as string, categoryName),
    );
    if (!firstClear) {
      noMatch += 1;
      // 1.9.19: classify the failure reason so the user can debug
      // why this category didn't get a clear date set.
      let reason: BackfillResult["noMatchDetails"][number]["reason"];
      if (sorted.length === 0) {
        reason = excludedForeignCount > 0 ? "all-foreign" : "no-videos";
      } else {
        // Did any in-category video have a clear keyword at all?
        // If yes, the issue is the missing final-floor marker
        // (Savage requires "4 層" etc). If no, no clear-flagged video
        // exists yet.
        const anyHasClearKw = sorted.some((v) =>
          /クリア|clear/i.test(v.title as string),
        );
        if (!anyHasClearKw) reason = "no-clear-keyword";
        else reason = "no-final-floor";
      }
      noMatchDetails.push({
        slug: cat.slug as string,
        reason,
        videoCount: totalVideoCount,
        inCategoryCount: sorted.length,
        titleSamples: sorted
          .slice(0, 5)
          .map((v) => v.title as string),
      });
      continue;
    }
    const iso = firstClear.effectiveIso;

    // In overwrite mode, skip if the new computed value matches the
    // existing one (avoids reporting "filled" for no-change rows).
    // 2026-12-29: 比べるのは JST の暦日。編集で入れた日は 0:00、ここで決めた日は 22:00 で、
    // 同じ日でも「更新」に数えて書き直していた (使うのは日だけ)。
    const current = (cat.first_clear_at as string | null) ?? null;
    if (overwrite && current !== null && isSameJstDay(current, iso)) {
      alreadySet += 1;
      continue;
    }

    let q = supabase
      .from("categories")
      .update({ first_clear_at: iso })
      .eq("id", cat.id);
    if (!overwrite) q = q.is("first_clear_at", null);
    const { error: updErr } = await q;
    if (updErr) {
      console.warn("[backfill] update failed", cat.slug, updErr.message);
      noMatch += 1;
      continue;
    }
    filled += 1;

    // Compute time-to-clear inline using the same in-category sorted
    // list (skips foreign-content videos automatically).
    //   Savage: window starts at the earliest 1-層 practice title.
    //   Ultimate / 4-person: window starts at the earliest video.
    // 2026-12-25: 範囲の決め方と重複のまとめ方は `timeToClear` (一覧カード・動画
    // タブと同じ関数)。
    const clearTime = timeToClear(
      sorted.map((v) => ({
        id: v.id as string,
        title: (v.title as string | null) ?? null,
        url: (v.url as string | null) ?? null,
        durationSeconds: (v.duration_seconds as number | null) ?? null,
        postedAt: (v.posted_at as string | null) ?? (v.created_at as string),
      })),
      categoryName,
      iso,
    );
    const timeToClearSeconds = clearTime.totalSeconds;
    const videosWithoutDurationCount = clearTime.missing;

    filledDetails.push({
      slug: cat.slug as string,
      isoDate: iso,
      videoTitle: firstClear.title as string,
      source: firstClear.source,
      timeToClearSeconds,
      excludedForeignCount,
      videosWithoutDurationCount,
    });
  }

  return {
    ok: true,
    alreadySet,
    filled,
    noMatch,
    filledDetails,
    noMatchDetails,
  };
}

/**
 * Server Action: scan the configured Discord schedule channel for past
 * raid-session date notifications and store them in
 * `schedule_past_sessions`. Triggered from the settings dialog (rare —
 * usually a one-shot to seed history, then occasionally for upkeep).
 *
 * Calls `revalidatePath("/")` on success so the schedule page picks up
 * the new rows immediately without a hard reload.
 */
export async function importPastScheduleFromDiscord(): Promise<ScheduleHistoryImportResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      scanned: 0,
      parsed: 0,
      inserted: 0,
      duplicates: 0,
    };
  }
  const result = await importDiscordScheduleHistory();
  if (result.ok && result.inserted > 0) {
    try {
      revalidatePath("/");
    } catch {
      // best-effort
    }
  }
  return result;
}

export type ScheduleSnapshotResult = {
  ok: boolean;
  reason?: string;
  scanned: number;
  inserted: number;
  updated: number;
  /**
   * 片付けた `source='snapshot'` の行の数。候補に戻された日と、日をずらす・消すで
   * シートから無くなったこれからの日 (2026-12-23、`snapshot-plan.ts`)。
   */
  cleanedCandidates: number;
  /** 登録してあるシートのうち、読めなかった数 (2026-12-23)。 */
  failedSheets?: number;
  /** シートに出欠が 1 つも無く、保存してある出欠を残した日の数 (2026-12-29)。 */
  keptAttendances?: number;
};

/**
 * Server Action: pull the configured FFLogs username's reports and
 * auto-link each report to a matching video (by ±36h window on the
 * report's start timestamp). Each report claims at most one video.
 */
export async function linkFflogsReports(): Promise<FflogsLinkResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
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
  const result = await linkFflogsReportsToVideos();
  if (result.ok && (result.matched > 0 || result.sessionsMatched > 0)) {
    try {
      revalidatePath("/");
    } catch {
      // best-effort
    }
  }
  return result;
}

/**
 * Server Action: read FFLogs OAuth connection status for the settings UI.
 */
export async function fetchFflogsOAuthStatus(): Promise<{
  connected: boolean;
  userName: string | null;
  expiresAt: string | null;
}> {
  // admin gate: OAuth 接続状態 (接続先ユーザー名 / 失効日時) は設定情報なので
  // admin 専用。非 admin には未接続相当を返す (設定セクションは admin のみ表示)。
  const auth = await assertAdminResult();
  if (!auth.ok) return { connected: false, userName: null, expiresAt: null };
  return getFflogsOAuthStatus();
}

/**
 * Server Action: clear FFLogs OAuth tokens. Settings UI calls this when
 * the user clicks "Disconnect".
 */
export async function disconnectFflogsOAuthAction(): Promise<
  { ok: true } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  return disconnectFflogsOAuth();
}

/**
 * Server Action: set / clear the FFLogs session cookie.
 *
 * SECURITY: This stores the user's logged-in browser session cookie
 * in `app_settings`. Anyone with read access to that table can use
 * the cookie to access the user's FFLogs account. For a small private
 * 固定 with trusted members this is acceptable; for wider access,
 * tighten the RLS policy on the `fflogs_session_cookie` row.
 *
 * The user obtains the cookie value from their browser DevTools while
 * logged into fflogs.com (Application → Cookies → fflogs.com → copy
 * the relevant session cookie value, e.g. `_fflogs_session=...`).
 *
 * Pass empty string to clear.
 */
export async function setFflogsSessionCookie(
  raw: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const trimmed = raw.trim();
  const supabase = await createClient();
  // 既存 plaintext (旧 app_settings) は念のため常に消す。新 secrets
  // テーブル側で暗号化保存し直す or clear を実行 (TODO #35)。
  await supabase
    .from("app_settings")
    .delete()
    .eq("key", "fflogs_session_cookie");

  if (!trimmed) {
    // clear: secrets 側も消す
    const { deleteSecretValue } = await import("./secret-store");
    await deleteSecretValue("fflogs_session_cookie");
    return { ok: true };
  }

  const { setSecretValue } = await import("./secret-store");
  const stored = await setSecretValue("fflogs_session_cookie", trimmed);
  if (!stored.ok) {
    return {
      ok: false,
      reason:
        "暗号化保存に失敗: " +
        stored.reason +
        " (SECRET_ENCRYPTION_KEY と SUPABASE_SERVICE_ROLE_KEY を env に設定してください)",
    };
  }
  return { ok: true };
}

export async function getFflogsSessionCookieStatus(): Promise<{
  set: boolean;
}> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { set: false };
  // 2.x (2026-06-09): `app_settings` 平文 fallback を撤去。`secrets`
  // テーブル (暗号化, anon deny) のみを参照する。
  // 2026-10-07 セキュリティ精査: 以前は cookie の先頭 40 文字 (平文) も
  // `preview` として admin のブラウザへ返していた (画面には出していない)。
  // 秘密の一部を不要にクライアントへ出さないよう、有無だけを返す。
  const { getSecretValue } = await import("./secret-store");
  const value = await getSecretValue("fflogs_session_cookie");
  return { set: Boolean(value) };
}

/**
 * Server Action: clear all auto-linked `logs_url` values from videos
 * and past sessions. Use this to undo a previous bad sync run (e.g.
 * v1 fallback that linked someone else's reports) and re-sync from
 * a clean slate.
 *
 * Per-date manual entries set via the memo popover are also wiped —
 * if that's a problem, users should restore manually after re-running
 * the OAuth sync.
 */
export async function clearAllFflogsLinks(): Promise<{
  ok: boolean;
  reason?: string;
  videosCleared: number;
  sessionsCleared: number;
}> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      videosCleared: 0,
      sessionsCleared: 0,
    };
  }
  const supabase = await createClient();
  const { data: vids, error: vidsErr } = await supabase
    .from("category_links")
    .update({ logs_url: null })
    .eq("kind", "video")
    .not("logs_url", "is", null)
    .select("id");
  if (vidsErr) {
    return {
      ok: false,
      reason: dbError("動画 logs_url クリア", vidsErr),
      videosCleared: 0,
      sessionsCleared: 0,
    };
  }
  // TODO #64 (2.1, 2026-05-02 part5): wipe all rows in the new
  // `schedule_past_session_logs` table — both 'auto' and 'manual'.
  // Per the existing comment, this matches the legacy behavior of
  // `update logs_url=null` (which cleared everything regardless of
  // source). Users who want to preserve manual entries should delete
  // them individually from the memo popover instead.
  const { data: ses, error: sesErr } = await supabase
    .from("schedule_past_session_logs")
    .delete()
    .not("id", "is", null)
    .select("id");
  if (sesErr) {
    return {
      ok: false,
      reason: dbError("過去予定 logs_url クリア", sesErr),
      videosCleared: vids?.length ?? 0,
      sessionsCleared: 0,
    };
  }
  // 2026-12-09 監査 RG-6: 自前作成式 (native) の予定に紐づけたログは
  // `native_schedule_session_logs` にある。ここを消していなかったので、
  // native で運用していると「過去予定 0 件」と出て、予定のログは 1 件も
  // 消えていなかった (画面の説明は「動画 / 過去予定のすべて」)。同期式の
  // 表と同じく auto / manual の両方を消し、件数は過去予定に合算する。
  const { data: nativeSes, error: nativeErr } = await supabase
    .from("native_schedule_session_logs")
    .delete()
    .not("id", "is", null)
    .select("id");
  if (nativeErr) {
    return {
      ok: false,
      reason: dbError("過去予定 logs_url クリア", nativeErr),
      videosCleared: vids?.length ?? 0,
      sessionsCleared: ses?.length ?? 0,
    };
  }
  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return {
    ok: true,
    videosCleared: vids?.length ?? 0,
    sessionsCleared: (ses?.length ?? 0) + (nativeSes?.length ?? 0),
  };
}

/**
 * TODO #64 (2.1, 2026-05-02 part5): append a new manual FFLogs URL to
 * `schedule_past_session_logs` for the given session date.
 *
 * Replaces the legacy `setSessionLogsUrl` which UPDATE'd a single
 * `schedule_past_sessions.logs_url` text column. The new model
 * supports multiple URLs per date — each call appends one row with
 * `source='manual'`.
 *
 * Upserts the parent row first when `sessionDetails` is supplied so
 * "live session not yet snapshotted" cases still work. The FK from
 * the logs table to `schedule_past_sessions.raw_date` requires the
 * parent row to exist before the child insert.
 */
export async function addSessionLogsUrl(
  rawDate: string,
  logsUrl: string,
  sessionDetails?: {
    parsedDate: string;
    startTime: string;
    endTime: string;
    dayOfWeek: string;
  },
): Promise<
  | { ok: true; id: string; bridgedVideos?: number; logsAutoSync?: boolean }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const trimmedDate = rawDate.trim();
  if (!trimmedDate) {
    return { ok: false, reason: "rawDate が空です" };
  }
  const t = logsUrl.trim();
  if (!t) {
    return { ok: false, reason: "FFLogs URL を入力してください" };
  }
  if (!/^https?:\/\//i.test(t)) {
    return {
      ok: false,
      reason: "FFLogs URL は http:// か https:// で始めてください",
    };
  }
  // 2026-12-10: 長さの上限。下の判定はホスト名と `/reports/<コード>` しか
  // 見ないので、後ろのクエリやハッシュがいくら長くても通っていた。長い URL は
  // UNIQUE (raw_date, url) の索引の 1 行の上限に当たる (`LOGS_URL_MAX` の説明)。
  {
    const tooLong = textLengthError([
      { field: "url", value: t, max: LOGS_URL_MAX },
    ]);
    if (tooLong) return { ok: false, reason: tooLong };
  }
  // 2026-12-09 監査 RF-3: `fflogs.com/reports/` を含むかだけを見ていたので、
  // `https://example.com/?x=fflogs.com/reports/…` のような別のサイトの URL も
  // レポートとして保存できた (画面ではログへのリンクとして出る)。ホスト名と
  // `/reports/<コード>` の形を見る `parseFflogsReportCode` に揃える。
  if (parseFflogsReportCode(t) === null) {
    return {
      ok: false,
      reason:
        "FFLogs レポート URL を入力してください (例: https://www.fflogs.com/reports/aBcD1234efGH5678)",
    };
  }

  const supabase = await createClient();
  // Ensure parent row exists. If the session hasn't been snapshotted
  // yet but the caller knows the session shape (passed via the
  // popover), insert a `source='manual'` placeholder row.
  // parsed_date も同時に取得 (橋渡しの同日判定に使う。追加クエリ不要)。
  const { data: existing } = await supabase
    .from("schedule_past_sessions")
    .select("raw_date, parsed_date")
    .eq("raw_date", trimmedDate)
    .maybeSingle();
  // 2026-07-12 監査 D-2: この呼び出しで placeholder 親を新規挿入したかを
  // 覚えておき、子 insert 失敗時に best-effort で親を巻き戻す (従来は
  // 「親だけ挿入済み・logs 0 件」の孤児 placeholder が残った)。
  let insertedParent = false;
  if (!existing) {
    if (!sessionDetails) {
      return {
        ok: false,
        reason:
          "対象の過去予定が見つかりませんでした — 先にスナップショットを取るか、セッション情報を含めて再度お試しください",
      };
    }
    const { error: insErr } = await supabase
      .from("schedule_past_sessions")
      .insert({
        raw_date: trimmedDate,
        parsed_date: sessionDetails.parsedDate,
        start_time: sessionDetails.startTime,
        end_time: sessionDetails.endTime,
        day_of_week: sessionDetails.dayOfWeek,
        source: "manual",
      });
    if (insErr) return { ok: false, reason: dbError("過去予定登録", insErr) };
    insertedParent = true;
  }

  // 2026-08-30 (08/29 二重取り込み対策): UNIQUE(raw_date, url) は文字列
  // 完全一致しか弾けず、同一レポートの表記揺れ (#fight アンカー等) が
  // 別行として通ってしまう。挿入前にレポートコード単位で既存行と照合する
  // (check→insert 間の並行挿入は残るが best-effort で許容。取りこぼしは
  // dedupeSessionLogs の一括整理で回収できる)。
  const newLogKey = fflogsLogDedupeKey(t);
  const { data: sameDateRows } = await supabase
    .from("schedule_past_session_logs")
    .select("url")
    .eq("raw_date", trimmedDate);
  if (
    (sameDateRows ?? []).some(
      (r) => fflogsLogDedupeKey(r.url as string) === newLogKey,
    )
  ) {
    // insertedParent の巻き戻しは不要: child 行が存在する = 親は既存
    // だったはずなので、このガードに到達するとき insertedParent は false。
    return {
      ok: false,
      reason:
        "同じレポートの URL が既に紐付いています (#fight 等の表記違いは同一レポート扱いです)",
    };
  }

  const { data: inserted, error: logErr } = await supabase
    .from("schedule_past_session_logs")
    .insert({ raw_date: trimmedDate, url: t, source: "manual" })
    .select("id")
    .single();
  if (logErr) {
    // Likely UNIQUE (raw_date, url) violation — surface a friendlier
    // message so users know the URL is already linked.
    if ((logErr as { code?: string }).code === "23505") {
      // 23505 = 同一 URL の child が既に存在 (親を今作った直後なら並行
      // リクエストが同じ日付に挿入したケース)。親は実在の child に使われて
      // いるので rollback しない (DELETE すると CASCADE で相手の child を
      // 巻き添えにする)。
      return { ok: false, reason: "同じ URL が既に紐付いています" };
    }
    if (insertedParent) {
      // gphoto (createGphotoEntryAction) と同型の best-effort rollback。
      // 失敗しても致命ではない (孤児 placeholder は過去表示に空行が出る
      // だけで、次のスナップショット/手動削除で解消できる) ため warn のみ。
      const { error: rbErr } = await supabase
        .from("schedule_past_sessions")
        .delete()
        .eq("raw_date", trimmedDate)
        .eq("source", "manual");
      if (rbErr) {
        console.warn(
          "[session-logs] placeholder rollback failed:",
          rbErr.message,
        );
      }
    }
    return { ok: false, reason: dbError("logs URL 追加", logErr) };
  }

  // 2026-07-12: 日付登録した Logs を同日の動画 (logs_url 未設定) にも橋渡し
  // する。動画カードの FFLogs バッジは category_links.logs_url 単独駆動の
  // ため、session_logs だけでは「同日の動画に紐づかない」ギャップがあった。
  // 失敗は warn + 継続 (本処理の INSERT は成功済み。橋渡し漏れは翌朝の
  // fflogs-sync 第4ステップが自己修復する)。
  const parsedDateIso =
    (existing?.parsed_date as string | undefined) ?? sessionDetails?.parsedDate;
  let bridgedVideos = 0;
  if (parsedDateIso) {
    const b = await bridgeLogsUrlToSameDayVideos(supabase, parsedDateIso, t);
    if (b.ok) bridgedVideos = b.updated;
    else console.warn("[session-logs] video bridge failed:", b.reason);
  }

  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  // 2026-09-28: 画面側が続けて練習ログへ取り込むか (日次自動連動トグルに従う)。
  return {
    ok: true,
    id: inserted.id as string,
    bridgedVideos,
    logsAutoSync: await isLogsAutoSyncEnabled(),
  };
}

/**
 * TODO #64: delete a single row from `schedule_past_session_logs` by
 * its primary key. Used by the memo popover to remove an existing
 * URL entry — both 'auto' and 'manual' rows are deletable so the user
 * can clean up wrong auto-matches inline.
 *
 * 2026-07-12: manual 行の削除時は、橋渡し (`bridgeLogsUrlToSameDayVideos`)
 * で同日動画に設定された同一 URL の logs_url も対称に解除する (auto 行の
 * 削除では解除しない — auto の動画側リンクはコンテンツ照合済みで独立、
 * かつ次回 sync でどのみち再構成されるため)。
 */
export async function deleteSessionLogsUrl(
  id: string,
): Promise<
  { ok: true; unbridgedVideos?: number } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const trimmed = id.trim();
  if (!trimmed) {
    return { ok: false, reason: "id が空です" };
  }
  const supabase = await createClient();
  // 対称解除に必要な url/source/raw_date を DELETE 前に控える。
  const { data: row } = await supabase
    .from("schedule_past_session_logs")
    .select("url, source, raw_date")
    .eq("id", trimmed)
    .maybeSingle();
  const { error } = await supabase
    .from("schedule_past_session_logs")
    .delete()
    .eq("id", trimmed);
  if (error) return { ok: false, reason: dbError("logs URL 削除", error) };

  let unbridgedVideos = 0;
  if (row?.source === "manual") {
    const { data: parent } = await supabase
      .from("schedule_past_sessions")
      .select("parsed_date")
      .eq("raw_date", row.raw_date as string)
      .maybeSingle();
    if (parent?.parsed_date) {
      const u = await unbridgeLogsUrlFromSameDayVideos(
        supabase,
        parent.parsed_date as string,
        row.url as string,
      );
      if (u.ok) unbridgedVideos = u.updated;
      else console.warn("[session-logs] video unbridge failed:", u.reason);
    }
  }

  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return { ok: true, unbridgedVideos };
}

/**
 * 2.9 (2026-06-10) TODO #73 follow-up: native スケジュール版の manual link
 * 追加 server action。schema 上 `native_schedule_session_logs` は TODO #73
 * (2.5 / 2026-06-10) で準備済 (id PK / native_session_id UUID FK / url / source
 * CHECK('auto'|'manual') / UNIQUE(native_session_id, url))。本 action は
 * `source='manual'` で INSERT する経路を提供する。auto link 経路
 * (`linkReportsToNativeSessions()`) は cleanup で `source='auto'` のみ wipe
 * するため、manual 行は cron 再走でも温存される。
 *
 * sync 側 `addSessionLogsUrl()` と異なり parent row の placeholder INSERT は
 * 不要 (`native_schedule_sessions.id` UUID が FK ターゲットで、parent row が
 * 存在しなければ FK 制約で reject される — DECISION 化済の session に対し
 * てしか trigger UI が出ないので parent は必ず存在する前提)。
 */
export async function addNativeSessionLogsUrl(
  nativeSessionId: string,
  logsUrl: string,
): Promise<
  | { ok: true; id: string; bridgedVideos?: number; logsAutoSync?: boolean }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const trimmedId = nativeSessionId.trim();
  if (!trimmedId) {
    return { ok: false, reason: "nativeSessionId が空です" };
  }
  const t = logsUrl.trim();
  if (!t) {
    return { ok: false, reason: "FFLogs URL を入力してください" };
  }
  if (!/^https?:\/\//i.test(t)) {
    return {
      ok: false,
      reason: "FFLogs URL は http:// か https:// で始めてください",
    };
  }
  // 2026-12-10: sync 版 (`addSessionLogsUrl`) と同じ長さの上限。
  {
    const tooLong = textLengthError([
      { field: "url", value: t, max: LOGS_URL_MAX },
    ]);
    if (tooLong) return { ok: false, reason: tooLong };
  }
  // 2026-12-09 監査 RF-3: sync 版 (`addSessionLogsUrl`) と同じ判定。
  if (parseFflogsReportCode(t) === null) {
    return {
      ok: false,
      reason:
        "FFLogs レポート URL を入力してください (例: https://www.fflogs.com/reports/aBcD1234efGH5678)",
    };
  }

  const supabase = await createClient();
  // 2026-08-30: sync 版 addSessionLogsUrl と同じレポートコード単位の
  // 重複ガード (UNIQUE は文字列一致のみで表記揺れを弾けない)。
  const newLogKey = fflogsLogDedupeKey(t);
  const { data: sameSessionRows } = await supabase
    .from("native_schedule_session_logs")
    .select("url")
    .eq("native_session_id", trimmedId);
  if (
    (sameSessionRows ?? []).some(
      (r) => fflogsLogDedupeKey(r.url as string) === newLogKey,
    )
  ) {
    return {
      ok: false,
      reason:
        "同じレポートの URL が既に紐付いています (#fight 等の表記違いは同一レポート扱いです)",
    };
  }
  const { data, error } = await supabase
    .from("native_schedule_session_logs")
    .insert({
      native_session_id: trimmedId,
      url: t,
      source: "manual",
    })
    .select("id")
    .single();
  if (error) {
    if ((error as { code?: string }).code === "23505") {
      return { ok: false, reason: "同じ URL が既に紐付いています" };
    }
    return { ok: false, reason: dbError("logs URL 追加", error) };
  }

  // 2026-07-12: sync 版 addSessionLogsUrl と同じ橋渡し。native は action が
  // session id しか持たないため parsed_date の追加 SELECT が 1 本必要。
  let bridgedVideos = 0;
  {
    const { data: parent } = await supabase
      .from("native_schedule_sessions")
      .select("parsed_date")
      .eq("id", trimmedId)
      .maybeSingle();
    if (parent?.parsed_date) {
      const b = await bridgeLogsUrlToSameDayVideos(
        supabase,
        parent.parsed_date as string,
        t,
      );
      if (b.ok) bridgedVideos = b.updated;
      else console.warn("[native-session-logs] video bridge failed:", b.reason);
    }
  }

  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return {
    ok: true,
    id: data.id as string,
    bridgedVideos,
    logsAutoSync: await isLogsAutoSyncEnabled(),
  };
}

/**
 * 2.9 (2026-06-10) TODO #73 follow-up: native スケジュール版の manual link
 * 削除 server action。id ベースで `native_schedule_session_logs` から DELETE。
 * source 列は問わず (UI で「× で削除」が出るのは admin 視点なので auto/manual
 * 両方を削除可能、誤 auto-match を inline で掃除できる sync 側と同パターン)。
 * ただし auto 行を削除しても next cron で再 INSERT される (auto cleanup +
 * re-INSERT の挙動は変えない)、manual 行のみ恒久的に削除される。
 *
 * 2026-07-12: manual 行の削除時は sync 版 deleteSessionLogsUrl と同じく、
 * 橋渡しで同日動画に設定された同一 URL の logs_url を対称に解除する。
 */
export async function deleteNativeSessionLogsUrl(
  id: string,
): Promise<
  { ok: true; unbridgedVideos?: number } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const trimmed = id.trim();
  if (!trimmed) {
    return { ok: false, reason: "id が空です" };
  }
  const supabase = await createClient();
  // 対称解除に必要な url/source/native_session_id を DELETE 前に控える。
  const { data: row } = await supabase
    .from("native_schedule_session_logs")
    .select("url, source, native_session_id")
    .eq("id", trimmed)
    .maybeSingle();
  const { error } = await supabase
    .from("native_schedule_session_logs")
    .delete()
    .eq("id", trimmed);
  if (error) return { ok: false, reason: dbError("logs URL 削除", error) };

  let unbridgedVideos = 0;
  if (row?.source === "manual") {
    const { data: parent } = await supabase
      .from("native_schedule_sessions")
      .select("parsed_date")
      .eq("id", row.native_session_id as string)
      .maybeSingle();
    if (parent?.parsed_date) {
      const u = await unbridgeLogsUrlFromSameDayVideos(
        supabase,
        parent.parsed_date as string,
        row.url as string,
      );
      if (u.ok) unbridgedVideos = u.updated;
      else
        console.warn("[native-session-logs] video unbridge failed:", u.reason);
    }
  }

  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return { ok: true, unbridgedVideos };
}

export type DedupeSessionLogsResult =
  | {
      ok: true;
      /** 同一日付/セッション内で同一レポートの重複行を削除した数。 */
      duplicateRowsRemoved: number;
      /** 同日動画と別レポートだった auto 行を削除した数。 */
      videoConflictRowsRemoved: number;
      /**
       * 自動では判断できず残した競合 (同一日付に別レポートの manual 行が
       * 複数ある / manual 行が同日動画と別レポート)。日付 popover から
       * 個別削除で解消してもらう。
       */
      remainingConflicts: Array<{ label: string; urls: string[] }>;
    }
  | { ok: false; reason: string };

/**
 * Server Action: 重複 Logs の一括整理 (2026-08-30、08/29 二重取り込み対策)。
 *
 * `schedule_past_session_logs` / `native_schedule_session_logs` を走査して
 * 2 種類の重複を削除する:
 *   (a) 同一日付 (sync) / 同一セッション (native) 内でレポートコードが
 *       同じ行 — UNIQUE(…, url) は文字列一致しか弾けないため、#fight
 *       アンカー等の表記揺れで同一レポートが複数行になったもの。
 *       manual > auto、次いで created_at 最古を 1 行だけ残す。
 *   (b) 同日の動画 (`category_links.logs_url`) と**別**レポートを指す
 *       auto 行 — 日付行の Logs 候補は動画分と session logs の和集合の
 *       ため、放置すると Logs アイコンが 2 個並ぶ。auto 行は再生成可能
 *       (かつ auto リンカーにも同じ競合ガードを入れた) ので削除する。
 * manual 行が絡む別コード競合はどちらが正か機械判断できないため削除せず
 * `remainingConflicts` で返し、ユーザーに個別削除を促す。
 */
export async function dedupeSessionLogs(): Promise<DedupeSessionLogsResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();

  // RD-4 (2026-12-08 監査): 5 つの読み取りはどれも削除の判断材料なので、
  // **全行を読めたときだけ** 削除する。以前は順序なしの 1 回読みで 1000 行を
  // 超えると黙って切れ、親 (日付) と動画の読み取りは失敗も見ていなかった。
  // 動画の集計が部分的だと「同日の動画と別のレポート」と誤判定して正しい
  // auto 行を消し得た。一意な順序でページを繰って取り切り、失敗・打ち切りが
  // 1 つでもあれば何も消さずに失敗で返す。
  const [videoCodes, logsRes, parentsRes, nlogsRes, nparentsRes] =
    await Promise.all([
      fetchVideoLogCodesByDay(supabase),
      fetchAllPages(async (from, to) => {
        const { data, error } = await supabase
          .from("schedule_past_session_logs")
          .select("id, raw_date, url, source, created_at")
          .order("id", { ascending: true })
          .range(from, to);
        return {
          data: data as
            | {
                id: string;
                raw_date: string;
                url: string;
                source: string;
                created_at: string;
              }[]
            | null,
          error,
        };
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
          .select("id, native_session_id, url, source, created_at")
          .order("id", { ascending: true })
          .range(from, to);
        return {
          data: data as
            | {
                id: string;
                native_session_id: string;
                url: string;
                source: string;
                created_at: string;
              }[]
            | null,
          error,
        };
      }),
      fetchAllPages(async (from, to) => {
        const { data, error } = await supabase
          .from("native_schedule_sessions")
          .select("id, raw_date, parsed_date")
          .order("id", { ascending: true })
          .range(from, to);
        return {
          data: data as
            | { id: string; raw_date: string; parsed_date: string }[]
            | null,
          error,
        };
      }),
    ]);
  if (!videoCodes.complete)
    return { ok: false, reason: "動画の Logs を読み切れなかったため整理を中止しました" };
  for (const [label, r] of [
    ["logs 取得", logsRes],
    ["日付の取得", parentsRes],
    ["native logs 取得", nlogsRes],
    ["native 日付の取得", nparentsRes],
  ] as const) {
    if (r.error) return { ok: false, reason: dbError(label, r.error) };
    if (r.truncated) {
      return { ok: false, reason: "Logs の件数が上限を超えたため整理を中止しました" };
    }
  }
  const videoCodesByDay = videoCodes.codesByDay;

  type LogRow = {
    id: string;
    url: string;
    source: string;
    createdAt: string;
  };
  type Group = {
    /** 表示ラベル (raw_date)。 */
    label: string;
    /** 同日動画コード照合用の JST 暦日キー (parsed_date 不明なら null)。 */
    dayKey: string | null;
    rows: LogRow[];
  };

  const parsedByRawDate = new Map(
    parentsRes.rows.map((p) => [p.raw_date, p.parsed_date]),
  );
  const nativeParents = new Map(nparentsRes.rows.map((p) => [p.id, p]));
  const toDayKey = (parsedDate: string | undefined): string | null => {
    const ms = parsedDate ? new Date(parsedDate).getTime() : NaN;
    return Number.isFinite(ms) ? jstYmdKey(toJstYmd(ms)) : null;
  };

  // sync は raw_date、native は native_session_id 単位でグループ化。
  const syncGroups = new Map<string, Group>();
  for (const r of logsRes.rows) {
    const g = syncGroups.get(r.raw_date) ?? {
      label: r.raw_date,
      dayKey: toDayKey(parsedByRawDate.get(r.raw_date)),
      rows: [],
    };
    g.rows.push({
      id: r.id,
      url: r.url,
      source: r.source,
      createdAt: r.created_at,
    });
    syncGroups.set(r.raw_date, g);
  }
  const nativeGroups = new Map<string, Group>();
  for (const r of nlogsRes.rows) {
    const parent = nativeParents.get(r.native_session_id);
    const g = nativeGroups.get(r.native_session_id) ?? {
      label: parent?.raw_date ?? r.native_session_id,
      dayKey: toDayKey(parent?.parsed_date),
      rows: [],
    };
    g.rows.push({
      id: r.id,
      url: r.url,
      source: r.source,
      createdAt: r.created_at,
    });
    nativeGroups.set(r.native_session_id, g);
  }

  let duplicateRowsRemoved = 0;
  let videoConflictRowsRemoved = 0;
  const remainingConflicts: Array<{ label: string; urls: string[] }> = [];
  const deleteIdsSync: string[] = [];
  const deleteIdsNative: string[] = [];

  const processGroups = (groups: Map<string, Group>, deleteIds: string[]) => {
    for (const g of groups.values()) {
      // (a) レポートコード単位で bucket 化し、各 bucket は 1 行だけ残す。
      const buckets = new Map<string, LogRow[]>();
      for (const row of g.rows) {
        const key = fflogsLogDedupeKey(row.url) ?? row.url;
        const b = buckets.get(key);
        if (b) b.push(row);
        else buckets.set(key, [row]);
      }
      const survivors: LogRow[] = [];
      for (const rows of buckets.values()) {
        const sorted = [...rows].sort((a, b) => {
          // manual を優先して残す (auto は次回 sync で再生成できる)。
          if (a.source !== b.source) return a.source === "manual" ? -1 : 1;
          return a.createdAt < b.createdAt ? -1 : 1;
        });
        survivors.push(sorted[0]!);
        for (const extra of sorted.slice(1)) {
          deleteIds.push(extra.id);
          duplicateRowsRemoved += 1;
        }
      }
      // (b) 同日動画と別コードの auto 行は削除。manual 行は残して報告。
      const dayVideoCodes = g.dayKey ? videoCodesByDay.get(g.dayKey) : undefined;
      const kept: LogRow[] = [];
      for (const row of survivors) {
        const code = parseFflogsReportCode(row.url);
        const conflictsVideo =
          dayVideoCodes !== undefined &&
          dayVideoCodes.size > 0 &&
          (code === null || !dayVideoCodes.has(code));
        if (conflictsVideo && row.source === "auto") {
          deleteIds.push(row.id);
          videoConflictRowsRemoved += 1;
          continue;
        }
        kept.push(row);
      }
      // 残存競合の報告: 同一グループに別コードが複数、または manual 行が
      // 同日動画と別コード。
      const keptKeys = new Set(
        kept.map((row) => fflogsLogDedupeKey(row.url) ?? row.url),
      );
      const manualVideoConflict = kept.some((row) => {
        const code = parseFflogsReportCode(row.url);
        return (
          dayVideoCodes !== undefined &&
          dayVideoCodes.size > 0 &&
          (code === null || !dayVideoCodes.has(code))
        );
      });
      if (keptKeys.size > 1 || manualVideoConflict) {
        remainingConflicts.push({
          label: g.label,
          urls: kept.map((row) => row.url),
        });
      }
    }
  };
  processGroups(syncGroups, deleteIdsSync);
  processGroups(nativeGroups, deleteIdsNative);

  // 全行を読むようになったので削除の ID も多くなり得る。`.in()` の URL 長を
  // 抑えるため塊に割る。
  for (const ids of chunk(deleteIdsSync)) {
    const { error } = await supabase
      .from("schedule_past_session_logs")
      .delete()
      .in("id", ids);
    if (error) return { ok: false, reason: dbError("重複 logs 削除", error) };
  }
  for (const ids of chunk(deleteIdsNative)) {
    const { error } = await supabase
      .from("native_schedule_session_logs")
      .delete()
      .in("id", ids);
    if (error)
      return { ok: false, reason: dbError("native 重複 logs 削除", error) };
  }

  if (deleteIdsSync.length > 0 || deleteIdsNative.length > 0) {
    try {
      revalidatePath("/");
    } catch {
      // best-effort
    }
  }
  return {
    ok: true,
    duplicateRowsRemoved,
    videoConflictRowsRemoved,
    remainingConflicts,
  };
}

/**
 * Server Action: take a snapshot of the current character-sheets
 * attendance into `schedule_past_sessions`. Triggered manually from
 * the maintenance menu (rare) — the typical run is the daily Vercel
 * Cron at 21:50 JST (just before raid time, latest answers in).
 */
export async function snapshotScheduleNow(): Promise<ScheduleSnapshotResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      scanned: 0,
      inserted: 0,
      updated: 0,
      cleanedCandidates: 0,
    };
  }
  // 画面で待っているので取り直さない (失敗したらその場で分かる)。
  const result = await runScheduleSnapshot({ attempts: 1 });
  if (result.ok) {
    try {
      revalidatePath("/");
    } catch {
      // best-effort
    }
  }
  return result;
}

/**
 * Server Action: peek at how many rows are currently stored in
 * `schedule_past_sessions`. Surfaced in the settings dialog so the
 * user can verify the DB read path is actually working when something
 * looks off (e.g. import succeeded but rows don't appear on schedule).
 */
export async function countStoredPastSessions(): Promise<{
  ok: boolean;
  reason?: string;
  count: number;
  /** Recent rows for UI inspection / per-row deletion. */
  recentRows: {
    rawDate: string;
    parsedDate: string;
    source: string | null;
    /**
     * 2.9 (2026-08-24): 過去ログから除外中の行は一覧でもそう分かるように
     * 印を返す (除外は行削除ではなくマーカーなのでここには残り続ける)。
     */
    excludedAt: string | null;
  }[];
}> {
  // P3-b (2026-06-19 監査): 兄弟 action (snapshotScheduleNow / importPastSchedule
  // FromDiscord / deleteStoredPastSession 等) と揃えて admin gate を追加。read-only
  // かつ schedule_past_sessions の SELECT は公開済みのため情報漏洩はないが、admin
  // 専用の保守 getter として認可境界を一貫させる (defense-in-depth)。
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      count: 0,
      recentRows: [],
    };
  }
  const supabase = await createClient();
  const { count, error: cErr } = await supabase
    .from("schedule_past_sessions")
    .select("raw_date", { count: "exact", head: true });
  if (cErr) {
    return {
      ok: false,
      reason: dbError("過去予定件数取得", cErr),
      count: 0,
      recentRows: [],
    };
  }
  // Pull recent rows so the user can verify content + delete stale ones
  // (e.g. dates that came from old Discord messages that have since been
  // determined to be non-events).
  const { data } = await supabase
    .from("schedule_past_sessions")
    .select("raw_date, parsed_date, source, excluded_at")
    .order("parsed_date", { ascending: false })
    .limit(20);
  return {
    ok: true,
    count: count ?? 0,
    recentRows: (data ?? []).map((r) => ({
      rawDate: r.raw_date as string,
      parsedDate: r.parsed_date as string,
      source: (r.source as string | null) ?? null,
      excludedAt: (r.excluded_at as string | null) ?? null,
    })),
  };
}

/**
 * Server Action: delete a single row from `schedule_past_sessions` by
 * `raw_date`. Used by the settings dialog when the user wants to remove
 * a stale entry that shouldn't appear in past history (e.g. a date that
 * was imported from Discord but the session never actually happened, or
 * an older importer leaked a future-dated row that has since aged into
 * the past).
 */
export async function deleteStoredPastSession(rawDate: string): Promise<{
  ok: boolean;
  reason?: string;
}> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const trimmed = rawDate?.trim();
  if (!trimmed) return { ok: false, reason: "raw_date is empty" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("schedule_past_sessions")
    .delete()
    .eq("raw_date", trimmed);
  if (error) return { ok: false, reason: dbError("過去予定削除", error) };
  // 2026-12-08 監査 RA-5: 開催日が減る。公開デモの欠けている日のキャッシュを捨てる。
  await invalidateMissingPracticeDays();
  return { ok: true };
}

/**
 * 2.9 (2026-08-24): 過去ログに載ってしまった「実施しなかった日」を消す
 * Server Action (ユーザー要望: 取り消しを忘れて記録された日を消したい)。
 *
 * スケジュールソースモードで消し方が変わるが、呼び出し側 (過去ログの
 * ゴミ箱アイコン) は 1 つの action を叩くだけで済むようここで分岐する:
 *
 * - `native`: `native_schedule_sessions.status` を `CANCELLED` にする。
 *   一覧 fetch が CANCELLED を除外するので過去ログから消え、出欠データは
 *   残る。復帰は設定ダイアログの「中止した日程」セクションから。
 * - `sync` (既定): `schedule_past_sessions.excluded_at` に印を付ける。
 *   行を消すと (a) FFLogs URL が FK CASCADE で巻き添えになり、(b) 翌日の
 *   snapshot / Discord 取り込みが同じ raw_date を再挿入して復活するため、
 *   マーカー方式にしている (詳細は `supabase/schema.sql` 5c)。まだ
 *   snapshot されていない日 (行が無い) は `sessionDetails` から
 *   `source='manual'` の除外済みプレースホルダ行を作る。
 *
 * 戻り値の `method` は呼び出し側の toast 文言 (「中止」/「除外」) 用。
 */
export async function excludePastSessionAction(input: {
  rawDate: string;
  /** 行が未作成の sync mode 用。無い場合は行が既存でなければ失敗する。 */
  sessionDetails?: {
    parsedDate: string;
    startTime: string;
    endTime: string;
    dayOfWeek: string;
  };
}): Promise<
  | { ok: true; method: "native-cancelled" | "excluded" }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const rawDate = input.rawDate?.trim();
  if (!rawDate) return { ok: false, reason: "日付が空です" };

  const supabase = await createClient();
  const mode = await getScheduleSourceMode();

  if (mode === "native") {
    // native の過去ログは native_schedule_sessions のみが供給源。
    // status='CANCELLED' で一覧から外れ、設定ダイアログから復帰できる。
    const { data: updated, error } = await supabase
      .from("native_schedule_sessions")
      .update({ status: "CANCELLED" })
      // 2026-09-18 (段階 1): raw_date は **スケジュール内でのみ一意**に
      // なったので、表示中のスケジュールに絞らないと別スケジュールの
      // 同じ日時を巻き込む (maybeSingle が複数行で失敗もする)。
      .eq("schedule_id", await getActiveNativeScheduleId())
      .eq("raw_date", rawDate)
      .select("id")
      .maybeSingle();
    if (error) return { ok: false, reason: dbError("日程の中止", error) };
    if (!updated) {
      return { ok: false, reason: "対象の日程が見つかりませんでした" };
    }
    try {
      revalidatePath("/");
    } catch {
      // best-effort
    }
    // 2026-12-08 監査 RA-5: 中止で開催日が減る。公開デモの欠けている日のキャッシュを捨てる。
    await invalidateMissingPracticeDays();
    return { ok: true, method: "native-cancelled" };
  }

  // sync mode: 既存行があれば excluded_at を立てる。
  const nowIso = new Date().toISOString();
  const { data: marked, error: updErr } = await supabase
    .from("schedule_past_sessions")
    .update({ excluded_at: nowIso })
    .eq("raw_date", rawDate)
    .select("raw_date")
    .maybeSingle();
  if (updErr) {
    return { ok: false, reason: dbError("過去ログからの除外", updErr) };
  }
  if (marked) {
    // revalidatePath("/") は呼ばない (2026-08-24 実機フィードバック)。
    // sync mode の TOP 描画は character-sheets の外部 fetch (Data Cache
    // 60s + tag) を含み、path 無効化に巻き込むと action 応答のページ再
    // 描画がコールド同期 fetch をブロック待ちする。外部サイトが 8s
    // timeout を超えると fetch-failed カード (「スケジュール取得失敗」)
    // に落ち、60s 後の revalidate まで表示が壊れる + 削除完了までが遅い
    // という二重の劣化になっていた。今回の変更は DB (`excluded_at`) のみ
    // で外部 HTML は無関係なので、`deleteStoredPastSession` と同じく
    // クライアント側の `router.refresh()` (warm cache 再描画) に任せる。
    // 2026-12-08 監査 RA-5: 欠けている日のキャッシュ (公開デモ) は捨てる (外部
    // fetch は伴わない。保存先のキーを消すだけ)。
    await invalidateMissingPracticeDays();
    return { ok: true, method: "excluded" };
  }

  // 行が無いケース (snapshot 前 / Discord 通知なしで char-sheets にだけ
  // 載っている日)。除外済みのプレースホルダ行を作っておけば、後から
  // snapshot / 取り込みが同じ raw_date を触っても excluded_at は残る。
  const details = input.sessionDetails;
  if (!details) {
    return {
      ok: false,
      reason:
        "対象の過去日程が見つかりませんでした — セッション情報を含めて再度お試しください",
    };
  }
  const { error: insErr } = await supabase
    .from("schedule_past_sessions")
    .insert({
      raw_date: rawDate,
      parsed_date: details.parsedDate,
      start_time: details.startTime,
      end_time: details.endTime,
      day_of_week: details.dayOfWeek,
      source: "manual",
      excluded_at: nowIso,
    });
  if (insErr) {
    return { ok: false, reason: dbError("過去ログからの除外", insErr) };
  }
  // revalidatePath は上の marked 分岐と同じ理由で呼ばない。
  // 2026-12-08 監査 RA-5: 上の marked 分岐と同じ。
  await invalidateMissingPracticeDays();
  return { ok: true, method: "excluded" };
}

/**
 * 2.9 (2026-08-24): 過去ログから除外中の日付一覧 (設定ダイアログの解除 UI)。
 * `excludePastSessionAction` の sync 経路で付けた `excluded_at` 印を持つ行のみ。
 * native mode の中止 (`status='CANCELLED'`) は別セクション
 * (`NativeCancelledSessionsSection`) が担当する。
 */
export async function listExcludedPastSessions(): Promise<{
  ok: boolean;
  reason?: string;
  rows: {
    rawDate: string;
    parsedDate: string;
    source: string | null;
    excludedAt: string;
  }[];
}> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です", rows: [] };
  return { ok: true, rows: await fetchExcludedPastSessions() };
}

/**
 * 2.9 (2026-08-24): 除外 (`excluded_at`) を解除して過去ログに戻す。
 * 出席スナップショットも FFLogs URL も行に残っているので、そのまま復活する。
 */
export async function restoreExcludedPastSession(rawDate: string): Promise<{
  ok: boolean;
  reason?: string;
}> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const trimmed = rawDate?.trim();
  if (!trimmed) return { ok: false, reason: "raw_date is empty" };
  const supabase = await createClient();
  const { data: updated, error } = await supabase
    .from("schedule_past_sessions")
    .update({ excluded_at: null })
    .eq("raw_date", trimmed)
    .select("raw_date")
    .maybeSingle();
  if (error) return { ok: false, reason: dbError("除外の解除", error) };
  if (!updated) return { ok: false, reason: "対象の行が見つかりませんでした" };
  // revalidatePath は呼ばない (`excludePastSessionAction` の sync 分岐と
  // 同じ理由 — 外部 fetch のコールド再取得を誘発する)。設定ダイアログが
  // `router.refresh()` を発火する。
  // 2026-12-08 監査 RA-5: 除外の取り消しで開催日が戻る。公開デモの欠けている日の
  // キャッシュを返る前に捨てる。
  await invalidateMissingPracticeDays();
  return { ok: true };
}

/**
 * Server Action wrappers for `app_settings` writes (schedule URL,
 * Discord channel ID, FFLogs username) — assertAdminResult-gated.
 *
 * 旧設計では `schedule-url-store.ts` の "use client" 経由で anon key
 * 直接書き込みしていたため、RLS が締まっていない (HANDOFF 既知) この
 * リポでは誰でも書き換え可能だった。これを admin gate するため、書き
 * 込み path だけ server action 化。reader (client 側 SELECT) は anon
 * key で読めれば良いので schedule-url-store.ts に残置。
 */
export async function setScheduleUrlAction(
  rawUrl: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const url = rawUrl.trim();
  if (!url) return { ok: false, reason: "URL を入力してください" };
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, reason: "http:// または https:// で始めてください" };
  }
  try {
    new URL(url);
  } catch {
    return { ok: false, reason: "URL の形式が正しくありません" };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("app_settings")
    .upsert({ key: SCHEDULE_URL_KEY, value: url }, { onConflict: "key" });
  if (error) return { ok: false, reason: dbError("URL 保存", error) };
  // 登録リストに無ければ足す (2026-09-18)。オンボーディングカードや
  // 旧 UI から登録された URL も切替リストに並ぶようにするため。
  // リスト保存の失敗は致命的でない (選択中 URL の保存は済んでいる) ので
  // best-effort。
  const known = parseRegisteredSchedules(await fetchAppSetting(SCHEDULE_URLS_KEY));
  if (
    !known.some((s) => s.url === url) &&
    known.length < MAX_REGISTERED_SCHEDULES
  ) {
    const appended: RegisteredSchedule[] = [
      ...known,
      { id: newScheduleId(), url, name: null },
    ];
    const { error: listError } = await supabase
      .from("app_settings")
      .upsert(
        { key: SCHEDULE_URLS_KEY, value: serializeRegisteredSchedules(appended) },
        { onConflict: "key" },
      );
    if (listError) {
      console.warn("[schedule] 登録リスト追記に失敗:", listError.message);
    }
  }
  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return { ok: true };
}

/**
 * 同期式スケジュールの **登録リスト**を保存する (2026-09-18)。
 *
 * 選択中 (`schedule_url`) はここでは変えない。切替は
 * `selectScheduleUrlAction` の役目で、「登録の編集」と「今どれを見るか」
 * を分けておくと、名前の付け替え中に全員の表示が動かない。
 *
 * 入力の正規化・重複除去・上限は `parseRegisteredSchedules` に委ねる
 * (client 側と同じ規則になるよう、あえて同じ関数を通す)。
 */
export async function saveRegisteredSchedulesAction(
  entries: ReadonlyArray<{ id?: string; url: string; name?: string | null }>,
): Promise<
  { ok: true; list: RegisteredSchedule[] } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  if (!Array.isArray(entries)) {
    return { ok: false, reason: "入力の形式が正しくありません" };
  }
  if (entries.length > MAX_REGISTERED_SCHEDULES) {
    return {
      ok: false,
      reason: `登録できるのは ${MAX_REGISTERED_SCHEDULES} 件までです`,
    };
  }
  const list = parseRegisteredSchedules(JSON.stringify(entries));
  if (entries.length > 0 && list.length === 0) {
    return { ok: false, reason: "登録できる URL がありませんでした" };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("app_settings")
    .upsert(
      { key: SCHEDULE_URLS_KEY, value: serializeRegisteredSchedules(list) },
      { onConflict: "key" },
    );
  if (error) return { ok: false, reason: dbError("スケジュール一覧の保存", error) };
  return { ok: true, list };
}

/**
 * 表示するスケジュールを切り替える (2026-09-18)。
 *
 * 登録済みの URL だけを受け付ける。実体は従来キー `schedule_url` の
 * 差し替えなので、TOP 描画も cron も snapshot も追加改修なしで追従する。
 */
export async function selectScheduleUrlAction(
  rawUrl: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!url) return { ok: false, reason: "URL を指定してください" };
  const list = parseRegisteredSchedules(await fetchAppSetting(SCHEDULE_URLS_KEY));
  if (!list.some((s) => s.url === url)) {
    return { ok: false, reason: "先に一覧へ登録してください" };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("app_settings")
    .upsert({ key: SCHEDULE_URL_KEY, value: url }, { onConflict: "key" });
  if (error) return { ok: false, reason: dbError("表示スケジュールの切替", error) };
  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return { ok: true };
}

/** 名前取得の待ち上限。TOP 描画の fetch (8s) と揃える。 */
const SCHEDULE_NAME_FETCH_TIMEOUT_MS = 8_000;
/** 名前取得で読む本文の上限 (スケジュール表のページは出欠表ごと返る)。 */
const SCHEDULE_NAME_MAX_HTML_BYTES = 4 * 1024 * 1024;

/**
 * 登録用に、スケジュールページから **名前**を取得する (2026-09-18)。
 *
 * 無効な key でも character-sheets は HTTP 200 のエラーページを返すので、
 * status だけでは判定できない (`isMissingSchedulePage` で本文を見る)。
 * 名前が取れないだけなら成功扱いで null を返し、UI は URL の key を出す。
 */
type ScheduleNameResult =
  | { ok: true; name: string | null }
  // notFound は「key が存在しないページだった」と判定できたときだけ true。
  // 呼び出し側 (登録フォーム) はこのときだけ登録を止め、一時的な取得失敗
  // では名前なしで登録を通す。
  | { ok: false; reason: string; notFound: boolean };

/**
 * 名前取得の実体。**admin gate は呼び出し側の責務** (この関数は export
 * しないので、外から直接叩かれることはない)。1 件取得と一括取り直しの
 * 両方から使う。
 */
async function fetchScheduleNameRaw(rawUrl: string): Promise<ScheduleNameResult> {
  const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      reason: "http:// または https:// で始めてください",
      notFound: false,
    };
  }
  // SSRF 防御: admin しか到達しないが、内部 IP / loopback への fetch は弾く
  // (同期式 fetch 本体と同じガード)。
  if (!isPublicHttpUrl(url)) {
    return {
      ok: false,
      reason: "このアドレスへは接続できません",
      notFound: false,
    };
  }
  let html: string;
  try {
    // 2026-10-01 監査 S-2: 素の `fetch` は内部 IP に解決するホスト名
    // (`127.0.0.1.nip.io` 等) とリダイレクト先を検査していなかった (2026-08-05
    // の H-3 と同型)。他の外部取得と同じく、解決先を検査してピン留めする
    // `fetchWithSafeRedirect` と、本文の上限つき読み取りに揃える。
    const res = await fetchWithSafeRedirect(url, {
      headers: { "User-Agent": "RaidRepository/0.1" },
      signal: AbortSignal.timeout(SCHEDULE_NAME_FETCH_TIMEOUT_MS),
    });
    if (!res) {
      return {
        ok: false,
        reason: "このアドレスへは接続できません",
        notFound: false,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        reason: `取得に失敗しました (HTTP ${res.status})`,
        notFound: false,
      };
    }
    const body = await readBodyWithLimit(res, SCHEDULE_NAME_MAX_HTML_BYTES);
    if (body === null) {
      return {
        ok: false,
        reason: "ページが大きすぎます",
        notFound: false,
      };
    }
    html = body;
  } catch {
    return {
      ok: false,
      reason: "ページを取得できませんでした",
      notFound: false,
    };
  }
  if (isMissingSchedulePage(html)) {
    return {
      ok: false,
      reason: "スケジュールが見つかりません (URL を確認してください)",
      notFound: true,
    };
  }
  const name = extractScheduleName(html);
  return {
    ok: true,
    name: name ? name.slice(0, MAX_SCHEDULE_NAME_LENGTH) : null,
  };
}

/**
 * 登録用に、スケジュールページから **名前**を取得する (2026-09-18)。
 *
 * 無効な key でも character-sheets は HTTP 200 のエラーページを返すので、
 * status だけでは判定できない (`isMissingSchedulePage` で本文を見る)。
 * 名前が取れないだけなら成功扱いで null を返し、UI は URL の key を出す。
 */
export async function fetchScheduleNameAction(
  rawUrl: string,
): Promise<ScheduleNameResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return { ok: false, reason: "ADMIN ロールが必要です", notFound: false };
  }
  return fetchScheduleNameRaw(rawUrl);
}

/** 名前の一括取り直しで同時に投げる外部 fetch の数。 */
const SCHEDULE_NAME_REFRESH_CONCURRENCY = 4;

/**
 * 登録済みスケジュールの名前を **元ページから一括で取り直す** (2026-09-18)。
 *
 * 設定ダイアログを開いたときに 1 回だけ走らせる用途。元ページ側で名前を
 * 変えても、ポータルが古い名前を出したままになるのを防ぐ。
 *
 * - 取得に失敗した行は **既存の名前をそのまま残す** (外部サイトが落ちている
 *   間に、付けてあった名前が消えるのは困る)
 * - 名前が 1 つも変わらなければ DB に書かない (開いただけで共有設定の
 *   updated_at が動かないように)
 * - 手で付けた名前も上書きの対象。元ページの名前を正とする方が「追従」の
 *   語義に合うため (手入力を残したい場合は、取り直した後にもう一度直す)
 *
 * cron を増やしていないのは、Vercel Hobby の cron 枠 (既に 3 本) を
 * 「表示名の鮮度」に使う価値が薄いため。admin が設定を開いた時で足りる。
 */
export async function refreshRegisteredScheduleNamesAction(): Promise<
  | { ok: true; list: RegisteredSchedule[]; changed: number }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const list = parseRegisteredSchedules(await fetchAppSetting(SCHEDULE_URLS_KEY));
  if (list.length === 0) return { ok: true, list, changed: 0 };

  const fetched = await pmap(
    list,
    SCHEDULE_NAME_REFRESH_CONCURRENCY,
    async (entry) => fetchScheduleNameRaw(entry.url),
  );
  const next = list.map((entry, i) => {
    const r = fetched[i]!;
    // 取得できなかった / 名前が読めなかったときは現状維持。
    if (!r.ok || !r.name) return entry;
    return { ...entry, name: r.name };
  });
  const changed = next.filter((e, i) => e.name !== list[i]!.name).length;
  if (changed === 0) return { ok: true, list, changed: 0 };

  const supabase = await createClient();
  const { error } = await supabase
    .from("app_settings")
    .upsert(
      { key: SCHEDULE_URLS_KEY, value: serializeRegisteredSchedules(next) },
      { onConflict: "key" },
    );
  if (error) {
    return { ok: false, reason: dbError("スケジュール名の更新", error) };
  }
  return { ok: true, list: next, changed };
}

export async function setDiscordScheduleChannelIdAction(
  rawId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const id = rawId.trim();
  const supabase = await createClient();
  if (!id) {
    const { error } = await supabase
      .from("app_settings")
      .delete()
      .eq("key", "discord_schedule_channel_id");
    if (error) return { ok: false, reason: dbError("チャンネル ID 削除", error) };
    return { ok: true };
  }
  if (!/^\d{17,20}$/.test(id)) {
    return { ok: false, reason: "チャンネル ID は 17〜20 桁の数字です" };
  }
  const { error } = await supabase
    .from("app_settings")
    .upsert(
      { key: "discord_schedule_channel_id", value: id },
      { onConflict: "key" },
    );
  if (error) return { ok: false, reason: dbError("チャンネル ID 保存", error) };
  return { ok: true };
}

/**
 * TODO #2 phase 1 (2026-05-07): スケジュールソースモードを保存する。
 *
 * 値:
 *   - `'sync'`     既存挙動 (character-sheets fetch + parse)
 *   - `'native'`   自前テーブル (`native_schedule_*`) 描画
 *   - `'disabled'` 機能停止 notice
 *
 * mode 切替で DB は破壊しない (両方残置方針)。詳細は
 * `src/lib/schedule/source-mode.ts` を参照。
 */
export async function setScheduleSourceModeAction(
  rawMode: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  if (rawMode !== "sync" && rawMode !== "native" && rawMode !== "disabled") {
    return { ok: false, reason: "mode は sync / native / disabled のいずれかです" };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("app_settings")
    .upsert(
      { key: "schedule_source_mode", value: rawMode },
      { onConflict: "key" },
    );
  if (error) return { ok: false, reason: dbError("モード保存", error) };
  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return { ok: true };
}

/**
 * TODO #81 (2.1, 2026-05-12) / TODO #85 (2.6, 2026-06-10): native 経路で
 * `ensureNativeMonthlyPlaceholders()` が auto-insert する placeholder row
 * の開始 / 終了時刻のデフォルト値を保存する。
 *
 * - 値は HH:MM 形式 (24h)。深夜またぎ (例 23:00~01:00) は CandidateDateDialog
 *   と同じく start === end でなければ許容。
 * - **TODO #85 (2.6)**: app_settings 保存成功直後に SECURITY DEFINER RPC
 *   `update_native_placeholder_raid_times(p_start_time, p_end_time)` を呼び、
 *   JST 今日 0:00 以降の未来日付 placeholder の raw_date を新 default で
 *   再構成する。衝突 (admin が新 default と同 raw_date を手動追加済) は
 *   placeholder 側を DELETE して手動行を温存。schedule_session_memos の
 *   raw_date も同期 UPDATE。
 * - RPC 失敗は **best-effort warn**: app_settings 保存は既に成功しているため、
 *   次回 `ensureNativeMonthlyPlaceholders()` 実行で新値が反映される (= user
 *   データ損害なし)。RPC エラーで全体 fail させると app_settings 保存も
 *   ロールバックされ user 操作を 0 にしてしまうので採用しない。
 * - 戻り値: `updatedCount` / `deletedCount` / `memoUpdatedCount` を UI 側 toast
 *   で表示するため拡張 (TODO #85 以前は単純 `{ ok: true }`)。
 */
export type SetNativeScheduleDefaultRaidTimeResult =
  | {
      ok: true;
      /** raw_date を新 default で UPDATE した placeholder 行の件数 */
      updatedCount: number;
      /** 新 default が手動行と衝突したため DELETE した placeholder 件数 */
      deletedCount: number;
      /** UPDATE 分岐に伴い同期 UPDATE した schedule_session_memos 件数 */
      memoUpdatedCount: number;
    }
  | { ok: false; reason: string };

export async function setNativeScheduleDefaultRaidTimeAction(input: {
  startTime: string;
  endTime: string;
}): Promise<SetNativeScheduleDefaultRaidTimeResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const startTime = input.startTime.trim();
  const endTime = input.endTime.trim();
  const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
  if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
    return { ok: false, reason: "時刻は HH:MM 形式で入力してください" };
  }
  if (startTime === endTime) {
    return { ok: false, reason: "開始時刻と終了時刻が同じです" };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("app_settings")
    .upsert(
      [
        { key: "native_schedule_default_start_time", value: startTime },
        { key: "native_schedule_default_end_time", value: endTime },
      ],
      { onConflict: "key" },
    );
  if (error) return { ok: false, reason: dbError("デフォルト時刻保存", error) };

  // TODO #85 (2.6, 2026-06-10): 未来日付 placeholder の raw_date を新 default で
  // 再構成。衝突した行は DELETE (手動行温存)。RPC 失敗は best-effort で warn のみ。
  let updatedCount = 0;
  let deletedCount = 0;
  let memoUpdatedCount = 0;
  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    "update_native_placeholder_raid_times",
    { p_start_time: startTime, p_end_time: endTime },
  );
  if (rpcErr) {
    console.warn(
      "[native-default-raid-time] retro-update RPC failed:",
      rpcErr.message,
    );
  } else if (rpcData && typeof rpcData === "object") {
    const d = rpcData as Record<string, unknown>;
    updatedCount = typeof d.updated_count === "number" ? d.updated_count : 0;
    deletedCount = typeof d.deleted_count === "number" ? d.deleted_count : 0;
    memoUpdatedCount =
      typeof d.memo_updated_count === "number" ? d.memo_updated_count : 0;
  }

  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return { ok: true, updatedCount, deletedCount, memoUpdatedCount };
}

/**
 * Server-action wrappers for `category_links` CRUD — assertAdminResult-gated.
 *
 * 旧設計では `lib/category-links-client.ts` の "use client" 経由で anon
 * key 直接書き込みしていたため、RLS が締まっていない (HANDOFF 既知)
 * このリポでは誰でも書き換え可能だった。これを admin gate するため、
 * 書き込み path だけ server action 化。`useRealtimeCategoryLinks` の
 * subscription / refetch は read-only なので client 側に残置。
 */
export async function createCategoryLinkAction(input: {
  categoryId: string;
  kind: "strategy" | "video" | "image";
  title: string;
  url: string;
  description?: string;
  logsUrl?: string | null;
}): Promise<{ ok: true; linkId: string } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  // 2026-10-01 監査 U-7: 長さの上限 (DB の category_links_text_sane と同じ値)。
  const tooLong = textLengthError([
    { field: "title", value: input.title, max: LINK_TITLE_MAX },
    { field: "url", value: input.url, max: LINK_URL_MAX },
    { field: "description", value: input.description, max: LINK_DESCRIPTION_MAX },
    // 2026-12-10: 動画の Logs URL にも上限 (これまで三層とも無かった)。
    { field: "url", value: input.logsUrl, max: LOGS_URL_MAX },
  ]);
  if (tooLong) return { ok: false, reason: tooLong };
  const { isSafeUrl } = await import("@/lib/url-safe");
  if (!isSafeUrl(input.url)) {
    return {
      ok: false,
      reason:
        "URL は http:// または https:// で始まる正しい URL である必要があります",
    };
  }
  if (input.logsUrl && !isSafeUrl(input.logsUrl)) {
    return {
      ok: false,
      reason:
        "Logs URL は http:// または https:// で始まる正しい URL である必要があります",
    };
  }
  const supabase = await createClient();
  // 2.x (2026-06-09) TODO #10: sort_order は schema 側 RPC
  // `next_category_link_sort_order(category_id, kind)` で計算。
  const { data: nextOrderData, error: rpcErr } = await supabase.rpc(
    "next_category_link_sort_order",
    { p_category_id: input.categoryId, p_kind: input.kind },
  );
  if (rpcErr) {
    return { ok: false, reason: dbError("並び順計算", rpcErr) };
  }
  const nextOrder = typeof nextOrderData === "number" ? nextOrderData : 0;

  // 2.x: 動画の手動追加でも Discord cron import と同型のメタを埋める。
  // 非 YouTube URL の場合 fetchYouTubeMeta は { null, null } を返すので
  // そのまま既存値 (NULL) で INSERT される。タイムアウト・bot 検出失敗時も
  // 致命視せず NULL のまま登録 (Discord import と同じ方針)。
  let durationSeconds: number | null = null;
  let postedAt: string | null = null;
  if (input.kind === "video") {
    try {
      const meta = await fetchYouTubeMeta(input.url);
      durationSeconds = meta.durationSeconds;
      // 3 つ目は、年の無い題名 (「【12/28】」) の年を決めるヒントだけに使う (2026-12-29。前は
      // 公開日が取れない動画だと投稿日が空になり、TOP の日程に動画が付かなかった)。
      postedAt = resolvePostedAt(input.title, meta, new Date().toISOString());
    } catch {
      // fall through — メタ取得失敗は登録自体を妨げない
    }
  }

  // Phase 14 (2.x, 2026-05-13): 攻略リンクの og:image を取得して thumbnail_url
  // に保存。ON/OFF はカテゴリ側 (categories.show_strategy_thumbnails) で
  // 制御するため、ここでは取得・保存だけ常に行う (将来 ON にしたとき即時
  // 表示可能になる)。動画は別系統 (youtubeThumbnailUrl) なのでスキップ。
  // 失敗・タイムアウト・og:image なしは NULL のまま登録 (致命視しない)。
  //
  // Phase 15: kind=image は URL 自体が画像コンテンツなので、メタ取得は
  // 行わず thumbnail_url に url を直接コピー。一覧でのサムネ描画と
  // Lightbox 表示の両方で同じ URL を使う。
  let thumbnailUrl: string | null = null;
  if (input.kind === "strategy") {
    try {
      const { fetchPageMeta } = await import("@/lib/server/page-title");
      const { isSafeUrl } = await import("@/lib/url-safe");
      const { detectLinkSite, isGoogleDocsSite } = await import(
        "@/lib/link-site"
      );
      const meta = await fetchPageMeta(input.url);
      // L-21 (2026-09-09): Google ドキュメント系の og:image は保存しない。
      // 返るのは `lh7-*.googleusercontent.com/docs/<署名>` で **時間が経つと
      // 404** になる (公開シートで実測)。保存すると登録直後だけ映って、
      // 後から白い箱になる。一覧側は種別カードを出す (strategy-list.tsx)。
      if (
        meta.imageUrl &&
        isSafeUrl(meta.imageUrl) &&
        !isGoogleDocsSite(detectLinkSite(input.url))
      ) {
        thumbnailUrl = meta.imageUrl;
      }
    } catch {
      // fall through — og:image 取得失敗は登録自体を妨げない
    }
  } else if (input.kind === "image") {
    thumbnailUrl = input.url;
  }

  // Phase 17 (2.x, 2026-05-15): kind='image' で Discord CDN URL を貼られた場合、
  // 24h で署名失効するためここで Storage に退避し url/thumbnail_url を公開 URL に
  // 差し替える。失敗時 (期限切れ取得 403、MIME 不一致 等) は INSERT を中断して
  // reason をダイアログにそのまま返す。
  let finalUrl = input.url;
  let finalThumbnailUrl = thumbnailUrl;
  if (input.kind === "image" && isDiscordCdnUrl(input.url)) {
    const migrated = await migrateDiscordImageToStorage(
      input.url,
      input.categoryId,
    );
    if (!migrated.ok) {
      return { ok: false, reason: migrated.reason };
    }
    finalUrl = migrated.publicUrl;
    finalThumbnailUrl = migrated.publicUrl;
  }

  const { data, error } = await supabase
    .from("category_links")
    .insert({
      category_id: input.categoryId,
      kind: input.kind,
      title: input.title,
      url: finalUrl,
      description: input.description ?? null,
      logs_url: input.logsUrl ?? null,
      logs_url_source: "manual",
      sort_order: nextOrder,
      duration_seconds: durationSeconds,
      posted_at: postedAt,
      thumbnail_url: finalThumbnailUrl,
    })
    .select("id")
    .single();
  if (error || !data) {
    // 2026-12-09 監査 RH-5: 同じ URL の二重登録 (UNIQUE(category_id, kind, url))
    // は、原因が分かる文で返す (以前は「リンク作成に失敗しました」だけ)。
    if (isUniqueViolation(error)) {
      return { ok: false, reason: "同じ URL が既に登録されています" };
    }
    if (isIndexRowTooLarge(error)) {
      return { ok: false, reason: URL_TOO_LONG_FOR_INDEX };
    }
    return { ok: false, reason: dbError("リンク作成", error) };
  }
  return { ok: true, linkId: data.id as string };
}

/**
 * 動画の題名を直したときの、新しい `posted_at` (2026-12-29)。変えないなら null。
 *
 * 決め直すのは、今の値が **前の題名の日付から決めたもの** (か空) のときだけ。公開日や
 * Discord の投稿の時刻が入っている行は、そのまま残す。以前はどちらも残していたので、
 * 年を書き間違えた題名を直しても、投稿日が 1 年前のままになり、Logs の結び付けと TOP の
 * 動画の印が古い日で動いていた。
 */
async function postedAtForNewTitle(
  row: { kind: string; title: string; url: string; posted_at: string | null; created_at: string },
  title: string,
): Promise<string | null> {
  if (row.kind !== "video" || row.title === title) return null;
  const now = row.posted_at;
  if (now !== null && !isSameInstant(titleDateToIso(row.title, toJstYmd(Date.parse(now))), now)) return null;
  // 年の無い日付の年は、前の題名の日付 (間違っていたかもしれない) でなく、行を作った日で決める。
  const meta = extractDateFromTitle(title, toJstYmd(Date.parse(row.created_at)))
    ? { uploadDate: null }
    : await fetchYouTubeMeta(row.url).catch(() => ({ uploadDate: null }));
  const next = resolvePostedAt(title, meta, row.created_at);
  return isSameInstant(next, now) ? null : next;
}

export async function updateCategoryLinkAction(
  id: string,
  patch: Partial<{
    title: string;
    url: string;
    description: string | null;
    logs_url: string | null;
  }>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  // 2026-10-01 監査 U-7: 長さの上限 (DB の category_links_text_sane と同じ値)。
  const tooLong = textLengthError([
    { field: "title", value: patch.title, max: LINK_TITLE_MAX },
    { field: "url", value: patch.url, max: LINK_URL_MAX },
    { field: "description", value: patch.description, max: LINK_DESCRIPTION_MAX },
    // 2026-12-10: 動画の Logs URL にも上限 (`createCategoryLinkAction` と同じ)。
    { field: "url", value: patch.logs_url, max: LOGS_URL_MAX },
  ]);
  if (tooLong) return { ok: false, reason: tooLong };
  const { isSafeUrl } = await import("@/lib/url-safe");
  if (patch.url !== undefined && !isSafeUrl(patch.url)) {
    return {
      ok: false,
      reason:
        "URL は http:// または https:// で始まる正しい URL である必要があります",
    };
  }
  if (
    patch.logs_url !== undefined &&
    patch.logs_url !== null &&
    !isSafeUrl(patch.logs_url)
  ) {
    return {
      ok: false,
      reason:
        "Logs URL は http:// または https:// で始まる正しい URL である必要があります",
    };
  }
  const supabase = await createClient();

  // Phase 17 (2.x, 2026-05-15): kind='image' 行の URL が Discord CDN URL に編集
  // された場合も Storage に退避する。kind は patch に含まれないので既存行を
  // SELECT して確定。
  // P3-p (2026-06-19 監査): gphoto kind (Google フォト由来のばら画像) も
  // <Image src={link.url}> で直接描画され、Discord CDN URL を貼られると 24h で
  // 失効する。create 経路は image kind のみ退避していたため編集経路と非対称
  // だった。image / gphoto の両 kind を退避対象にする (どちらも url=画像実体)。
  let urlPatch = patch.url;
  let thumbnailPatch: string | undefined;
  if (urlPatch !== undefined && isDiscordCdnUrl(urlPatch)) {
    const { data: existing, error: selErr } = await supabase
      .from("category_links")
      .select("kind, category_id")
      .eq("id", id)
      .maybeSingle();
    if (selErr || !existing) {
      return {
        ok: false,
        reason: dbError("リンク取得", selErr ?? null),
      };
    }
    if (existing.kind === "image" || existing.kind === "gphoto") {
      const migrated = await migrateDiscordImageToStorage(
        urlPatch,
        existing.category_id as string,
      );
      if (!migrated.ok) {
        return { ok: false, reason: migrated.reason };
      }
      urlPatch = migrated.publicUrl;
      // kind='image' は url と thumbnail_url を同値に保つ不変条件
      // (createCategoryLinkAction の image kind 分岐と同じ規約)。
      thumbnailPatch = migrated.publicUrl;
    }
  }

  // 2026-08-05 監査 L-12: `{ ...patch }` の展開をやめ allow-list にする。
  // `patch` の型注釈は実行時に消えるうえ Server Action は任意 JSON を
  // 受け取れるため、宣言に無いカラムもそのまま `.update()` に流れていた。
  // 特に `thumbnail_url` を直接指定すると、上の `isSafeUrl(patch.url)`
  // 検証を迂回して任意値を保存できた (create 経路は `isSafeUrl` を通して
  // おり非対称だった)。`recruitment-templates-actions.ts` と同じ方式に統一。
  const dbPatch: Record<string, unknown> = {};
  if (patch.title !== undefined) {
    dbPatch.title = patch.title;
    // 補助なので、読めなくても題名の保存は止めない。
    const { data: row, error: rowErr } = await supabase
      .from("category_links")
      .select("kind, title, url, posted_at, created_at")
      .eq("id", id)
      .maybeSingle();
    if (rowErr) console.warn("[category-links] 投稿日を決め直せない:", rowErr.message);
    const postedAt = row ? await postedAtForNewTitle({ ...row, url: urlPatch ?? row.url }, patch.title) : null;
    if (postedAt !== null) dbPatch.posted_at = postedAt;
  }
  if (patch.description !== undefined) dbPatch.description = patch.description;
  if (patch.logs_url !== undefined) dbPatch.logs_url = patch.logs_url;
  // url / thumbnail_url は検証済みのローカル変数からのみ代入する。
  if (urlPatch !== undefined) dbPatch.url = urlPatch;
  if (thumbnailPatch !== undefined) dbPatch.thumbnail_url = thumbnailPatch;
  if ("logs_url" in patch) {
    dbPatch.logs_url_source = "manual";
  }
  if (Object.keys(dbPatch).length === 0) return { ok: true };
  const { data: updated, error } = await supabase
    .from("category_links")
    .update(dbPatch)
    .eq("id", id)
    .select("id");
  if (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, reason: "同じ URL が既に登録されています" };
    }
    if (isIndexRowTooLarge(error)) {
      return { ok: false, reason: URL_TOO_LONG_FOR_INDEX };
    }
    return { ok: false, reason: dbError("リンク更新", error) };
  }
  // 0 行 = 消されたか、DB 側の権限で弾かれた (監査 RG-12)。
  if (!updated || updated.length === 0) {
    return { ok: false, reason: noPermissionError("update") };
  }
  return { ok: true };
}

export async function deleteCategoryLinkAction(
  id: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("category_links")
    .delete()
    .eq("id", id);
  if (error) return { ok: false, reason: dbError("リンク削除", error) };
  return { ok: true };
}

// =============================================================
// Discord 取り込み除外リスト (category_discord_blocklist)、2026-06-15
// =============================================================
// 登録された URL は cron / 手動「Discord 取込」で skip される
// (discord-import.ts の filter)。動画/攻略を削除しても dedup は URL の在不在
// しか見ず Discord メッセージが残れば復活するため、「削除 + 除外登録」をセット
// で行う。admin 限定 (assertAdminResult の app gate + RLS の is_admin policy)。

export type CategoryDiscordBlocklistRow = {
  id: string;
  url: string;
  createdAt: string;
};

/** 除外リストに URL を登録し、同 URL の Discord 取り込み分リンクを削除する。 */
export async function addCategoryDiscordBlocklistAction(
  categoryId: string,
  url: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const t = url.trim();
  if (!t) return { ok: false, reason: "URL が空です" };
  const supabase = await createClient();
  // 1. 除外リストに登録。UNIQUE(category_id, url) 違反 (23505) = 既に登録済なので
  //    success 扱い (冪等)。それ以外の error は失敗を返す。
  const { error: blockErr } = await supabase
    .from("category_discord_blocklist")
    .insert({ category_id: categoryId, url: t });
  if (blockErr && (blockErr as { code?: string }).code !== "23505") {
    return { ok: false, reason: dbError("除外 URL 登録", blockErr) };
  }
  // 2. 同 URL の取り込み分 (Discord と、2026-10-02 からは YouTube 再生リスト)
  //    のリンクを削除 = 除外で即消える。手動追加分 (source='manual') は対象外。
  //    削除失敗でも除外登録は成立済みなので ok 扱い (次回取り込みからは確実に
  //    skip される。再生リストの取り込みは除外を動画 ID で照合する)。
  const { error: delErr } = await supabase
    .from("category_links")
    .delete()
    .eq("category_id", categoryId)
    .eq("url", t)
    .in("source", ["discord", "youtube"]);
  if (delErr) {
    console.warn(
      "[blocklist] 除外登録は成立、リンク削除に失敗:",
      delErr.message,
    );
  }
  return { ok: true };
}

/** 除外リストの 1 行を解除 (削除)。 */
export async function removeCategoryDiscordBlocklistAction(
  id: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const trimmed = id.trim();
  if (!trimmed) return { ok: false, reason: "id が空です" };
  const supabase = await createClient();
  // `.select("id")` で返却 0 件 (= RLS USING で弾かれた非 admin) を失敗扱いに。
  const { data, error } = await supabase
    .from("category_discord_blocklist")
    .delete()
    .eq("id", trimmed)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, reason: dbError("除外 URL 解除", error) };
  if (!data)
    return {
      ok: false,
      reason: "解除できませんでした（権限がない可能性があります）",
    };
  return { ok: true };
}

/** 除外リストを取得 (管理 UI 用、admin の cookie client → admin SELECT policy)。 */
export async function listCategoryDiscordBlocklistAction(
  categoryId: string,
): Promise<
  | { ok: true; items: CategoryDiscordBlocklistRow[] }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("category_discord_blocklist")
    .select("id, url, created_at")
    .eq("category_id", categoryId)
    .order("created_at", { ascending: false });
  if (error) return { ok: false, reason: dbError("除外 URL 取得", error) };
  return {
    ok: true,
    items: (data ?? []).map((r) => ({
      id: r.id as string,
      url: r.url as string,
      createdAt: r.created_at as string,
    })),
  };
}

/**
 * TODO #47 (2.1, 2026-04-30): toggle the per-link favorite flag.
 * Admin-gated to match the rest of `category_links` writes — keeping
 * "shared single-tenant" semantics; everyone sees the same favorites.
 */
export async function setCategoryLinkFavoriteAction(
  id: string,
  isFavorite: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const { data: updated, error } = await supabase
    .from("category_links")
    .update({ is_favorite: isFavorite })
    .eq("id", id)
    .select("id");
  if (error) return { ok: false, reason: dbError("お気に入り更新", error) };
  if (!updated || updated.length === 0) {
    return { ok: false, reason: noPermissionError("update") };
  }
  return { ok: true };
}

export async function setCategoryLinkOrderAction(
  orderedIds: string[],
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const results = await Promise.all(
    orderedIds.map((id, index) =>
      supabase
        .from("category_links")
        .update({ sort_order: index })
        .eq("id", id),
    ),
  );
  const failed = results.find((r) => r.error);
  if (failed?.error) {
    return { ok: false, reason: dbError("リンク並び替え", failed.error) };
  }
  return { ok: true };
}

export async function setFflogsUsernameAction(
  raw: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const trimmed = raw.trim();
  const supabase = await createClient();
  if (!trimmed) {
    const { error } = await supabase
      .from("app_settings")
      .delete()
      .eq("key", "fflogs_username");
    if (error) return { ok: false, reason: dbError("FFLogs ユーザー名削除", error) };
    return { ok: true };
  }
  // URL で渡された場合は表示名部分を抽出 (旧 parseFflogsDisplayName 同等)
  let value = trimmed;
  if (/fflogs\.com/i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const segs = u.pathname.split("/").filter(Boolean);
      const userIdx = segs.indexOf("user");
      if (userIdx < 0 || userIdx + 1 >= segs.length) {
        return { ok: false, reason: "URL から表示名を抽出できませんでした" };
      }
      const next = segs[userIdx + 1]!;
      if (next === "reports-list") {
        return {
          ok: false,
          reason:
            "URL 末尾の数字 ID は API で使えません — fflogs.com/profile で表示名を確認してください",
        };
      }
      const name = decodeURIComponent(next);
      if (/^\d+$/.test(name)) {
        return {
          ok: false,
          reason: "数値 ID ではなく表示名（display name）を入力してください",
        };
      }
      value = name;
    } catch {
      return { ok: false, reason: "URL 形式不正" };
    }
  } else {
    const cleaned = trimmed.replace(/^[\s"']+|[\s"']+$/g, "");
    if (!cleaned) return { ok: false, reason: "空文字は受け付けません" };
    if (/^\d+$/.test(cleaned)) {
      return {
        ok: false,
        reason:
          "数値 ID ではなく表示名を入力してください（fflogs.com/profile の見出しに記載）",
      };
    }
    value = cleaned;
  }
  const { error } = await supabase
    .from("app_settings")
    .upsert({ key: "fflogs_username", value }, { onConflict: "key" });
  if (error) return { ok: false, reason: dbError("FFLogs ユーザー名保存", error) };
  return { ok: true };
}

/**
 * Server Action: fflogs-sync cron (日次自動連動) の ON/OFF 現在値。
 *
 * cron route (/api/cron/fflogs-sync) は `app_settings.fflogs_cron_enabled`
 * を fail-open で解釈する — `'false'` のときだけ skip し、未設定 / `'true'`
 * なら実行。UI 表示用の本 getter も同じ規則で boolean 化する。
 */
export async function getFflogsCronEnabled(): Promise<boolean> {
  // admin gate: cron の稼働状態は設定情報なので admin 専用。非 admin には
  // default (= ON) を返す (設定セクション自体 admin のみ表示)。
  const auth = await assertAdminResult();
  if (!auth.ok) return true;
  const value = await fetchAppSetting("fflogs_cron_enabled");
  return value !== "false";
}

/**
 * Server Action: fflogs-sync cron (日次自動連動、JST 04:00) の ON/OFF を
 * `app_settings.fflogs_cron_enabled` に保存。手動の「FFLogs と動画を連動」
 * button は本トグルを参照しない (常時動作)。
 *
 * ON は行 DELETE (= 未設定 fail-open) に戻さず `'true'` を明示保存する —
 * Dashboard で値を見た時に状態が読み取りやすい。値はページ描画に使われず
 * cron route が request ごとに読むため revalidatePath は不要。
 */
export async function setFflogsCronEnabledAction(
  enabled: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("app_settings")
    .upsert(
      { key: "fflogs_cron_enabled", value: enabled ? "true" : "false" },
      { onConflict: "key" },
    );
  if (error) return { ok: false, reason: dbError("自動連動 ON/OFF 保存", error) };
  return { ok: true };
}

/**
 * Server Action: backfill `category_links.posted_at` from each
 * configured Discord channel's recent message timestamps. Run this
 * before "クリア日時を強制再計算" so the recomputed first-clear dates
 * pick up the actual Discord post times (instead of created_at, which
 * is the same for everything imported in one cron run).
 */
export async function backfillPostedAtFromDiscordChannels(): Promise<PostedAtBackfillResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      scannedMessages: 0,
      scannedUrls: 0,
      matched: 0,
      updated: 0,
      channels: [],
    };
  }
  return backfillPostedAtFromDiscord();
}

/**
 * Server Action: fetch YouTube meta (duration + upload date) for an
 * existing link and persist both columns. Called by the link form
 * dialog after a manual create — the dialog inserts the row first
 * (browser-side), then asks us to enrich.
 *
 * `posted_at` は登録・メタデータの取り直しと同じ `resolvePostedAt` (題名の
 * 日付 → YouTube の公開日 → 今の値)。2026-12-25 までは公開日で必ず上書きして
 * いて、登録したときに入れた題名の日付が、直後に消えていた。
 *
 * No-op for non-YouTube URLs or fetch failures; the row stays as-is.
 */
export async function enrichVideoLinkDuration(
  linkId: string,
  url: string,
): Promise<{ ok: boolean; durationSeconds: number | null }> {
  // admin gate: 任意 linkId の duration_seconds / posted_at を上書きする
  // 書き込み経路。RLS でも最終防御されるが action 入口でも弾く。
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, durationSeconds: null };
  const meta = await fetchYouTubeMeta(url);
  if (meta.durationSeconds === null && meta.uploadDate === null) {
    return { ok: true, durationSeconds: null };
  }
  const supabase = await createClient();

  // duration_seconds: always overwrite (it's deterministic).
  if (meta.durationSeconds !== null) {
    const { error } = await supabase
      .from("category_links")
      .update({ duration_seconds: meta.durationSeconds })
      .eq("id", linkId);
    if (error) {
      console.warn("[enrich-video] duration update failed", linkId, error.message);
      return { ok: false, durationSeconds: null };
    }
  }

  // posted_at: 題名の日付を先に見て決め直し、変わるときだけ書く。
  if (meta.uploadDate !== null) {
    const { data: row, error: readErr } = await supabase
      .from("category_links")
      .select("title, posted_at")
      .eq("id", linkId)
      .maybeSingle();
    if (readErr || !row) {
      console.warn("[enrich-video] row read failed", linkId, readErr?.message);
      return { ok: true, durationSeconds: meta.durationSeconds };
    }
    const current = (row.posted_at as string | null) ?? null;
    const postedAt = resolvePostedAt(row.title as string, meta, current);
    if (postedAt !== null && !isSameInstant(postedAt, current)) {
      const { error } = await supabase
        .from("category_links")
        .update({ posted_at: postedAt })
        .eq("id", linkId);
      if (error) {
        console.warn("[enrich-video] posted_at update failed", linkId, error.message);
      }
    }
  }

  return { ok: true, durationSeconds: meta.durationSeconds };
}

export type DurationBackfillResult = {
  ok: boolean;
  reason?: string;
  scanned: number;
  filled: number;
  failed: number;
  /** 書かなかった本数 (変更なし・YouTube でない・取れなかった、の合計)。 */
  skippedNonYoutube: number;
};

/**
 * Server Action: walk every video link missing `duration_seconds` AND/OR
 * `posted_at` and try to fill both via a single YouTube scrape per row.
 *
 * - `duration_seconds`: written (overwriting NULL) when the scrape succeeds
 * - `posted_at`: `resolvePostedAt` (題名の日付 → YouTube の公開日 → 今の値)
 *
 * Idempotent — re-running is a no-op once everything fetchable has been
 * filled. Runs fetches concurrently to keep wall-clock time reasonable
 * for groups with hundreds of historical videos.
 */
export async function backfillVideoDurations(): Promise<DurationBackfillResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      scanned: 0,
      filled: 0,
      failed: 0,
      skippedNonYoutube: 0,
    };
  }
  const supabase = await createClient();
  // Pull rows that are missing EITHER column. Without OR, a row that
  // already has duration_seconds (filled in a prior run) but NULL
  // posted_at would be left behind permanently.
  const { data, error } = await supabase
    .from("category_links")
    .select("id, url, title, duration_seconds, posted_at")
    .eq("kind", "video")
    .or("duration_seconds.is.null,posted_at.is.null");
  if (error || !data) {
    const msg = error?.message ?? "unknown";
    // Most common failure: schema not re-run after the posted_at column
    // was added. Surface a concrete remediation hint.
    const hint =
      msg.includes("posted_at") || msg.includes("duration_seconds")
        ? " — Supabase の SQL Editor で supabase/schema.sql を再実行してください"
        : "";
    return {
      ok: false,
      // 2026-10-07 セキュリティ精査: Postgres の生のエラー文は返さず、ログにだけ
      // 出す (dbError の方針)。列が無いときの手当ての案内だけは残す。
      reason: dbError("動画リンクの取得", error) + hint,
      scanned: 0,
      filled: 0,
      failed: 0,
      skippedNonYoutube: 0,
    };
  }

  // Parallelize with a small pool to dramatically speed up the bulk
  // scrape (sequential @ ~1s/req → ~⌈N/8⌉ × 1s with concurrency=8).
  const FETCH_CONCURRENCY = 8;
  type Outcome = "filled" | "skipped" | "failed";
  const outcomes = await pmap<typeof data[number], Outcome>(
    data,
    FETCH_CONCURRENCY,
    async (row) => {
      const meta = await fetchYouTubeMeta(row.url as string);
      const needsDuration =
        row.duration_seconds === null && meta.durationSeconds !== null;
      // 2.1 (2026-04-29): posted_at は タイトル日付 → YouTube uploadDate
      // の優先度で解決し、現在値と異なれば上書き。YouTube 取得失敗時も
      // タイトルから日付が取れれば反映される (= Vercel の bot 検出で
      // YouTube が動かなくてもクリア紐付けが復旧する)。
      const newPostedAt = resolvePostedAt(
        row.title as string,
        meta,
        (row.posted_at as string | null) ?? null,
      );
      const needsPostedAt =
        newPostedAt !== null &&
        !isSameInstant(newPostedAt, (row.posted_at as string | null) ?? null);
      if (!needsDuration && !needsPostedAt) {
        // Either non-YouTube, or scrape didn't return useful data, or
        // the row already has the value we'd write. Bucket as "skipped".
        return "skipped";
      }
      const update: { duration_seconds?: number; posted_at?: string } = {};
      if (needsDuration) update.duration_seconds = meta.durationSeconds!;
      if (needsPostedAt) update.posted_at = newPostedAt!;
      const { error: updErr } = await supabase
        .from("category_links")
        .update(update)
        .eq("id", row.id as string);
      if (updErr) {
        console.warn(
          "[duration-backfill] update failed",
          row.id,
          updErr.message,
        );
        return "failed";
      }
      return "filled";
    },
  );

  let filled = 0;
  let failed = 0;
  let skippedNonYoutube = 0;
  for (const o of outcomes) {
    if (o === "filled") filled += 1;
    else if (o === "failed") failed += 1;
    else skippedNonYoutube += 1;
  }
  return {
    ok: true,
    scanned: data.length,
    filled,
    failed,
    skippedNonYoutube,
  };
}

/**
 * 1.9.21: chunked variant of `backfillVideoDurations` for progress
 * reporting. Each call processes up to `BATCH_SIZE` rows whose `id` is
 * greater than `afterId` (lexicographic ordering — UUIDs sort
 * deterministically), so the client can loop with progress updates.
 *
 * Done when the batch returns fewer than `BATCH_SIZE` rows.
 *
 * `forceRefresh`: 全動画 row を対象に YouTube uploadDate を再取得し
 * `posted_at` を上書きする。既に Discord 時刻で埋まっていて TODO #22 の
 * 「古い動画を直近セッションに誤紐付け」を起こしている row を一括修復する
 * 用途。フラグ無し時は従来どおり「missing data 行のみ」処理。
 */
export async function backfillVideoDurationsChunk(opts: {
  afterId?: string | null;
  forceRefresh?: boolean;
}): Promise<{
  ok: boolean;
  reason?: string;
  /** Rows successfully filled in this chunk. */
  filled: number;
  failed: number;
  skippedNonYoutube: number;
  /** Total pending count snapshot for progress display (computed only
   * on the first call, where afterId is null/undefined). */
  totalPending?: number;
  /** ID of the last row processed in this chunk; pass back as
   * `afterId` on the next call. Null when the batch was empty. */
  lastProcessedId: string | null;
  /** True when there are no more pending rows beyond this chunk. */
  done: boolean;
}> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      filled: 0,
      failed: 0,
      skippedNonYoutube: 0,
      lastProcessedId: null,
      done: true,
    };
  }
  const supabase = await createClient();
  const BATCH_SIZE = 16;
  const FETCH_CONCURRENCY = 8;
  const force = opts.forceRefresh === true;

  // First-call snapshot: total pending count for progress denominator.
  let totalPending: number | undefined;
  if (!opts.afterId) {
    let countQ = supabase
      .from("category_links")
      .select("id", { count: "exact", head: true })
      .eq("kind", "video");
    if (!force) {
      countQ = countQ.or("duration_seconds.is.null,posted_at.is.null");
    }
    const { count } = await countQ;
    totalPending = count ?? 0;
    if (totalPending === 0) {
      return {
        ok: true,
        filled: 0,
        failed: 0,
        skippedNonYoutube: 0,
        totalPending: 0,
        lastProcessedId: null,
        done: true,
      };
    }
  }

  // Pull this batch — order by id ascending so afterId pagination is
  // stable across iterations. The pending status itself acts as the
  // primary cursor; the id-GTE filter just prevents reprocessing rows
  // we've already attempted in earlier iterations of this loop.
  let baseQ = supabase
    .from("category_links")
    .select("id, url, title, duration_seconds, posted_at")
    .eq("kind", "video");
  if (!force) {
    baseQ = baseQ.or("duration_seconds.is.null,posted_at.is.null");
  }
  const { data, error } = await (opts.afterId
    ? baseQ.gt("id", opts.afterId)
    : baseQ
  )
    .order("id")
    .limit(BATCH_SIZE);
  if (error) {
    return {
      ok: false,
      reason: dbError("動画一覧取得", error),
      filled: 0,
      failed: 0,
      skippedNonYoutube: 0,
      totalPending,
      lastProcessedId: null,
      done: false,
    };
  }
  if (!data || data.length === 0) {
    return {
      ok: true,
      filled: 0,
      failed: 0,
      skippedNonYoutube: 0,
      totalPending,
      lastProcessedId: null,
      done: true,
    };
  }

  type Outcome = "filled" | "skipped" | "failed";
  const outcomes = await pmap<(typeof data)[number], Outcome>(
    data,
    FETCH_CONCURRENCY,
    async (row) => {
      const meta = await fetchYouTubeMeta(row.url as string);
      const needsDuration =
        row.duration_seconds === null && meta.durationSeconds !== null;
      // 2.1 (2026-04-29): posted_at は タイトル日付 → YouTube uploadDate
      // の優先度で解決 (詳細は resolvePostedAt 定義部参照)。
      const newPostedAt = resolvePostedAt(
        row.title as string,
        meta,
        (row.posted_at as string | null) ?? null,
      );
      const needsPostedAt =
        newPostedAt !== null &&
        !isSameInstant(newPostedAt, (row.posted_at as string | null) ?? null);
      if (!needsDuration && !needsPostedAt) return "skipped";
      const update: { duration_seconds?: number; posted_at?: string } = {};
      if (needsDuration) update.duration_seconds = meta.durationSeconds!;
      if (needsPostedAt) update.posted_at = newPostedAt!;
      const { error: updErr } = await supabase
        .from("category_links")
        .update(update)
        .eq("id", row.id as string);
      if (updErr) {
        console.warn(
          "[duration-backfill-chunk] update failed",
          row.id,
          updErr.message,
        );
        return "failed";
      }
      return "filled";
    },
  );

  let filled = 0;
  let failed = 0;
  let skippedNonYoutube = 0;
  for (const o of outcomes) {
    if (o === "filled") filled += 1;
    else if (o === "failed") failed += 1;
    else skippedNonYoutube += 1;
  }

  return {
    ok: true,
    filled,
    failed,
    skippedNonYoutube,
    totalPending,
    lastProcessedId: (data[data.length - 1]!.id as string) ?? null,
    done: data.length < BATCH_SIZE,
  };
}

// =============================================================
// Phase 14 (2.x, 2026-05-13): 攻略リンクの thumbnail_url backfill
// =============================================================

export type StrategyThumbnailBackfillResult = {
  ok: boolean;
  reason?: string;
  /** og:image を取得して DB に書き込めた行数。 */
  filled: number;
  /** UPDATE は試みたが Supabase エラーで失敗した行数。 */
  failed: number;
  /** og:image なし / タイムアウト等で取得できなかった行数 (致命視しない)。 */
  skippedNoImage: number;
  /** 初回呼び出し時のみ、対象 (NULL or 全件) 件数の snapshot。進捗分母用。 */
  totalPending?: number;
  lastProcessedId: string | null;
  done: boolean;
};

/**
 * `backfillVideoDurationsChunk` と同形の chunked backfill。
 * kind=strategy の `thumbnail_url IS NULL` (force=false) or 全件 (force=true)
 * に対して `fetchPageMeta` で og:image を取得し、有効ならカラムを更新する。
 *
 * Vercel Hobby plan の Edge function 上限 (25s) と外部 fetch の遅さに合わせ、
 * BATCH_SIZE / FETCH_CONCURRENCY は video duration backfill より控えめ。
 */
export async function backfillStrategyThumbnailsChunk(opts: {
  afterId?: string | null;
  forceRefresh?: boolean;
}): Promise<StrategyThumbnailBackfillResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return {
      ok: false,
      reason: "ADMIN ロールが必要です",
      filled: 0,
      failed: 0,
      skippedNoImage: 0,
      lastProcessedId: null,
      done: true,
    };
  }
  const supabase = await createClient();
  // 外部 HTML 取得は YouTube より遅い (任意ホスト・タイムアウト 8s) ので、
  // 1 chunk は小さめに刻んで進捗フィードバックを早めに返す。
  const BATCH_SIZE = 8;
  const FETCH_CONCURRENCY = 4;
  const force = opts.forceRefresh === true;

  // First-call snapshot: 進捗分母を取得 (afterId なしのときだけ)。
  let totalPending: number | undefined;
  if (!opts.afterId) {
    let countQ = supabase
      .from("category_links")
      .select("id", { count: "exact", head: true })
      .eq("kind", "strategy");
    if (!force) countQ = countQ.is("thumbnail_url", null);
    const { count } = await countQ;
    totalPending = count ?? 0;
    if (totalPending === 0) {
      return {
        ok: true,
        filled: 0,
        failed: 0,
        skippedNoImage: 0,
        totalPending: 0,
        lastProcessedId: null,
        done: true,
      };
    }
  }

  let baseQ = supabase
    .from("category_links")
    .select("id, url, thumbnail_url")
    .eq("kind", "strategy");
  if (!force) baseQ = baseQ.is("thumbnail_url", null);
  const { data, error } = await (opts.afterId
    ? baseQ.gt("id", opts.afterId)
    : baseQ
  )
    .order("id")
    .limit(BATCH_SIZE);
  if (error) {
    return {
      ok: false,
      reason: dbError("攻略リンク一覧取得", error),
      filled: 0,
      failed: 0,
      skippedNoImage: 0,
      totalPending,
      lastProcessedId: null,
      done: false,
    };
  }
  if (!data || data.length === 0) {
    return {
      ok: true,
      filled: 0,
      failed: 0,
      skippedNoImage: 0,
      totalPending,
      lastProcessedId: null,
      done: true,
    };
  }

  const { fetchPageMeta } = await import("@/lib/server/page-title");
  const { isSafeUrl } = await import("@/lib/url-safe");
  const { detectLinkSite, isGoogleDocsSite } = await import("@/lib/link-site");

  type Outcome = "filled" | "skipped" | "failed";
  const outcomes = await pmap<(typeof data)[number], Outcome>(
    data,
    FETCH_CONCURRENCY,
    async (row) => {
      try {
        // L-21 (2026-09-09): Google ドキュメント系は取りに行かない
        // (og:image が署名つきで時間が経つと 404。登録側と同じ判断)。
        if (isGoogleDocsSite(detectLinkSite(row.url as string))) {
          return "skipped";
        }
        const meta = await fetchPageMeta(row.url as string);
        if (!meta.imageUrl || !isSafeUrl(meta.imageUrl)) return "skipped";
        // force=false で既に thumbnail_url が入っている行は SELECT 時に
        // フィルタで弾いている (IS NULL 条件) ので、ここに来る row は
        // 全部 NULL のはず。念のため二重ガード。
        if (
          !force &&
          (row.thumbnail_url as string | null) !== null
        ) {
          return "skipped";
        }
        const { error: updErr } = await supabase
          .from("category_links")
          .update({ thumbnail_url: meta.imageUrl })
          .eq("id", row.id as string);
        if (updErr) {
          console.warn(
            "[strategy-thumb-backfill-chunk] update failed",
            row.id,
            updErr.message,
          );
          return "failed";
        }
        return "filled";
      } catch (e) {
        console.warn(
          "[strategy-thumb-backfill-chunk] fetch failed",
          row.id,
          e,
        );
        return "failed";
      }
    },
  );

  let filled = 0;
  let failed = 0;
  let skippedNoImage = 0;
  for (const o of outcomes) {
    if (o === "filled") filled += 1;
    else if (o === "failed") failed += 1;
    else skippedNoImage += 1;
  }

  return {
    ok: true,
    filled,
    failed,
    skippedNoImage,
    totalPending,
    lastProcessedId: (data[data.length - 1]!.id as string) ?? null,
    done: data.length < BATCH_SIZE,
  };
}

// =============================================================
// Phase 16 (2026-05-13): Google フォト連携 Server Actions
// =============================================================
//
// 共有アルバム URL を 1 件貼ると server-side scrape で含まれる画像 URL を
// 抽出し、`category_gphoto_albums` (アルバムメタ) + 子の `category_links`
// (kind='gphoto') の 2 段構造で保存する。直リンク (lh3) を貼った場合は
// アルバム行は作らず、kind='gphoto', gphoto_album_id=NULL の単独行で
// 保存する。同期は子行を URL diff で差分更新。削除は CASCADE で子も消す。

const GPHOTO_DEFAULT_TITLE = "Google フォト";

/**
 * 入力 URL を classify して、共有アルバムなら scrape→展開、直リンクなら
 * 単独画像行を 1 つ INSERT する。
 */
export async function createGphotoEntryAction(input: {
  categoryId: string;
  rawUrl: string;
}): Promise<
  | {
      ok: true;
      kind: "album";
      albumId: string;
      imageCount: number;
      title: string | null;
    }
  | { ok: true; kind: "single"; linkId: string }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };

  const { isSafeUrl } = await import("@/lib/url-safe");
  if (!isSafeUrl(input.rawUrl)) {
    return {
      ok: false,
      reason:
        "URL は http:// または https:// で始まる正しい URL である必要があります",
    };
  }

  const {
    classifyGphotoInput,
    describeGphotoFetchError,
    fetchGooglePhotosAlbum,
  } = await import("./google-photos");
  const classified = classifyGphotoInput(input.rawUrl);
  if (classified.kind === "invalid") {
    return {
      ok: false,
      reason:
        "Google フォトの共有 URL もしくは画像直リンクを入力してください",
    };
  }

  const supabase = await createClient();

  // 末尾に追加するため、image+gphoto の sort_order 最大値を取得。
  // 攻略画像セクションでは image / gphoto を同じ grid に並べる前提で、
  // sort_order 空間を共有する。
  async function nextImageOrder(): Promise<number> {
    const { data } = await supabase
      .from("category_links")
      .select("sort_order")
      .eq("category_id", input.categoryId)
      .in("kind", ["image", "gphoto"])
      .order("sort_order", { ascending: false })
      .limit(1)
      .maybeSingle();
    return ((data?.sort_order as number | undefined) ?? -1) + 1;
  }

  if (classified.kind === "direct") {
    // 直リンク 1 枚: 単独行を INSERT (アルバム行は作らない)。
    const order = await nextImageOrder();
    const { data, error } = await supabase
      .from("category_links")
      .insert({
        category_id: input.categoryId,
        kind: "gphoto",
        title: GPHOTO_DEFAULT_TITLE,
        url: classified.canonical,
        description: null,
        sort_order: order,
        thumbnail_url: classified.canonical,
        gphoto_album_id: null,
      })
      .select("id")
      .single();
    if (error || !data) {
      return { ok: false, reason: dbError("画像追加", error) };
    }
    return { ok: true, kind: "single", linkId: data.id as string };
  }

  // 共有アルバム: scrape して N 件展開。
  let album: { title: string | null; imageUrls: string[] };
  try {
    album = await fetchGooglePhotosAlbum(classified.canonical);
  } catch (err) {
    // 2026-10-07: 例外の message をそのまま返さない (自前の文言だけ通す)。
    console.warn("[gphoto] album fetch failed:", err);
    const msg = describeGphotoFetchError(err);
    return { ok: false, reason: `アルバムの取得に失敗しました: ${msg}` };
  }
  if (album.imageUrls.length === 0) {
    return {
      ok: false,
      reason:
        "画像が見つかりませんでした。アルバムが公開設定になっているかご確認ください",
    };
  }

  // album メタ行を作成。sort_order はカテゴリ内 album 末尾。
  const { data: maxAlbum } = await supabase
    .from("category_gphoto_albums")
    .select("sort_order")
    .eq("category_id", input.categoryId)
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  const albumOrder =
    ((maxAlbum?.sort_order as number | undefined) ?? -1) + 1;

  const nowIso = new Date().toISOString();
  const { data: albumRow, error: albumErr } = await supabase
    .from("category_gphoto_albums")
    .insert({
      category_id: input.categoryId,
      share_url: classified.canonical,
      title: album.title,
      image_count: album.imageUrls.length,
      last_synced_at: nowIso,
      sort_order: albumOrder,
    })
    .select("id")
    .single();
  if (albumErr || !albumRow) {
    return { ok: false, reason: dbError("アルバム作成", albumErr) };
  }
  const albumId = albumRow.id as string;

  const baseOrder = await nextImageOrder();
  const rows = album.imageUrls.map((u, i) => ({
    category_id: input.categoryId,
    kind: "gphoto" as const,
    // 2026-10-01 監査 U-7: アルバム名は取得元のままなので、DB の上限で切る。
    title: clampText(album.title ?? GPHOTO_DEFAULT_TITLE, LINK_TITLE_MAX),
    url: u,
    description: null,
    sort_order: baseOrder + i,
    thumbnail_url: u,
    gphoto_album_id: albumId,
  }));
  const { error: linksErr } = await supabase
    .from("category_links")
    .insert(rows);
  if (linksErr) {
    // best-effort rollback: 子 INSERT に失敗したら album 行も消す
    // (CASCADE 不要だが、孤立した album 行を残さない)。
    await supabase.from("category_gphoto_albums").delete().eq("id", albumId);
    if (isUniqueViolation(linksErr)) {
      return {
        ok: false,
        reason: "アルバムの中に、既に登録されている画像があります",
      };
    }
    return { ok: false, reason: dbError("画像登録", linksErr) };
  }

  return {
    ok: true,
    kind: "album",
    albumId,
    imageCount: album.imageUrls.length,
    title: album.title,
  };
}

/**
 * 既存アルバムを再 scrape し、子の category_links を URL diff で差分更新する。
 * 削除→追加の順で実行 (途中失敗時の不整合は許容、再同期で復旧する想定)。
 */
export async function syncGphotoAlbumAction(albumId: string): Promise<
  | { ok: true; added: number; removed: number; total: number }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };

  const supabase = await createClient();
  const { data: albumRow, error: albumErr } = await supabase
    .from("category_gphoto_albums")
    .select("id, category_id, share_url, title")
    .eq("id", albumId)
    .maybeSingle();
  if (albumErr || !albumRow) {
    return { ok: false, reason: "アルバムが見つかりません" };
  }

  const { describeGphotoFetchError, fetchGooglePhotosAlbum } = await import(
    "./google-photos"
  );
  let album: { title: string | null; imageUrls: string[] };
  try {
    album = await fetchGooglePhotosAlbum(albumRow.share_url as string);
  } catch (err) {
    // 2026-10-07: 例外の message をそのまま返さない (自前の文言だけ通す)。
    console.warn("[gphoto] album fetch failed:", err);
    const msg = describeGphotoFetchError(err);
    return { ok: false, reason: `アルバムの取得に失敗しました: ${msg}` };
  }
  if (album.imageUrls.length === 0) {
    return {
      ok: false,
      reason:
        "画像が見つかりませんでした。アルバムが公開設定になっているかご確認ください",
    };
  }

  const { data: existing, error: existingErr } = await supabase
    .from("category_links")
    .select("id, url")
    .eq("gphoto_album_id", albumId);
  if (existingErr) {
    return { ok: false, reason: dbError("既存画像取得", existingErr) };
  }
  const existingRows = (existing ?? []) as Array<{ id: string; url: string }>;
  const existingUrls = new Set(existingRows.map((r) => r.url));
  const newUrls = new Set(album.imageUrls);

  const toDelete = existingRows
    .filter((r) => !newUrls.has(r.url))
    .map((r) => r.id);
  const toAdd = album.imageUrls.filter((u) => !existingUrls.has(u));

  if (toDelete.length > 0) {
    const { error: delErr } = await supabase
      .from("category_links")
      .delete()
      .in("id", toDelete);
    if (delErr) {
      return { ok: false, reason: dbError("既存画像削除", delErr) };
    }
  }

  if (toAdd.length > 0) {
    const { data: maxRow } = await supabase
      .from("category_links")
      .select("sort_order")
      .eq("category_id", albumRow.category_id as string)
      .in("kind", ["image", "gphoto"])
      .order("sort_order", { ascending: false })
      .limit(1)
      .maybeSingle();
    const baseOrder = ((maxRow?.sort_order as number | undefined) ?? -1) + 1;
    const rows = toAdd.map((u, i) => ({
      category_id: albumRow.category_id as string,
      kind: "gphoto" as const,
      // 2026-10-01 監査 U-7: アルバム名は取得元のままなので、DB の上限で切る。
      title: clampText(
        (album.title ?? albumRow.title ?? GPHOTO_DEFAULT_TITLE) as string,
        LINK_TITLE_MAX,
      ),
      url: u,
      description: null,
      sort_order: baseOrder + i,
      thumbnail_url: u,
      gphoto_album_id: albumId,
    }));
    const { error: insErr } = await supabase
      .from("category_links")
      .insert(rows);
    if (insErr) {
      if (isUniqueViolation(insErr)) {
        return {
          ok: false,
          reason: "アルバムの中に、既に登録されている画像があります",
        };
      }
      return { ok: false, reason: dbError("新規画像追加", insErr) };
    }
  }

  // album メタを更新 (title は scrape で取れた値を優先で上書き、空なら既存維持)。
  const nowIso = new Date().toISOString();
  const total = album.imageUrls.length;
  await supabase
    .from("category_gphoto_albums")
    .update({
      title: album.title ?? albumRow.title,
      image_count: total,
      last_synced_at: nowIso,
    })
    .eq("id", albumId);

  return {
    ok: true,
    added: toAdd.length,
    removed: toDelete.length,
    total,
  };
}

/**
 * アルバム削除 (CASCADE で子 category_links も自動消去)。
 */
export async function deleteGphotoAlbumAction(
  albumId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("category_gphoto_albums")
    .delete()
    .eq("id", albumId);
  if (error) {
    return { ok: false, reason: dbError("アルバム削除", error) };
  }
  return { ok: true };
}

/**
 * 軽減表の層タブ (シートの gid 一覧) を登録する (2026-08-30)。
 *
 * 自動検出はシートの公開設定と Google のマークアップに依存して当てに
 * ならなかったため、admin が明示登録できる経路を正とする。空配列を渡すと
 * 登録解除 (= 自動検出に戻る)。
 */
export async function setMitigationSheetTabsAction(
  categoryId: string,
  tabs: Array<{ label: string; gid: string }>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };

  const cleaned: Array<{ label: string; gid: string }> = [];
  const seen = new Set<string>();
  for (const t of tabs) {
    const gid = (t.gid ?? "").trim();
    if (!/^\d+$/.test(gid)) {
      return { ok: false, reason: `gid「${gid}」は数字で指定してください` };
    }
    if (seen.has(gid)) continue;
    seen.add(gid);
    const label = (t.label ?? "").trim().slice(0, 40);
    cleaned.push({ label, gid });
  }
  if (cleaned.length > 20) {
    return { ok: false, reason: "層タブは 20 件までです" };
  }

  const supabase = await createClient();
  const { data: updated, error } = await supabase
    .from("categories")
    .update({
      mitigation_sheet_tabs:
        cleaned.length > 0 ? JSON.stringify(cleaned) : null,
    })
    .eq("id", categoryId)
    .select("id");
  if (error) return { ok: false, reason: dbError("層タブ保存", error) };
  if (!updated || updated.length === 0) {
    return { ok: false, reason: noPermissionError("update") };
  }
  try {
    revalidatePath("/category", "layout");
  } catch {
    // best-effort
  }
  return { ok: true };
}

/**
 * 軽減表の列名 (チェックボックス列) を登録する (2026-08-30 実機報告)。
 *
 * 見出しがアイコン画像の列は CSV に文字が 1 つも出ないため、自動では
 * 名前の付けようが無い。admin が付けた名前を gid ごとに保存する。
 * 空文字を渡した列は登録解除。
 */
export async function setMitigationColumnLabelsAction(
  categoryId: string,
  gid: string,
  labels: Record<string, string>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const { data: current } = await supabase
    .from("categories")
    .select("mitigation_column_labels")
    .eq("id", categoryId)
    .maybeSingle();

  let all: Record<string, Record<string, string>> = {};
  const raw = (current as { mitigation_column_labels?: string | null } | null)
    ?.mitigation_column_labels;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        all = parsed as Record<string, Record<string, string>>;
      }
    } catch {
      // 壊れていたら作り直す (表示側も壊れた JSON は無視する)。
    }
  }

  const cleaned: Record<string, string> = {};
  for (const [col, label] of Object.entries(labels)) {
    const idx = Number.parseInt(col, 10);
    const name = label.trim().slice(0, 40);
    if (!Number.isInteger(idx) || idx < 0 || !name) continue;
    cleaned[String(idx)] = name;
  }
  const key = /^\d+$/.test(gid) ? gid : "";
  if (Object.keys(cleaned).length > 0) all[key] = cleaned;
  else delete all[key];

  const { data: updated, error } = await supabase
    .from("categories")
    .update({
      mitigation_column_labels:
        Object.keys(all).length > 0 ? JSON.stringify(all) : null,
    })
    .eq("id", categoryId)
    .select("id");
  if (error) return { ok: false, reason: dbError("列名の保存", error) };
  if (!updated || updated.length === 0) {
    return { ok: false, reason: noPermissionError("update") };
  }
  try {
    revalidatePath("/category", "layout");
  } catch {
    // best-effort
  }
  return { ok: true };
}

/**
 * 軽減表のアビリティ列をアイコン画像から割り出す (2026-08-30)。
 *
 * CSV には画像が出ないため、シートの HTML ビューから列 → アイコン URL を
 * 取り、公式ジョブガイドのアクションアイコンと突き合わせて名前を推測する。
 * 名前が引けなくてもアイコン自体は返すので、設定画面で目視して名前を
 * 付けられる (この機能は入力補助であって、依存先ではない)。
 */
export async function detectMitigationIconsAction(
  categoryId: string,
  gid: string,
  checkColumns: number[],
  /** 人が選び直したアイコン行 (`シート名\u0000行`)。null なら自動選択。 */
  pick: string | null,
): Promise<MitigationIconResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return { ok: false, reason: "ADMIN ロールが必要です", diagnostics: [] };
  }
  const supabase = await createClient();
  const { data } = await supabase
    .from("categories")
    .select("mitigation_sheet_url")
    .eq("id", categoryId)
    .maybeSingle();
  const sheetUrl = (data as { mitigation_sheet_url?: string | null } | null)
    ?.mitigation_sheet_url;
  return detectMitigationIcons(
    sheetUrl,
    /^\d+$/.test(gid) ? gid : null,
    checkColumns.filter((n) => Number.isInteger(n) && n >= 0).slice(0, 400),
    typeof pick === "string" && pick.length <= 200 ? pick : null,
  );
}
