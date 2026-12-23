import "server-only";
import { APP_UTC_OFFSET_ISO } from "@/lib/app-timezone";
import { jstYmdString } from "@/lib/jst-date";
import { jstTodayStartMs } from "@/lib/schedule/jst-cutoff";
import { fetchScheduleRaw } from "@/lib/schedule/next-session";
import { SCHEDULE_SOURCE_MODE_KEY } from "@/lib/schedule/settings-keys";
import type { ScheduleSourceMode } from "@/lib/schedule/source-mode";
import { readAppSettingStrict } from "@/lib/supabase/app-settings";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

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

/**
 * スケジュールと出席。方式で読む先が変わり、応答の `sourceMode` に出る。
 * どちらの方式でも、**これからの予定は `sessions`、過去の日は `pastSessions`**。
 * 境目は画面と同じ、日本時間の今日 0:00。
 *
 * - native: `sessions` に `native_schedule_*` の予定 (from 〜 from+days) と出席
 * - sync: `sessions` に表示中のシートのこれからの予定、`pastSessions` に
 *   `schedule_past_sessions` の過去の日 (新しい 60 件) と出欠。シートを読めない
 *   ときは `sessionsUnavailable` に理由を入れ、過去の日だけを返す
 * - disabled: どちらも返さない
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
  const base = { from, to, sourceMode, sessionsUnavailable: null as string | null };

  if (sourceMode === "disabled") return { ...base, sessions: [], pastSessions: [] };

  if (sourceMode === "sync") {
    const todayMs = jstTodayStartMs(now);
    const [stored, sheet] = await Promise.all([
      supabase
        .from("schedule_past_sessions")
        .select("raw_date, parsed_date, start_time, end_time, day_of_week, source, attendances, user_names")
        .is("excluded_at", null)
        .lt("parsed_date", new Date(todayMs).toISOString())
        .lte("parsed_date", new Date(toMs).toISOString())
        .order("parsed_date", { ascending: false })
        .limit(PAST_SESSION_LIMIT),
      fetchScheduleRaw(),
    ]);
    if (stored.error) throw new Error(stored.error.message);
    const pastSessions = ((stored.data ?? []) as Row[]).reverse().map((row) => {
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
    return { ...base, sessions, pastSessions };
  }

  const { data: sessions, error } = await supabase
    .from("native_schedule_sessions")
    .select("id, raw_date, parsed_date, start_time, end_time, day_of_week, status, note")
    .gte("parsed_date", new Date(fromMs).toISOString())
    .lte("parsed_date", new Date(toMs).toISOString())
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
    ...base,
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
 * その日付キー (`raw_date`) の予定が、今のスケジュールにあるか (日付メモの書き込み用)。
 *
 * 画面は予定の行にメモを出すので、どの予定にも無い日付キーのメモは、誰にも見えず
 * 消せないまま溜まる。同期式は、保存した過去の日 (外した日を除く) とシートの両方を
 * 見る。保存した日に無く、シートも読めないときは `unavailable` (「無い」と決めない)。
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
      .limit(1);
    if (error) throw new Error(error.message);
    return (data ?? []).length > 0 ? "found" : "missing";
  }
  const { data, error } = await supabase
    .from("schedule_past_sessions")
    .select("raw_date")
    .eq("raw_date", rawDate)
    .is("excluded_at", null)
    .limit(1);
  if (error) throw new Error(error.message);
  if ((data ?? []).length > 0) return "found";
  const sheet = await fetchScheduleRaw();
  if (!sheet.ok) return "unavailable";
  return sheet.data.sessions.some((s) => s.rawDate === rawDate) ? "found" : "missing";
}
