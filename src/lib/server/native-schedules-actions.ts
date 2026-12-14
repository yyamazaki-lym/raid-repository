"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { assertAdminResult } from "./auth";
import { dbError } from "./db-error";
import {
  DEFAULT_NATIVE_SCHEDULE_ID,
  MAX_NATIVE_SCHEDULES,
  NATIVE_ACTIVE_SCHEDULE_ID_KEY,
  NATIVE_SCHEDULE_NAME_MAX,
  isNativeScheduleId,
} from "@/lib/schedule/settings-keys";
import { readActiveNativeScheduleIdStrict } from "@/lib/schedule/native-active";
import {
  chunkIds,
  clearCountMatches,
  clearRefusal,
  summarizeScheduleSessions,
  type NativeScheduleContents,
  type ScheduleSessionBrief,
} from "@/lib/schedule/native-schedule-clear";
import { invalidateMissingPracticeDays } from "./practice-log-missing-days";

/**
 * 自前スケジュール (native) の一覧 CRUD と切替 (2026-09-18 段階 1)。
 *
 * 一覧は `native_schedules` テーブル、**表示中は
 * `app_settings.native_schedule_active_id` の 1 キー**。同期式が
 * 「一覧は app_settings の JSON / 表示中は schedule_url」で切替を成立させて
 * いるのと同じ形で、切替は 1 キーの差し替えに閉じる。
 *
 * 段階 1 の範囲: セッションと出欠だけがスケジュール別。メンバー・既定時刻・
 * 定期枠・凡例・日付メモ・FFLogs 紐づけ・過去ログは全スケジュール共通。
 *
 * ⚠ **削除は「予定が 1 件も無いスケジュール」に限る。** FK は ON DELETE
 * CASCADE なので、行が残ったまま消すと**過去の予定と出欠がまとめて消える**。
 * 誤操作で履歴が飛ぶのを防ぐため、空でないスケジュールは server 側で拒否
 * する (UI にも同じ条件を出すが、最後の砦はここ)。
 *
 * 2026-12-14 監査 RG-3: 「空にする」入口が無かったので足した
 * (`previewNativeScheduleContentsAction` で消える中身を見せ、
 * `clearNativeScheduleSessionsAction` で消す)。削除とは別の操作のまま。
 * 条件の理由は `src/lib/schedule/native-schedule-clear.ts`。
 */

type ActionResult<T = unknown> =
  | ({ ok: true } & T)
  | { ok: false; reason: string };

/** 制御文字を落として前後の空白を削る。空文字になったら null。 */
function normalizeScheduleName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = Array.from(raw)
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join("")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, NATIVE_SCHEDULE_NAME_MAX);
}

/** スケジュールを 1 件追加する。追加しただけでは表示は切り替わらない。 */
export async function createNativeScheduleAction(
  rawName: string,
): Promise<ActionResult<{ id: string }>> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const name = normalizeScheduleName(rawName);
  if (!name) return { ok: false, reason: "名前を入力してください" };

  const supabase = await createClient();
  const { count, error: countErr } = await supabase
    .from("native_schedules")
    .select("id", { count: "exact", head: true });
  if (countErr) {
    return { ok: false, reason: dbError("スケジュール数の確認", countErr) };
  }
  if ((count ?? 0) >= MAX_NATIVE_SCHEDULES) {
    return {
      ok: false,
      reason: `登録できるのは ${MAX_NATIVE_SCHEDULES} 件までです`,
    };
  }

  const { data, error } = await supabase
    .from("native_schedules")
    .insert({ name, sort_order: count ?? 0 })
    .select("id")
    .single();
  if (error) return { ok: false, reason: dbError("スケジュール追加", error) };
  return { ok: true, id: (data as { id: string }).id };
}

/** 名前を変える。予定・出欠には影響しない。 */
export async function renameNativeScheduleAction(
  rawId: string,
  rawName: string,
): Promise<ActionResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  if (!isNativeScheduleId(rawId)) {
    return { ok: false, reason: "対象が正しくありません" };
  }
  const name = normalizeScheduleName(rawName);
  if (!name) return { ok: false, reason: "名前を入力してください" };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("native_schedules")
    .update({ name })
    .eq("id", rawId.trim())
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, reason: dbError("名前の変更", error) };
  if (!data) return { ok: false, reason: "対象が見つかりませんでした" };
  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return { ok: true };
}

/**
 * 表示するスケジュールを切り替える (全員に反映)。
 *
 * 実体は `app_settings.native_schedule_active_id` の差し替えなので、予定表の
 * 描画・候補日の自動生成・Discord 通知・自動確定・催促・出席サマリーが
 * まとめて追従する。
 */
