import {
  asPhaseTransitions,
  firstPhaseReaches,
  intermissionsIn,
  phaseSpans,
  phaseTimeTotals,
  type PhaseFirstReach,
  type PhaseSpan,
  type PhaseTimeTotal,
} from "./fflogs-fight-detail";
import { phaseOfRow } from "./fflogs-phase";
import { jstYmdString } from "./jst-date";
import { normalizeSessionDate } from "./session-date";

/**
 * 取得済みの行からフェーズ滞在時間を集計する (2026-09-09)。
 *
 * ## なぜ DB 層から分けたのか
 *
 * ⚠ **`@/` エイリアスも Supabase も import しない。** 相対 import だけなので
 * `scripts/check-fflogs-phase-totals.mjs` が単体でコンパイルして走らせられる
 * (エイリアス import があると単体 tsc で解決できず検査から呼べない)。
 * 行を取ってくるのは `supabase/fflogs-fights.ts` の仕事で、ここは集計だけ。
 */

/** 行の中で見る列だけを写した最小の型 (jsonb は unknown で受ける)。 */
export type PhaseTotalsRow = {
  start_ms?: unknown;
  end_ms?: unknown;
  phase_transitions?: unknown;
  /** 幕間の番号 (2026-12-29)。`phase_transitions` の番号を直すのに使う。 */
  phase_intermissions?: unknown;
  last_phase?: unknown;
  last_phase_intermission?: unknown;
  session_date?: unknown;
  /** 討伐の pull か (2026-12-16、フェーズの突破の表で使う)。 */
  kill?: unknown;
};

/**
 * フェーズの突破の表の 1 行 (2026-12-16、調査 第 5 回)。
 *
 * - `reached`: そのフェーズに到達した pull 数
 * - `endedHere`: そのフェーズで終わった (討伐でない) pull 数
 * - `advanced`: 次のフェーズへ進んだ pull 数 (最後のフェーズでは討伐の数)
 *
 * `reached = endedHere + advanced` になる。
 */
export type PhaseFunnelRow = {
  /** 並びの番号 (幕間は 4.5 の形、`fflogs-phase.ts`)。 */
  id: number;
  reached: number;
  endedHere: number;
  advanced: number;
};

/** フェーズの突破の表 (直近 `PHASE_FUNNEL_DAYS` 日)。 */
export type PhaseFunnel = {
  rows: PhaseFunnelRow[];
  /** 母数 (到達フェーズの分かる pull 数)。 */
  pulls: number;
  /** 範囲 (`YYYY-MM-DD`。最後の練習日から数える)。 */
  from: string;
  to: string;
};

/**
 * 突破の表を数える日数。ログのある最後の日から数える (今日からではない —
 * 練習の間が空いても表が空にならないように)。手動の記録の日は入らない
 * (pull のフェーズが無いため)。
 */
export const PHASE_FUNNEL_DAYS = 14;

