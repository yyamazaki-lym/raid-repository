import { NotFoundCard } from "@/components/portal/not-found-card";

/**
 * ポータルの中で `notFound()` が呼ばれたときの画面 (2026-12-22)。無効にした
 * タブを直接開いたとき (`category/[slug]/*` の各ページ) などに出る。ポータルの
 * レイアウトの中に描かれるので、ヘッダーとナビはそのまま残る。
 * 中身は `src/app/not-found.tsx` と同じ `NotFoundCard`。
 */
export default function PortalNotFound() {
  return <NotFoundCard />;
}
