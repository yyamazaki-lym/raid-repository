"use server";

import { revalidatePath } from "next/cache";
import { assertAdminResult } from "./auth";
import { dbError } from "./db-error";
import {
  createClient,
  createSupabaseServiceRoleClient,
} from "@/lib/supabase/server";

export type DataInitCounts = {
  tags: number;
  category_macros: number;
  // TODO #94 (2026-08-28) の追加テーブル。categories 経由の CASCADE で
  // 消えるもの (waymarks / bis_links / weekly_checks) も件数を出すため明示。
  category_waymarks: number;
  category_bis_links: number;
  category_bis_slots: number;
  loot_weekly_checks: number;
  // FFLogs 由来の 3 テーブルは categories への FK が SET NULL / FK 無しで、
  // 明示削除しないと category_id=NULL の行として残り続ける (不可視のゴミ)。
  fflogs_fights: number;
  fflogs_report_syncs: number;
  fflogs_report_videos: number;
  // 2026-12-15 (監査 RG-4 + RH-3 の決定): 選んだときだけ消す 3 表。選ばなければ 0。
  fflogs_report_blocklist: number;
  fflogs_attendance_actuals: number;
  fflogs_attendance_unresolved: number;
  category_link_reads: number;
  fflogs_notify_state: number;
  recruitment_templates: number;
  strategy_docs: number;
  mitigation_entries: number;
  mitigation_phases: number;
  loot_entries: number;
  loot_items: number;
  category_links: number;
  categories: number;
  schedule_session_memos: number;
  schedule_past_session_logs: number;
  schedule_past_sessions: number;
  app_settings: number;
};

export type DataInitResult =
  | { ok: true; counts: DataInitCounts }
  | { ok: false; reason: string; partial?: Partial<DataInitCounts> };

/**
 * 全データ初期化で、消すかどうかを選べる範囲 (2026-12-15、監査 RG-4 + RH-3 の決定)。
 *
 * どちらも省くと今までどおりの動き (設定は消す・3 表は消さない)。
 */
export type DataInitOptions = {
  /** アプリ設定 (`app_settings`) も消す。既定は true。 */
  deleteSettings?: boolean;
  /**
   * 除外したレポート (`fflogs_report_blocklist`) と、出席の突合の 2 表
   * (`fflogs_attendance_actuals` / `fflogs_attendance_unresolved`) も消す。
   * 既定は false。
   */
  deleteLogExtras?: boolean;
};

