/**
 * 練習ログ: 技ごとのワイプの推移 (2026-12-24)。
 *
 * ワイプ原因のカード (`wipeCauseCounts`) は全期間の合計なので、もう越えた技と
 * 今止まっている技が同じ並びに混ざる。同じ数え方 (各 wipe の最初に落ちた人の
 * 致命の一撃) を練習の週 (火〜月) ごとに分けて、行 = 技・列 = 週の表にする。
 *
 * ## 並び
 *
 * 行は戦闘の早い順 (層 / フェーズ → その区間での時刻の中央値)。練習が進むと
 * 回数の多いマスが左上から右下へ動くので、右の列で多い行が「今の壁」になる。
 * 回数の順に並べると週が進むたびに行が入れ替わり、前に見た表と比べられない。
 *
 * ## 載せる技
 *
 * 週ごとの最多が大きい技から `limit` 件。合計の順だと、始まったばかりの新しい
 * 壁 (合計はまだ小さい) が落ちる。最後の週の上位 2 つは必ず載せる。
 * 載らない技は `others` に、技名の分からない wipe は `unknown` に足し、列の
 * 合計がその週の wipe 数と必ず合うようにする。不明を `others` に混ぜないのは、
 * 本番で wipe の 3 割近くあり、混ぜると「その他」が何の数か分からなくなるため。
 *
 * `@/` を import しない純モジュール (`scripts/check-wipe-cause-weeks.mjs`)。
 */
import {
  wipeAbilityLabel,
  type FightDetailLocale,
  type WipeSummary,
} from "./fflogs-fight-detail";
import { raidWeekOf, type RaidWeek } from "./logs-weekly-summary";

/** 「最近は 0 回」と見なす、直近の練習週の数。 */
export const QUIET_WEEKS = 2;
/** 表に載せる技の数 (ワイプ原因のカードと同じ 8 件)。 */
export const WIPE_WEEK_ROWS = 8;
/** 最後の週から必ず載せる技の数。 */
const LATEST_KEEP = 2;

export type WipeWeekFight = {
  /** 練習日 (`YYYY-MM-DD`)。 */
  date: string;
  wipe: WipeSummary | null;
  /** 零式は層 index、絶はフェーズ。区間の無いコンテンツは null。 */
  segment: number | null;
};

export type WipeCauseWeek = RaidWeek & {
  /** その週の wipe 数 (死亡の記録があるものだけ)。 */
  wipes: number;
};

export type WipeCauseWeekRow = {
  ability: string;
  /** いちばん多く起きた区間。 */
  segment: number | null;
  /** `weeks` と同じ並びの回数。 */
  counts: number[];
  total: number;
  /** 直近 `QUIET_WEEKS` 週で 0 回。 */
  quiet: boolean;
};

export type WipeCauseWeeks = {
  /** 古い順。wipe のあった週だけ。 */
  weeks: WipeCauseWeek[];
  /** 戦闘の早い順。 */
  rows: WipeCauseWeekRow[];
  /** 載せきれなかった技の合計。無ければ null。 */
  others: number[] | null;
  /** 技名の分からない wipe。無ければ null。 */
  unknown: number[] | null;
  /** 最後の週でいちばん多い技 (同数なら戦闘の遅いほう)。 */
  latest: { row: WipeCauseWeekRow; count: number; share: number } | null;
};

type Tally = {
  ability: string;
  counts: number[];
  total: number;
  peak: number;
  /** 区間 → その区間での時刻 (pull 開始からの ms)。 */
  times: Map<number | null, number[]>;
};

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** いちばん多い区間 (同数なら後ろの区間) と、そこでの時刻の中央値。 */
function mainSegment(times: Tally["times"]): { segment: number | null; t: number } {
  const [segment, ts] = [...times.entries()].sort(
    (a, b) => b[1].length - a[1].length || (b[0] ?? -1) - (a[0] ?? -1),
  )[0]!;
  return { segment, t: median(ts) };
}

/**
 * 週ごとの表を作る。wipe のあった週が 2 つ無ければ null (推移にならない)。
 * 呼び出し側は、別のログと同じ pull と「数えない」の印の pull を外して渡す。
 */
