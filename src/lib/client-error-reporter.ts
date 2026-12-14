import {
  CLIENT_ERROR_SEND_MAX_PER_LOAD,
  CLIENT_ERROR_TRAIL_MAX,
  buildClientErrorReport,
  trailItem,
} from "./client-error-report";

/**
 * 画面のエラーをサーバーへ送る、ブラウザ側の部品 (2026-12-14)。
 * 何を送るか・なぜ足したかは `client-error-report.ts`。
 *
 * - `noteNavigation`: ページの移動を覚える (`src/instrumentation-client.ts` が
 *   Next の `onRouterTransitionStart` から呼ぶ)。パスだけを直近 8 件
 * - `reportClientError`: エラー画面 (`(portal)/error.tsx`) が呼ぶ。同じページの
 *   同じメッセージは 1 回だけ、1 回の読み込みで 5 回まで
 *
 * ⚠ ここから先で投げない。記録の失敗でエラー画面そのものを壊さないため、
 *   全部 try で包み、送信の失敗は捨てる。
 */

const trail: string[] = [];
const sentKeys = new Set<string>();

/** ページの移動を覚える。`kind` は `load` / `push` / `replace` / `traverse`。 */
export function noteNavigation(url: string, kind: string): void {
  try {
    trail.push(trailItem(url, kind));
    while (trail.length > CLIENT_ERROR_TRAIL_MAX) trail.shift();
  } catch {
    // 覚えられなくても、画面は動かす。
  }
}

/** エラー画面に出た値を 1 回送る。 */
export function reportClientError(error: unknown): void {
  try {
    if (typeof window === "undefined") return;
    // `deploymentId` を設定していない環境 (手元の dev) では false が入る。
    const build: unknown = process.env.NEXT_DEPLOYMENT_ID;
    const report = buildClientErrorReport(error, {
      path: window.location.pathname,
      trail,
      build: typeof build === "string" ? build : null,
      userAgent: window.navigator.userAgent,
    });
    const key = `${report.path}\n${report.message}`;
    if (sentKeys.has(key) || sentKeys.size >= CLIENT_ERROR_SEND_MAX_PER_LOAD) return;
    sentKeys.add(key);
    void fetch("/api/client-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      // ページを離れる途中でも送り切る。
      keepalive: true,
      cache: "no-store",
    }).catch(() => {
      // 送れなくても、エラー画面はそのまま出す。
    });
  } catch {
    // 同上。
  }
}
