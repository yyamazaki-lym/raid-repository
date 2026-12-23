import "server-only";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { fetchSheetTable } from "./sheet-table";
import { getScheduleSourceMode } from "@/lib/schedule/source-mode";
import { MAX_FIGHTS, fetchAllCategoryFightRows } from "@/lib/supabase/fflogs-fights";
import { isProgressModel, resolveProgressModel } from "@/lib/content-model";
import { duplicatePulls, pullKey } from "@/lib/fflogs-duplicate-pulls";
import {
  asDeathEvents,
  asPhaseTransitions,
  deathAbilityLabel,
  phaseAt,
  summarizeWipe,
} from "@/lib/fflogs-fight-detail";
import { buildFloorMap, filterToFloorCluster, normalizePercentage } from "@/lib/fflogs-progress";
import { buildFflogsReportUrl } from "@/lib/fflogs-url";
import { isDiscardTag } from "@/lib/logs/pull-note-tags";

/**
 * 外部連携の読み取りデータ取得層。REST (`/api/v1/*`) と MCP
 * (`/api/mcp`) の両方がここを呼ぶ。認可は呼び出し側
 * (`authorizeReadApi`) で済ませた前提で service role で読む
 * (admin export と同じ流儀)。ここでは書き込みは一切しない
 * (メモ書き込みは `/api/v1/memos` 側)。
 *
 * 軽減表・ロットの実運用の正は Google Sheets なので、カテゴリに
 * シート URL があれば CSV テーブルも併記する (DB テーブル分は従来通り)。
 */

type Row = Record<string, unknown>;

export type PageParams = { limit: number; offset: number };