export async function selectNativeScheduleAction(
  rawId: string,
): Promise<ActionResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  if (!isNativeScheduleId(rawId)) {
    return { ok: false, reason: "対象が正しくありません" };
  }
  const id = rawId.trim();

  const supabase = await createClient();
  // 存在しない id を表示中にすると「予定が 1 件も無い」画面になるので、
  // 実在を確かめてから書く。
  const { data: found, error: findErr } = await supabase
    .from("native_schedules")
    .select("id")
    .eq("id", id)
    .maybeSingle();
  if (findErr) {
    return { ok: false, reason: dbError("スケジュールの確認", findErr) };
  }
  if (!found) return { ok: false, reason: "対象が見つかりませんでした" };

  const { error } = await supabase
    .from("app_settings")
    .upsert(
      { key: NATIVE_ACTIVE_SCHEDULE_ID_KEY, value: id },
      { onConflict: "key" },
    );
  if (error) {
    return { ok: false, reason: dbError("表示スケジュールの切替", error) };
  }
  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return { ok: true };
}

/**
 * スケジュールを削除する。**予定が 1 件でも残っていれば拒否する。**
 *
 * FK が ON DELETE CASCADE なので、残したまま消すと予定と出欠が道連れになる。
 * 「空にしてから消す」を強制すれば、消える前に必ず一度は予定の一覧を見る
 * ことになる。既定スケジュールと表示中のものも消せない。
 */
export async function deleteNativeScheduleAction(
  rawId: string,
): Promise<ActionResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  if (!isNativeScheduleId(rawId)) {
    return { ok: false, reason: "対象が正しくありません" };
  }
  const id = rawId.trim();
  if (id === DEFAULT_NATIVE_SCHEDULE_ID) {
    return { ok: false, reason: "既定のスケジュールは削除できません" };
  }
  // 読めなかったら断る (既定に倒して「表示中でない」ことにしない)。
  const activeId = await readActiveNativeScheduleIdStrict();
  if (activeId === null) {
    return { ok: false, reason: "表示中のスケジュールを確かめられませんでした" };
  }
  if (id === activeId) {
    return { ok: false, reason: "表示中のスケジュールは削除できません" };
  }

  const supabase = await createClient();
  const { count, error: countErr } = await supabase
    .from("native_schedule_sessions")
    .select("id", { count: "exact", head: true })
    .eq("schedule_id", id);
  if (countErr) {
    return { ok: false, reason: dbError("予定の確認", countErr) };
  }
  if ((count ?? 0) > 0) {
    return {
      ok: false,
      reason: `予定が ${count} 件残っています (先に空にしてください)`,
    };
  }

  const { error } = await supabase
    .from("native_schedules")
    .delete()
    .eq("id", id);
  if (error) return { ok: false, reason: dbError("スケジュール削除", error) };
  return { ok: true };
}

/** 予定を 1 回に読む行の数 (PostgREST の既定の上限と同じ)。 */
const CLEAR_PAGE = 1000;
/** 予定を読むページの上限 (1 つのスケジュールに 20,000 件を超える予定は扱わない)。 */
const CLEAR_MAX_PAGES = 20;
/** `in()` は値を URL に載せるので、予定の id は小さく分ける。 */
const CLEAR_IN_CHUNK = 100;

type SupabaseServer = Awaited<ReturnType<typeof createClient>>;

/**
 * 空にする対象として受けてよいスケジュールか (admin・id の形・既定でない・
 * 表示中でない・実在する)。確認と実行の両方が同じ確かめを通る。
 */
async function resolveClearTarget(
  rawId: unknown,
): Promise<ActionResult<{ id: string; supabase: SupabaseServer }>> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  if (!isNativeScheduleId(rawId)) {
    return { ok: false, reason: "対象が正しくありません" };
  }
  const id = rawId.trim();
  // 表示中のスケジュールは、読めなかったら断る (2026-12-14 の見直し)。
  // `getActiveNativeScheduleId()` は読み取りの失敗でも既定を返すので、
  // それで判定すると、表示中のスケジュールが「表示中でない」ことになる。
  const activeId = await readActiveNativeScheduleIdStrict();
  if (activeId === null) {
    return { ok: false, reason: "表示中のスケジュールを確かめられませんでした" };
  }
  const refusal = clearRefusal({
    id,
    activeId,
    defaultId: DEFAULT_NATIVE_SCHEDULE_ID,
  });
  if (refusal === "default") {
    return { ok: false, reason: "既定のスケジュールの予定は空にできません" };
  }
  if (refusal === "active") {
    return { ok: false, reason: "表示中のスケジュールの予定は空にできません" };
  }
  const supabase = await createClient();
  const { data: found, error } = await supabase
    .from("native_schedules")
    .select("id")
    .eq("id", id)
    .maybeSingle();
  if (error) return { ok: false, reason: dbError("スケジュールの確認", error) };
  if (!found) return { ok: false, reason: "対象が見つかりませんでした" };
  return { ok: true, id, supabase };
}

