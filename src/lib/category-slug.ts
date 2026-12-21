/**
 * コンテンツの URL 識別子 (slug) の形 (2026-12-09 監査 RF-5)。
 *
 * slug は `/category/<slug>` の URL になる。以前は形の検査が追加ダイアログ
 * (`category-form-dialog.tsx`) にしか無く、Server Action は受け取った文字列を
 * そのまま保存していた (直接呼べば `/` や空白を含む slug も作れ、その
 * コンテンツのページを開けなくなる)。画面とサーバーが同じ式を使う。
 *
 * 形: 半角の英小文字・数字・ハイフンで 2〜42 文字。先頭は英数字。
 * (画面が以前から受け付けていた形そのまま。文言だけ「3〜42」と書いていた
 * ので、文言のほうを実際の形に合わせた。)
 *
 * `@/` を import しない純モジュール (client / server の両方から使う)。
 */
export const CATEGORY_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]?$/;

export function isValidCategorySlug(slug: unknown): slug is string {
  return typeof slug === "string" && CATEGORY_SLUG_RE.test(slug);
}

/**
 * 入力欄に打った文字を slug の形に寄せる (2026-12-21)。全角の英数字・ハイフンを
 * 半角に (NFKC)、英大文字を小文字にする。それ以外 (空白・日本語など) は変えずに
 * 残し、形の確かめ (`isValidCategorySlug`) で知らせる。
 */
export function normalizeCategorySlugInput(raw: string): string {
  return raw.normalize("NFKC").toLowerCase();
}

/** 既にある slug と同じか (大文字・小文字は区別しない)。 */
export function isTakenCategorySlug(
  slug: string,
  existing: readonly string[],
): boolean {
  const s = slug.trim().toLowerCase();
  return s !== "" && existing.some((e) => e.toLowerCase() === s);
}
