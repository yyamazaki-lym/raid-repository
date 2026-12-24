/**
 * 練習ログ: 技ごとのワイプの推移 (2026-12-24)。
 *
 * ワイプ原因のカード (`wipeCauseCounts`) は全期間の合計なので、もう越えた技と
 * 今止まっている技が同じ並びに混ざる。同じ数え方 (各 wipe の最初に落ちた人の
 * 致命の一撃) を練習の週 (火〜月) ごとに分けて、行 = 技・列 = 週の表にする。
 *
 * ## 並び
 *
 * 層 / フェーズごとに合計の行を置き、その下に技を時刻の早い順 (中央値) に並べる。
 * 練習が進むと濃いマスが左上から右下へ動く。回数の順に並べると週が進むたびに
 * 行が入れ替わり、前に見た表と比べられない。
 *
 * 合計の行が要るのは、最近の週は wipe が 10〜20 回で、同じ技が 1〜3 回しか
 * 出ないため。技の行だけでは、最近の週のほとんどが表に出ない (初めの版 #637 が
 * そうなった)。
 *
 * ## 載せる技
 *
 * 1 週に `MIN_COUNT` 回以上起きた技を、その週の wipe のうちの**割合**が高い順に
 * `limit` 件。回数の順だと、練習量の多かった昔の週の技だけになる (週の wipe は
 * 9〜70 回と幅がある)。直近 `RECENT_WEEKS` 週に多い技は必ず載せる。
 *
 * 同じ技でも層 / フェーズが違えば別の行にする。合計の行の内訳として読めるように。
 *
 * 環境の死亡 (敵の技でない死亡。落下など。`isEnvironmentDeath`) は、技の数の上限とは
 * 別に、区間ごとに 1 行で最後に置く。本番では wipe の 3 割近くあり、技と同じ枠で
 * 選ぶと、どの区間でも技が 1 つずつ押し出される。
 *
 * `@/` を import しない純モジュール (`scripts/check-wipe-cause-weeks.mjs`)。
 */
import {
  deathCauseLabel,
  isEnvironmentDeath,
  type FightDetailLocale,
  type WipeSummary,
} from "./fflogs-fight-detail";
import { raidWeekOf, type RaidWeek } from "./logs-weekly-summary";

/** 「直近」と見なす練習週の数。1 週だけだと wipe が 10 回ほどで偶然に振れる。 */
export const RECENT_WEEKS = 2;
/** 表に載せる技の数 (ワイプ原因のカードと同じ 8 件)。 */
export const WIPE_WEEK_ROWS = 8;
/** 1 週に 1 回だけの技は、壁とは言えないので載せない。 */
const MIN_COUNT = 2;
/** 直近に多い技として文で出し、必ず表に載せる数。 */
const RECENT_KEEP = 3;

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
  /** 技名。環境の死亡は「環境 (落下など)」。 */
  ability: string;
  /** 環境の死亡の行か。 */
  environment: boolean;
  segment: number | null;
  /** `weeks` と同じ並びの回数。 */
  counts: number[];
  total: number;
  /** 直近 `RECENT_WEEKS` 週で 0 回。 */
  quiet: boolean;
};

export type WipeCauseWeekGroup = {
  /** 層 / フェーズ。分からない wipe は null (最後に置く)。 */
  segment: number | null;
  /** この区間の wipe 全部 (載せない技も入る)。 */
  counts: number[];
  total: number;
  /** 時刻の早い順。載せる技が無ければ空。 */
  rows: WipeCauseWeekRow[];
};

export type WipeCauseWeeks = {
  /** 古い順。wipe のあった週だけ。 */
  weeks: WipeCauseWeek[];
  /** 層 / フェーズの早い順。区間の無いコンテンツは null の 1 つだけ。 */
  groups: WipeCauseWeekGroup[];
  /** 載せていない技の合計 (区間の無いコンテンツで出す)。無ければ null。 */
  others: number[] | null;
  /** 直近の練習週で 2 回以上の技・環境 (多い順。同数なら戦闘の遅いほうが先)。 */
  recent: { start: string; wipes: number; top: { row: WipeCauseWeekRow; count: number }[] };
};

type Tally = {
  ability: string;
  environment: boolean;
  segment: number | null;
  counts: number[];
  total: number;
  /** pull 開始からの ms。 */
  times: number[];
};

