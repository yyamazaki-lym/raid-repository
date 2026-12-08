import "server-only";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { dbError } from "@/lib/server/db-error";
import { fetchScheduleRaw } from "@/lib/schedule/next-session";

/**
 * Snapshot the current character-sheets schedule into
 * `schedule_past_sessions`, including attendance data. Idempotent
 * via UPSERT on rawDate.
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
 */
export async function runScheduleSnapshot(): Promise<{
  ok: boolean;
  reason?: string;
  /** Sessions found in character-sheets (DECISION 行のみカウント). */
  scanned: number;
  /** Of `scanned`, how many were inserted (new). */
  inserted: number;
  /** Of `scanned`, how many were updated (existing rawDate, refreshed attendances). */
  updated: number;
  /**
   * char-sheets で CANDIDATE に戻された / 元から CANDIDATE だった
   * rawDate に該当する `source='snapshot'` row を削除した件数。
   * 過去のバグで蓄積された CANDIDATE 由来 row を次回 snapshot 実行時
   * に自動掃除する。`source='discord'` / `'manual'` の row は対象外。
   */
  cleanedCandidates: number;
}> {
  const result = await fetchScheduleRaw();
  if (!result.ok) {
    return {
      ok: false,
      reason: result.reason,
      scanned: 0,
      inserted: 0,
      updated: 0,
      cleanedCandidates: 0,
    };
  }

  const { users, sessions } = result.data;

  // CANDIDATE 行は「実際に開催されたわけではない候補日」なので
  // snapshot しない。これがないと CANDIDATE 由来の rawDate が DB に
  // 入り、merge 時に raw_date 照合だけで verified set に入って
  // DECISION 強制で過去日として表示されてしまう (= 「確定日以外の
  // 日付も過去日程として記録に残る」バグの真因)。
  const decisionSessions = sessions.filter((s) => s.status === "DECISION");
  const candidateRawDates = sessions
    .filter((s) => s.status !== "DECISION")
    .map((s) => s.rawDate);

  if (decisionSessions.length === 0 && candidateRawDates.length === 0) {
    return {
      ok: true,
      scanned: 0,
      inserted: 0,
      updated: 0,
      cleanedCandidates: 0,
    };
  }

  const supabase = createSupabaseServiceRoleClient();

  // 既存 snapshot 由来 row のうち、char-sheets で現在 CANDIDATE な
  // rawDate に一致するものを delete。新規混入を止める DECISION フィルタ
  // と組み合わせ、過去のバグで蓄積された CANDIDATE 由来 row を次回
  // snapshot 実行時に自動掃除する。`source='discord'` / `'manual'` は
  // authoritative / admin 操作なので touch しない。
  let cleanedCandidates = 0;
  if (candidateRawDates.length > 0) {
    // 手動紐づけした FFLogs ログ (schedule_past_session_logs.source='manual')
    // を持つ raw_date は掃除対象から除外する。schedule_past_session_logs.raw_date
    // は親 schedule_past_sessions への ON DELETE CASCADE 参照なので、親 snapshot
    // 行を消すと同じ raw_date の手入力ログまで巻き添え削除されてしまう
    // (再入力でしか復旧できないサイレントなデータ喪失)。親を残せば cascade は
    // 起きないため、手動ログのある日付は snapshot 行を残す方を優先する。
    //
    // RD-5 (2026-12-08 監査): この SELECT の失敗を素通しすると protectedDates が
    // 空になり、守るはずの手入力ログまで DELETE の cascade で消える (戻せない)。
    // 読めなかったら掃除も保存もせずに失敗で返す (次の実行で取り直す)。
    const { data: manualLogRows, error: manualLogErr } = await supabase
      .from("schedule_past_session_logs")
      .select("raw_date")
      .in("raw_date", candidateRawDates)
      .eq("source", "manual");
    if (manualLogErr) {
      return {
        ok: false,
        reason: dbError("手入力ログの確認", manualLogErr),
        scanned: 0,
        inserted: 0,
        updated: 0,
        cleanedCandidates: 0,
      };
    }
    const protectedDates = new Set(
      (manualLogRows ?? []).map((r) => r.raw_date as string),
    );
    const deletableDates = candidateRawDates.filter(
      (d) => !protectedDates.has(d),
    );
    if (deletableDates.length > 0) {
      const { count, error: cleanupErr } = await supabase
        .from("schedule_past_sessions")
        .delete({ count: "exact" })
        .in("raw_date", deletableDates)
        .eq("source", "snapshot");
      if (cleanupErr) {
        return {
          ok: false,
          reason: dbError("候補日の掃除", cleanupErr),
          scanned: 0,
          inserted: 0,
          updated: 0,
          cleanedCandidates: 0,
        };
      }
      cleanedCandidates = count ?? 0;
    }
  }

  if (decisionSessions.length === 0) {
    // 候補日のみ存在 (DECISION 0 件) のケース。cleanup だけ実施して終了。
    return {
      ok: true,
      scanned: 0,
      inserted: 0,
      updated: 0,
      cleanedCandidates,
    };
  }

  const userNames = users.map((u) => u.name);

  // Build name-keyed attendance maps for each session.
  type Row = {
    raw_date: string;
    parsed_date: string;
    start_time: string;
    end_time: string;
    day_of_week: string;
    source: "snapshot" | "manual";
    attendances: Record<string, string>;
    user_names: string[];
  };
  const rows: Row[] = decisionSessions.map((s) => {
    const byName: Record<string, string> = {};
    for (const u of users) {
      const sym = s.attendances[u.userId];
      if (sym) byName[u.name] = sym;
    }
    return {
      raw_date: s.rawDate,
      parsed_date: s.date.toISOString(),
      start_time: s.startTime,
      end_time: s.endTime,
      day_of_week: s.dayOfWeek,
      source: "snapshot",
      attendances: byName,
      user_names: userNames,
    };
  });

  // Detect existing rows so we can report inserted vs updated.
  const rawDates = rows.map((r) => r.raw_date);
  // RD-5 (2026-12-08 監査): この SELECT の失敗を素通しすると manualParentDates が
  // 空になり、admin が手で作った行 (source='manual') を 'snapshot' で上書きして
  // しまう (以後の候補日の掃除の巻き添え対象に落ちる)。読めなければ保存しない。
  const { data: existing, error: existingErr } = await supabase
    .from("schedule_past_sessions")
    .select("raw_date, source")
    .in("raw_date", rawDates);
  if (existingErr) {
    return {
      ok: false,
      reason: dbError("既存の過去日程の確認", existingErr),
      scanned: rows.length,
      inserted: 0,
      updated: 0,
      cleanedCandidates,
    };
  }
  const existingSet = new Set(
    (existing ?? []).map((r) => r.raw_date as string),
  );
  // admin が手動作成した行 (source='manual') は、DECISION 再スナップショット時も
  // 'manual' を維持する。ここで 'snapshot' に上書きすると、後で同じ日付が
  // CANDIDATE 化した際に snapshot 限定の掃除 (上記) の巻き添え対象へ落ちてしまう。
  const manualParentDates = new Set(
    (existing ?? [])
      .filter((r) => (r.source as string) === "manual")
      .map((r) => r.raw_date as string),
  );

  // UPSERT all rows. For Discord-only rows (source='discord') we
  // overwrite source to 'snapshot' since we now have richer data —
  // but we don't touch the date columns that match anyway. Existing
  // 'manual' rows keep their source (see above).
  const rowsToUpsert = rows.map((r) =>
    manualParentDates.has(r.raw_date)
      ? { ...r, source: "manual" as const }
      : r,
  );
  const { error } = await supabase
    .from("schedule_past_sessions")
    .upsert(rowsToUpsert, { onConflict: "raw_date" });
  if (error) {
    return {
      ok: false,
      reason: dbError("スナップショット保存", error),
      scanned: rows.length,
      inserted: 0,
      updated: 0,
      cleanedCandidates,
    };
  }

  const inserted = rows.length - existingSet.size;
  const updated = existingSet.size;
  return {
    ok: true,
    scanned: rows.length,
    inserted,
    updated,
    cleanedCandidates,
  };
}