/**
 * 空にする前の確かめ: そのスケジュールの予定の数・確定の数・期間と、予定と
 * 一緒に消える出欠の回答・紐づけたログの数を返す (2026-12-14 監査 RG-3)。
 * 書き込まない。
 */
export async function previewNativeScheduleContentsAction(
  rawId: string,
): Promise<ActionResult<{ contents: NativeScheduleContents }>> {
  const target = await resolveClearTarget(rawId);
  if (!target.ok) return target;
  const { id, supabase } = target;

  const sessions: (ScheduleSessionBrief & { id: string })[] = [];
  for (let page = 0; ; page += 1) {
    if (page >= CLEAR_MAX_PAGES) {
      return { ok: false, reason: "予定が多すぎて確かめられません" };
    }
    const { data, error } = await supabase
      .from("native_schedule_sessions")
      .select("id, raw_date, parsed_date, status")
      .eq("schedule_id", id)
      .order("id", { ascending: true })
      .range(page * CLEAR_PAGE, page * CLEAR_PAGE + CLEAR_PAGE - 1);
    if (error) return { ok: false, reason: dbError("予定の確認", error) };
    const got = (data ?? []) as (ScheduleSessionBrief & { id: string })[];
    sessions.push(...got);
    if (got.length < CLEAR_PAGE) break;
  }

  let attendances = 0;
  let logs = 0;
  for (const ids of chunkIds(
    sessions.map((s) => s.id),
    CLEAR_IN_CHUNK,
  )) {
    const a = await supabase
      .from("native_schedule_attendances")
      .select("session_id", { count: "exact", head: true })
      .in("session_id", ids);
    if (a.error) return { ok: false, reason: dbError("出欠の確認", a.error) };
    attendances += a.count ?? 0;
    const l = await supabase
      .from("native_schedule_session_logs")
      .select("id", { count: "exact", head: true })
      .in("native_session_id", ids);
    if (l.error) return { ok: false, reason: dbError("ログの確認", l.error) };
    logs += l.count ?? 0;
  }
  return {
    ok: true,
    contents: { ...summarizeScheduleSessions(sessions), attendances, logs },
  };
}

/**
 * スケジュールの予定をすべて消す (2026-12-14 監査 RG-3)。出欠の回答と、予定に
 * 紐づけたログの URL は外部キーの ON DELETE CASCADE で一緒に消える。
 * スケジュール自体は残る (削除は別の操作のまま)。
 *
 * `expectedSessions` は、確かめた時 (`previewNativeScheduleContentsAction`) の
 * 予定の数。今の数と違えば消さない — 確認の小窓に出した中身と、実際に消える
 * 中身が同じであることを保つ。既定・表示中のスケジュールは確かめの段で断る。
 *
 * ⚠ 過去の予定の出欠はブラウザからは消せない (schema の RB-1 のトリガー) が、
 * 予定を消したときの CASCADE は表の所有者の権限で走るので通る (1 件ずつの
 * `deleteNativeScheduleSessionAction` と同じ経路)。
 */
export async function clearNativeScheduleSessionsAction(
  rawId: string,
  expectedSessions: number,
): Promise<ActionResult<{ removed: number }>> {
  const target = await resolveClearTarget(rawId);
  if (!target.ok) return target;
  const { id, supabase } = target;

  const { count, error: countErr } = await supabase
    .from("native_schedule_sessions")
    .select("id", { count: "exact", head: true })
    .eq("schedule_id", id);
  if (countErr) return { ok: false, reason: dbError("予定の確認", countErr) };
  const current = count ?? 0;
  if (!clearCountMatches(expectedSessions, current)) {
    return {
      ok: false,
      reason: `予定の数が確かめた時と違います (今は ${current} 件)。もう一度確かめてください`,
    };
  }

  const { data, error } = await supabase
    .from("native_schedule_sessions")
    .delete()
    .eq("schedule_id", id)
    .select("id");
  if (error) return { ok: false, reason: dbError("予定の削除", error) };
  const removed = data?.length ?? 0;
  // 数えた時は 1 件以上あったのに 1 行も消えていない = RLS が黙って 0 行に
  // した (セッションの admin の印が古い、など)。「消しました」とは言わない。
  if (removed === 0) return { ok: false, reason: "予定を消せませんでした" };
  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  // 確定の予定が減る (出席サマリーと「ログが欠けている日」は全スケジュールの
  // 確定の予定を数える)。公開デモの欠けている日のキャッシュを捨てる。
  await invalidateMissingPracticeDays();
  return { ok: true, removed };
}