const sum = (values: number[]): number => values.reduce((acc, n) => acc + n, 0);

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** 区間の早い順。分からない区間は最後。 */
function bySegment(a: number | null, b: number | null): number {
  return (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER);
}

/**
 * 週ごとの表を作る。wipe のあった週が 2 つ無いとき (推移にならない) と、
 * 1 週に 2 回以上起きた技が 1 つも無いときは null。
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
  const zeros = () => weeks.map(() => 0);

  const segments = new Map<number | null, number[]>();
  const tallies = new Map<string, Tally>();
  for (const { week, wipe, segment } of wipes) {
    const i = indexOf.get(week.start)!;
    const counts = segments.get(segment) ?? zeros();
    counts[i]! += 1;
    segments.set(segment, counts);
    const ability = deathCauseLabel(wipe, locale);
    const key = `${segment}/${ability}`;
    const t = tallies.get(key) ?? {
      ability,
      environment: isEnvironmentDeath(wipe),
      segment,
      counts: zeros(),
      total: 0,
      times: [],
    };
    t.counts[i]! += 1;
    t.total += 1;
    t.times.push(wipe.t);
    tallies.set(key, t);
  }

  const earlier = (a: Tally, b: Tally) =>
    bySegment(a.segment, b.segment) ||
    Number(a.environment) - Number(b.environment) ||
    median(a.times) - median(b.times) ||
    a.ability.localeCompare(b.ability, "ja");
  const recentCount = (t: { counts: number[] }) => sum(t.counts.slice(-RECENT_WEEKS));
  /** `MIN_COUNT` 回以上起きた週の中で、いちばん高い割合。 */
  const peakShare = (t: Tally) =>
    Math.max(0, ...t.counts.map((n, i) => (n >= MIN_COUNT ? n / weeks[i]!.wipes : 0)));
  const all = [...tallies.values()];
  const recentTop = all
    .filter((t) => recentCount(t) >= MIN_COUNT)
    .sort((a, b) => recentCount(b) - recentCount(a) || earlier(b, a))
    .slice(0, RECENT_KEEP);
  const byShare = all
    .filter((t) => peakShare(t) > 0)
    .sort((a, b) => peakShare(b) - peakShare(a) || b.total - a.total || earlier(b, a));
  const wanted = [...new Set([...recentTop, ...byShare])];
  const picked = [
    ...wanted.filter((t) => !t.environment).slice(0, limit),
    ...wanted.filter((t) => t.environment),
  ];
  if (picked.length === 0) return null;

  const rowOf = new Map(
    picked.map((t): [Tally, WipeCauseWeekRow] => [
      t,
      {
        ability: t.ability,
        environment: t.environment,
        segment: t.segment,
        counts: t.counts,
        total: t.total,
        quiet: recentCount(t) === 0,
      },
    ]),
  );
  const groups = [...segments.entries()]
    .sort((a, b) => bySegment(a[0], b[0]))
    .map(
      ([segment, counts]): WipeCauseWeekGroup => ({
        segment,
        counts,
        total: sum(counts),
        rows: picked
          .filter((t) => t.segment === segment)
          .sort(earlier)
          .map((t) => rowOf.get(t)!),
      }),
    );
  const others = weeks.map(
    (w, i) => w.wipes - sum(picked.map((t) => t.counts[i]!)),
  );
  const recentWeeks = weeks.slice(-RECENT_WEEKS);
  return {
    weeks,
    groups,
    others: others.some((n) => n > 0) ? others : null,
    recent: {
      start: recentWeeks[0]!.start,
      wipes: sum(recentWeeks.map((w) => w.wipes)),
      top: recentTop.map((t) => ({ row: rowOf.get(t)!, count: recentCount(t) })),
    },
  };
}

/** マスの濃さの境目 (その週の wipe のうちの割合)。 */
const SHARE_STEPS = [0.05, 0.1, 0.2, 0.35, 0.6];

/**
 * マスの濃さ (0〜6)。その週の wipe のうちの割合で決める — 週ごとに練習量が
 * 違うので、回数で塗ると長く練習した週だけが濃くなる。技 (5〜30%) と区間の
 * 合計 (10〜100%) を同じ目盛りで塗るため、上のほうを粗くしてある。
 */
export function wipeShareLevel(count: number, wipes: number): number {
  if (count <= 0 || wipes <= 0) return 0;
  const share = count / wipes;
  return 1 + SHARE_STEPS.filter((step) => share >= step).length;
}
