import "server-only";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import {
  contentIdBySlug,
  loadContentScope,
  visibleContentFilter,
  type ContentRow,
  type ContentScope,
} from "./api-content-scope";
import { ReadApiFailure } from "./api-error-text";
import { readAllRows } from "./read-api-rows";
import { fetchSheetTableRecent } from "./sheet-table";
import { chunk, chunkByLength } from "@/lib/fetch-all-pages";
import { ReadApiInputError, type PageParams } from "@/lib/read-api-input";
import { MAX_FIGHTS, fetchAllCategoryFightRows } from "@/lib/supabase/fflogs-fights";
import { isProgressModel, resolveProgressModel } from "@/lib/content-model";
import { duplicatePulls, pullKey } from "@/lib/fflogs-duplicate-pulls";
import {
  asDeathEvents,
  asPhaseTransitions,
  deathAbilityLabel,
  environmentDeathLabel,
  isEnvironmentDeath,
  phaseAt,
  summarizeWipe,
} from "@/lib/fflogs-fight-detail";
import { buildFloorMap, filterToFloorCluster, normalizePercentage } from "@/lib/fflogs-progress";
import { phaseOfRow } from "@/lib/fflogs-phase";
import { buildFflogsReportUrl } from "@/lib/fflogs-url";
import { isDiscardTag } from "@/lib/logs/pull-note-tags";

/**
 * 外部連携の読み取りデータ取得層。REST (`/api/v1/*`) と MCP
 * (`/api/mcp`) の両方がここを呼ぶ。認可は呼び出し側
 * (`authorizeReadApi`) で済ませた前提で service role で読む
 * (admin export と同じ流儀)。ここでは書き込みは一切しない
 * (メモ書き込みは `/api/v1/memos` 側)。スケジュールは `read-api-schedule.ts`。
 *
 * ⚠ **コンテンツに付いたデータを返す口は、必ず `viewerRoles` (キーを作った人の
 * ロール) を受け取り、`loadContentScope` で見られるコンテンツに絞る** (2026-12-23。
 * service role で読むので、ロール限定のコンテンツも黙って読めてしまう)。
 *
 * 軽減表・ロットの実運用の正は Google Sheets なので、カテゴリに
 * シート URL があれば CSV テーブルも併記する (DB テーブル分は従来通り)。
 */

type Row = Record<string, unknown>;

type PageResult = PromiseLike<{
  data: unknown;
  error: { message: string; code?: string } | null;
  count: number | null;
}>;

/**
 * 1 ページ読む。`offset` が総数を超えているときは、空のページと総数を返す。
 *
 * PostgREST は、件数つきの照会で範囲が総数を超えると 416 (`PGRST103`) を返す
 * (件数は付かない)。以前はそのまま 500 で返していて、「空になるまでページを送る」
 * 読み方をする連携が、最後のページで失敗していた (2026-12-23)。
 *
 * ⚠ 呼ぶ側で、並びを一意になるところ (鍵) まで決める。同じ値の行の順は照会のたびに
 * 変わりうるので、ページの境目で同じ行が 2 回出たり、抜けたりする (2026-12-25)。
 */
export async function readPage(
  build: (from: number, to: number) => PageResult,
  page: PageParams,
): Promise<{ rows: Row[]; total: number }> {
  const got = await build(page.offset, page.offset + page.limit - 1);
  if (!got.error) {
    const rows = (got.data ?? []) as Row[];
    return { rows, total: got.count ?? rows.length };
  }
  if (got.error.code !== "PGRST103") throw new Error(got.error.message);
  // 総数だけを取り直す。
  const head = await build(0, 0);
  if (head.error) throw new Error(head.error.message);
  return { rows: [], total: head.count ?? 0 };
}

/** シート URL 付きコンテンツ (slug 指定時はその 1 件、該当なしは null)。 */
function contentsForSheets(scope: ContentScope, slug: string | null): ContentRow[] | null {
  if (!slug) return scope.visible;
  const found = scope.visible.filter((c) => c.slug === slug);
  return found.length > 0 ? found : null;
}

/** コンテンツの id → {slug, name}。 */
function contentNames(scope: ContentScope): Map<string, { slug: string; name: string }> {
  return new Map(scope.visible.map((c) => [c.id, { slug: c.slug, name: c.name }]));
}

/** シート CSV テーブルの上限行数 (応答肥大の歯止め。超過分は truncated)。 */
const SHEET_ROW_LIMIT = 2000;

