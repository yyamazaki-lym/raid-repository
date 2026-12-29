/**
 * Bilingual content classifier for FFXIV raids / tiers.
 *
 * Originally lived in `@/lib/server/fflogs.ts` for the auto-link
 * matcher. Extracted to a shared module (1.9.17) so first-clear
 * backfill / discord-import / time-to-clear aggregation can reuse the
 * same classifier to filter videos that don't belong to a category
 * (e.g. an LH-級 video accidentally added to the Cruiser category).
 *
 * Order matters: longer / more-specific keywords listed first within
 * each group. `findContentGroups()` matches longest-first using a
 * masking pass so a more specific keyword (e.g. "ライトヘビー級")
 * prevents a more general one (e.g. "ヘビー級") from spuriously
 * matching the same characters.
 */
export const CONTENT_GROUPS: Array<string[]> = [
  // 0: Ultimate Alexander (TEA)
  ["絶アレキサンダー", "epic of alexander", "ultimate alexander", "tea"],
  // 1: Ultimate Bahamut (UCOB)
  ["絶バハムート", "unending coil of bahamut", "ucob"],
  // 2: Ultimate Ultima Weapon (UWU)
  // 2026-09-06: FFLogs の zone 名は "The Weapon's Refrain (Ultimate)"。
  // 従来のキーワードには入っておらず、絶竜詩と同じ理由で紐づかなかった。
  [
    "絶アルテマウェポン破壊作戦",
    "絶アルテマウェポン",
    "絶アルテマ",
    "weapon's refrain",
    "weapons refrain",
    "ultima weapon ultimate",
    "uwu",
  ],
  // 3: Ultimate Dragonsong (DSR)
  // 2026-09-06: 公式名「絶竜詩戦争」とその略称が入っておらず (「絶ニーズヘッグ」
  // は誤り)、カテゴリ名「絶竜詩戦争」が分類不能 → FFLogs の zone 名
  // "Dragonsong's Reprise (Ultimate)" のレポートがカテゴリに紐づかなかった
  // (実機: 絶竜詩の練習ログが動画リンク経由の 3 件しか出ない)。
  [
    "絶竜詩戦争",
    "絶竜詩",
    "竜詩戦争",
    "絶ニーズヘッグ",
    "dragonsong's reprise",
    "dragonsong reprise",
    "dragonsong",
    "dsr",
  ],
  // 4: Ultimate Omega Protocol (TOP)
  ["絶オメガ検証戦", "絶オメガ検証", "the omega protocol", "top "],
  // 5: Ultimate Futures Rewritten (FRU)
  // 2026-08-28: 日本語の通称を追加。公式名は「絶もうひとつの未来」で、
  // コミュニティでは「絶エデン」とも呼ばれる。従来は「絶エンドシンガー」
  // しか無く、カテゴリ名を通称にしている固定で分類に失敗していた。
  [
    "絶もうひとつの未来",
    "絶エンドシンガー",
    "絶エデン",
    "futures rewritten",
    "fru ",
  ],
  // 6: Ultimate Zodiark
  ["絶ゾディアーク", "ultimate zodiark"],
  // 7: Asphodelos (P1-4S, EW Tier 1)
  // 2026-09-07: 日本語の公式ティア名 (辺獄編 / 煉獄編 / 天獄編) を追加。
  // カテゴリ名を「万魔殿パンデモニウム零式:辺獄編」にしている固定では、
  // FFLogs の zone 名 "Asphodelos" と突き合わせられず未分類になっていた。
  // 「万魔殿」「パンデモニウム」だけでは 3 ティアを区別できないので入れない。
  // 2026-12-25: 動画の題名で使う略し方 (辺獄零式 / 煉獄零式 / 天獄零式) も追加。
  // 無いと、2 つのコンテンツを書いた題名 (「煉獄零式2層＋絶竜詩42日目」) が
  // 「絶竜詩だけの動画」になり、煉獄編の「クリアまで」から外れていた。
  ["アスフォデロス", "asphodelos", "辺獄編", "辺獄零式", "p1s", "p2s", "p3s", "p4s"],
  // 8: Abyssos (P5-8S, EW Tier 2)
  ["アビス", "abyssos", "煉獄編", "煉獄零式", "p5s", "p6s", "p7s", "p8s"],
  // 9: Anabaseios (P9-12S, EW Tier 3)
  ["アナバセイオス", "anabaseios", "天獄編", "天獄零式", "p9s", "p10s", "p11s", "p12s"],
  // 10: Arcadion AAC Light-heavyweight Tier (DT M1-4S)
  // Abbreviations: 「LH級」 (1.9.17) / 「ライトヘビー」(no 級) for
  // titles that omit the suffix.
  [
    "至天の座アルカディア：ライトヘビー級",
    "アルカディア：ライトヘビー級",
    "ライトヘビー級",
    "ライトヘビー",
    "lh級",
    "aac light-heavyweight",
    "light-heavyweight",
    "lightheavyweight",
    "m1s",
    "m2s",
    "m3s",
    "m4s",
  ],
  // 11: Arcadion AAC Cruiserweight Tier (DT M5-8S, expected)
  [
    "至天の座アルカディア：クルーザー級",
    "アルカディア：クルーザー級",
    "クルーザー級",
    "クルーザー",
    "クル級",
    "aac cruiserweight",
    "cruiserweight",
    "m5s",
    "m6s",
    "m7s",
    "m8s",
  ],
  // 12: Arcadion AAC Heavyweight Tier
  // NB: keep "ヘビー級" rendering AFTER the LH-tier list so longest-
  // first masking eliminates "ライトヘビー級" before "ヘビー級" gets
  // its turn at matching.
  [
    "至天の座アルカディア：ヘビー級",
    "アルカディア：ヘビー級",
    "ヘビー級",
    "ヘビ級",
    "aac heavyweight",
    "heavyweight",
    "m9s",
    "m10s",
    "m11s",
    "m12s",
  ],
  // 13: Arcadion AAC Welterweight Tier
  [
    "至天の座アルカディア：ウェルター級",
    "アルカディア：ウェルター級",
    "ウェルター級",
    "ウェル級",
    "aac welterweight",
    "welterweight",
  ],
  // 14: Criterion / Variant dungeons
  ["criterion", "variant", "criterion dungeon"],
];

