import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isProgressModel, resolveProgressModel } from "@/lib/content-model";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import {
  buildFloorMap,
  filterToFloorCluster,
  pullSpanByReport,
} from "@/lib/fflogs-progress";
import { MAX_FIGHTS } from "@/lib/supabase/fflogs-fights";

/**
 * 動画の中の時刻を出すための、pull の開始時刻と、レポートごとの最初と最後の pull
 * (2026-12-24 に `fflogs-fights.ts` から切り出した)。
 *
 * 動画のオフセットの基準 (pull #1) は、練習ログ画面と **同じ定義** にする — 層
 * クラスタ内の最も早い pull (絶はフェーズ管理なので絞らない)。画面と同じ範囲
 * (コンテンツの pull を新しい順に `MAX_FIGHTS` 件) を読み、同じ関数
 * (`buildFloorMap` → `filterToFloorCluster` → `pullSpanByReport`) に通す。同じ
 * レポートに別のコンテンツの戦闘が先に入っていても、画面のリンクと秒数がずれない。
 *
 * 使うのは、タイトルの録画時刻からオフセットを出す同期と、分析メモの根拠の pull
 * から動画へ飛ぶリンク。読めなければ null。
 */
export async function readCategoryPullStarts(
  db: SupabaseClient,
  categoryId: string,
): Promise<{
  pulls: Array<{ reportCode: string; fightId: number; startMs: number }>;
  spans: Map<string, { firstStartMs: number; lastStartMs: number }>;
} | null> {
  const { data: cat, error: catErr } = await db
    .from("categories")
    .select("name, progress_model")
    .eq("id", categoryId)
    .maybeSingle();
  if (catErr || !cat) return null;
  const page = await fetchAllPages(async (from, to) => {
    const { data, error } = await db
      .from("fflogs_fights")
      .select("report_code, fight_id, encounter_id, start_ms")
      .eq("category_id", categoryId)
      .order("start_ms", { ascending: false })
      .order("fight_id", { ascending: false })
      .order("report_code", { ascending: true })
      .range(from, to);
    return { data, error };
  }, MAX_FIGHTS);
  if (page.error) return null;
  const pulls = (
    page.rows as Array<{
      report_code: string;
      fight_id: number;
      encounter_id: number | string | null;
      start_ms: number | string;
    }>
  ).map((r) => ({
    reportCode: r.report_code,
    fightId: r.fight_id,
    encounterId: r.encounter_id === null ? null : Number(r.encounter_id),
    startMs: Number(r.start_ms),
  }));
  const model = isProgressModel(cat.progress_model) ? cat.progress_model : null;
  const phases = resolveProgressModel(model, (cat.name as string) ?? "") === "phases";
  const tier = phases ? pulls : filterToFloorCluster(pulls, buildFloorMap(pulls));
  return { pulls, spans: pullSpanByReport(tier) };
}