/**
 * カテゴリのシート URL から CSV テーブルを取得する。
 * URL が無いカテゴリは含めない。取得失敗は error 理由付きで返す
 * (DB 分の応答は止めない)。`asOf` は表を取った時刻 — 1 分より古ければ取り直して
 * 返すが、取り直せないときは前の表を返すので、読む側が古さを見分けられるように。
 */
async function sheetTablesFor(
  categories: ContentRow[],
  urlOf: (c: ContentRow) => string | null,
) {
  const targets = categories.filter((c) => (urlOf(c) ?? "").trim() !== "");
  return Promise.all(
    targets.map(async (c) => {
      const base = {
        category: { slug: c.slug, name: c.name },
        source: "google-sheet" as const,
      };
      const result = await fetchSheetTableRecent(urlOf(c));
      if (!result.ok) {
        return {
          ...base,
          asOf: null as string | null,
          headers: [] as string[],
          rows: [] as string[][],
          error: result.reason,
        };
      }
      const { headers, rows } = result.table;
      return {
        ...base,
        asOf: result.asOf,
        headers,
        rows: rows.slice(0, SHEET_ROW_LIMIT),
        rowCount: rows.length,
        truncated: rows.length > SHEET_ROW_LIMIT,
        error: null as string | null,
      };
    }),
  );
}

export async function listCategories(viewerRoles: readonly string[]) {
  const scope = await loadContentScope(viewerRoles);
  return scope.visible.map(({ id, slug, name, status, sort_order, updated_at }) => ({
    id,
    slug,
    name,
    status,
    sort_order,
    updated_at,
  }));
}

type FightRow = {
  report_code: string;
  fight_id: number;
  category_id: string | null;
  session_date: string | null;
  kill: boolean;
  fight_percentage: number | null;
  boss_percentage: number | null;
  last_phase: number | null;
  last_phase_intermission: boolean | null;
  start_ms: number;
  end_ms: number;
};

export type PracticeSession = {
  sessionDate: string;
  categoryId: string | null;
  pulls: number;
  kills: number;
  bestLastPhase: number | null;
  /** いちばん先まで進んだ pull の、戦闘全体の残り (0-100)。 */
  bestFightPercentage: number | null;
  /** その pull の、そのフェーズのボスの残り HP (0-100)。取れていなければ null。 */
  bestBossPercentage: number | null;
  totalMinutes: number;
  /** フェーズ別の到達プル数。キーはフェーズ番号で、そのフェーズ以上に到達したプル数を数える。 */
  phaseReachCounts: Record<string, number>;
};

/** そのフェーズのボスの残り HP (0-100)。討伐は 0、取れていなければ null。 */
function bossPercentageOf(row: { kill?: unknown; boss_percentage?: unknown }): number | null {
  return row.kill === true ? 0 : normalizePercentage(numberOrNull(row.boss_percentage));
}

