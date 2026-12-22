import Link from "next/link";
import { SearchX } from "lucide-react";
import { getMessages } from "@/lib/i18n/server";

/**
 * 404 の中身 (2026-12-22)。`src/app/not-found.tsx` (存在しない URL) と
 * `src/app/(portal)/not-found.tsx` (ポータルの中の `notFound()`。無効にした
 * タブの古いブックマークなど) の両方が使う。
 *
 * このファイルが無いあいだは Next の既定の画面 (「404 This page could not be
 * found.」の 1 行だけ。英語で、戻るリンクが無い) が出ていた。
 *
 * Server Component のまま (Next は `not-found` を配下の全ページと一緒に配るので、
 * 画面側のスクリプトを増やさない)。見出しの英字は `(portal)/error.tsx` と同じ
 * 飾りの扱いで、読み上げには表示言語の文言を出す。
 */
const LINK_CLASS =
  "inline-flex min-h-9 items-center gap-1.5 rounded-md border border-[var(--neon-cyan)]/40 bg-background/40 px-3 py-1.5 text-[12px] tracking-normal text-[var(--neon-cyan)] transition-colors hover:border-[var(--neon-cyan)]/80 hover:bg-[var(--neon-cyan)]/10";

export async function NotFoundCard() {
  const m = await getMessages();
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-4 px-4 py-12 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-md border border-border/50 bg-background/40 text-muted-foreground">
        <SearchX className="h-5 w-5" aria-hidden />
      </span>
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-lg tracking-[0.16em] uppercase">
          <span aria-hidden>404 · Not Found</span>
          <span className="sr-only">{m.app.notFoundTitle}</span>
        </h1>
        <p aria-hidden className="text-sm text-foreground">
          {m.app.notFoundTitle}
        </p>
        <p className="text-sm text-muted-foreground">{m.app.notFoundText}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Link href="/" className={LINK_CLASS}>
          {m.app.notFoundHome}
        </Link>
        <Link href="/category" className={LINK_CLASS}>
          {m.app.notFoundContents}
        </Link>
      </div>
    </div>
  );
}