/** `YYYY-MM-DD` から `days` 日前の日付 (UTC の暦で計算。JST の暦日の文字列に使う)。 */
function ymdMinusDays(ymd: string, days: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * 直近 2 週の「どのフェーズで止まっているか」(2026-12-16、調査 第 5 回)。
 *
 * 滞在時間 (どこに時間を使ったか)・初到達 (いつ節目を越えたか) は全期間の
 * 集計なので、「今どこで止まっているか」が読みにくかった。外のツール
 * (StaticParse の進度の表・UMAD の By phase) にならい、1 pull を到達した
 * 最も遠いフェーズにだけ数え、フェーズごとに「到達 / そこで終わり / 次へ」を出す。
 * 個人は出さない (pull 単位の数だけ)。
 */
export function phaseFunnel(
  pulls: ReadonlyArray<{
    reachedPhase: number | null;
    kill: boolean;
    date: string | null;
  }>,
  days: number = PHASE_FUNNEL_DAYS,
  /** この戦闘の幕間 (2026-12-29)。そこで終わった pull が無くても行を出す。 */
  between: ReadonlyArray<number> = [],
): PhaseFunnel | null {
  const known = pulls.filter(
    (p): p is { reachedPhase: number; kill: boolean; date: string } =>
      p.reachedPhase !== null &&
      Number.isFinite(p.reachedPhase) &&
      p.reachedPhase >= 1 &&
      typeof p.date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(p.date),
  );
  if (known.length === 0) return null;
  const to = known.reduce((a, p) => (p.date > a ? p.date : a), known[0].date);
  const from = ymdMinusDays(to, days - 1);
  if (from === null) return null;
  const inRange = known.filter((p) => p.date >= from && p.date <= to);
  if (inRange.length === 0) return null;
  const maxPhase = Math.max(...inRange.map((p) => p.reachedPhase));
  const rows: PhaseFunnelRow[] = [];
  const ids = [
    ...Array.from({ length: Math.floor(maxPhase) }, (_, i) => i + 1),
    ...intermissionsIn([...between, ...inRange.map((p) => p.reachedPhase)]),
  ].sort((a, b) => a - b);
  for (const id of ids) {
    let reached = 0;
    let endedHere = 0;
    for (const p of inRange) {
      const r = p.reachedPhase;
      if (r < id) continue;
      reached += 1;
      if (r === id && !p.kill) endedHere += 1;
    }
    if (reached === 0) continue;
    rows.push({ id, reached, endedHere, advanced: reached - endedHere });
  }
  return { rows, pulls: inRange.length, from, to };
}

/**
 * フェーズの表 (練習ログ) に出す行: 滞在時間か初到達のどちらかがあるフェーズ
 * (2026-12-23)。滞在時間はフェーズの切り替わりが取れた pull からしか出ない
 * (古い pull は順に取り直す) ので、滞在時間だけで行を決めると、到達している
 * フェーズが抜ける。
 */
export function phaseCardIds(
  totals: ReadonlyArray<{ id: number }>,
  firstReach: ReadonlyArray<{ id: number }>,
): number[] {
  return [...new Set([...totals, ...firstReach].map((r) => r.id))].sort((a, b) => a - b);
}

export type PhaseTotalsResult = {
  totals: PhaseTimeTotal[];
  pulls: number;
  firstReach: PhaseFirstReach[];
  /** 直近 2 週の突破の表 (2026-12-16)。到達フェーズの分かる pull が無ければ null。 */
  funnel: PhaseFunnel | null;
};

/**
 * 取得済みの行からフェーズ滞在時間を集計する (2026-09-09)。
 *
 * ⚠ **行を読み直さない。** 以前は `fetchCategoryFights` と
 * `fetchCategoryPhaseTotals` が **同じ category_id / 同じ並び / 同じページング
 * で `fflogs_fights` を 2 回フルスキャン**していた (フェーズ集計が使う列は
 * 明細側の列に完全に含まれる)。実機の絶竜詩 1047 pull で 4 クエリ /
 * 約 2,100 行の転送になっていたので、明細の行から集計する形に寄せた。
 *
 * 母数の定義は変えない: `pulls` は**区間が取れた pull 数**で、フェーズ遷移が
 * 保存されていない pull (古い同期分) は数えない。`firstReach` は遷移が無くても
 * `last_phase` があれば数えるので、pull 数とは一致しない。
 */
export function phaseTotalsFromRows(
  rows: ReadonlyArray<PhaseTotalsRow>,
): PhaseTotalsResult | null {
  const spansList: Array<PhaseSpan[] | null> = [];
  const reaches: Array<{
    startMs: number;
    durationMs: number;
    reachedPhase: number | null;
    date: string | null;
    kill: boolean;
  }> = [];
  // 幕間は、切り替わりの記録から分かったものも行にする (そこで終わった pull が無くても)。
  const seen: number[] = [];
  for (const r of rows) {
    const startMs = Number(r.start_ms);
    const endMs = Number(r.end_ms);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    const durationMs = Math.max(0, endMs - startMs);
    const transitions = asPhaseTransitions(r.phase_transitions, r.phase_intermissions);
    if (transitions !== null) seen.push(...transitions.map((t) => t.id));
    if (transitions !== null) spansList.push(phaseSpans(transitions, durationMs));
    // 到達フェーズ: last_phase が基本。遷移が取れていればその最大 ID とも
    // 突き合わせる (片方しか無いレポートがあるため)。
    // 2026-12-29: 2 つの番号は体系が違うので、並びの番号に直してから比べる。
    const lastPhase = phaseOfRow(r);
    const maxTransition =
      transitions && transitions.length > 0
        ? Math.max(...transitions.map((t) => t.id))
        : null;
    const reachedPhase =
      lastPhase === null && maxTransition === null
        ? null
        : Math.max(lastPhase ?? 0, maxTransition ?? 0);
    reaches.push({
      startMs,
      durationMs,
      reachedPhase,
      // 2026-12-08 監査 RA-1: 練習ログの日 (`fightDate`) と同じく、session_date が
      // 無い / 読めない古い行は開始時刻の JST 暦日で補う。null のままだと手動の
      // 記録と重ねるときに「手動の日のほうが早い」と扱われ、初到達の日がずれていた。
      date:
        normalizeSessionDate(typeof r.session_date === "string" ? r.session_date : null) ??
        jstYmdString(new Date(startMs)),
      kill: r.kill === true,
    });
  }
  const totals = phaseTimeTotals(spansList);
  if (totals.length === 0) return null;
  const between = intermissionsIn(seen);
  return {
    totals,
    pulls: spansList.filter((s) => s !== null).length,
    firstReach: firstPhaseReaches(reaches, between),
    funnel: phaseFunnel(reaches, PHASE_FUNNEL_DAYS, between),
  };
}