/**
 * Normalize a content string for keyword matching:
 *   - lowercase
 *   - fullwidth → halfwidth ASCII (digits + alphabet)
 *   - fullwidth colon `：` → halfwidth `:`
 *   - ideographic space → ASCII space
 *   - katakana middle dot → ASCII space
 *
 * Without this, e.g. seed-data category names with halfwidth colon
 * (`アルカディア:ヘビー級`) wouldn't match keyword variants written with
 * fullwidth `：`.
 */
export function normalizeContentText(text: string): string {
  return (
    text
      .toLowerCase()
      // Fullwidth letters / digits → ASCII (U+FF21..U+FF5A etc.)
      .replace(/[！-～]/g, (ch) =>
        String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
      )
      .replace(/[　]/g, " ") // ideographic space
      .replace(/[・]/g, " ") // katakana middle dot
  );
}

type ContentMention = { group: number; start: number; end: number };

/** コンテンツの名前が、(ならした) 文のどこに出てくるか。長い語が先に当たる。 */
function contentMentions(norm: string): ContentMention[] {
  const all: Array<{ group: number; kw: string }> = [];
  for (let i = 0; i < CONTENT_GROUPS.length; i++) {
    for (const kw of CONTENT_GROUPS[i]!) {
      all.push({ group: i, kw: normalizeContentText(kw) });
    }
  }
  all.sort((a, b) => b.kw.length - a.kw.length);
  const mentions: ContentMention[] = [];
  let masked = norm;
  for (const { group, kw } of all) {
    for (let at = masked.indexOf(kw); at >= 0; at = masked.indexOf(kw, at + kw.length)) {
      mentions.push({ group, start: at, end: at + kw.length });
    }
    masked = masked.split(kw).join(" ".repeat(kw.length));
  }
  return mentions;
}

/**
 * Returns the set of content group ids that the given text matches.
 * Uses longest-match-wins masking so a more specific keyword (e.g.
 * "ライトヘビー級") prevents a more general one (e.g. "ヘビー級") from
 * spuriously matching the same characters.
 */
export function findContentGroups(text: string): Set<number> {
  return new Set(contentMentions(normalizeContentText(text)).map((m) => m.group));
}

/** 英数字の略称 (`tea`・`m10s`) が、別の語 (`team`・`3m10s`) の一部でないか。 */
function isWholeWord(norm: string, { start, end }: ContentMention): boolean {
  const word = /[a-z0-9]/;
  const cut = (a: string | undefined, b: string | undefined) => !(a && b && word.test(a) && word.test(b));
  return cut(norm[start - 1], norm[start]) && cut(norm[end - 1], norm[end]);
}