export function parsePageParams(params: URLSearchParams): PageParams {
  const limitRaw = Number(params.get("limit") ?? 50);
  const offsetRaw = Number(params.get("offset") ?? 0);
  return {
    limit: Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50,
    offset: Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0,
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function validDate(value: string | null): string | null {
  return value && DATE_RE.test(value) ? value : null;
}

async function categoryIdBySlug(slug: string | null): Promise<string | null | undefined> {
  if (!slug) return undefined; // フィルタなし
  const supabase = createSupabaseServiceRoleClient();
  const { data } = await supabase.from("categories").select("id").eq("slug", slug).maybeSingle();
  return (data?.id as string | undefined) ?? null; // null = 該当なし
}

type CategoryRow = {
  id: string;
  slug: string;
  name: string;
  mitigation_sheet_url: string | null;
  loot_sheet_url: string | null;
};

/** シート URL 付きカテゴリ一覧 (slug 指定時はその 1 件、該当なしは null)。 */
async function categoriesWithSheets(
  slug: string | null,
): Promise<CategoryRow[] | null> {
  const supabase = createSupabaseServiceRoleClient();
  let query = supabase
    .from("categories")
    .select("id, slug, name, mitigation_sheet_url, loot_sheet_url")
    .order("sort_order", { ascending: true });
  if (slug) query = query.eq("slug", slug);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as CategoryRow[];
  if (slug && rows.length === 0) return null;
  return rows;
}

/** シート CSV テーブルの上限行数 (応答肥大の歯止め。超過分は truncated)。 */
const SHEET_ROW_LIMIT = 2000;

/**
 * カテゴリのシート URL から CSV テーブルを取得する。
 * URL が無いカテゴリは含めない。取得失敗は error 理由付きで返す
 * (DB 分の応答は止めない)。
 */
async function sheetTablesFor(
  categories: CategoryRow[],
  urlOf: (c: CategoryRow) => string | null,
) {
  const targets = categories.filter((c) => (urlOf(c) ?? "").trim() !== "");
  return Promise.all(
    targets.map(async (c) => {
      const base = {
        category: { slug: c.slug, name: c.name },
        source: "google-sheet" as const,
      };
      const result = await fetchSheetTable(urlOf(c));
      if (!result.ok) {
        return { ...base, headers: [] as string[], rows: [] as string[][], error: result.reason };
      }
      const { headers, rows } = result.table;
      return {
        ...base,
        headers,
        rows: rows.slice(0, SHEET_ROW_LIMIT),
        rowCount: rows.length,
        truncated: rows.length > SHEET_ROW_LIMIT,
        error: null as string | null,
      };
    }),
  );
}

export async function listCategories() {
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("categories")
    .select("id, slug, name, status, sort_order, updated_at")
    .order("sort_order", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

type FightRow = {
  report_code: string;
  fight_id: number;
  category_id: string | null;
  session_date: string | null;
  kill: boolean;
  fight_percentage: number | null;
  last_phase: number | null;
  start_ms: number;
  end_ms: number;
};

export type PracticeSession = {
  sessionDate: string;
  categoryId: string | null;
  pulls: number;
  kills: number;
  bestLastPhase: number | null;
  bestFightPercentage: number | null;
  totalMinutes: number;
  /** フェーズ別の到達プル数。キーはフェーズ番号で、そのフェーズ以上に到達したプル数を数える。 */
  phaseReachCounts: Record<string, number>;
};

/** 日ごとの集計に要る列 (pull の鍵は、数えない pull を外すのに使う)。 */
const SESSION_FIGHT_COLUMNS =
  "report_code, fight_id, category_id, session_date, kill, fight_percentage, last_phase, start_ms, end_ms";
/** 死亡の集計に要る列。 */
const DEATH_FIGHT_COLUMNS = "report_code, fight_id, session_date, death_events";
/** 日ごとの集計の読み取りの 1 ページ (PostgREST の既定の 1 回の上限と同じ)。 */
const SESSION_FIGHT_PAGE_SIZE = 1000;
/** 進捗サマリーの「直近」の練習回数 (日ごとの一覧と死亡の集計で同じ)。 */
const RECENT_SESSION_COUNT = 10;

/**
 * 練習日のある pull を、絞り込みに当たる分だけ全部読む (2026-12-22)。
 * 日ごとの集計と、直近の死亡の集計 (2026-12-23 から) で使う。
 *
 * PostgREST は 1 回 1000 行までしか返さない。前は `.limit(5000)` で 1 回だけ
 * 読んでいて、練習日のある pull が 1000 本を超えると古い日が集計から落ちていた
 * (画面の側は 2026-09-07 に同じ形を直してある = `fetchAllCategoryFightRows`)。
 * 1 ページ目で件数を取り、残りのページは並べて読む。
 *
 * 欠けた数字を、正しい数字と同じ形で返さない:
 * - どのページの失敗も失敗で返す (読めた分だけで数えない)。件数が取れない・
 *   読んでいる間に行が減ったときも同じ
 * - `MAX_FIGHTS` を超える量は読まずに断る (呼ぶ側が `from` / `to` か
 *   コンテンツで絞る)
 *
 * 並びは、練習日の後ろに pull の鍵まで付ける (同じ日の pull が何十本もあるので、
 * 日付だけではページの境目で行がずれ、同じ行を 2 回読んだり抜かしたりする)。
 * 返す行の順もこれで決まる: 同じ日に 2 つのコンテンツがあるときは、その日の
 * 最後の pull が新しい方が先 (前は DB の返す順のままで、決まっていなかった)。
 */
async function fetchSessionFightRows<T = FightRow>(
  filter: {
    from: string | null;
    to: string | null;
    categoryId: string | undefined;
  },
  columns: string = SESSION_FIGHT_COLUMNS,
): Promise<T[]> {
  const supabase = createSupabaseServiceRoleClient();
  const fetchPage = (from: number, to: number, withCount: boolean) => {
    let query = supabase
      .from("fflogs_fights")
      .select(columns, withCount ? { count: "exact" } : undefined)
      .not("session_date", "is", null)
      .order("session_date", { ascending: false })
      .order("start_ms", { ascending: false })
      .order("fight_id", { ascending: false })
      .order("report_code", { ascending: true })
      .range(from, to);
    if (filter.from) query = query.gte("session_date", filter.from);
    if (filter.to) query = query.lte("session_date", filter.to);
    if (filter.categoryId) query = query.eq("category_id", filter.categoryId);
    return query;
  };

  const first = await fetchPage(0, SESSION_FIGHT_PAGE_SIZE - 1, true);
  if (first.error) throw new Error(first.error.message);
  if (typeof first.count !== "number") throw new Error("practice sessions count unavailable");
  const total = first.count;
  if (total > MAX_FIGHTS) {
    throw new Error("too many pulls to aggregate; narrow the range with from/to or category");
  }
  const rows = (first.data ?? []) as unknown as T[];
  const starts: number[] = [];
  for (let from = SESSION_FIGHT_PAGE_SIZE; from < total; from += SESSION_FIGHT_PAGE_SIZE) starts.push(from);
  const pages = await Promise.all(
    starts.map((from) => fetchPage(from, Math.min(from + SESSION_FIGHT_PAGE_SIZE, total) - 1, false)),
  );
  for (const page of pages) {
    if (page.error) throw new Error(page.error.message);
    rows.push(...((page.data ?? []) as unknown as T[]));
  }
  if (rows.length < total) throw new Error("practice sessions read was incomplete");
  return rows;
}

/**
 * 練習セッション一覧。fflogs_fights を日付×カテゴリで集計する。
 *
 * 絞り込みに当たる pull は全部読む (`fetchSessionFightRows`。2026-12-22 より前は
 * 新しい 1000 本だけを数えていた)。
 *
 * **別のログと同じ pull (同じ夜を 2 人が上げた分) は 1 本に数える** (2026-12-22)。
 * 画面の集計と同じ決め方。前は行のまま数えていて、そういう夜は pull 数・討伐数・
 * 戦闘時間・フェーズ別の到達数が 2 重になっていた。
 *
 * **同じレポートに混ざった別のコンテンツの pull は数えない** (2026-12-23。
 * 層で管理するコンテンツだけ。画面と同じ `filterToFloorCluster`)。`listPulls` の
 * `duplicateOf` が null で `otherContent` が true でない行と、同じ数になる。
 *
 * 数える pull が 1 本も無い日は、行を作らない (2 本のログで練習日が違うときの
 * 数えない側の日や、別のコンテンツの pull しか無い日。画面も練習日数に数えない)。
 *
 * `knownUncounted` は、呼ぶ側が同じコンテンツの「数えない pull」をもう読んで
 * いるとき (`getProgressSummary`)。無ければここで読む。
 */
export async function listPracticeSessions(
  input: {
    from: string | null;
    to: string | null;
    categorySlug: string | null;
    page: PageParams;
  },
  knownUncounted?: ReadonlySet<string>,
): Promise<{ sessions: PracticeSession[]; total: number }> {
  const categoryId = await categoryIdBySlug(input.categorySlug);
  if (categoryId === null) return { sessions: [], total: 0 };
  const rows = await fetchSessionFightRows({ from: input.from, to: input.to, categoryId });
  // 数えない pull の判定は、日付で絞った行ではなくコンテンツの全部の pull で決める
  // (数える側はレポートごとの pull 数、層はどの戦闘が多いかで決まる)。
  const uncounted =
    knownUncounted ??
    (await uncountedPullKeys([
      ...new Set(rows.map((r) => r.category_id).filter((v): v is string => typeof v === "string")),
    ]));

  const byKey = new Map<string, PracticeSession>();
  for (const row of rows) {
    if (!row.session_date) continue;
    // 別のログと同じ pull の数えない側か、混ざった別のコンテンツの pull。
    if (uncounted.has(pullKey({ reportCode: row.report_code, fightId: Number(row.fight_id) }))) continue;
    const key = `${row.session_date}|${row.category_id ?? ""}`;
    let session = byKey.get(key);
    if (!session) {
      session = {
        sessionDate: row.session_date,
        categoryId: row.category_id,
        pulls: 0,
        kills: 0,
        bestLastPhase: null,
        bestFightPercentage: null,
        totalMinutes: 0,
        phaseReachCounts: {},
      };
      byKey.set(key, session);
    }
    session.pulls += 1;
    if (row.kill) session.kills += 1;
    if (row.last_phase != null) {
      session.bestLastPhase = Math.max(session.bestLastPhase ?? 0, row.last_phase);
      for (let phase = 1; phase <= row.last_phase; phase += 1) {
        const key = String(phase);
        session.phaseReachCounts[key] = (session.phaseReachCounts[key] ?? 0) + 1;
      }
    }
    // 100 倍の値で入っている行があるので、比べる前に `pulls` と同じ 0〜100 に直す
    // (直さずに比べると、34.21% の 3421 が 60% より浅いことになる)。
    const percentage = normalizePercentage(numberOrNull(row.fight_percentage));
    if (percentage !== null) {
      session.bestFightPercentage =
        session.bestFightPercentage == null
          ? percentage
          : Math.min(session.bestFightPercentage, percentage);
    }
    session.totalMinutes += Math.max(0, (row.end_ms - row.start_ms) / 60000);
  }
  const all = [...byKey.values()]
    .map((s) => ({ ...s, totalMinutes: Math.round(s.totalMinutes) }))
    .sort((a, b) => b.sessionDate.localeCompare(a.sessionDate));
  return {
    sessions: all.slice(input.page.offset, input.page.offset + input.page.limit),
    total: all.length,
  };
}

type DeathEvent = { job?: unknown; ability?: unknown; ja?: unknown };

/**
 * 直近セッション群の死亡イベント集計 (ジョブ別・致命技別)。
 * death_events はプレイヤー名を持たない設計なので、ここでも
 * ジョブと技名の集計だけを返す (個人の特定・序列化はしない)。
 *
 * 数えない pull (`uncounted`。別のログと同じ pull の数えない側と、混ざった別の
 * コンテンツの pull) は、日の数にも pull 数にも死亡の数にも入れない
 * (2026-12-22。前は同じ死亡を 2 回数えていた)。
 *
 * `dates` は集計する練習日 (新しい順)。日ごとの集計で決まった直近の日を渡す。
 * その範囲の pull は全部読む (2026-12-23。前は新しい 1000 本から日を拾って
 * いて、直近 10 回が 1000 本を超えると古い方の回が欠けていた)。
 */
async function recentDeathSummary(
  categoryId: string,
  uncounted: ReadonlySet<string>,
  dates: readonly string[],
) {
  const rows = dates.length
    ? (
        await fetchSessionFightRows<{
          report_code: string;
          fight_id: number;
          session_date: string;
          death_events: unknown;
        }>({ from: dates[dates.length - 1], to: dates[0], categoryId }, DEATH_FIGHT_COLUMNS)
      ).filter(
        (r) => !uncounted.has(pullKey({ reportCode: r.report_code, fightId: Number(r.fight_id) })),
      )
    : [];
  const target = new Set(dates);
  const byJob = new Map<string, number>();
  const byAbility = new Map<string, number>();
  let pulls = 0;
  let totalDeaths = 0;
  for (const r of rows) {
    if (!target.has(r.session_date)) continue;
    pulls += 1;
    if (!Array.isArray(r.death_events)) continue;
    for (const ev of r.death_events as DeathEvent[]) {
      totalDeaths += 1;
      const job = typeof ev.job === "string" && ev.job ? ev.job : "(unknown)";
      byJob.set(job, (byJob.get(job) ?? 0) + 1);
      const ability =
        typeof ev.ja === "string" && ev.ja
          ? ev.ja
          : typeof ev.ability === "string" && ev.ability
            ? ev.ability
            : "(unknown)";
      byAbility.set(ability, (byAbility.get(ability) ?? 0) + 1);
    }
  }
  const top = (m: Map<string, number>, key: string) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 20)
      .map(([name, count]) => ({ [key]: name, count }));
  return {
    sessionCount: dates.length,
    from: dates.length ? dates[dates.length - 1] : null,
    to: dates.length ? dates[0] : null,
    pulls,
    totalDeaths,
    byJob: top(byJob, "job"),
    byAbility: top(byAbility, "ability"),
  };
}

/** カテゴリ別の攻略進捗サマリー。 */
export async function getProgressSummary(categorySlug: string | null) {
  const categories = await listCategories();
  const targets = categorySlug ? categories.filter((c: Row) => c.slug === categorySlug) : categories;
  const summaries = [];
  for (const category of targets) {
    // 数えない pull の判定はコンテンツごとに 1 回だけ読み、日ごとの集計と死亡の集計で使い回す。
    const uncounted = await uncountedPullKeys([category.id as string]);
    const { sessions, total } = await listPracticeSessions(
      {
        from: null,
        to: null,
        categorySlug: category.slug as string,
        // pull 数・討伐数は全部の日を足す (2026-12-23。前は新しい 200 日ぶんだけで、
        // 全部の日を数える sessionCount と食い違っていた)。
        page: { limit: Infinity, offset: 0 },
      },
      uncounted,
    );
    const recentSessions = sessions.slice(0, RECENT_SESSION_COUNT);
    const pulls = sessions.reduce((sum, s) => sum + s.pulls, 0);
    const kills = sessions.reduce((sum, s) => sum + s.kills, 0);
    const bestPhase = sessions.reduce<number | null>(
      (best, s) => (s.bestLastPhase == null ? best : Math.max(best ?? 0, s.bestLastPhase)),
      null,
    );
    const bestPct = sessions.reduce<number | null>(
      (best, s) =>
        s.bestFightPercentage == null ? best : Math.min(best ?? Infinity, s.bestFightPercentage),
      null,
    );
    summaries.push({
      category: { slug: category.slug, name: category.name, status: category.status },
      sessionCount: total,
      pulls,
      kills,
      bestLastPhase: bestPhase,
      bestFightPercentage: bestPct === Infinity ? null : bestPct,
      lastSessionDate: sessions[0]?.sessionDate ?? null,
      recentSessions,
      // 直近 10 セッションの死亡集計 (ジョブ別・致命技別、名前なし)。
      recentDeaths: await recentDeathSummary(
        category.id as string,
        uncounted,
        recentSessions.map((s) => s.sessionDate),
      ),
    });
  }
  return summaries;
}

/** pull の中の時刻 (ms) → 秒 (0.1 秒きざみ)。 */
const msToSeconds = (ms: number): number => Math.round(ms / 100) / 10;

/** DB の数値列 (numeric / bigint は文字列で来ることがある) → number。 */
function numberOrNull(v: unknown): number | null {
  const n =
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** epoch ms → ISO 8601 (UTC)。日付にならない値は null (toISOString は範囲外で投げる)。 */
function isoOrNull(ms: number | null): string | null {
  if (ms === null) return null;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * pull 1 本の返却形 (`listPulls`)。
 *
 * ⚠ **プレイヤー名・Discord ID・個人の注釈 (`scope='self'`) は持たない。**
 * 死亡は「どのジョブが何の技で落ちたか」だけで、誰が落ちたかは DB にも無い
 * (`fflogs-fight-detail.ts` の設計)。欄を足すときは `docs/muse-integration.md`
 * の「セキュリティ上の注意」を見て、出してよい値かを確かめる。
 */
export type PullRecord = {
  reportCode: string;
  fightId: number;
  /** その pull を FFLogs で開く URL。 */
  fflogsUrl: string;
  sessionDate: string | null;
  category: { slug: string; name: string } | null;
  /** FFLogs の戦闘名 (ボス名)。 */
  name: string | null;
  encounterId: number | null;
  /** pull の開始 (ISO 8601、UTC)。 */
  startedAt: string | null;
  durationSeconds: number;
  kill: boolean;
  lastPhase: number | null;
  /** 終了時点のボスの残り HP (0-100)。小さいほど深い。kill は 0。 */
  fightPercentage: number | null;
  /** PT 合計の DPS (個人の内訳は持たない)。未取得は null。 */
  partyDps: number | null;
  deaths: number | null;
  /** 死亡の時系列。未取得は null、0 件は空の配列。 */
  deathEvents:
    | { tSeconds: number; job: string | null; ability: string | null; phase: number | null }[]
    | null;
  /** フェーズの切り替わり。取れていない pull は null。 */
  phaseTransitions: { id: number; tSeconds: number }[] | null;
  /**
   * ワイプ原因の要約 (画面の「崩れ方」と同じ決め方: 最初の死亡と、そこから
   * 10 秒以内の死亡数)。kill・死亡 0・未取得は null。
   */
  wipe: {
    tSeconds: number;
    job: string | null;
    ability: string | null;
    cluster: number;
    total: number;
    phase: number | null;
  } | null;
  /**
   * チーム共有のミス注釈 (タグの id と一言)。個人の注釈は入らない。
   * 注釈を読む範囲 (`read:docs`) が無いキーには null (注釈の表を読まない)。
   */
  teamNotes: { tag: string; note: string | null }[] | null;
  /**
   * 「数えない」(捨て・リセット) の印がチームで付いた pull か。注釈の表から
   * 出す値なので、注釈を読む範囲が無いキーには null。
   */
  discarded: boolean | null;
  /**
   * 別のログと同じ pull で、集計に数えない側のとき、数える側の pull。
   * 同じ夜を 2 人が上げると同じ pull が 2 行になる (`fflogs-duplicate-pulls.ts`)。
   */
  duplicateOf: { reportCode: string; fightId: number } | null;
  /**
   * 同じレポートに混ざった、別のコンテンツの pull か (画面の練習ログと集計の口は
   * 数えない)。絶は層で分けないので、いつも false。判定を読めないときと、
   * コンテンツ未割り当ての pull は null (判定していない)。
   */
  otherContent: boolean | null;
};

const PULL_COLUMNS =
  "report_code, fight_id, category_id, session_date, name, kill, fight_percentage, last_phase, encounter_id, party_dps, deaths, death_events, phase_transitions, start_ms, end_ms";
/** 数えない pull の判定に要る列だけ (`fflogs-duplicate-pulls.ts` の `DuplicateCheckFight`)。 */
const DUPLICATE_CHECK_COLUMNS = "report_code, fight_id, encounter_id, start_ms, end_ms";
/** 注釈の読み取りの 1 ページ (PostgREST の既定の 1 回の上限と同じ)。 */
const PULL_NOTE_PAGE_SIZE = 1000;
/**
 * 注釈を読むページの上限。チームの注釈は pull 1 本につきタグ 1 個 1 行で、
 * 1 回の応答は pull 200 本までなので、ふつうは 1〜3 ページで読み切る。
 * 上限のページまで全部埋まっていたら、続きがあるかもしれないので
 * `teamNotesTruncated` を立てる。
 */
const PULL_NOTE_MAX_PAGES = 10;

/**
 * 表示している pull に付いたチーム共有の注釈を読み切る。
 *
 * ⚠ `scope='team'` で絞る (個人の注釈は返さない)。選ぶ列にも、付けた人・
 * 対象の人の ID (`created_by_id` / `discord_user_id`) を入れない。
 * ⚠ 1 回の照会は 1000 行までしか返らないので、ページを送って読み切る
 * (2026-12-14 に別の読み取りで、1000 件を超えた分が黙って落ちていた)。
 */
async function teamNotesForPulls(
  reportCodes: string[],
  fightIds: number[],
): Promise<{ notes: Map<string, { tag: string; note: string | null }[]>; truncated: boolean }> {
  const notes = new Map<string, { tag: string; note: string | null }[]>();
  if (reportCodes.length === 0) return { notes, truncated: false };
  const supabase = createSupabaseServiceRoleClient();
  let truncated = false;
  for (let page = 0; ; page += 1) {
    if (page >= PULL_NOTE_MAX_PAGES) {
      truncated = true;
      break;
    }
    const from = page * PULL_NOTE_PAGE_SIZE;
    const { data, error } = await supabase
      .from("fflogs_pull_notes")
      .select("report_code, fight_id, tag, note")
      .eq("scope", "team")
      .in("report_code", reportCodes)
      .in("fight_id", fightIds)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PULL_NOTE_PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const got = (data ?? []) as Row[];
    for (const n of got) {
      const tag = typeof n.tag === "string" ? n.tag.trim() : "";
      if (!tag) continue;
      const key = `${n.report_code as string}:${Number(n.fight_id)}`;
      const text = typeof n.note === "string" ? n.note.trim() : "";
      const list = notes.get(key);
      const item = { tag, note: text || null };
      if (list) list.push(item);
      else notes.set(key, [item]);
    }
    if (got.length < PULL_NOTE_PAGE_SIZE) break;
  }
  return { notes, truncated };
}

/** 集計に数えない pull の判定 (`pullChecksForCategories`)。鍵は `pullKey`。 */
type PullChecks = {
  /** 別のログと同じ pull: 数えない側 → 数える側。 */
  duplicateOf: Map<string, string>;
  /** 同じレポートに混ざった、別のコンテンツの pull。 */
  otherContent: Set<string>;
};

/**
 * 集計に数えない pull (別のログと同じ pull・混ざった別のコンテンツの pull) を、
 * コンテンツごとに出す。
 *
 * 画面 (練習ログ) と同じ決め方: 層で管理するコンテンツ (零式など) は層の
 * クラスタの外の戦闘を外し (`filterToFloorCluster`。絶はフェーズ管理なので
 * 外さない)、残りに `duplicatePulls` を掛ける (2026-12-23。前は外していなくて、
 * 外部連携の集計だけ混ざった分が多かった)。
 *
 * どちらの判定も、そのコンテンツの全部の pull で決まる (層はどの戦闘が多いか、
 * 数える側はレポートごとの pull 数) ので、返すページの行だけでは決められない。
 * 読めなかったコンテンツがあれば null (`listPulls` は `duplicatesChecked: false`
 * で返し、集計の口は失敗で返す)。途中のページだけ読めなかったとき (行が件数に
 * 足りない) も null にする — 一部の行だけで決めると、数える側が入れ替わったり、
 * 印が抜けたりする。
 *
 * 外した側の中でも同じ pull の印は付ける (`listPulls` の `duplicateOf` が、
 * 別のコンテンツの行でも今までどおり分かるように)。
 */
async function pullChecksForCategories(categoryIds: string[]): Promise<PullChecks | null> {
  const out: PullChecks = { duplicateOf: new Map(), otherContent: new Set() };
  if (categoryIds.length === 0) return out;
  const supabase = createSupabaseServiceRoleClient();
  const [models, perCategory] = await Promise.all([
    supabase.from("categories").select("id, name, progress_model").in("id", categoryIds),
    Promise.all(
      categoryIds.map((id) => fetchAllCategoryFightRows(supabase, DUPLICATE_CHECK_COLUMNS, id)),
    ),
  ]);
  if (models.error) {
    console.warn("[read-api] category model fetch failed:", models.error.message);
    return null;
  }
  const modelById = new Map(((models.data ?? []) as Row[]).map((c) => [c.id as string, c]));
  for (const [i, paged] of perCategory.entries()) {
    // 名前と進行モデルが分からなければ、層で管理するかを決められない。
    const category = modelById.get(categoryIds[i]!);
    if (!category) return null;
    if (!paged) return null;
    if (paged.rows.length < Math.min(paged.count ?? paged.rows.length, MAX_FIGHTS)) return null;
    const fights = paged.rows.map((r) => ({
      reportCode: r.report_code as string,
      fightId: Number(r.fight_id),
      encounterId: numberOrNull(r.encounter_id),
      startMs: Number(r.start_ms),
      endMs: Number(r.end_ms),
    }));
    const model = isProgressModel(category.progress_model) ? category.progress_model : null;
    const phases = resolveProgressModel(model, (category.name as string) ?? "") === "phases";
    const tier = phases ? fights : filterToFloorCluster(fights, buildFloorMap(fights));
    const inTier = new Set(tier.map(pullKey));
    const others = fights.filter((f) => !inTier.has(pullKey(f)));
    for (const f of others) out.otherContent.add(pullKey(f));
    for (const group of [tier, others]) {
      for (const [dup, counted] of duplicatePulls(group)) out.duplicateOf.set(dup, counted);
    }
  }
  return out;
}

/**
 * 集計に数えない pull (別のログと同じ pull の数えない側と、混ざった別の
 * コンテンツの pull) の鍵 (`pullKey`)。
 *
 * 集計の口 (`listPracticeSessions` / `getProgressSummary`) が使う。判定を
 * 読めなければ投げる — 2 重に数えた数字を、正しい数字と同じ形で返さない
 * (pull そのものの読み取りの失敗と同じく、呼ぶ側には失敗で返る)。
 * コンテンツ未割り当ての pull (`category_id` が null) は、比べる相手を
 * コンテンツで決められないので判定しない (画面にも出ない pull)。
 */
async function uncountedPullKeys(categoryIds: string[]): Promise<Set<string>> {
  if (categoryIds.length === 0) return new Set();
  const checks = await pullChecksForCategories(categoryIds);
  if (!checks) throw new Error("duplicate pull check failed");
  return new Set([...checks.duplicateOf.keys(), ...checks.otherContent]);
}

/**
 * pull ごとの練習ログ (`fflogs_fights` の 1 行 = 1 pull)。新しい pull が先。
 *
 * `listPracticeSessions` が日ごとの集計を返すのに対し、こちらは 1 本ずつの
 * 中身 (戦闘時間・到達フェーズ・残り HP・死亡の時系列・フェーズの切り替わり・
 * チーム共有の注釈) を返す。外の AI が「どのフェーズの何の技で崩れているか」
 * を pull 単位で読めるようにするための口。
 *
 * - `date` (1 日) を渡すとその日だけ。無ければ `from` / `to` の範囲
 * - 行は `fflogs_fights` のまま返す。別のログと同じ pull は 2 行とも返し、
 *   数えない側に `duplicateOf` を付ける。混ざった別のコンテンツの pull も返し、
 *   `otherContent` を true にする (集計の口は、どちらの印も無い行だけを数える。
 *   `practice-sessions` の pulls は、練習日のある印の無い行の数と同じ)
 * - プレイヤー名・Discord ID・個人の注釈は返さない (`PullRecord` の注記)
 *
 * ⚠ **チーム共有の注釈は `includeTeamNotes` のときだけ読む。** 注釈は今まで
 * `read:docs` の範囲 (`searchDocs` の `pullNotes`) でだけ読めた。この口は
 * `read:practice` なので、呼び出し側 (REST / MCP) が「キーに `read:docs` も
 * あるか」を渡す。無いキーには注釈の表を読まず、`teamNotes` と `discarded` を
 * null で返す (練習ログだけを許したキーで、人が書いた一言まで読めないように)。
 */
export async function listPulls(input: {
  categorySlug: string | null;
  date: string | null;
  from: string | null;
  to: string | null;
  page: PageParams;
  /** キーに注釈を読む範囲 (`read:docs`) があるか。 */
  includeTeamNotes: boolean;
}): Promise<{
  pulls: PullRecord[];
  total: number;
  /** 数えない pull の判定ができたか (false のとき `duplicateOf` と `otherContent` は全部 null)。 */
  duplicatesChecked: boolean;
  /** チーム共有の注釈を付けたか (false のとき `teamNotes` / `discarded` は全部 null)。 */
  teamNotesIncluded: boolean;
  /** 注釈が多すぎて読み切れなかったか (ふつうは false)。 */
  teamNotesTruncated: boolean;
}> {
  const empty = {
    pulls: [],
    total: 0,
    duplicatesChecked: true,
    teamNotesIncluded: input.includeTeamNotes,
    teamNotesTruncated: false,
  };
  const categoryId = await categoryIdBySlug(input.categorySlug);
  if (categoryId === null) return empty;
  const supabase = createSupabaseServiceRoleClient();
  let query = supabase
    .from("fflogs_fights")
    .select(PULL_COLUMNS, { count: "exact" })
    // 同じ時刻の pull があってもページの境目で行がずれないよう、鍵まで並べる。
    .order("start_ms", { ascending: false })
    .order("fight_id", { ascending: false })
    .order("report_code", { ascending: true })
    .range(input.page.offset, input.page.offset + input.page.limit - 1);
  if (categoryId) query = query.eq("category_id", categoryId);
  if (input.date) {
    query = query.eq("session_date", input.date);
  } else {
    if (input.from) query = query.gte("session_date", input.from);
    if (input.to) query = query.lte("session_date", input.to);
  }
  const { data, error, count } = await query;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as Row[];
  if (rows.length === 0) return { ...empty, total: count ?? 0 };

  const reportCodes = [...new Set(rows.map((r) => r.report_code as string))];
  const fightIds = [...new Set(rows.map((r) => Number(r.fight_id)))];
  const categoryIds = [
    ...new Set(rows.map((r) => r.category_id).filter((v): v is string => typeof v === "string")),
  ];
  const [categories, teamNotes, checks] = await Promise.all([
    categoryMap(),
    // 注釈を読む範囲が無いキーでは、注釈の表を読まない。
    input.includeTeamNotes ? teamNotesForPulls(reportCodes, fightIds) : null,
    pullChecksForCategories(categoryIds),
  ]);

  const pulls = rows.map((r): PullRecord => {
    const reportCode = r.report_code as string;
    const fightId = Number(r.fight_id);
    const key = pullKey({ reportCode, fightId });
    const startMs = numberOrNull(r.start_ms);
    const endMs = numberOrNull(r.end_ms);
    const kill = r.kill === true;
    const deathEvents = asDeathEvents(r.death_events);
    const transitions = asPhaseTransitions(r.phase_transitions);
    const wipe = summarizeWipe(deathEvents, transitions, kill);
    const notes = teamNotes ? (teamNotes.notes.get(key) ?? []) : null;
    const counted = checks?.duplicateOf.get(key) ?? null;
    const countedSplit = counted ? counted.lastIndexOf(":") : -1;
    return {
      reportCode,
      fightId,
      fflogsUrl: buildFflogsReportUrl(reportCode, fightId),
      sessionDate: (r.session_date as string | null) ?? null,
      category: typeof r.category_id === "string" ? (categories.get(r.category_id) ?? null) : null,
      name: (r.name as string | null) ?? null,
      encounterId: numberOrNull(r.encounter_id),
      startedAt: isoOrNull(startMs),
      durationSeconds:
        startMs === null || endMs === null ? 0 : Math.max(0, Math.round((endMs - startMs) / 1000)),
      kill,
      lastPhase: numberOrNull(r.last_phase),
      // 100 倍の値で入っている環境があるので、画面と同じ直し方で 0-100 にする。
      fightPercentage: normalizePercentage(numberOrNull(r.fight_percentage)),
      partyDps: numberOrNull(r.party_dps),
      deaths: numberOrNull(r.deaths),
      deathEvents:
        deathEvents === null
          ? null
          : [...deathEvents]
              .sort((a, b) => a.t - b.t)
              .map((d) => ({
                tSeconds: msToSeconds(d.t),
                job: d.job,
                // 技名は日本語の名前が解決済みならそれ、無ければ FFLogs が返した名前
                // (`progress-summary` の recentDeaths と同じ選び方)。
                ability: deathAbilityLabel(d, "ja"),
                phase: phaseAt(transitions, d.t),
              })),
      phaseTransitions: transitions
        ? transitions.map((p) => ({ id: p.id, tSeconds: msToSeconds(p.t) }))
        : null,
      wipe: wipe
        ? {
            tSeconds: msToSeconds(wipe.t),
            job: wipe.job,
            ability: deathAbilityLabel(wipe, "ja"),
            cluster: wipe.cluster,
            total: wipe.total,
            phase: wipe.phase,
          }
        : null,
      teamNotes: notes,
      discarded: notes ? notes.some((n) => isDiscardTag(n.tag)) : null,
      duplicateOf:
        counted && countedSplit > 0
          ? {
              reportCode: counted.slice(0, countedSplit),
              fightId: Number(counted.slice(countedSplit + 1)),
            }
          : null,
      otherContent:
        checks && typeof r.category_id === "string" ? checks.otherContent.has(key) : null,
    };
  });
  return {
    pulls,
    total: count ?? pulls.length,
    duplicatesChecked: checks !== null,
    teamNotesIncluded: teamNotes !== null,
    teamNotesTruncated: teamNotes?.truncated ?? false,
  };
}

/**
 * スケジュールと出席。`app_settings.schedule_source_mode` で読む先が変わる。
 * - native: `native_schedule_*` の今後の予定 (from 〜 from+days) と出席。
 * - sync: 未来の予定は外部 (character-sheets) 側にあり DB に無いため、
 *   `schedule_past_sessions` の直近の過去セッションと出欠スナップショットを返す。
 * - disabled: どちらも返さない。
 * 応答の `sourceMode` でどちらを読んだか分かる。
 */
export async function getSchedule(input: { from: string | null; days: number }) {
  const supabase = createSupabaseServiceRoleClient();
  const from = input.from ?? new Date().toISOString().slice(0, 10);
  const toDate = new Date(`${from}T00:00:00Z`);
  toDate.setUTCDate(toDate.getUTCDate() + Math.min(180, Math.max(1, input.days)));
  const to = toDate.toISOString().slice(0, 10);
  const sourceMode = await getScheduleSourceMode();

  if (sourceMode === "sync") {
    // 直近 60 件の過去セッション (to 以前、新しい順に取って時系列へ戻す)。
    const { data: past, error } = await supabase
      .from("schedule_past_sessions")
      .select("raw_date, parsed_date, start_time, end_time, day_of_week, source, attendances, user_names")
      .lte("parsed_date", `${to}T23:59:59Z`)
      .order("parsed_date", { ascending: false })
      .limit(60);
    if (error) throw new Error(error.message);
    const pastSessions = ((past ?? []) as Row[]).reverse().map((row) => {
      const map =
        row.attendances && typeof row.attendances === "object"
          ? (row.attendances as Record<string, unknown>)
          : {};
      const names = Array.isArray(row.user_names)
        ? (row.user_names as string[])
        : Object.keys(map);
      return {
        rawDate: row.raw_date,
        parsedDate: row.parsed_date,
        startTime: row.start_time,
        endTime: row.end_time,
        dayOfWeek: row.day_of_week,
        source: row.source,
        attendances: names.map((name) => ({
          displayName: name,
          symbol: typeof map[name] === "string" ? map[name] : null,
        })),
      };
    });
    return { from, to, sourceMode, sessions: [], pastSessions };
  }

  if (sourceMode === "disabled") {
    return { from, to, sourceMode, sessions: [], pastSessions: [] };
  }

  const { data: sessions, error } = await supabase
    .from("native_schedule_sessions")
    .select("id, raw_date, parsed_date, start_time, end_time, day_of_week, status, note")
    .gte("parsed_date", `${from}T00:00:00Z`)
    .lte("parsed_date", `${to}T23:59:59Z`)
    .order("parsed_date", { ascending: true })
    .limit(200);
  if (error) throw new Error(error.message);
  const ids = ((sessions ?? []) as Row[]).map((s) => s.id as string);
  const [attendances, members] = await Promise.all([
    ids.length
      ? supabase
          .from("native_schedule_attendances")
          .select("session_id, discord_user_id, symbol, comment")
          .in("session_id", ids)
      : Promise.resolve({ data: [], error: null }),
    supabase
      .from("native_schedule_members")
      .select("discord_user_id, display_name, is_active")
      .order("sort_order", { ascending: true }),
  ]);
  if (attendances.error) throw new Error(attendances.error.message);
  if (members.error) throw new Error(members.error.message);
  const nameById = new Map(
    ((members.data ?? []) as Row[]).map((m) => [m.discord_user_id as string, m.display_name as string]),
  );
  return {
    from,
    to,
    sourceMode,
    pastSessions: [],
    sessions: ((sessions ?? []) as Row[]).map((s) => ({
      ...s,
      attendances: ((attendances.data ?? []) as Row[])
        .filter((a) => a.session_id === s.id)
        .map((a: Row) => ({
          displayName: nameById.get(a.discord_user_id as string) ?? null,
          symbol: a.symbol,
          comment: a.comment,
        })),
    })),
  };
}

/**
 * 軽減表。DB テーブル分 (`sheets`、フェーズ → エントリ) に加え、
 * カテゴリに `mitigation_sheet_url` があれば Google Sheets の CSV
 * テーブル (`sheetTables`、source: "google-sheet") も返す。
 * 実運用の正はシート側。
 */
export async function getMitigationSheet(categorySlug: string | null) {
  const categories = await categoriesWithSheets(categorySlug);
  if (categories === null) return { sheets: [], sheetTables: [] };
  const categoryId = categorySlug ? categories[0].id : undefined;
  const supabase = createSupabaseServiceRoleClient();
  let phaseQuery = supabase
    .from("mitigation_phases")
    .select("id, category_id, name, sort_order")
    .order("sort_order", { ascending: true })
    .limit(500);
  if (categoryId) phaseQuery = phaseQuery.eq("category_id", categoryId);
  const { data: phases, error } = await phaseQuery;
  if (error) throw new Error(error.message);
  const phaseIds = ((phases ?? []) as Row[]).map((p) => p.id as string);
  const { data: entries, error: entryError } = phaseIds.length
    ? await supabase
        .from("mitigation_entries")
        .select("id, phase_id, time_label, mechanic, player_name, skill, note, sort_order")
        .in("phase_id", phaseIds)
        .order("sort_order", { ascending: true })
        .limit(2000)
    : { data: [], error: null };
  if (entryError) throw new Error(entryError.message);
  return {
    sheets: ((phases ?? []) as Row[]).map((phase) => ({
      phase,
      entries: ((entries ?? []) as Row[]).filter((e) => e.phase_id === phase.id),
    })),
    sheetTables: await sheetTablesFor(categories, (c) => c.mitigation_sheet_url),
  };
}

/**
 * ロット履歴。DB テーブル分 (`items`、アイテム → エントリ) に加え、
 * カテゴリに `loot_sheet_url` があれば Google Sheets の CSV テーブル
 * (`sheetTables`) を、カテゴリ指定時は `loot_weekly_checks` の直近週分
 * (`weeklyChecks`、表示名・状態・メモのみ。Discord ID は返さない) も返す。
 */
export async function getLootHistory(input: {
  categorySlug: string | null;
  status: string | null;
  page: PageParams;
}) {
  const categories = await categoriesWithSheets(input.categorySlug);
  if (categories === null) {
    return { items: [], total: 0, sheetTables: [], weeklyChecks: null };
  }
  const categoryId = input.categorySlug ? categories[0].id : undefined;
  const supabase = createSupabaseServiceRoleClient();
  let itemQuery = supabase
    .from("loot_items")
    .select("id, category_id, name, slot, sort_order, updated_at", { count: "exact" })
    .order("sort_order", { ascending: true })
    .range(input.page.offset, input.page.offset + input.page.limit - 1);
  if (categoryId) itemQuery = itemQuery.eq("category_id", categoryId);
  const { data: items, error, count } = await itemQuery;
  if (error) throw new Error(error.message);
  const itemIds = ((items ?? []) as Row[]).map((i) => i.id as string);
  let entryQuery = itemIds.length
    ? supabase
        .from("loot_entries")
        .select("id, loot_item_id, player_name, status, note, updated_at")
        .in("loot_item_id", itemIds)
        .order("updated_at", { ascending: false })
        .limit(2000)
    : null;
  if (entryQuery && input.status) entryQuery = entryQuery.eq("status", input.status);
  const { data: entries, error: entryError } = entryQuery
    ? await entryQuery
    : { data: [], error: null };
  if (entryError) throw new Error(entryError.message);

  // 週制限チェックの直近週分 (カテゴリ指定時のみ)。
  let weeklyChecks: {
    weekStart: string;
    checks: { displayName: string; status: unknown; note: unknown }[];
  } | null = null;
  if (categoryId) {
    const { data: latest, error: latestError } = await supabase
      .from("loot_weekly_checks")
      .select("week_start")
      .eq("category_id", categoryId)
      .order("week_start", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latestError) throw new Error(latestError.message);
    if (latest) {
      const weekStart = latest.week_start as string;
      const { data: checks, error: checksError } = await supabase
        .from("loot_weekly_checks")
        .select("display_name, status, note")
        .eq("category_id", categoryId)
        .eq("week_start", weekStart)
        .order("display_name", { ascending: true })
        .limit(200);
      if (checksError) throw new Error(checksError.message);
      weeklyChecks = {
        weekStart,
        checks: ((checks ?? []) as Row[]).map((c) => ({
          displayName: c.display_name as string,
          status: c.status,
          note: c.note,
        })),
      };
    }
  }

  return {
    items: ((items ?? []) as Row[]).map((item) => ({
      ...item,
      entries: ((entries ?? []) as Row[]).filter((e) => e.loot_item_id === item.id),
    })),
    total: count ?? 0,
    sheetTables: await sheetTablesFor(categories, (c) => c.loot_sheet_url),
    weeklyChecks,
  };
}

/** ilike パターンのワイルドカードと or() 構文の区切り文字を無害化する。 */
function ilikePattern(q: string): string {
  const escaped = q.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&").replace(/"/g, '\\"');
  return `"%${escaped}%"`;
}

/** カテゴリ id → {slug, name} の対応表。 */
async function categoryMap() {
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase.from("categories").select("id, slug, name");
  if (error) throw new Error(error.message);
  return new Map(
    ((data ?? []) as Row[]).map((c) => [
      c.id as string,
      { slug: c.slug as string, name: c.name as string },
    ]),
  );
}

const LINK_KINDS = ["video", "strategy", "image", "gphoto"] as const;

/**
 * 動画集積 (category_links) の一覧・検索。
 * - kind 省略時は "video" のみ。"all" で全 kind、それ以外は指定 kind のみ。
 * - tag は tags.label の完全一致 (target_type='category_link')。
 * - q は title / description / url の部分一致 (大文字小文字を区別しない)。
 * - isRead はキー所有者本人の既読だけを返す (他人の既読は出さない)。
 * - reportVideos は fflogs_report_videos を video_url で突き合わせた
 *   ログ対応 (reportCode / offsetSeconds / label)。
 */
export async function listVideos(input: {
  categorySlug: string | null;
  kind: string | null;
  tag: string | null;
  favorite: boolean | null;
  q: string | null;
  ownerDiscordId: string;
  page: PageParams;
}) {
  const categoryId = await categoryIdBySlug(input.categorySlug);
  if (categoryId === null) return { videos: [], total: 0 };
  const supabase = createSupabaseServiceRoleClient();

  // タグ絞り込みは先に該当 link id を引く (上限 2000 件)。
  let tagLinkIds: string[] | null = null;
  if (input.tag) {
    const { data, error } = await supabase
      .from("tags")
      .select("target_id")
      .eq("target_type", "category_link")
      .eq("label", input.tag)
      .limit(2000);
    if (error) throw new Error(error.message);
    tagLinkIds = ((data ?? []) as Row[]).map((t) => t.target_id as string);
    if (tagLinkIds.length === 0) return { videos: [], total: 0 };
  }

  let query = supabase
    .from("category_links")
    .select(
      "id, category_id, kind, title, url, description, logs_url, duration_seconds, posted_at, is_favorite, thumbnail_url, source",
      { count: "exact" },
    )
    .order("posted_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .range(input.page.offset, input.page.offset + input.page.limit - 1);
  const kind = input.kind ?? "video";
  if (kind !== "all") {
    if (!(LINK_KINDS as readonly string[]).includes(kind)) return { videos: [], total: 0 };
    query = query.eq("kind", kind);
  }
  if (categoryId) query = query.eq("category_id", categoryId);
  if (input.favorite !== null) query = query.eq("is_favorite", input.favorite);
  if (tagLinkIds) query = query.in("id", tagLinkIds);
  if (input.q) {
    const p = ilikePattern(input.q);
    query = query.or(`title.ilike.${p},description.ilike.${p},url.ilike.${p}`);
  }
  const { data, error, count } = await query;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Row[];
  const ids = rows.map((r) => r.id as string);
  const urls = [...new Set(rows.map((r) => r.url as string))];

  const [categories, tags, reads, reportVideos] = await Promise.all([
    categoryMap(),
    ids.length
      ? supabase
          .from("tags")
          .select("target_id, label")
          .eq("target_type", "category_link")
          .in("target_id", ids)
          .limit(2000)
      : Promise.resolve({ data: [], error: null }),
    ids.length
      ? supabase
          .from("category_link_reads")
          .select("link_id")
          .eq("discord_user_id", input.ownerDiscordId)
          .in("link_id", ids)
      : Promise.resolve({ data: [], error: null }),
    urls.length
      ? supabase
          .from("fflogs_report_videos")
          .select("report_code, video_url, offset_seconds, label, sort_order")
          .in("video_url", urls)
          .order("sort_order", { ascending: true })
          .limit(2000)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (tags.error) throw new Error(tags.error.message);
  if (reads.error) throw new Error(reads.error.message);
  if (reportVideos.error) throw new Error(reportVideos.error.message);

  const readSet = new Set(((reads.data ?? []) as Row[]).map((r) => r.link_id as string));
  return {
    videos: rows.map((r) => ({
      id: r.id,
      category: categories.get(r.category_id as string) ?? null,
      kind: r.kind,
      title: r.title,
      url: r.url,
      description: r.description,
      logsUrl: r.logs_url,
      durationSeconds: r.duration_seconds,
      postedAt: r.posted_at,
      isFavorite: r.is_favorite,
      thumbnailUrl: r.thumbnail_url,
      source: r.source,
      tags: ((tags.data ?? []) as Row[])
        .filter((t) => t.target_id === r.id)
        .map((t) => t.label as string),
      isRead: readSet.has(r.id as string),
      reportVideos: ((reportVideos.data ?? []) as Row[])
        .filter((v) => v.video_url === r.url)
        .map((v) => ({
          reportCode: v.report_code,
          offsetSeconds: v.offset_seconds,
          label: v.label,
        })),
    })),
    total: count ?? 0,
  };
}

/** 攻略ドキュメント本文の返却上限 (超過分は truncated: true)。 */
const DOC_BODY_LIMIT = 20_000;

/**
 * 攻略ドキュメント (strategy_docs) の一覧・本文検索と、
 * チーム共有の pull 注釈 (fflogs_pull_notes, scope='team' のみ)。
 * 個人注釈 (scope='self') と Discord ID は返さない。
 */
export async function searchDocs(input: {
  categorySlug: string | null;
  q: string | null;
  page: PageParams;
}) {
  const categoryId = await categoryIdBySlug(input.categorySlug);
  if (categoryId === null) return { docs: [], total: 0, pullNotes: [] };
  const supabase = createSupabaseServiceRoleClient();

  let docQuery = supabase
    .from("strategy_docs")
    .select("id, category_id, title, body_md, updated_by_name, updated_at", { count: "exact" })
    .order("updated_at", { ascending: false })
    .range(input.page.offset, input.page.offset + input.page.limit - 1);
  if (categoryId) docQuery = docQuery.eq("category_id", categoryId);
  if (input.q) {
    const p = ilikePattern(input.q);
    docQuery = docQuery.or(`title.ilike.${p},body_md.ilike.${p}`);
  }

  let noteQuery = supabase
    .from("fflogs_pull_notes")
    .select("id, report_code, fight_id, category_id, tag, note, created_at")
    .eq("scope", "team")
    .order("created_at", { ascending: false })
    .limit(50);
  if (categoryId) noteQuery = noteQuery.eq("category_id", categoryId);
  if (input.q) {
    const p = ilikePattern(input.q);
    noteQuery = noteQuery.or(`tag.ilike.${p},note.ilike.${p}`);
  }

  const [docs, notes, categories] = await Promise.all([docQuery, noteQuery, categoryMap()]);
  if (docs.error) throw new Error(docs.error.message);
  if (notes.error) throw new Error(notes.error.message);
  return {
    docs: ((docs.data ?? []) as Row[]).map((d) => {
      const body = (d.body_md as string | null) ?? "";
      return {
        id: d.id,
        category: categories.get(d.category_id as string) ?? null,
        title: d.title,
        bodyMd: body.slice(0, DOC_BODY_LIMIT),
        truncated: body.length > DOC_BODY_LIMIT,
        updatedByName: d.updated_by_name,
        updatedAt: d.updated_at,
      };
    }),
    total: docs.count ?? 0,
    pullNotes: ((notes.data ?? []) as Row[]).map((n) => ({
      id: n.id,
      reportCode: n.report_code,
      fightId: n.fight_id,
      category: n.category_id ? (categories.get(n.category_id as string) ?? null) : null,
      tag: n.tag,
      note: n.note,
      createdAt: n.created_at,
    })),
  };
}

/**
 * スケジュール日付メモ (schedule_session_memos) の直近分・検索。
 * author_name は返すが author_user_id (Discord ID) は返さない。
 */
export async function listMemos(input: { q: string | null; page: PageParams }) {
  const supabase = createSupabaseServiceRoleClient();
  let query = supabase
    .from("schedule_session_memos")
    .select("id, raw_date, body, author_name, created_at, updated_at", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(input.page.offset, input.page.offset + input.page.limit - 1);
  if (input.q) {
    const p = ilikePattern(input.q);
    query = query.or(`body.ilike.${p},author_name.ilike.${p},raw_date.ilike.${p}`);
  }
  const { data, error, count } = await query;
  if (error) throw new Error(error.message);
  return {
    memos: ((data ?? []) as Row[]).map((m) => ({
      id: m.id,
      rawDate: m.raw_date,
      body: m.body,
      authorName: m.author_name,
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    })),
    total: count ?? 0,
  };
}