/**
 * TODO #23 (2.1): サイト全体のアプリデータを削除して初期化する。
 *
 * 削除対象:
 *   - categories + 子テーブル (category_links / loot_items / loot_entries
 *     / mitigation_phases / mitigation_entries / strategy_docs /
 *     category_macros / category_waymarks / category_bis_links /
 *     loot_weekly_checks) ※ FK ON DELETE CASCADE 経由でも消えるが
 *     削除件数を取りたいので明示順に削除する
 *   - fflogs_fights / fflogs_report_syncs (categories への FK が
 *     ON DELETE SET NULL) と fflogs_report_videos (FK 無し) —
 *     **明示削除しないと category_id=NULL の行として残り続ける**
 *     (どの画面にも出ないゴミになり、再構築しても消えない)
 *   - recruitment_templates (categories と FK ON DELETE SET NULL なので
 *     categories を消しても残る → 別途削除)
 *   - tags (FK 無し、target_id で論理参照のみ)
 *   - schedule_past_sessions / schedule_session_memos
 *   - app_settings (Schedule URL / FFLogs username / Discord channel ID
 *     / FFLogs match keywords 等) — **選べる** (`deleteSettings`、既定は消す)。
 *     全部消すと、スケジュールの方式・通知の ON/OFF・発見元の初期設定の済みの
 *     印も消える。残すを選ぶと、表ごと触らない (キーを選んで残すことはしない)
 *
 * 選んだときだけ消すもの (`deleteLogExtras`、既定は消さない):
 *   - fflogs_report_blocklist (除外したレポート。消すと、次の同期でそのレポートが
 *     戻ってくる)
 *   - fflogs_attendance_actuals / fflogs_attendance_unresolved (出席の突合)。
 *     自前作成式のスケジュールの表 (予定・メンバー・出欠) はこの操作の対象外で、
 *     突合はその一族なので既定では残す (メンバーが残るのに出席の履歴だけ消えると、
 *     履歴が黙って欠ける — schema.sql 6b-9 の注記)。一方、練習ログを消した後に
 *     突合だけ残ると、元の pull が無い数字が残る。どちらを取るかを画面で選ぶ
 *
 * 残すもの:
 *   - 自前作成式のスケジュール (native_schedule_* の表)
 *   - secrets (FFLogs OAuth token / session cookie — 再ログイン省力化)
 *   - storage の category-backgrounds bucket オブジェクト (DB 行が消えれば
 *     参照 URL は無くなる、ガベージとしてストレージ残置でも害なし。
 *     画像クリーンアップは将来 admin Server Action で別途対応する想定)
 *   - auth.users / app_metadata (Discord OAuth セッション)
 *
 * Supabase REST には transaction が無いため部分削除が起こり得る。
 * いずれかのテーブルでエラーが発生した時点で stop し、それまでの
 * 削除済件数を `partial` として返す。完全な atomic delete が必要に
 * なったら PL/pgSQL function (RPC) 化を検討。
 */
