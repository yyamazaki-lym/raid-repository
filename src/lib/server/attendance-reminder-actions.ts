"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { assertAdminResult } from "./auth";
import { dbError } from "./db-error";
import {
  buildReminderPreviews,
  dispatchAttendanceReminder,
  fetchAttendanceReminderSettings,
  type ReminderPreview,
} from "./attendance-reminder";
import {
  REMINDER_BUTTONS_KEY,
  REMINDER_CHANNEL_KEY,
  REMINDER_ENABLED_KEY,
  REMINDER_EXCLUDED_KEY,
  REMINDER_HOUR_KEY,
  REMINDER_LEAD_DAYS_KEY,
  REMINDER_CADENCE_KEY,
  REMINDER_CADENCES,
  type ReminderCadence,
  REMINDER_MEMBER_MAP_KEY,
  REMINDER_TEMPLATE_KEY,
  REMINDER_TEMPLATE_MAX,
} from "@/lib/schedule/attendance-reminder-keys";

/**
 * 出欠催促の設定 Server Actions (2026-08-30)。
 * 権限は他の設定系と同じ `assertAdminResult` + RLS の二層。
 */

type WriteResult = { ok: true } | { ok: false; reason: string };

const DISCORD_ID_RE = /^\d{17,20}$/;

async function saveSetting(key: string, value: string): Promise<WriteResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("app_settings")
    .upsert({ key, value }, { onConflict: "key" });
  if (error) return { ok: false, reason: dbError("催促設定の保存", error) };
  try {
    revalidatePath("/");
  } catch {
    // best-effort
  }
  return { ok: true };
}

export async function setAttendanceReminderEnabledAction(
  enabled: boolean,
): Promise<WriteResult> {
  return saveSetting(REMINDER_ENABLED_KEY, enabled ? "true" : "false");
}

/**
 * 回答ボタン (W-21、2026-10-05)。ON でも、サーバーに DISCORD_PUBLIC_KEY が無い
 * 間・同期式の間は付かない (`reminderButtons`)。
 */
export async function setAttendanceReminderButtonsAction(
  enabled: boolean,
): Promise<WriteResult> {
  return saveSetting(REMINDER_BUTTONS_KEY, enabled ? "true" : "false");
}

export async function setAttendanceReminderChannelAction(
  channelId: string,
): Promise<WriteResult> {
  const t = channelId.trim();
  if (t && !DISCORD_ID_RE.test(t)) {
    return { ok: false, reason: "チャンネル ID は 17〜20 桁の数字です" };
  }
  return saveSetting(REMINDER_CHANNEL_KEY, t);
}

export async function setAttendanceReminderHourAction(
  hour: number,
): Promise<WriteResult> {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    return { ok: false, reason: "時刻は 0〜23 で指定してください" };
  }
  return saveSetting(REMINDER_HOUR_KEY, String(hour));
}

export async function setAttendanceReminderLeadDaysAction(
  days: number,
): Promise<WriteResult> {
  if (!Number.isInteger(days) || days < 0 || days > 14) {
    return { ok: false, reason: "日数は 0〜14 で指定してください" };
  }
  return saveSetting(REMINDER_LEAD_DAYS_KEY, String(days));
}

/**
 * 催促の頻度 (W-20、2026-09-07)。`once` (既定 / 現行挙動) /
 * `once_plus_day_of` (期限 + 当日) / `daily` (期限から当日まで毎日)。
 */
export async function setAttendanceReminderCadenceAction(
  cadence: string,
): Promise<WriteResult> {
  if (!(REMINDER_CADENCES as readonly string[]).includes(cadence)) {
    return { ok: false, reason: "催促の頻度の指定が不正です" };
  }
  return saveSetting(REMINDER_CADENCE_KEY, cadence);
}

/**
 * 表示名 → Discord ユーザー ID の対応表。UI からは
 * `[{ name, discordUserId }]` の配列で受け、JSON オブジェクトで保存する。
 */
export async function setAttendanceReminderMemberMapAction(
  entries: Array<{ name: string; discordUserId: string }>,
): Promise<WriteResult> {
  const map: Record<string, string> = {};
  for (const e of entries) {
    const name = e.name.trim();
    const id = e.discordUserId.trim();
    if (!name) continue;
    if (!id) continue; // 空 = 未設定として単に落とす
    if (!DISCORD_ID_RE.test(id)) {
      return {
        ok: false,
        reason: `「${name}」の ID が不正です (17〜20 桁の数字)`,
      };
    }
    map[name] = id;
  }
  return saveSetting(REMINDER_MEMBER_MAP_KEY, JSON.stringify(map));
}

