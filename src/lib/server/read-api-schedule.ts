import "server-only";
import { APP_UTC_OFFSET_ISO } from "@/lib/app-timezone";
import { chunk } from "@/lib/fetch-all-pages";
import { jstYmdString } from "@/lib/jst-date";
import { nativeSessionStart, normalizeAttendanceTime } from "@/lib/schedule/attendance-times";
import { jstTodayStartMs } from "@/lib/schedule/jst-cutoff";
import {
  FALLBACK_DEFAULT_START_TIME,
  NATIVE_DEFAULT_START_TIME_KEY,
} from "@/lib/schedule/native-defaults";
import { fetchScheduleRecent } from "@/lib/schedule/next-session";
import { planPastSessionMerge } from "@/lib/schedule/past-session-dedup";
import { SCHEDULE_SOURCE_MODE_KEY } from "@/lib/schedule/settings-keys";
import type { ScheduleSourceMode } from "@/lib/schedule/source-mode";
import { readAppSettingStrict } from "@/lib/supabase/app-settings";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { readAllRows } from "./read-api-rows";

/**
 * 外部連携のスケジュールの読み取り (`read-api.ts` から 2026-12-23 に分けた。同期式は
 * 外のサイトの表を読むので、ほかの読み取りより届くモジュールが多い)。
 *
 * 認可は呼び出し側で済ませた前提で、service role で読む。
 */

type Row = Record<string, unknown>;

/** 同期式で返す過去の日の数 (新しい方から)。 */
const PAST_SESSION_LIMIT = 60;

/** スケジュールの方式。読めなければ投げる (既定の方式と読み違えない)。 */
async function readSourceMode(): Promise<ScheduleSourceMode> {
  const setting = await readAppSettingStrict(SCHEDULE_SOURCE_MODE_KEY);
  if (!setting.ok) throw new Error("schedule settings unavailable");
  // 行が無い・知らない値は同期式 (`getScheduleSourceMode` と同じ)。
  return setting.value === "native" || setting.value === "disabled" ? setting.value : "sync";
}

/** 自前作成式の既定の開始時刻。読めなければ投げる (古い時刻のまま返さない)。 */
async function readNativeDefaultStart(): Promise<string> {
  const setting = await readAppSettingStrict(NATIVE_DEFAULT_START_TIME_KEY);
  if (!setting.ok) throw new Error("schedule settings unavailable");
  return normalizeAttendanceTime(setting.value) ?? FALLBACK_DEFAULT_START_TIME;
}

/** 自前作成式の予定の 1 行 (`native_schedule_sessions`)。 */
type NativeRow = {
  id: string;
  raw_date: string;
  parsed_date: string;
  start_time: string | null;
  end_time: string | null;
  day_of_week: string | null;
  status: string;
  note: string | null;
};

/** 保存してある過去の日の 1 行 (`schedule_past_sessions`)。 */
type StoredPastRow = {
  raw_date: string;
  parsed_date: string;
  start_time: string | null;
  end_time: string | null;
  day_of_week: string | null;
  source: string | null;
  attendances: unknown;
  user_names: unknown;
  created_at: string | null;
  excluded_at: string | null;
};

const attendanceMap = (row: StoredPastRow): Record<string, unknown> =>
  row.attendances && typeof row.attendances === "object"
    ? (row.attendances as Record<string, unknown>)
    : {};

/**
 * 開催した過去の日を、開催 1 つにつき 1 行にする (2026-12-25)。
 *
 * 開催時刻を後から変えると、同じ日が時刻違いの `raw_date` で 2 行残る (表の行は
 * 消さない決まり)。画面と同じ `planPastSessionMerge` で 1 つにまとめ、「実施しなかった
 * 日」として外した日と、外した日と同じ開催の行も除く。
 *
 * 残すのは保存した行の中から選ぶ (シートの行には寄せない)。シートを読めるかで、同じ日の
 * 日付キーが変わらないように。出席サマリー・練習ログの「欠けている日」と同じ読み方。
 */
function heldPastRows(rows: StoredPastRow[]): { row: StoredPastRow; merged: string[] }[] {
  const candidate = (r: StoredPastRow) => ({
    rawDate: r.raw_date,
    startMs: Date.parse(r.parsed_date),
    startTime: r.start_time ?? "",
    endTime: r.end_time ?? "",
  });
  const { additions, aliasOf } = planPastSessionMerge({
    sheet: [],
    excluded: rows.filter((r) => r.excluded_at).map(candidate),
    stored: rows
      .filter((r) => !r.excluded_at)
      .map((r) => ({
        ...candidate(r),
        hasAttendances: Object.keys(attendanceMap(r)).length > 0,
        createdAt: r.created_at,
        source: r.source,
      })),
  });
  const kept = new Set(additions.map((c) => c.rawDate));
  const merged = new Map<string, string[]>();
  for (const [from, to] of Object.entries(aliasOf)) merged.set(to, [...(merged.get(to) ?? []), from]);
  return rows
    .filter((r) => kept.has(r.raw_date))
    .map((row) => ({ row, merged: merged.get(row.raw_date) ?? [] }));
}