export async function initializeAllDataAction(
  options?: DataInitOptions,
): Promise<DataInitResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) {
    return { ok: false, reason: "ADMIN ロールが必要です" };
  }
  // 引数はブラウザから来る。形が違うものを既定に読み替えて消し始めない
  // (取り消せない操作なので、読めない指定は断る)。
  if (options !== undefined) {
    const shapeOk =
      typeof options === "object" &&
      options !== null &&
      !Array.isArray(options) &&
      (options.deleteSettings === undefined ||
        typeof options.deleteSettings === "boolean") &&
      (options.deleteLogExtras === undefined ||
        typeof options.deleteLogExtras === "boolean");
    if (!shapeOk) return { ok: false, reason: "初期化の指定が不正です" };
  }
  const deleteSettings = options?.deleteSettings !== false;
  const deleteLogExtras = options?.deleteLogExtras === true;

  const supabase = await createClient();
  const counts: DataInitCounts = {
    tags: 0,
    category_macros: 0,
    category_waymarks: 0,
    category_bis_links: 0,
    category_bis_slots: 0,
    loot_weekly_checks: 0,
    fflogs_fights: 0,
    fflogs_report_syncs: 0,
    fflogs_report_videos: 0,
    fflogs_report_blocklist: 0,
    fflogs_attendance_actuals: 0,
    fflogs_attendance_unresolved: 0,
    category_link_reads: 0,
    fflogs_notify_state: 0,
    recruitment_templates: 0,
    strategy_docs: 0,
    mitigation_entries: 0,
    mitigation_phases: 0,
    loot_entries: 0,
    loot_items: 0,
    category_links: 0,
    categories: 0,
    schedule_session_memos: 0,
    schedule_past_session_logs: 0,
    schedule_past_sessions: 0,
    app_settings: 0,
  };

  // TODO #64 (2.1, 2026-05-02 part5): `schedule_past_session_logs` は
  // schedule_past_sessions に対する子表 (FK ON DELETE CASCADE 設定済)
  // なので CASCADE 任せでも消えるが、削除件数を別カウントとして表示
  // したいので親より先に明示削除。
  const steps: Array<{ table: keyof DataInitCounts; pk: string }> = [
    { table: "tags", pk: "id" },
    { table: "category_macros", pk: "id" },
    { table: "category_waymarks", pk: "id" },
    // W-23 (2026-09-07): 親 (category_bis_links) の CASCADE でも消えるが、
    // 件数を別カウントで見せたいので先に明示削除する。
    { table: "category_bis_slots", pk: "bis_link_id" },
    { table: "category_bis_links", pk: "id" },
    { table: "loot_weekly_checks", pk: "id" },
    { table: "fflogs_fights", pk: "id" },
    { table: "fflogs_report_syncs", pk: "report_code" },
    { table: "fflogs_report_videos", pk: "id" },
    // 2026-12-15: 選んだときだけ消す 3 表 (下の `OPTIONAL_STEPS` で外す)。
    // 出席の突合の主キーは 2 列なので、NOT NULL の先頭の列で全行を指す。
    { table: "fflogs_report_blocklist", pk: "report_code" },
    { table: "fflogs_attendance_actuals", pk: "report_code" },
    { table: "fflogs_attendance_unresolved", pk: "character_name" },
    // W-35 (2026-09-07): 通知の「前回どこまで送ったか」。categories の FK
    // CASCADE でも消えるが、件数を別カウントで見せたいので明示削除する。
    { table: "fflogs_notify_state", pk: "category_id" },
    { table: "recruitment_templates", pk: "id" },
    { table: "strategy_docs", pk: "id" },
    { table: "mitigation_entries", pk: "id" },
    { table: "mitigation_phases", pk: "id" },
    { table: "loot_entries", pk: "id" },
    { table: "loot_items", pk: "id" },
    // W-27 (2026-09-07): category_links の FK ON DELETE CASCADE でも消えるが、
    // 削除件数を別カウントで見せたいので親より先に明示削除する
    // (schedule_past_session_logs と同方針)。
    { table: "category_link_reads", pk: "link_id" },
    { table: "category_links", pk: "id" },
    { table: "categories", pk: "id" },
    { table: "schedule_session_memos", pk: "id" },
    { table: "schedule_past_session_logs", pk: "id" },
    { table: "schedule_past_sessions", pk: "raw_date" },
    { table: "app_settings", pk: "key" },
  ];

  // 規則 (RLS の policy) の無い service role 専用の表は service role で消す。
  // cookie のクライアントでは 0 行で素通りしていて (件数が常に 0)、
  // 2026-10-07 にこれらの表の anon / authenticated の権限を外したので、
  // cookie のクライアントのままだと permission denied でここで止まる。
  const serviceRole = createSupabaseServiceRoleClient();
  const SERVICE_ROLE_ONLY = new Set<keyof DataInitCounts>([
    "fflogs_notify_state",
    "category_link_reads",
    "fflogs_attendance_actuals",
    "fflogs_attendance_unresolved",
  ]);

  // 選べる範囲。false の表は飛ばす (件数は 0 のまま返る)。
  const OPTIONAL_STEPS = new Map<keyof DataInitCounts, boolean>([
    ["app_settings", deleteSettings],
    ["fflogs_report_blocklist", deleteLogExtras],
    ["fflogs_attendance_actuals", deleteLogExtras],
    ["fflogs_attendance_unresolved", deleteLogExtras],
  ]);

  for (const step of steps) {
    if (OPTIONAL_STEPS.get(step.table) === false) continue;
    const client = SERVICE_ROLE_ONLY.has(step.table) ? serviceRole : supabase;
    const { data, error } = await client
      .from(step.table)
      .delete()
      .not(step.pk, "is", null)
      .select(step.pk);
    if (error) {
      return {
        ok: false,
        reason: dbError(`${step.table} 削除`, error),
        partial: { ...counts },
      };
    }
    counts[step.table] = data?.length ?? 0;
  }

  // 関連ページを invalidate。layout 再生成でカテゴリ一覧 / スケジュール
  // 等が空状態にリセットされる。
  try {
    revalidatePath("/", "layout");
  } catch {
    // best-effort
  }

  return { ok: true, counts };
}
