import { isClearTitle, isClearTitleForCategory } from "./clear-detection";
import { videoBelongsToCategory } from "./content-groups";
import { jstYmd, jstYmdString } from "./jst-date";
import { extractDateFromTitle } from "./title-date";

type DatedVideo = { title: string; postedAt: string | null; createdAt: string };

/**
 * その日 (JST の `YYYY-MM-DD`) の動画か。題名に日付があればそれだけで決め、無ければ
 * 投稿日時か行の作成日時の JST の暦日で見る。
 */
function isOnDay(v: DatedVideo, dateIso: string): boolean {
  // 年なしの日付は投稿日に最も近い年で読む (2026-12-08 年末対応)。
  const titled = extractDateFromTitle(v.title, jstYmd(new Date(v.postedAt ?? v.createdAt)));
  if (titled) {
    const iso = `${titled.y}-${String(titled.m).padStart(2, "0")}-${String(titled.d).padStart(2, "0")}`;
    return iso === dateIso;
  }
  return [v.postedAt, v.createdAt].some((at) => at !== null && jstYmdString(new Date(at)) === dateIso);
}

/**
 * クリア日 (JST の `YYYY-MM-DD`) の動画のうち、クリアの動画 (2026-12-25)。初クリアの日を
 * 決めるときと同じ判定を先に見て、無ければクリアの語だけ、それも無ければその日の先頭に
 * する (日付は合っている)。その日の動画が無ければ null。別のコンテンツの動画は、
 * それしか無いときだけ選ぶ (2026-12-29)。
 */
export function findClearVideo<T extends DatedVideo>(
  videos: readonly T[],
  dateIso: string,
  categoryName: string | null | undefined,
): T | null {
  const onDay = videos.filter((v) => isOnDay(v, dateIso));
  const own = onDay.filter((v) => videoBelongsToCategory(v.title, categoryName));
  const sameDay = own.length > 0 ? own : onDay;
  return (
    sameDay.find((v) => isClearTitleForCategory(v.title, categoryName)) ??
    sameDay.find((v) => isClearTitle(v.title)) ??
    sameDay[0] ??
    null
  );
}
