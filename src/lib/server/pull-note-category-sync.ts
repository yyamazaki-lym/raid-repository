import "server-only";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import {
  chunkOf,
  countPullNoteMoves,
  planPullNoteCategoryMoves,
  type FightCategoryRow,
  type PullNoteCategoryRow,
} from "@/lib/logs/pull-note-category";

/**
 * ミス注釈のコンテンツを、pull のいまのコンテンツに合わせ直す
 * (2026-12-14、監査 RH-1)。何を動かすかの決まりは
 * `src/lib/logs/pull-note-category.ts`。
 *
 * 呼ぶ所:
 * - admin が pull を付け替えた直後 (`assignFflogsReportsToCategoryAction` /
 *   `recategorizeFflogsReportsAction`)。貼ったレポートだけを見る
 * - 同期の後処理 (`syncFflogsFights`)。レポートを指定せず、新しい注釈から
 *   `NOTES_SCAN_LIMIT` 件までを見る (この直しより前にずれた注釈も、ここで
 *   合う)。注釈が 0 件の固定では、読み取り 1 本で終わる
 *
 * ⚠ **service role で読み書きする。** `fflogs_pull_notes` は RLS 有効 +
 * policy 0 本なので、admin の cookie のクライアントでは 1 行も読めない
 * (`pull-notes-actions.ts` の冒頭)。呼ぶ側が権限を確かめてから呼ぶ
 * (admin の Server Action か cron)。
 *
 * 付け替えの付随処理なので、**失敗しても投げない** (付け替えそのものは
 * 済んでいる)。失敗は warn に出し、次の同期の回でもう一度合わせる。
 */

/** 1 回に見る注釈の上限 (レポートを指定しないとき)。 */
const NOTES_SCAN_LIMIT = 2000;
/** `.in("report_code", …)` に渡すレポートの数。 */
const CODE_CHUNK = 40;
/** `.in("id", …)` に渡す注釈の数 (uuid は 36 字。URL の長さを抑える)。 */
const ID_CHUNK = 100;
/** PostgREST の既定の 1 回の行数。 */
const PAGE = 1000;
/** pull を読むページ数の上限 (1 つのかたまりにつき)。 */
const MAX_PAGES = 10;

const NOTE_COLUMNS = "id, report_code, fight_id, category_id";

export type RealignPullNotesResult = {
  /** 最後まで読み書きできたか (途中で失敗したら false)。 */
  ok: boolean;
  /** コンテンツを動かした注釈の数。 */
  moved: number;
};

export async function realignPullNoteCategories(
  reportCodes?: readonly string[],
): Promise<RealignPullNotesResult> {
  let moved = 0;
  try {
    const db = createSupabaseServiceRoleClient();

    // 1. 対象の注釈を読む。
    const notes: PullNoteCategoryRow[] = [];
    if (reportCodes) {
      const codes = [...new Set(reportCodes.filter((c) => typeof c === "string" && c))];
      if (codes.length === 0) return { ok: true, moved: 0 };
      for (const chunk of chunkOf(codes, CODE_CHUNK)) {
        const { data, error } = await db
          .from("fflogs_pull_notes")
          .select(NOTE_COLUMNS)
          .in("report_code", chunk)
          .limit(NOTES_SCAN_LIMIT);
        if (error) {
          console.warn("[pull-notes] realign: note read failed:", error.message);
          return { ok: false, moved };
        }
        notes.push(...((data ?? []) as PullNoteCategoryRow[]));
      }
    } else {
      const { data, error } = await db
        .from("fflogs_pull_notes")
        .select(NOTE_COLUMNS)
        .order("created_at", { ascending: false })
        .limit(NOTES_SCAN_LIMIT);
      if (error) {
        console.warn("[pull-notes] realign: note read failed:", error.message);
        return { ok: false, moved };
      }
      notes.push(...((data ?? []) as PullNoteCategoryRow[]));
    }
    if (notes.length === 0) return { ok: true, moved: 0 };

    // 2. 注釈の付いた pull の、いまのコンテンツを読む。
    const fightIdsByCode = new Map<string, Set<number>>();
    for (const n of notes) {
      const ids = fightIdsByCode.get(n.report_code) ?? new Set<number>();
      ids.add(Number(n.fight_id));
      fightIdsByCode.set(n.report_code, ids);
    }
    const fights: FightCategoryRow[] = [];
    for (const chunk of chunkOf([...fightIdsByCode.keys()], CODE_CHUNK)) {
      const fightIds = new Set<number>();
      for (const code of chunk) {
        for (const id of fightIdsByCode.get(code) ?? []) fightIds.add(id);
      }
      for (let page = 0; page < MAX_PAGES; page++) {
        const { data, error } = await db
          .from("fflogs_fights")
          .select("report_code, fight_id, category_id")
          .in("report_code", chunk)
          .in("fight_id", [...fightIds])
          .order("report_code", { ascending: true })
          .order("fight_id", { ascending: true })
          .range(page * PAGE, page * PAGE + PAGE - 1);
        if (error) {
          console.warn("[pull-notes] realign: fight read failed:", error.message);
          return { ok: false, moved };
        }
        const rows = (data ?? []) as FightCategoryRow[];
        fights.push(...rows);
        if (rows.length < PAGE) break;
      }
    }

    // 3. ずれている注釈を、行き先のコンテンツごとにまとめて動かす。
    const moves = planPullNoteCategoryMoves(notes, fights);
    if (countPullNoteMoves(moves) === 0) return { ok: true, moved: 0 };
    let ok = true;
    for (const [categoryId, ids] of moves) {
      for (const chunk of chunkOf(ids, ID_CHUNK)) {
        const { data, error } = await db
          .from("fflogs_pull_notes")
          .update({ category_id: categoryId })
          .in("id", chunk)
          .select("id");
        if (error) {
          // 行き先のコンテンツが同時に消された (FK 違反) など。残りは続ける。
          console.warn("[pull-notes] realign: update failed:", error.message);
          ok = false;
          continue;
        }
        moved += data?.length ?? 0;
      }
    }
    return { ok, moved };
  } catch (e) {
    console.warn("[pull-notes] realign failed:", e);
    return { ok: false, moved };
  }
}
