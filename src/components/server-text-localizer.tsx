"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import type { Locale } from "@/lib/i18n/locales";
import { localizeServerText, patchToastMethods } from "@/lib/i18n/server-text";
import { loadServerTextEn } from "@/lib/i18n/use-server-text";

/**
 * エラーと警告のトーストは長めに出す (2026-12-09 監査 RI-9)。
 *
 * 既定は 4 秒 (`ui/sonner.tsx`)。「週が切り替わりました。ページを再読み込み
 * してください」のような、読んでから動く必要のある失敗の理由が 4 秒で消え、
 * 画面のどこにも残らなかった。成功の通知 (190 か所の大半) は 4 秒のまま。
 * sonner は種類ごとの既定を持てないので、下の差し替えで一緒に掛ける。
 */
const LONG_TOAST_MS = { error: 8000, warning: 8000 } as const;

/**
 * トーストに出る Server Action の日本語の失敗理由を、英語表示のときだけ
 * 訳す (2026-10-01 監査 U-6)。root layout に 1 つだけ置く。
 *
 * `toast.error(r.reason)` などの呼び出しは 65 ファイル 100 箇所近くあり、
 * 1 つずつ包むと漏れと衝突が出る。`toast` は sonner のモジュール単位の
 * 1 つのオブジェクトなので、ここで `error` / `warning` / `info` /
 * `success` / `message` を「文言を訳してから出す」ものに差し替える
 * (`patchToastMethods`)。日本語表示では訳さない (辞書も読み込まない)。
 * 言語を切り替えたら元に戻す。
 *
 * 2026-12-09 から、表示時間の既定 (`LONG_TOAST_MS`) も同じ差し替えで掛ける。
 * こちらは表示言語に関係なく掛けるので、日本語表示では「訳さずに通すだけ」の
 * 差し替えを置く。差し替えは二重に掛けられない (`patchToastMethods` の印) ので、
 * 英語の辞書が届いたら、先に置いたものを外してから掛け直す。
 */
export function ServerTextLocalizer({ locale }: { locale: Locale }) {
  useEffect(() => {
    const target = toast as unknown as Record<string, unknown>;
    let cancelled = false;
    let restore = patchToastMethods(target, (text) => text, LONG_TOAST_MS);
    const cleanup = () => {
      cancelled = true;
      restore();
    };
    if (locale !== "en") return cleanup;
    void loadServerTextEn().then((dict) => {
      if (cancelled) return;
      restore();
      restore = patchToastMethods(
        target,
        (text) => localizeServerText(text, dict),
        LONG_TOAST_MS,
      );
    });
    return cleanup;
  }, [locale]);
  return null;
}