/** 保存してある過去の日 (今日 0:00 より前、`toMs` まで) を全部読む。外した日も含む。 */
function readPastRows(todayMs: number, toMs: number = todayMs): Promise<StoredPastRow[]> {
  return readAllRows<StoredPastRow>((lo, hi) =>
    createSupabaseServiceRoleClient()
      .from("schedule_past_sessions")
      .select(
        "raw_date, parsed_date, start_time, end_time, day_of_week, source, attendances, user_names, created_at, excluded_at",
      )
      .lt("parsed_date", new Date(todayMs).toISOString())
      .lte("parsed_date", new Date(toMs).toISOString())
      .order("parsed_date", { ascending: false })
      .order("raw_date", { ascending: true })
      .range(lo, hi),
  );
}

/**
 * スケジュールと出席。方式で読む先が変わり、応答の `sourceMode` に出る。
 * どちらの方式でも、**これからの予定は `sessions`、過去の日は `pastSessions`**。
 * 境目は画面と同じ、日本時間の今日 0:00。
 *
 * - native: `sessions` に `native_schedule_*` の予定 (from 〜 from+days) と出席。
 *   `parsed_date` は、いまの時刻での開始 (予定を作った後の時刻の変更を含む)
 * - sync: `sessions` に表示中のシートのこれからの予定、`pastSessions` に
 *   `schedule_past_sessions` の過去の日 (新しい 60 件) と出欠。時刻違いで 2 行に
 *   なった同じ日は 1 件にまとめる (`heldPastRows`)。シートを読めない
 *   ときは `sessionsUnavailable` に理由を入れ、過去の日だけを返す
 * - disabled: どちらも返さない
 *
 * `sessionsAsOf` は、同期式でシートを取った時刻。60 秒より古ければ取り直してから返す
 * (2026-12-29。それまでは前の晩の表を「今の予定」として返していた)。取り直せないときは
 * 前の表を返すので、読む側はこの時刻で古さを見分ける。
 *
 * 2026-12-23: 同期式の `pastSessions` に、これから開催の日 (保存は開催前に行う) と、
 * 「実施しなかった日」として外した日が混ざっていた。これからの予定は `sessions` に
 * 移し、外した日は返さない。`from` の既定も、UTC でなく日本時間の今日にした
 * (0:00〜9:00 は前の日になっていた)。
 */
