import "server-only";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { readAppSettingStrict } from "@/lib/supabase/app-settings";
import { dbError } from "@/lib/server/db-error";
import { fetchScheduleSheetFresh } from "@/lib/schedule/next-session";
import type { ParsedSchedule } from "@/lib/schedule/parse";
import { parseRegisteredSchedules } from "@/lib/schedule/registered-schedules";
import { SCHEDULE_URL_KEY, SCHEDULE_URLS_KEY } from "@/lib/schedule/settings-keys";
import { jstTodayStartMs } from "@/lib/schedule/jst-cutoff";
import {
  planScheduleSnapshot,
  type SnapshotSheet,
  type SnapshotStoredRow,
} from "@/lib/schedule/snapshot-plan";
import { scheduleSheetKey } from "./schedule-sheet-key";
import { pmap } from "./youtube-duration";

/** 同時に読むシートの数 (相手は 1 つのサイトなので控えめに)。 */
const SHEET_CONCURRENCY = 3;
/** `.in()` に渡す日時の数 (日本語を含む長い文字列なので、URL が伸びすぎない数)。 */
const DATE_CHUNK = 50;
/** 読めなかったときの待ち (ms)。2 回目・3 回目の前に置く。 */
const RETRY_WAIT_MS = 2_000;

export type ScheduleSnapshotRun = {
  ok: boolean;
  reason?: string;
  /** Sessions found in character-sheets (DECISION 行のみカウント). */
  scanned: number;
  /** Of `scanned`, how many were inserted (new). */
  inserted: number;
  /** Of `scanned`, how many were updated (existing rawDate, refreshed attendances). */
  updated: number;
  /**
   * 片付けた `source='snapshot'` の行の数。候補に戻された日と、日をずらす・消すで
   * シートから無くなったこれからの日 (`snapshot-plan.ts`)。
   */
  cleanedCandidates: number;
  /** 読めなかったシートの数 (表示中のシートが読めなければ `ok: false`)。 */
  failedSheets: number;
  /**
   * シートの側に出欠が 1 つも無く、保存してある出欠を残した日の数 (2026-12-29)。
   * 1 以上なら、シートの名前か出欠の欄を読めていない疑いがある。
   */
  keptAttendances: number;
};

const ZERO = { scanned: 0, inserted: 0, updated: 0, cleanedCandidates: 0, failedSheets: 0, keptAttendances: 0 };

type SheetRead = { url: string; key: string; displayed: boolean };

/**
 * 保存の対象にするシート。表示中の 1 枚と、登録してあるほかのシート。
 *
 * 2026-12-23: 以前は表示中の 1 枚だけだった。切り替えて使うと、裏に回ったシートの
 * 日程変更と出欠が保存されなかった。**読み取りの失敗と「登録が無い」を分ける** —
 * 失敗を「登録が無い」と読むと、ほかのシートの行を片付けてしまう。
 */
async function readSheetsToSnapshot(): Promise<
  { ok: true; sheets: SheetRead[] } | { ok: false; reason: string }
> {
  const [active, list] = await Promise.all([
    readAppSettingStrict(SCHEDULE_URL_KEY),
    readAppSettingStrict(SCHEDULE_URLS_KEY),
  ]);
  if (!active.ok || !list.ok) return { ok: false, reason: "settings-read-failed" };
  const fromDb = active.value?.trim() ?? "";
  const displayedUrl = /^https?:\/\//i.test(fromDb)
    ? fromDb
    : (process.env.NEXT_PUBLIC_SCHEDULE_URL?.trim() ?? "");
  if (!displayedUrl) return { ok: false, reason: "no-url" };
  const sheets = new Map<string, SheetRead>();
  const displayedKey = scheduleSheetKey(displayedUrl);
  sheets.set(displayedKey, { url: displayedUrl, key: displayedKey, displayed: true });
  for (const s of parseRegisteredSchedules(list.value)) {
    const key = scheduleSheetKey(s.url);
    if (!sheets.has(key)) sheets.set(key, { url: s.url, key, displayed: false });
  }
  return { ok: true, sheets: [...sheets.values()] };
}

/** シートを 1 枚読む。1 日 1 回の処理なので、一時的な失敗は取り直す。 */
async function readSheet(url: string, attempts: number): Promise<ParsedSchedule | null> {
  for (let i = 1; ; i++) {
    const r = await fetchScheduleSheetFresh(url);
    if (r.ok) return r.data;
    if (i >= attempts) return null;
    await new Promise((resolve) => setTimeout(resolve, RETRY_WAIT_MS * i));
  }
}