/** 日ごとの集計に要る列 (pull の鍵は、数えない pull を外すのに使う)。 */
const SESSION_FIGHT_COLUMNS =
  "report_code, fight_id, category_id, session_date, kill, fight_percentage, boss_percentage, last_phase, last_phase_intermission, start_ms, end_ms";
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
    /** コンテンツを指定しないときに、見られるコンテンツへ絞る。 */
    scope: ContentScope;
  },
  columns: string = SESSION_FIGHT_COLUMNS,
): Promise<T[]> {
  const supabase = createSupabaseServiceRoleClient();
  const visible = visibleContentFilter(filter.scope);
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
    else if (visible) query = query.or(visible);
    return query;
  };

  const first = await fetchPage(0, SESSION_FIGHT_PAGE_SIZE - 1, true);
  if (first.error) throw new Error(first.error.message);
  if (typeof first.count !== "number") throw new Error("practice sessions count unavailable");
  const total = first.count;
  if (total > MAX_FIGHTS) {
    throw new ReadApiFailure("too many pulls to aggregate; narrow the range with from/to or category");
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
 * いるとき (`getProgressSummary`)。無ければここで読む。`knownScope` も同じ。
 */
export async function listPracticeSessions(
  input: {
    from: string | null;
    to: string | null;
    categorySlug: string | null;
    page: PageParams;
    viewerRoles: readonly string[];
  },
  knownUncounted?: ReadonlySet<string>,
  knownScope?: ContentScope,
): Promise<{ sessions: PracticeSession[]; total: number }> {
  const scope = knownScope ?? (await loadContentScope(input.viewerRoles));
  const categoryId = contentIdBySlug(scope, input.categorySlug);
  if (categoryId === null) return { sessions: [], total: 0 };
  const rows = await fetchSessionFightRows({ from: input.from, to: input.to, categoryId, scope });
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
        bestBossPercentage: null,
        totalMinutes: 0,
        phaseReachCounts: {},
      };
      byKey.set(key, session);
    }
    session.pulls += 1;
    if (row.kill) session.kills += 1;
    // 幕間は「P4 の後の幕間」= 4.5 (`fflogs-phase.ts`)。到達の数はフェーズだけを数える。
    const reached = phaseOfRow(row);
    if (reached !== null) {
      session.bestLastPhase = Math.max(session.bestLastPhase ?? 0, reached);
      for (let phase = 1; phase <= reached; phase += 1) {
        const key = String(phase);
        session.phaseReachCounts[key] = (session.phaseReachCounts[key] ?? 0) + 1;
      }
    }
    // 100 倍の値で入っている行があるので、比べる前に `pulls` と同じ 0〜100 に直す
    // (直さずに比べると、34.21% の 3421 が 60% より浅いことになる)。
    const percentage = normalizePercentage(numberOrNull(row.fight_percentage));
    if (
      percentage !== null &&
      (session.bestFightPercentage == null || percentage < session.bestFightPercentage)
    ) {
      session.bestFightPercentage = percentage;
      session.bestBossPercentage = bossPercentageOf(row);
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

type DeathEvent = { job?: unknown; ability?: unknown; ja?: unknown; id?: unknown };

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
  scope: ContentScope,
) {
  const rows = dates.length
    ? (
        await fetchSessionFightRows<{
          report_code: string;
          fight_id: number;
          session_date: string;
          death_events: unknown;
        }>({ from: dates[dates.length - 1], to: dates[0], categoryId, scope }, DEATH_FIGHT_COLUMNS)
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
            : typeof ev.id === "number" && ev.id > 0
              ? "(unknown)"
              : environmentDeathLabel("ja");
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
export async function getProgressSummary(
  categorySlug: string | null,
  viewerRoles: readonly string[],
) {
  const scope = await loadContentScope(viewerRoles);
  const targets = scope.visible.filter((c) => !categorySlug || c.slug === categorySlug);
  const summaries = [];
  for (const category of targets) {
    // 数えない pull の判定はコンテンツごとに 1 回だけ読み、日ごとの集計と死亡の集計で使い回す。
    const uncounted = await uncountedPullKeys([category.id]);
    const { sessions, total } = await listPracticeSessions(
      {
        from: null,
        to: null,
        categorySlug: category.slug,
        viewerRoles,
        // pull 数・討伐数は全部の日を足す (2026-12-23。前は新しい 200 日ぶんだけで、
        // 全部の日を数える sessionCount と食い違っていた)。
        page: { limit: Infinity, offset: 0 },
      },
      uncounted,
      scope,
    );
    const recentSessions = sessions.slice(0, RECENT_SESSION_COUNT);
    const pulls = sessions.reduce((sum, s) => sum + s.pulls, 0);
    const kills = sessions.reduce((sum, s) => sum + s.kills, 0);
    const bestPhase = sessions.reduce<number | null>(
      (best, s) => (s.bestLastPhase == null ? best : Math.max(best ?? 0, s.bestLastPhase)),
      null,
    );
    const best = sessions.reduce<PracticeSession | null>(
      (cur, s) =>
        s.bestFightPercentage !== null &&
        (cur === null || s.bestFightPercentage < (cur.bestFightPercentage ?? Infinity))
          ? s
          : cur,
      null,
    );
    summaries.push({
      category: { slug: category.slug, name: category.name, status: category.status },
      sessionCount: total,
      pulls,
      kills,
      bestLastPhase: bestPhase,
      bestFightPercentage: best?.bestFightPercentage ?? null,
      bestBossPercentage: best?.bestBossPercentage ?? null,
      lastSessionDate: sessions[0]?.sessionDate ?? null,
      recentSessions,
      // 直近 10 セッションの死亡集計 (ジョブ別・致命技別、名前なし)。
      recentDeaths: await recentDeathSummary(
        category.id,
        uncounted,
        recentSessions.map((s) => s.sessionDate),
        scope,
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
  /**
   * 到達フェーズ。フェーズの間の幕間で終わった pull は 0.5 を足した値 (4.5 = P4 の後の
   * 幕間、2026-12-29。前は幕間だけの通し番号の 1 が入り、P1 と区別できなかった)。
   * `deathEvents[].phase`・`wipe.phase`・`phaseTransitions[].id` も同じ番号。
   */
  lastPhase: number | null;
  /**
   * 終了時点の **戦闘全体の残り** (0-100)。小さいほど深い。kill は 0。フェーズの
   * ある戦闘 (絶など) では、ボスの残り HP ではない。
   */
  fightPercentage: number | null;
  /**
   * 終了時点の、**そのフェーズのボスの残り HP** (0-100、2026-12-29)。FFLogs の画面の
   * 「68% P5」の値。kill は 0。取れていない pull は null。
   */
  bossPercentage: number | null;
  /** PT 合計の DPS (個人の内訳は持たない)。未取得は null。 */
  partyDps: number | null;
  deaths: number | null;
  /** 死亡の時系列。未取得は null、0 件は空の配列。 */
  deathEvents:
    | {
        tSeconds: number;
        job: string | null;
        ability: string | null;
        /** 敵の技でない死亡 (落下など)。true のとき `ability` は null。 */
        environment: boolean;
        /**
         * `environment` の死亡の直前に受けた技 (日本語優先)。**死因ではなく**、
         * どの場面で落ちたかの推定の手がかり。分からなければ null。
         */
        lastHit: string | null;
        phase: number | null;
      }[]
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
    /** 最初の死亡が、敵の技でない死亡 (落下など) か。 */
    environment: boolean;
    /** `environment` のとき、直前に受けた技 (推定の手がかり)。 */
    lastHit: string | null;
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
  "report_code, fight_id, category_id, session_date, name, kill, fight_percentage, boss_percentage, last_phase, last_phase_intermission, encounter_id, party_dps, deaths, death_events, phase_transitions, phase_intermissions, start_ms, end_ms";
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
 * 集計の口 (`listPracticeSessions` / `getProgressSummary`) と、日次の分析が届いて
 * いるかの確かめ (`analysis-memos.ts`) が使う。判定を
 * 読めなければ投げる — 2 重に数えた数字を、正しい数字と同じ形で返さない
 * (pull そのものの読み取りの失敗と同じく、呼ぶ側には失敗で返る)。
 * コンテンツ未割り当ての pull (`category_id` が null) は、比べる相手を
 * コンテンツで決められないので判定しない (画面にも出ない pull)。
 */
export async function uncountedPullKeys(categoryIds: string[]): Promise<Set<string>> {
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
  viewerRoles: readonly string[];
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
  const scope = await loadContentScope(input.viewerRoles);
  const categoryId = contentIdBySlug(scope, input.categorySlug);
  if (categoryId === null) return empty;
  const visible = visibleContentFilter(scope);
  const supabase = createSupabaseServiceRoleClient();
  const { rows, total } = await readPage((from, to) => {
    let query = supabase
      .from("fflogs_fights")
      .select(PULL_COLUMNS, { count: "exact" })
      // 同じ時刻の pull があってもページの境目で行がずれないよう、鍵まで並べる。
      .order("start_ms", { ascending: false })
      .order("fight_id", { ascending: false })
      .order("report_code", { ascending: true })
      .range(from, to);
    if (categoryId) query = query.eq("category_id", categoryId);
    else if (visible) query = query.or(visible);
    if (input.date) {
      query = query.eq("session_date", input.date);
    } else {
      if (input.from) query = query.gte("session_date", input.from);
      if (input.to) query = query.lte("session_date", input.to);
    }
    return query;
  }, input.page);
  if (rows.length === 0) return { ...empty, total };

  const reportCodes = [...new Set(rows.map((r) => r.report_code as string))];
  const fightIds = [...new Set(rows.map((r) => Number(r.fight_id)))];
  const categoryIds = [
    ...new Set(rows.map((r) => r.category_id).filter((v): v is string => typeof v === "string")),
  ];
  const categories = contentNames(scope);
  const [teamNotes, checks] = await Promise.all([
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
    const transitions = asPhaseTransitions(r.phase_transitions, r.phase_intermissions);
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
      lastPhase: phaseOfRow(r),
      // 100 倍の値で入っている環境があるので、画面と同じ直し方で 0-100 にする。
      fightPercentage: normalizePercentage(numberOrNull(r.fight_percentage)),
      bossPercentage: bossPercentageOf(r),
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
                environment: isEnvironmentDeath(d),
                lastHit: d.hit && isEnvironmentDeath(d) ? deathAbilityLabel(d.hit, "ja") : null,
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
            environment: isEnvironmentDeath(wipe),
            lastHit: wipe.hit ? deathAbilityLabel(wipe.hit, "ja") : null,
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
    total,
    duplicatesChecked: checks !== null,
    teamNotesIncluded: teamNotes !== null,
    teamNotesTruncated: teamNotes?.truncated ?? false,
  };
}

/**
 * 軽減表。DB テーブル分 (`sheets`、フェーズ → エントリ) に加え、
 * カテゴリに `mitigation_sheet_url` があれば Google Sheets の CSV
 * テーブル (`sheetTables`、source: "google-sheet") も返す。
 * 実運用の正はシート側。
 */
export async function getMitigationSheet(
  categorySlug: string | null,
  viewerRoles: readonly string[],
) {
  const scope = await loadContentScope(viewerRoles);
  const categories = contentsForSheets(scope, categorySlug);
  if (categories === null) return { sheets: [], sheetTables: [] };
  const categoryId = categorySlug ? categories[0].id : undefined;
  const visible = visibleContentFilter(scope);
  const supabase = createSupabaseServiceRoleClient();
  const phases = await readAllRows((from, to) => {
    const query = supabase
      .from("mitigation_phases")
      .select("id, category_id, name, sort_order")
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);
    if (categoryId) return query.eq("category_id", categoryId);
    return visible ? query.or(visible) : query;
  });
  const entries = (
    await Promise.all(
      chunk(phases.map((p) => p.id as string)).map((ids) =>
        readAllRows((from, to) =>
          supabase
            .from("mitigation_entries")
            .select("id, phase_id, time_label, mechanic, player_name, skill, note, sort_order")
            .in("phase_id", ids)
            .order("sort_order", { ascending: true })
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        ),
      ),
    )
  ).flat();
  return {
    sheets: phases.map((phase) => ({
      phase,
      entries: entries.filter((e) => e.phase_id === phase.id),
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
  viewerRoles: readonly string[];
}) {
  const scope = await loadContentScope(input.viewerRoles);
  const categories = contentsForSheets(scope, input.categorySlug);
  if (categories === null) {
    return { items: [], total: 0, sheetTables: [], weeklyChecks: null };
  }
  const categoryId = input.categorySlug ? categories[0].id : undefined;
  const visible = visibleContentFilter(scope);
  const supabase = createSupabaseServiceRoleClient();
  const { rows: items, total } = await readPage((from, to) => {
    let itemQuery = supabase
      .from("loot_items")
      .select("id, category_id, name, slot, sort_order, updated_at", { count: "exact" })
      // 並び順の値は、コンテンツをまたぐと同じになりやすい。登録した順 → 鍵まで決める。
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);
    if (categoryId) itemQuery = itemQuery.eq("category_id", categoryId);
    else if (visible) itemQuery = itemQuery.or(visible);
    return itemQuery;
  }, input.page);
  const itemIds = items.map((i) => i.id as string);
  const entries = itemIds.length
    ? await readAllRows((from, to) => {
        const query = supabase
          .from("loot_entries")
          .select("id, loot_item_id, player_name, status, note, updated_at")
          .in("loot_item_id", itemIds)
          .order("updated_at", { ascending: false })
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to);
        return input.status ? query.eq("status", input.status) : query;
      })
    : [];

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
    items: items.map((item) => ({
      ...item,
      entries: entries.filter((e) => e.loot_item_id === item.id),
    })),
    total,
    sheetTables: await sheetTablesFor(categories, (c) => c.loot_sheet_url),
    weeklyChecks,
  };
}

/**
 * 部分一致の検索語を `or()` の中の `ilike` に渡す形にする。検索語の中の記号は、
 * 「何でも」の意味に取られないように、文字そのものとして探す。
 *
 * 解かれるのは 2 段: `or()` の引用符の中 (`\X` → `X`) → `LIKE` の逃がし。1 段しか
 * 逃がしていなかった間は、`100%` や `P3_x` が広く当たっていた (2026-12-29)。`*` は
 * PostgREST が `%` に読み替え、逃がす書き方が無いので、「何か 1 文字」(`_`) にする。
 */
export function ilikePattern(q: string): string {
  const like = q.replace(/[\\%_]/g, "\\$&").replace(/\*/g, "_");
  return `"%${like.replace(/[\\"]/g, "\\$&")}%"`;
}

const LINK_KINDS = ["video", "strategy", "image", "gphoto"] as const;

/**
 * 動画の一覧の並び (投稿日の新しい順・空は最後 → 登録の新しい順 → id) を、読んだ後の
 * 行に当てる。`listVideos` の照会の並びと同じにする。時刻は DB の返す文字列のまま
 * 比べる (どれも UTC で、`Date` に直すとミリ秒より下が落ちる)。
 */
function newestLinkFirst(a: Row, b: Row): number {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  for (const column of ["posted_at", "created_at"]) {
    const [x, y] = [text(a[column]), text(b[column])];
    if (x !== y) return x > y ? -1 : 1;
  }
  return text(a.id) < text(b.id) ? -1 : 1;
}

/**
 * 動画集積 (category_links) の一覧・検索。
 * - kind 省略時 (空も) は "video" のみ。"all" で全 kind、それ以外は指定 kind のみ。
 *   知らない kind は断る (0 件で返すと「動画が無い」に見える)。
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
  viewerRoles: readonly string[];
}) {
  const kind = input.kind || "video";
  if (kind !== "all" && !(LINK_KINDS as readonly string[]).includes(kind)) {
    throw new ReadApiInputError(`kind must be one of: ${LINK_KINDS.join(", ")}, all`);
  }
  const scope = await loadContentScope(input.viewerRoles);
  const categoryId = contentIdBySlug(scope, input.categorySlug);
  if (categoryId === null) return { videos: [], total: 0 };
  const visible = visibleContentFilter(scope);
  const supabase = createSupabaseServiceRoleClient();

  // タグ絞り込みは先に該当 link id を引く。
  let tagLinkIds: string[] | null = null;
  const { tag } = input;
  if (tag) {
    const tagged = await readAllRows((from, to) =>
      supabase
        .from("tags")
        .select("target_id")
        .eq("target_type", "category_link")
        .eq("label", tag)
        .order("id", { ascending: true })
        .range(from, to),
    );
    tagLinkIds = [...new Set(tagged.map((t) => t.target_id as string))];
    if (tagLinkIds.length === 0) return { videos: [], total: 0 };
  }

  const linkPage = (from: number, to: number) => {
    let query = supabase
      .from("category_links")
      .select(
        "id, category_id, kind, title, url, description, logs_url, duration_seconds, posted_at, is_favorite, thumbnail_url, source, created_at",
        { count: "exact" },
      )
      .order("posted_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to);
    if (kind !== "all") query = query.eq("kind", kind);
    if (categoryId) query = query.eq("category_id", categoryId);
    else if (visible) query = query.or(visible);
    if (input.favorite !== null) query = query.eq("is_favorite", input.favorite);
    if (input.q) {
      const p = ilikePattern(input.q);
      query = query.or(`title.ilike.${p},description.ilike.${p},url.ilike.${p}`);
    }
    return query;
  };
  let rows: Row[];
  let total: number;
  if (tagLinkIds) {
    // id は URL に載るので、塊 (200 件) に分けて全部読み、並べ直してからページに切る。
    const found = (
      await Promise.all(
        chunk(tagLinkIds).map((ids) => readAllRows((from, to) => linkPage(from, to).in("id", ids))),
      )
    )
      .flat()
      .sort(newestLinkFirst);
    total = found.length;
    rows = found.slice(input.page.offset, input.page.offset + input.page.limit);
  } else {
    ({ rows, total } = await readPage(linkPage, input.page));
  }
  const ids = rows.map((r) => r.id as string);
  const urls = [...new Set(rows.map((r) => r.url as string))];

  const categories = contentNames(scope);
  const [tags, reads, reportVideos] = await Promise.all([
    ids.length
      ? readAllRows((from, to) =>
          supabase
            .from("tags")
            .select("target_id, label")
            .eq("target_type", "category_link")
            .in("target_id", ids)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        )
      : [],
    ids.length
      ? supabase
          .from("category_link_reads")
          .select("link_id")
          .eq("discord_user_id", input.ownerDiscordId)
          .in("link_id", ids)
      : Promise.resolve({ data: [], error: null }),
    // URL は長いので、件数でなく長さで割る。並びは同じ URL の中でだけ要るので、
    // 割っても変わらない (同じ URL は 1 つの塊に入る)。
    Promise.all(
      chunkByLength(urls).map((some) =>
        readAllRows((from, to) =>
          supabase
            .from("fflogs_report_videos")
            .select("report_code, video_url, offset_seconds, label, sort_order")
            .in("video_url", some)
            .order("sort_order", { ascending: true })
            .order("updated_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        ),
      ),
    ).then((pages) => pages.flat()),
  ]);
  if (reads.error) throw new Error(reads.error.message);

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
      tags: tags
        .filter((t) => t.target_id === r.id)
        .map((t) => t.label as string),
      isRead: readSet.has(r.id as string),
      reportVideos: reportVideos
        .filter((v) => v.video_url === r.url)
        .map((v) => ({
          reportCode: v.report_code,
          offsetSeconds: v.offset_seconds,
          label: v.label,
        })),
    })),
    total,
  };
}

/** 攻略ドキュメントに併せて返す、チーム共有の注釈の数 (新しい方から)。 */
const DOC_NOTES_LIMIT = 50;

/** 攻略ドキュメント本文の返却上限 (超過分は truncated: true)。 */
const DOC_BODY_LIMIT = 20_000;

/**
 * 攻略ドキュメント (strategy_docs) の一覧・本文検索と、
 * チーム共有の pull 注釈 (fflogs_pull_notes, scope='team' のみ)。
 * 個人注釈 (scope='self') と Discord ID は返さない。
 *
 * 注釈は新しい 50 件まで。`pullNotesTotal` が全部の数で、付けるのは最初のページだけ
 * (`offset` は攻略ドキュメントの位置。続きのたびに同じ 50 件を返すと、足し合わせる側が
 * 2 重に数える)。全部の注釈は `listPulls` の `teamNotes` で読める。
 */
export async function searchDocs(input: {
  categorySlug: string | null;
  q: string | null;
  page: PageParams;
  viewerRoles: readonly string[];
}) {
  const scope = await loadContentScope(input.viewerRoles);
  const categoryId = contentIdBySlug(scope, input.categorySlug);
  if (categoryId === null) return { docs: [], total: 0, pullNotes: [], pullNotesTotal: 0 };
  const visible = visibleContentFilter(scope);
  const supabase = createSupabaseServiceRoleClient();

  const docPage = readPage((from, to) => {
    let docQuery = supabase
      .from("strategy_docs")
      .select("id, category_id, title, body_md, updated_by_name, updated_at", { count: "exact" })
      .order("updated_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to);
    if (categoryId) docQuery = docQuery.eq("category_id", categoryId);
    else if (visible) docQuery = docQuery.or(visible);
    if (input.q) {
      const p = ilikePattern(input.q);
      docQuery = docQuery.or(`title.ilike.${p},body_md.ilike.${p}`);
    }
    return docQuery;
  }, input.page);

  let noteQuery = supabase
    .from("fflogs_pull_notes")
    .select("id, report_code, fight_id, category_id, tag, note, created_at", { count: "exact" })
    .eq("scope", "team")
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(DOC_NOTES_LIMIT);
  if (categoryId) noteQuery = noteQuery.eq("category_id", categoryId);
  else if (visible) noteQuery = noteQuery.or(visible);
  if (input.q) {
    const p = ilikePattern(input.q);
    noteQuery = noteQuery.or(`tag.ilike.${p},note.ilike.${p}`);
  }

  const categories = contentNames(scope);
  const [docs, notes] = await Promise.all([docPage, noteQuery]);
  if (notes.error) throw new Error(notes.error.message);
  const noteRows = (notes.data ?? []) as Row[];
  return {
    docs: docs.rows.map((d) => {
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
    total: docs.total,
    pullNotesTotal: notes.count ?? noteRows.length,
    pullNotes: (input.page.offset === 0 ? noteRows : []).map((n) => ({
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
  const { rows, total } = await readPage((from, to) => {
    const query = supabase
      .from("schedule_session_memos")
      .select("id, raw_date, body, author_name, created_at, updated_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to);
    if (!input.q) return query;
    const p = ilikePattern(input.q);
    return query.or(`body.ilike.${p},author_name.ilike.${p},raw_date.ilike.${p}`);
  }, input.page);
  return {
    memos: rows.map((m) => ({
      id: m.id,
      rawDate: m.raw_date,
      body: m.body,
      authorName: m.author_name,
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    })),
    total,
  };
}
