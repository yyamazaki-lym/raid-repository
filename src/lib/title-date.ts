/**
 * Extract a calendar date (Y/M/D) from a video title.
 *
 * Most users include the raid date in the title (例: 「【2026 04 01】」、
 * 「2026/04/01」、"20260401"、「4月1日」、「4/1」). Title-extracted dates
 * are FAR more reliable than `posted_at` (the upload time, often days
 * later than the actual raid) for date-keyed operations like:
 *   - FFLogs auto-link matching
 *   - first_clear_at backfill
 *   - "time to clear" duration aggregation
 *
 * Year-explicit formats (YYYY MM DD) are matched first since they're
 * unambiguous. Year-less formats need `yearHint` — the JST calendar date
 * of the video's posted_at (or created_at).
 *
 * 2026-12-08 (年末の年なし日付): 年なしの日付は **前年・同年・翌年のうち
 * 投稿日に最も近い年** にする。以前は投稿日の年 (数値) だけを受け取って
 * いたので、12/31 夜の練習の「【12/31】」を 1/1 に投稿した動画が 1 年先
 * (翌年の 12/31) になっていた。年だけを渡す形はなくした (渡し忘れを tsc で
 * 止めるため)。最も近い年でも投稿日から 200 日を超えるとき (2/29 の
 * ように前後の年に無い日) は null。
 *
 * Returns null when no date can be inferred from the title.
 *
 * 1.9.17: extracted from `@/lib/server/fflogs.ts` so the same regex
 * suite is available to non-FFLogs code paths (clear-date backfill,
 * etc).
 */
export type TitleYearHint = { y: number; m: number; d: number };

/** 年なしの日付を採る、投稿日からの最大の隔たり (日)。 */
const MAX_YEARLESS_DISTANCE_DAYS = 200;