export function wipeCauseWeeks(
  fights: ReadonlyArray<WipeWeekFight>,
  locale: FightDetailLocale = "ja",
  limit = WIPE_WEEK_ROWS,
): WipeCauseWeeks | null {
  const wipes = fights.flatMap((f) =>
    f.wipe ? [{ week: raidWeekOf(f.date), wipe: f.wipe, segment: f.segment }] : [],
  );
  const byStart = new Map<string, WipeCauseWeek>();
  for (const w of wipes) {
    const week = byStart.get(w.week.start) ?? { ...w.week, wipes: 0 };
    week.wipes += 1;
    byStart.set(w.week.start, week);
  }
  const weeks = [...byStart.values()].sort((a, b) => a.start.localeCompare(b.start));
  if (weeks.length < 2) return null;
  const indexOf = new Map(weeks.map((w, i) => [w.start, i]));
  const last = weeks.length - 1;

  const tallies = new Map<string, Tally>();
  const unknown = weeks.map(() => 0);
  for (const w of wipes) {
    const ability = wipeAbilityLabel(w.wipe, locale);
    if (!ability) {
      unknown[indexOf.get(w.week.start)!]! += 1;
      continue;
    }
    const t: Tally = tallies.get(ability) ?? {
      ability,
      counts: weeks.map(() => 0),
      total: 0,
      peak: 0,
      times: new Map(),
    };
    const i = indexOf.get(w.week.start)!;
    t.counts[i]! += 1;
    t.total += 1;
    t.peak = Math.max(t.peak, t.counts[i]!);
    const times = t.times.get(w.segment);
    if (times) times.push(w.wipe.t);
    else t.times.set(w.segment, [w.wipe.t]);
    tallies.set(ability, t);
  }
  const byName = (a: Tally, b: Tally) => a.ability.localeCompare(b.ability, "ja");
  const all = [...tallies.values()];
  const latestTop = all
    .filter((t) => t.counts[last]! > 0)
    .sort(
      (a, b) => b.counts[last]! - a.counts[last]! || b.total - a.total || byName(a, b),
    )
    .slice(0, LATEST_KEEP);
  const byPeak = [...all].sort(
    (a, b) => b.peak - a.peak || b.total - a.total || byName(a, b),
  );
  const picked = [...new Set([...latestTop, ...byPeak])].slice(0, limit);
  if (picked.length === 0) return null;

  const rows = picked
    .map((tally) => ({ tally, at: mainSegment(tally.times) }))
    .sort(
      (a, b) =>
        (a.at.segment ?? Number.MAX_SAFE_INTEGER) -
          (b.at.segment ?? Number.MAX_SAFE_INTEGER) ||
        a.at.t - b.at.t ||
        byName(a.tally, b.tally),
    )
    .map(
      ({ tally, at }): WipeCauseWeekRow => ({
        ability: tally.ability,
        segment: at.segment,
        counts: tally.counts,
        total: tally.total,
        quiet: tally.counts.slice(-QUIET_WEEKS).every((n) => n === 0),
      }),
    );

  const others = weeks.map(
    (w, i) => w.wipes - unknown[i]! - rows.reduce((acc, r) => acc + r.counts[i]!, 0),
  );
  let latest: WipeCauseWeeks["latest"] = null;
  for (const row of rows) {
    const count = row.counts[last]!;
    if (count > 0 && count >= (latest?.count ?? 0)) {
      latest = { row, count, share: count / weeks[last]!.wipes };
    }
  }
  const orNull = (counts: number[]) => (counts.some((n) => n > 0) ? counts : null);
  return { weeks, rows, others: orNull(others), unknown: orNull(unknown), latest };
}

/**
 * マスの濃さ (0〜4)。その週の wipe のうちの割合で決める — 週ごとに練習量が
 * 違うので、回数で塗ると長く練習した週だけが濃くなる。
 */
export function wipeShareLevel(count: number, wipes: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || wipes <= 0) return 0;
  const share = count / wipes;
  if (share < 0.1) return 1;
  if (share < 0.2) return 2;
  if (share < 0.35) return 3;
  return 4;
}