/**
 * 2 つ以上のコンテンツを書いた題名のうち、このコンテンツのことを書いた所 (2026-12-29)。
 * 「天獄零式4層クリア＋絶竜詩42日目」なら、天獄編は「天獄零式4層クリア」、絶竜詩は
 * 「絶竜詩42日目」。
 *
 * - 名前と名前の間に「＋」(無ければ「/」「、」など) があれば、いちばん後ろのそこで切る。
 *   どれも無ければ、次の名前の手前で切る。最初の名前より前は、最初のコンテンツに入れる
 * - 書いてあるコンテンツが 1 つだけ・このコンテンツの名前が無い題名は、全体を返す
 */
export function titlePartForCategory(
  title: string,
  categoryName: string | null | undefined,
): string {
  const wanted = categoryName ? findContentGroups(categoryName) : new Set<number>();
  const norm = normalizeContentText(title);
  // 位置は、ならした文のもの。長さが変わる文字があれば、切らずに全体を見る。
  if (wanted.size === 0 || norm.length !== title.length) return title;
  const named = contentMentions(norm)
    .filter((m) => isWholeWord(norm, m))
    .sort((a, b) => a.start - b.start);
  if (new Set(named.map((m) => m.group)).size < 2 || !named.some((m) => wanted.has(m.group))) return title;
  const starts = named.map((m, i) => {
    if (i === 0) return 0;
    const from = named[i - 1]!.end;
    const gap = norm.slice(from, m.start);
    const plus = gap.lastIndexOf("+");
    const mark = plus >= 0 ? plus : Math.max(...["/", "&", "、", ",", "|"].map((c) => gap.lastIndexOf(c)));
    return mark >= 0 ? from + mark + 1 : m.start;
  });
  return named
    .flatMap((m, i) => (wanted.has(m.group) ? [title.slice(starts[i], starts[i + 1])] : []))
    .join(" ");
}

/**
 * CONTENT_GROUPS のうち絶 (Ultimate) コンテンツのグループ index。
 * 配列の並び (0-6 = 絶) に依存するので、グループを追加するときは
 * ここも合わせて更新すること。
 */
const ULTIMATE_GROUP_INDICES = new Set([0, 1, 2, 3, 4, 5, 6]);

/**
 * テキスト (カテゴリ名 / zone 名) が絶コンテンツを指すか (TODO #94 改善)。
 *
 * 用途: 練習ログのフェーズ表示。フェーズ (P1〜) 単位で管理するのは実質
 * 絶だけで、零式では「P2 8.3%」のような表記がノイズになる (2026-08-28
 * ユーザー指摘)。分類器で判定できないときは名前に「絶」/「ultimate」を
 * 含むかの素朴な判定にフォールバックする。
 */
export function isUltimateContent(text: string | null | undefined): boolean {
  if (!text) return false;
  const groups = findContentGroups(text);
  for (const g of groups) if (ULTIMATE_GROUP_INDICES.has(g)) return true;
  if (groups.size > 0) return false; // 分類できて絶グループ外 = 絶ではない
  return /絶|ultimate/i.test(text);
}

/**
 * テキスト (カテゴリ名 / zone 名) が零式 (Savage) ティアを指すか。
 *
 * 用途: 練習ログの層モデル。零式ティアは必ず 4 層構成なので、FFLogs 上で
 * 最終層が前半/後半の 2 encounter に分かれるティア (encounter が 5 個並ぶ)
 * を「5 層」と誤表示せず「4層前半 / 4層後半」に割り当てるための期待層数の
 * 判定に使う (2026-08-28 実機フィードバック)。
 */
export function isSavageContent(text: string | null | undefined): boolean {
  if (!text) return false;
  return /零式|savage/i.test(text);
}

/**
 * Returns true if the video looks like it belongs to the given
 * category. Uses cross-language group classification.
 *
 *   - Both classified to overlapping group → belongs (true).
 *   - Both classified, disjoint → does NOT belong (false).
 *   - Either side unclassified → ambiguous, return true (lenient
 *     fallback so generic titles like "練習会" don't get rejected).
 */
export function videoBelongsToCategory(
  videoTitle: string | null | undefined,
  categoryName: string | null | undefined,
): boolean {
  if (!videoTitle || !categoryName) return true;
  const cGroups = findContentGroups(categoryName);
  if (cGroups.size === 0) return true;
  const vGroups = findContentGroups(videoTitle);
  if (vGroups.size === 0) return true;
  for (const g of cGroups) if (vGroups.has(g)) return true;
  return false;
}