export function extractDateFromTitle(
  title: string | null | undefined,
  yearHint?: TitleYearHint,
): { y: number; m: number; d: number } | null {
  if (!title) return null;
  const fallbackYear = yearHint?.y;
  const reference = yearHint ?? null;
  // 実在する暦日のみ許可する。`2月31日` / `4/31` のような存在しない日は
  // `Date` が翌月へ繰り上がる (例 2月31日 → 3月2/3日) ので、組み立てた日付の
  // 月日が入力と一致しなければ弾く。うるう年 (2/29) も自動で正しく判定される。
  const validate = (y: number, m: number, d: number) => {
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  };
  // 年なしの月日に年を付ける。投稿日の暦日があれば、前年・同年・翌年の
  // うち投稿日に最も近い日を選ぶ (12/31 の練習を 1/1 に上げた・1/2 の
  // 予定を 12/30 に上げた、の両方を正しく読む)。
  const withYear = (m: number, d: number) => {
    if (fallbackYear === undefined || !reference) return null;
    const refDay = Date.UTC(reference.y, reference.m - 1, reference.d);
    let best: { y: number; m: number; d: number } | null = null;
    let bestDist = Infinity;
    for (const y of [fallbackYear - 1, fallbackYear, fallbackYear + 1]) {
      if (!validate(y, m, d)) continue;
      const dist = Math.abs(Date.UTC(y, m - 1, d) - refDay);
      if (dist < bestDist) {
        best = { y, m, d };
        bestDist = dist;
      }
    }
    return bestDist <= MAX_YEARLESS_DISTANCE_DAYS * 86_400_000 ? best : null;
  };

  // Year-explicit: 「2026 04 01」「2026/04/01」「2026-04-01」「2026年4月1日」
  const yexp = title.match(
    /(20\d{2})[\s年\/\-.](\d{1,2})[\s月\/\-.](\d{1,2})/,
  );
  if (yexp) {
    const y = parseInt(yexp[1]!, 10);
    const m = parseInt(yexp[2]!, 10);
    const d = parseInt(yexp[3]!, 10);
    if (validate(y, m, d)) return { y, m, d };
  }
  // Compact 8-digit: "20260401"
  const c8 = title.match(/(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/);
  if (c8) {
    const y = parseInt(c8[1]!, 10);
    const m = parseInt(c8[2]!, 10);
    const d = parseInt(c8[3]!, 10);
    if (validate(y, m, d)) return { y, m, d };
  }

  // Year-less patterns need context.
  if (fallbackYear === undefined) return null;

  // Japanese: 「4月1日」「04月01日」
  const jp = title.match(/(?<!\d)(\d{1,2})月\s*(\d{1,2})日/);
  if (jp) {
    const r = withYear(parseInt(jp[1]!, 10), parseInt(jp[2]!, 10));
    if (r) return r;
  }

  // Slash: "4/1" or "04/01" — boundary ensures we don't match parts of
  // longer numeric tokens like "1080/120".
  const slash = title.match(/(?<![\d\/])(\d{1,2})\/(\d{1,2})(?![\d\/])/);
  if (slash) {
    const r = withYear(parseInt(slash[1]!, 10), parseInt(slash[2]!, 10));
    if (r) return r;
  }

  // Compact 4-digit: "0401" — risky, only inside 【...】 or [...] to
  // avoid matching things like "1080" (resolution) or other 4-digit
  // numbers.
  const c4Bracket = title.match(/[【\[]\s*(\d{2})(\d{2})\s*[】\]]/);
  if (c4Bracket) {
    const r = withYear(parseInt(c4Bracket[1]!, 10), parseInt(c4Bracket[2]!, 10));
    if (r) return r;
  }

  return null;
}

/** 年の打ち間違いとみなす、直した日付から投稿日までの最大の日数。 */
const YEAR_TYPO_WINDOW_DAYS = 7;

/**
 * 題名の年が **1 年前になっていそう** なら、書かれている日付を返す (2026-12-23)。
 *
 * 年が明けてすぐは、「【2026 01 05】」と書くつもりで「【2025 01 05】」と書きやすい。
 * 年の書かれた日付はそのまま信じるので、1 年前の動画として並び、Logs も付かない。
 *
 * 黙って直さずに知らせるだけにする。ちょうど 1 年前の動画を後から上げた場合と
 * 区別が付かず、読み方を変えると、正しく書いた人が直す手段を失うため。題名を
 * 直せば、日付で決まるもの (並び・Logs・初クリアの再計算) はそろう。
 *
 * 当たる条件: 年を 1 つ足した日付が、投稿日 (か、行を作った日) の当日から
 * 7 日前までに入る。`postedDays` は JST の暦日で、読めたものだけを渡す。
 */
export function suspectedLastYearTypo(
  title: string | null | undefined,
  postedDays: ReadonlyArray<TitleYearHint>,
): { y: number; m: number; d: number } | null {
  // ヒントを渡さない = 年の書かれた形だけを読む。
  const written = extractDateFromTitle(title);
  if (!written) return null;
  const nextYear = new Date(Date.UTC(written.y + 1, written.m - 1, written.d));
  // 2/29 は次の年に無い (3/1 へ繰り上がる) ので対象外。
  if (nextYear.getUTCDate() !== written.d) return null;
  const hit = postedDays.some((p) => {
    const days = (Date.UTC(p.y, p.m - 1, p.d) - nextYear.getTime()) / 86_400_000;
    return days >= 0 && days <= YEAR_TYPO_WINDOW_DAYS;
  });
  return hit ? written : null;
}

/**
 * Convert an extracted title-date to an ISO 8601 timestamp.
 *
 * The returned moment is set to **22:00 JST** (the typical raid hour)
 * so it sorts naturally alongside `posted_at` ISO strings without
 * accidentally landing in the previous JST day. The hour-of-day choice
 * is unimportant for date-only comparisons but matters when ordering
 * mixed [titleDate / postedAt] timestamps.
 *
 * Returns null if the title has no parseable date.
 */
export function titleDateToIso(
  title: string | null | undefined,
  yearHint?: TitleYearHint,
): string | null {
  const d = extractDateFromTitle(title, yearHint);
  if (!d) return null;
  // 22:00 JST = 13:00 UTC
  return new Date(Date.UTC(d.y, d.m - 1, d.d, 13, 0, 0)).toISOString();
}
