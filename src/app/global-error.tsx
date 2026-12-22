"use client";

import { useEffect, useSyncExternalStore } from "react";
import { reportClientError } from "@/lib/client-error-reporter";
import { LOCALE_COOKIE } from "@/lib/i18n/locales";

/**
 * ルートのエラー画面 (2026-12-22)。
 *
 * `(portal)/error.tsx` はポータルのページの中身で起きたエラーだけを受ける。
 * その外 (ルートのレイアウト・ヘッダーの部品・`/login` など) で起きたエラーは
 * ここまで上がる。このファイルが無いあいだは Next の既定の画面 (白地に英語の
 * "This page couldn't load"。アプリの見た目も戻る先も無く、記録も残らない) が
 * 出ていた。
 *
 * - ルートのレイアウトごと置き換わるので、`<html>` と `<body>` を自分で持つ
 *   (Next の決まり)。全体の CSS も言語の Provider も届かないため、色は直書きの
 *   style、文言はこのファイルの中に日本語と英語の両方を持つ
 * - 表示言語は cookie (`rr_locale`) から読む。読めなければ日本語
 * - `(portal)/error.tsx` と同じく、設定の「画面のエラー」に 1 回送って残す
 * - 「読み直す」はページごと読み直す。ルートの状態が壊れた後なので、その場の
 *   描き直し (`retry`) より確実
 */

const GLOBAL_ERROR_JA = {
  title: "ページを表示できませんでした",
  text: "通信が切れたか、一時的な不具合が起きました。読み直すと直ることがあります。",
  reload: "読み直す",
  home: "トップへ戻る",
};
const GLOBAL_ERROR_EN: typeof GLOBAL_ERROR_JA = {
  title: "This page couldn't be shown",
  text: "The connection dropped or something went wrong temporarily. Reloading often fixes it.",
  reload: "Reload",
  home: "Back to top",
};

const subscribeNothing = () => () => {};
const readLocale = (): "ja" | "en" =>
  document.cookie
    .split("; ")
    .some((pair) => pair === `${LOCALE_COOKIE}=en`)
    ? "en"
    : "ja";
const serverLocale = (): "ja" | "en" => "ja";

const buttonStyle = {
  border: "1px solid rgba(125, 211, 252, 0.45)",
  borderRadius: 6,
  background: "rgba(125, 211, 252, 0.1)",
  color: "#e6f6ff",
  padding: "8px 14px",
  fontSize: 13,
  cursor: "pointer",
} as const;

export default function GlobalError({ error }: { error: unknown }) {
  useEffect(() => {
    console.error("[global-error]", error);
    reportClientError(error);
  }, [error]);
  const locale = useSyncExternalStore(subscribeNothing, readLocale, serverLocale);
  const t = locale === "en" ? GLOBAL_ERROR_EN : GLOBAL_ERROR_JA;

  return (
    <html lang={locale}>
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          background: "#0a0e18",
          color: "#e6f6ff",
          fontFamily:
            'system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", sans-serif',
        }}
      >
        <title>Raid Repository</title>
        <main
          style={{
            maxWidth: 420,
            padding: "32px 20px",
            textAlign: "center",
          }}
        >
          <p
            aria-hidden
            style={{
              margin: 0,
              fontSize: 12,
              letterSpacing: "0.2em",
              color: "#f87171",
            }}
          >
            PAGE ERROR
          </p>
          <h1 style={{ margin: "12px 0 8px", fontSize: 20, fontWeight: 600 }}>
            {t.title}
          </h1>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7, color: "#9fb3c8" }}>
            {t.text}
          </p>
          <div
            style={{
              marginTop: 20,
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              justifyContent: "center",
            }}
          >
            <button
              type="button"
              style={buttonStyle}
              onClick={() => window.location.reload()}
            >
              {t.reload}
            </button>
            <button
              type="button"
              style={{ ...buttonStyle, background: "transparent" }}
              // ルートの状態が壊れた後なので、ルーターを通さずページごと移る。
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination
              onClick={() => window.location.assign("/")}
            >
              {t.home}
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