/** 催促対象から常に外す表示名。 */
export async function setAttendanceReminderExcludedAction(
  names: string[],
): Promise<WriteResult> {
  const cleaned = Array.from(
    new Set(names.map((n) => n.trim()).filter((n) => n.length > 0)),
  );
  return saveSetting(REMINDER_EXCLUDED_KEY, JSON.stringify(cleaned));
}

/**
 * 催促の文面 (`attendance_reminder_template`) を保存する (2026-12-10)。
 *
 * 2026-12-09 の精査 (RF-4) では、設定の画面に入力欄が無く、呼ぶ所が 1 つも
 * 無いまま外から呼べる入口だけが残っていたので外した。入力欄
 * (`attendance-reminder-section.tsx`) を足したので、それと一緒に戻す。
 *
 * - 権限は他の設定と同じ (`saveSetting` の `assertAdminResult` + RLS)
 * - 空 (空白だけ) は空文字で保存する。読む側 (`attendance-reminder.ts` の
 *   `buildReminderMessage`) は空を既定の文面 (`REMINDER_DEFAULT_TEMPLATE`) として扱う
 * - 上限は Discord の本文と同じ 2000 字。差し込みで伸びるぶんは送る直前に収める
 */
export async function setAttendanceReminderTemplateAction(
  template: string,
): Promise<WriteResult> {
  const value = typeof template === "string" ? template : "";
  if (value.length > REMINDER_TEMPLATE_MAX) {
    return { ok: false, reason: "テンプレートは 2000 文字以内で入力してください" };
  }
  return saveSetting(REMINDER_TEMPLATE_KEY, value.trim() ? value : "");
}

export type AttendanceReminderSettings = {
  enabled: boolean;
  channelId: string;
  hour: number;
  leadDays: number;
  /** W-20 (2026-09-07): 催促の頻度。既定 `once` = 現行挙動。 */
  cadence: ReminderCadence;
  /** 表示名 → Discord ユーザー ID。 */
  memberMap: Record<string, string>;
  excluded: string[];
  template: string;
  /**
   * 設定 UI の候補として出すメンバー表示名 (現在のスケジュールソース由来)。
   * 取得できないときは空 = 手入力にフォールバック。
   */
  memberNames: string[];
  /** W-21 (2026-10-05): 回答ボタンを付けるか。 */
  buttonsEnabled: boolean;
  /** サーバーに DISCORD_PUBLIC_KEY があるか。 */
  buttonsReady: boolean;
};

/**
 * 設定 UI の初期値をまとめて読む。個別 fetch を UI から何本も張らない
 * ため 1 アクションに束ねる (FflogsSyncSection の status 取得と同方針)。
 */
export async function getAttendanceReminderSettingsAction(): Promise<
  { ok: true; settings: AttendanceReminderSettings } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  try {
    const settings = await fetchAttendanceReminderSettings();
    return { ok: true, settings };
  } catch (e) {
    // 2026-10-07 セキュリティ精査: 例外の中身 (DB のエラー文など) は返さず
    // ログにだけ出す (dbError の方針)。
    return { ok: false, reason: dbError("催促設定の取得", e) };
  }
}

/**
 * 設定画面用のプレビュー。「今の設定なら誰に飛ぶか」を送信前に確認できる
 * ようにする (メンションは取り消せないので、空撃ちを防ぐ意味が大きい)。
 *
 * 2026-10-02 (複数スケジュールの段階 2): 対象日の予定が全スケジュール分に
 * なったので、予定ごとに返す (空配列 = 対象の予定なし)。
 */
export async function previewAttendanceReminderAction(): Promise<
  { ok: true; previews: ReminderPreview[] } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  try {
    const previews = await buildReminderPreviews();
    return { ok: true, previews };
  } catch (e) {
    return { ok: false, reason: dbError("催促のプレビュー", e) };
  }
}

/**
 * 手動送信 (テスト)。ON/OFF・目標時刻・dedup をすべて無視して即送る。
 * cron を待たずに実挙動を確認するための導線。
 */
export async function sendAttendanceReminderNowAction(): Promise<
  { ok: true; posted: number; reason?: string } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const r = await dispatchAttendanceReminder({
    respectToggle: false,
    respectDedup: false,
    respectHour: false,
  });
  if (!r.ok) return r;
  return { ok: true, posted: r.posted, reason: r.reason };
}
