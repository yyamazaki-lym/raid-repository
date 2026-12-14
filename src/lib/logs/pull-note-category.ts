/**
 * ミス注釈のコンテンツを、pull の付け替えに追従させる (2026-12-14、監査 RH-1)。
 *
 * `fflogs_pull_notes.category_id` は「傾向の集計をコンテンツ単位で引くための
 * 非正規化 (fflogs_fights と同じ値)」(schema.sql 6b-10)。ところが値を入れるのは
 * 注釈を書いたときだけで、あとで pull を別のコンテンツへ付け替える
 * (「このコンテンツに割り当て」「いまの分類器で再分類」・同期での決め直し) と、
 * 注釈は元のコンテンツに残り、付け替え先の練習ログの傾向には出なかった。
 *
 * ここは**どの注釈をどのコンテンツへ動かすか**だけを決める純関数。
 * 読み書きは `src/lib/server/pull-note-category-sync.ts`。
 *
 * ## 動かさない場合
 *
 * - **pull が見つからない** (レポートごと消した等): そのまま。注釈は pull の
 *   行を消しても残す作りで、行き先を決める材料が無い。
 * - **pull が未分類 (category_id が null)**: そのまま。未分類へ動かすと、
 *   注釈がどのコンテンツの傾向にも出なくなる。同期が一時的に分類を決められ
 *   なかっただけのときに、分かっていた帰属を失わせない。pull に分類が
 *   付いたら、次の追従で動く。
 * - **同じ値**: 何もしない。
 */

/** 注釈の行のうち、追従の判定に要る列。 */
export type PullNoteCategoryRow = {
  id: string;
  report_code: string;
  fight_id: number;
  category_id: string | null;
};

/** pull の行のうち、追従の判定に要る列。 */
export type FightCategoryRow = {
  report_code: string;
  fight_id: number;
  category_id: string | null;
};

/** `report_code` と `fight_id` から、突き合わせの鍵を作る。 */
export function pullKey(reportCode: string, fightId: number): string {
  return `${reportCode}#${fightId}`;
}

/**
 * 動かす注釈を、行き先のコンテンツごとにまとめて返す
 * (行き先の category_id → 注釈の id)。動かすものが無ければ空の Map。
 */
export function planPullNoteCategoryMoves(
  notes: readonly PullNoteCategoryRow[],
  fights: readonly FightCategoryRow[],
): Map<string, string[]> {
  const categoryOf = new Map<string, string | null>();
  for (const f of fights) {
    categoryOf.set(pullKey(f.report_code, Number(f.fight_id)), f.category_id ?? null);
  }
  const moves = new Map<string, string[]>();
  for (const n of notes) {
    const key = pullKey(n.report_code, Number(n.fight_id));
    if (!categoryOf.has(key)) continue;
    const target = categoryOf.get(key) ?? null;
    if (target === null) continue;
    if (target === (n.category_id ?? null)) continue;
    const ids = moves.get(target) ?? [];
    ids.push(n.id);
    moves.set(target, ids);
  }
  return moves;
}

/** 動かす注釈の数 (`planPullNoteCategoryMoves` の結果から)。 */
export function countPullNoteMoves(moves: ReadonlyMap<string, readonly string[]>): number {
  let n = 0;
  for (const ids of moves.values()) n += ids.length;
  return n;
}

/** 配列を `size` 個ずつに分ける (`.in()` に渡す件数を抑える)。 */
export function chunkOf<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  const step = Math.max(1, Math.floor(size));
  for (let i = 0; i < items.length; i += step) out.push(items.slice(i, i + step));
  return out;
}
