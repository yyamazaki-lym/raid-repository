/**
 * 自前スケジュールの「予定を空にする」の中身の数え方と、断る条件
 * (2026-12-14 監査 RG-3、純モジュール)。
 *
 * スケジュールの削除は「予定が 1 件も無いスケジュール」に限ってある (外部キーが
 * ON DELETE CASCADE で、残したまま消すと過去の予定と出欠がまとめて消える)。
 * ところが **予定を空にする画面が無かった** — 予定の削除は表示中のスケジュールの
 * 予定表から 1 件ずつしかできず、消したいスケジュールを一度「表示中」に切り替え
 * (= 全員の画面が切り替わる)、何十件も手で消す必要があった。
 *
 * そこで設定に「予定を空にする」を足す。削除と 1 つにはしない (空にする → 削除
 * の 2 段のまま)。空にする前に、消える中身 (予定の数・確定の数・期間・出欠の
 * 回答・紐づけたログ) を必ず見せ、押した時の数と実行する時の数が違えば断る。
 *
 * `@/` を import しない (`scripts/check-native-schedule-clear.mjs` が tsc で動かす)。
 */

/** 予定の行のうち、数えるのに使う列。 */
export type ScheduleSessionBrief = {
  raw_date: string;
  parsed_date: string;
  status: string;
};

/** 空にする前に見せる中身。 */
export type NativeScheduleContents = {
  /** 予定の数 (候補・確定・中止のすべて)。 */
  sessions: number;
  /** うち確定 (DECISION) の数。出席サマリーと「ログが欠けている日」が数える。 */
  confirmed: number;
  /** いちばん古い予定の表示用の日付 (`raw_date`)。予定が無ければ null。 */
  firstDate: string | null;
  /** いちばん新しい予定の表示用の日付。 */
  lastDate: string | null;
  /** 出欠の回答の数 (予定と一緒に消える)。 */
  attendances: number;
  /** 予定に紐づけた FFLogs のレポートの URL の数 (予定と一緒に消える)。 */
  logs: number;
};

/** 予定の行から、数・確定の数・期間を出す (出欠とログの数は別に数えて足す)。 */
export function summarizeScheduleSessions(
  rows: readonly ScheduleSessionBrief[],
): Pick<NativeScheduleContents, "sessions" | "confirmed" | "firstDate" | "lastDate"> {
  let first: ScheduleSessionBrief | null = null;
  let last: ScheduleSessionBrief | null = null;
  let confirmed = 0;
  for (const r of rows) {
    if (r.status === "DECISION") confirmed += 1;
    const at = Date.parse(r.parsed_date);
    if (!Number.isFinite(at)) continue;
    if (!first || at < Date.parse(first.parsed_date)) first = r;
    if (!last || at > Date.parse(last.parsed_date)) last = r;
  }
  return {
    sessions: rows.length,
    confirmed,
    firstDate: first?.raw_date ?? null,
    lastDate: last?.raw_date ?? null,
  };
}

/** 空にできない理由。空にできるなら null。 */
export type ClearRefusal = "default" | "active" | null;

/**
 * 空にできないスケジュールか。
 *
 * - **表示中**: 全員がいま見ている予定表が空になる。消したいなら先に別の
 *   スケジュールへ切り替える (削除と同じ条件)
 * - **既定**: 削除できないスケジュールなので、「消すために空にする」用途が無い。
 *   既存のデータの受け皿でもあり、まとめて消す入口を作らない
 */
export function clearRefusal(input: {
  id: string;
  activeId: string;
  defaultId: string;
}): ClearRefusal {
  if (input.id === input.defaultId) return "default";
  if (input.id === input.activeId) return "active";
  return null;
}

/**
 * 確かめた時の予定の数と、実行する時の予定の数が合っているか。
 *
 * 確認の小窓を開いている間に予定が増減していたら、見せた中身と消える中身が
 * 違う。数が違えば実行せず、もう一度確かめてもらう。`expected` は 1 以上の
 * 整数だけを受ける (0 件は空にする必要が無い)。
 */
export function clearCountMatches(expected: unknown, current: number): boolean {
  return (
    typeof expected === "number" &&
    Number.isInteger(expected) &&
    expected > 0 &&
    expected === current
  );
}

/** 配列を決まった数ずつに分ける (`in()` に載せる id を小さく分ける)。 */
export function chunkIds<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
