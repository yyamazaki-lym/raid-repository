import { noteNavigation } from "./lib/client-error-reporter";

/**
 * ページの移動を覚える (2026-12-14)。エラー画面が出たときに、直前にどの順で
 * ページを渡ってきたかを一緒に残すため (`src/lib/client-error-report.ts`)。
 *
 * 置き場と書き方は Next の docs
 * (`node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/instrumentation-client.md`)。
 * このファイルは hydration の前に走るので、同期の軽い処理だけを置く
 * (覚えるのはパスの文字列 8 件まで。通信はしない)。
 */

noteNavigation(window.location.pathname, "load");

export function onRouterTransitionStart(
  url: string,
  navigationType: "push" | "replace" | "traverse",
) {
  noteNavigation(url, navigationType);
}