function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Snapshot the character-sheets schedules into `schedule_past_sessions`,
 * including attendance data. Idempotent via UPSERT on rawDate.
 *
 * Why: character-sheets ages out old dates. Without an explicit
 * snapshot, attendance for those sessions is lost forever once they
 * disappear from the source page. Run this regularly (cron at 21:50
 * JST = right before raid time, when the latest answers are in) to
 * maintain a complete historical record.
 *
 * Storage format:
 *   - `attendances` jsonb: { "ParticipantName": "◯", ... }
 *     Name-keyed (not userId-keyed) for stability — character-sheets
 *     userIds are session-scoped strings; names are the human-readable
 *     identifier and survive user re-keying.
 *   - `user_names` jsonb: ["Alice","Bob",...] in document order so
 *     the column ordering can be reconstructed.
 *   - `sheet_key`: どのシートの行か (2026-12-23)。
 *
 * 2026-12-23: シートはキャッシュを通さず、その場で取りに行く。以前は TOP の描画と
 * 同じ保存済みの HTML を使っていて、最長 24 時間前の表を「今の表」として保存し、
 * 相手が落ちていても成功と記録していた。
 *
 * `attempts` は 1 枚あたりの取得の回数 (既定は 1 日 1 回の cron 向けの 3 回。画面の
 * ボタンからは 1 回)。
 */
