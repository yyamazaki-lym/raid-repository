/**
 * 分析メモの文から、色や太さを付ける所を切り出す (2026-12-23)。
 *
 * 目立たせるのは、フェーズ (`P4`) と割合 (`30%`) だけ。数字を全部目立たせると、
 * 数字の多い文がかえって読みにくくなる。
 *
 * AI の文は**文字としてだけ**出す決まり (ADR-056) は変えない。ここは文を切り分ける
 * だけで、並べると必ず元の文に戻る。HTML・Markdown・URL は解釈しない。
 *
 * `@/` を import しない純モジュール (scripts/check-analysis-memos.mjs が動かす)。
 */

/**
 * 探した語の所で切り分ける (大文字と小文字は区別しない)。並べると元の文に戻る。
 * 全角と半角の違いだけで当たった語は、印を付けられないのでそのまま返す。
 */
export function splitByQuery(text: string, query: string): Array<{ text: string; hit: boolean }> {
  const needle = query.trim().toLowerCase();
  const lower = text.toLowerCase();
  // 小文字にすると長さが変わる字があると、位置を戻せない。
  if (needle === "" || lower.length !== text.length) return [{ text, hit: false }];
  const out: Array<{ text: string; hit: boolean }> = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
    if (at > from) out.push({ text: text.slice(from, at), hit: false });
    from = at + needle.length;
    out.push({ text: text.slice(at, from), hit: true });
  }
  if (from < text.length) out.push({ text: text.slice(from), hit: false });
  return out;
}

export type AnalysisTextPart = { text: string; phase?: number; percent?: true };

/**
 * 英数字のひと続き (小数と、後ろの `%` を含む)。ひと続きの全体で決めるので、
 * `MP4`・`HP5`・`P4x` はフェーズにならない (後読みは古い Safari が読めない)。
 */
const RUN = /[A-Za-z0-9]+(?:\.\d+)?(?:\s?[%％])?/g;

export function splitAnalysisText(text: string): AnalysisTextPart[] {
  const out: AnalysisTextPart[] = [];
  let from = 0;
  for (const m of text.matchAll(RUN)) {
    const run = m[0];
    const phase = /^P([1-9]\d?)$/.exec(run);
    // 割合は、間の空白と全角の `％` も受ける (`12.5 %`)。
    if (!phase && !/^\d+(?:\.\d+)?\s?[%％]$/.test(run)) continue;
    if (m.index > from) out.push({ text: text.slice(from, m.index) });
    out.push(phase ? { text: run, phase: Number(phase[1]) } : { text: run, percent: true });
    from = m.index + run.length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}