export async function getSchedule(input: { from: string | null; days: number }) {
  const supabase = createSupabaseServiceRoleClient();
  const now = Date.now();
  const from = input.from ?? jstYmdString(new Date(now));
  const toDate = new Date(`${from}T00:00:00Z`);
  toDate.setUTCDate(toDate.getUTCDate() + Math.min(180, Math.max(1, Math.floor(input.days))));
  const to = toDate.toISOString().slice(0, 10);
  // 日付の範囲は、日本時間の 1 日で切る。
  const fromMs = Date.parse(`${from}T00:00:00${APP_UTC_OFFSET_ISO}`);
  const toMs = Date.parse(`${to}T23:59:59${APP_UTC_OFFSET_ISO}`);
  const sourceMode = await readSourceMode();
  const base = {
    from,
    to,
    sourceMode,
    sessionsUnavailable: null as string | null,
    sessionsAsOf: null as string | null,
  };

  if (sourceMode === "disabled") return { ...base, sessions: [], pastSessions: [] };

  if (sourceMode === "sync") {
    const todayMs = jstTodayStartMs(now);
    const [stored, { result: sheet, asOf }] = await Promise.all([
      // まとめてから新しい 60 件に切るので、先に件数で絞らない。外した日も、同じ開催の
      // 行を除くのに要る。
      readPastRows(todayMs, toMs),
      fetchScheduleRecent(),
    ]);
    const held = heldPastRows(stored).slice(0, PAST_SESSION_LIMIT).reverse();
    const pastSessions = held.map(({ row, merged }) => {
      const map = attendanceMap(row);
      const names = Array.isArray(row.user_names)
        ? (row.user_names as string[])
        : Object.keys(map);
      return {
        rawDate: row.raw_date,
        /** まとめた、時刻違いの日付キー (日付メモがそちらに付いていることがある)。 */
        mergedRawDates: merged,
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
    if (!sheet.ok) {
      return { ...base, sessionsUnavailable: sheet.reason, sessions: [], pastSessions };
    }
    // シートに残っている過去の行は、開催した証拠にならない (画面と同じ) ので返さない。
    const sinceMs = Math.max(fromMs, todayMs);
    const sessions = sheet.data.sessions
      .filter((s) => s.date.getTime() >= sinceMs && s.date.getTime() <= toMs)
      .sort((a, b) => a.date.getTime() - b.date.getTime())
      .map((s) => ({
        id: null,
        raw_date: s.rawDate,
        parsed_date: s.date.toISOString(),
        start_time: s.startTime || null,
        end_time: s.endTime || null,
        day_of_week: s.dayOfWeek,
        status: s.status,
        note: null,
        attendances: sheet.data.users.map((u) => ({
          displayName: u.name,
          symbol: s.attendances[u.userId] ?? null,
          comment: null,
        })),
      }));
    return { ...base, sessionsAsOf: asOf, sessions, pastSessions };
  }

  const [defaultStart, sessions] = await Promise.all([
    readNativeDefaultStart(),
    readAllRows<NativeRow>((lo, hi) =>
      supabase
        .from("native_schedule_sessions")
        .select("id, raw_date, parsed_date, start_time, end_time, day_of_week, status, note")
        .gte("parsed_date", new Date(fromMs).toISOString())
        .lte("parsed_date", new Date(toMs).toISOString())
        .order("parsed_date", { ascending: true })
        .order("id", { ascending: true })
        .range(lo, hi),
    ),
  ]);
  const [attendances, members] = await Promise.all([
    // 出欠は予定 × 人数で増えるので、125 件ほどの予定でも 1000 行を超える。
    Promise.all(
      chunk(sessions.map((s) => s.id)).map((ids) =>
        readAllRows((lo, hi) =>
          supabase
            .from("native_schedule_attendances")
            .select("session_id, discord_user_id, symbol, comment")
            .in("session_id", ids)
            .order("session_id", { ascending: true })
            .order("discord_user_id", { ascending: true })
            .range(lo, hi),
        ),
      ),
    ).then((pages) => pages.flat()),
    supabase
      .from("native_schedule_members")
      .select("discord_user_id, display_name, is_active")
      .order("sort_order", { ascending: true }),
  ]);
  if (members.error) throw new Error(members.error.message);
  const nameById = new Map(
    ((members.data ?? []) as Row[]).map((m) => [m.discord_user_id as string, m.display_name as string]),
  );
  return {
    ...base,
    pastSessions: [],
    sessions: sessions
      .map((s) => ({
        ...s,
        parsed_date: nativeSessionStart(s, defaultStart).toISOString(),
        attendances: attendances
          .filter((a) => a.session_id === s.id)
          .map((a) => ({
            displayName: nameById.get(a.discord_user_id as string) ?? null,
            symbol: a.symbol,
            comment: a.comment,
          })),
      }))
      // 時刻を変えた予定があるので、いまの開始の順に並べ直す。
      .sort((a, b) => a.parsed_date.localeCompare(b.parsed_date)),
  };
}

/**
 * その日付キー (`raw_date`) の予定が、今のスケジュールにあるか (日付メモの書き込み用)。
 *
 * 画面は予定の行にメモを出すので、どの予定にも無い日付キーのメモは、誰にも見えず
 * 消せないまま溜まる。同期式は、**画面と `getSchedule` に出る行と同じもの**だけを認める:
 * 過ぎた日は開催した日 (時刻違いで 1 つにまとめた片方のキーも可)、今日から先はシートの行。
 * 開催した日に無く、シートも読めないときは `unavailable` (「無い」と決めない)。
 *
 * 2026-12-29: 以前は、「実施しなかった日」として外した日でもシートに行が残っていれば
 * 認め、開催しなかった候補日・中止にした予定も受けていた (どれも画面に出ない)。
 */
export async function findScheduleDate(
  rawDate: string,
): Promise<"found" | "missing" | "unavailable"> {
  const sourceMode = await readSourceMode();
  if (sourceMode === "disabled") return "missing";
  const supabase = createSupabaseServiceRoleClient();
  if (sourceMode === "native") {
    const { data, error } = await supabase
      .from("native_schedule_sessions")
      .select("id")
      .eq("raw_date", rawDate)
      .neq("status", "CANCELLED")
      .limit(1);
    if (error) throw new Error(error.message);
    return (data ?? []).length > 0 ? "found" : "missing";
  }
  const todayMs = jstTodayStartMs(Date.now());
  const held = heldPastRows(await readPastRows(todayMs));
  if (held.some(({ row, merged }) => row.raw_date === rawDate || merged.includes(rawDate))) return "found";
  const { result: sheet } = await fetchScheduleRecent();
  if (!sheet.ok) return "unavailable";
  return sheet.data.sessions.some((s) => s.rawDate === rawDate && s.date.getTime() >= todayMs)
    ? "found"
    : "missing";
}