export async function runScheduleSnapshot(
  opts: { attempts?: number; nowMs?: number } = {},
): Promise<ScheduleSnapshotRun> {
  const target = await readSheetsToSnapshot();
  if (!target.ok) return { ok: false, reason: target.reason, ...ZERO };

  const read = await pmap(target.sheets, SHEET_CONCURRENCY, async (s) => ({
    ...s,
    data: await readSheet(s.url, opts.attempts ?? 3),
  }));
  const readable = read.filter(
    (s): s is typeof s & { data: ParsedSchedule } => s.data !== null,
  );
  const failedSheets = read.length - readable.length;
  // 表示中のシートが読めなければ失敗にする (裏のシートだけで片付けると、印の無い
  // これからの行の持ち主が分からない)。
  if (!readable.some((s) => s.displayed)) {
    return { ok: false, reason: "fetch-failed", ...ZERO, failedSheets };
  }

  // CANDIDATE 行は「実際に開催されたわけではない候補日」なので
  // snapshot しない。これがないと CANDIDATE 由来の rawDate が DB に
  // 入り、merge 時に raw_date 照合だけで verified set に入って
  // DECISION 強制で過去日として表示されてしまう (= 「確定日以外の
  // 日付も過去日程として記録に残る」バグの真因)。
  const sheets: SnapshotSheet[] = readable.map((s) => ({
    key: s.key,
    displayed: s.displayed,
    decisions: s.data.sessions.filter((x) => x.status === "DECISION").map((x) => x.rawDate),
    candidates: s.data.sessions.filter((x) => x.status !== "DECISION").map((x) => x.rawDate),
  }));

  const supabase = createSupabaseServiceRoleClient();
  const todayStartMs = jstTodayStartMs(opts.nowMs ?? Date.now());

  // 保存済みの行: 今日から先は全部 (シートから消えた行を見つけるため)、過ぎた日は
  // シートにある日時の分だけ。
  //
  // RD-5 (2026-12-08 監査): この SELECT の失敗を素通しすると、手で作った行
  // (source='manual') を 'snapshot' で上書きし、別のシートの行も書き換える。
  // 読めなければ保存も片付けもしない。
  const sheetDates = [...new Set(sheets.flatMap((s) => [...s.decisions, ...s.candidates]))];
  const COLUMNS = "raw_date, parsed_date, source, sheet_key, excluded_at, attendances, user_names";
  const existingReads = await Promise.all([
    supabase
      .from("schedule_past_sessions")
      .select(COLUMNS)
      .gte("parsed_date", new Date(todayStartMs).toISOString()),
    ...chunk(sheetDates, DATE_CHUNK).map((dates) =>
      supabase.from("schedule_past_sessions").select(COLUMNS).in("raw_date", dates),
    ),
  ]);
  const existingErr = existingReads.find((r) => r.error)?.error;
  if (existingErr) {
    return {
      ok: false,
      reason: dbError("既存の過去日程の確認", existingErr),
      ...ZERO,
      failedSheets,
    };
  }
  const stored = new Map<string, SnapshotStoredRow>();
  /** 出欠が 1 つでも入っている、保存済みの行。 */
  const storedAttendances = new Map<
    string,
    { attendances: Record<string, string>; user_names: unknown; sheetKey: string | null }
  >();
  for (const r of existingReads.flatMap((x) => x.data ?? [])) {
    const saved = r.attendances as Record<string, string> | null;
    if (saved && Object.keys(saved).length > 0) {
      storedAttendances.set(r.raw_date as string, {
        attendances: saved,
        user_names: r.user_names,
        sheetKey: (r.sheet_key as string | null) ?? null,
      });
    }
    stored.set(r.raw_date as string, {
      rawDate: r.raw_date as string,
      startMs: Date.parse(r.parsed_date as string),
      source: (r.source as string | null) ?? null,
      sheetKey: (r.sheet_key as string | null) ?? null,
      excluded: r.excluded_at !== null,
    });
  }

  const plan = planScheduleSnapshot({
    sheets,
    knownKeys: new Set(target.sheets.map((s) => s.key)),
    stored: [...stored.values()],
    todayStartMs,
  });

  // 片付ける行のうち、手動紐づけした FFLogs ログ (schedule_past_session_logs の
  // source='manual') を持つ日は残す。子の表は ON DELETE CASCADE なので、親を消すと
  // 手入力のログまで巻き添えになる (再入力でしか復旧できない)。
  //
  // RD-5 (2026-12-08 監査): この SELECT の失敗を素通しすると守る日が空になる。
  // 読めなかったら片付けも保存もせずに失敗で返す (次の実行で取り直す)。
  const protectedDates = new Set<string>();
  for (const dates of chunk(plan.deletes, DATE_CHUNK)) {
    const { data: manualLogRows, error: manualLogErr } = await supabase
      .from("schedule_past_session_logs")
      .select("raw_date")
      .in("raw_date", dates)
      .eq("source", "manual");
    if (manualLogErr) {
      return {
        ok: false,
        reason: dbError("手入力ログの確認", manualLogErr),
        ...ZERO,
        failedSheets,
      };
    }
    for (const r of manualLogRows ?? []) protectedDates.add(r.raw_date as string);
  }

  // 2026-12-29: シートの側に出欠が 1 つも無い日は、保存してある出欠を残す。相手の HTML の
  // 名前か出欠の欄だけ形が変わると、日付は読めるので、過ぎた日の出欠を全部空で上書きして
  // 「成功」と記録していた (保存した出欠は戻せない)。
  let keptAttendances = 0;
  // Build name-keyed attendance maps for each session.
  const sessionOf = new Map(
    readable.map((s) => [
      s.key,
      { users: s.data.users, byDate: new Map(s.data.sessions.map((x) => [x.rawDate, x])) },
    ]),
  );
  const rows = plan.writes.flatMap((w) => {
    const sheet = sessionOf.get(w.sheetKey);
    const s = sheet?.byDate.get(w.rawDate);
    if (!sheet || !s) return [];
    const byName: Record<string, string> = {};
    for (const u of sheet.users) {
      const sym = s.attendances[u.userId];
      if (sym) byName[u.name] = sym;
    }
    const before = Object.keys(byName).length === 0 ? storedAttendances.get(w.rawDate) : undefined;
    // 別のシートの出欠は引き継がない (切り替えた先の、まだ誰も入れていない日)。
    const kept = before && (before.sheetKey === null || before.sheetKey === w.sheetKey) ? before : undefined;
    if (kept) keptAttendances += 1;
    return [
      {
        raw_date: s.rawDate,
        parsed_date: s.date.toISOString(),
        start_time: s.startTime,
        end_time: s.endTime,
        day_of_week: s.dayOfWeek,
        source: w.source,
        attendances: kept?.attendances ?? byName,
        user_names: kept?.user_names ?? sheet.users.map((u) => u.name),
        sheet_key: w.sheetKey,
      },
    ];
  });

  // UPSERT all rows. For Discord-only rows (source='discord') we
  // overwrite source to 'snapshot' since we now have richer data —
  // but we don't touch the date columns that match anyway. Existing
  // 'manual' rows keep their source (`snapshot-plan.ts`).
  if (rows.length > 0) {
    const { error } = await supabase
      .from("schedule_past_sessions")
      .upsert(rows, { onConflict: "raw_date" });
    if (error) {
      return {
        ok: false,
        reason: dbError("スナップショット保存", error),
        ...ZERO,
        scanned: rows.length,
        failedSheets,
      };
    }
  }
  const inserted = plan.writes.filter((w) => w.isNew).length;
  const saved = { scanned: rows.length, inserted, updated: rows.length - inserted, keptAttendances };

  // 片付けは保存の後 (時刻や日をずらした予定の、新しい行を先に残す)。`source` を
  // もう一度絞るのは、読んでから消すまでに手で作り直した行を消さないため。
  let cleanedCandidates = 0;
  const deletable = plan.deletes.filter((d) => !protectedDates.has(d));
  for (const dates of chunk(deletable, DATE_CHUNK)) {
    const { count, error: cleanupErr } = await supabase
      .from("schedule_past_sessions")
      .delete({ count: "exact" })
      .in("raw_date", dates)
      .eq("source", "snapshot");
    if (cleanupErr) {
      return {
        ok: false,
        reason: dbError("無くなった日程の片付け", cleanupErr),
        ...saved,
        cleanedCandidates,
        failedSheets,
      };
    }
    cleanedCandidates += count ?? 0;
  }

  return { ok: true, ...saved, cleanedCandidates, failedSheets };
}
