import { unstable_rethrow } from "next/navigation";

/**
 * Server Action の呼び出しの「通信の失敗」を受け止める包み (2026-12-22)。
 *
 * Server Action は、サーバーが断ったとき (権限・入力の検査) は
 * `{ ok: false, reason }` を**返す**が、通信が切れたとき (オフライン・
 * タイムアウト・5xx) は結果を返さずに**投げる**。投げた例外は:
 *
 *   - `startTransition(async () => { await action() })` の中だと、エラー境界
 *     まで上がり、ページごとエラー画面に替わる (ヘッダーの部品ならアプリ全体)
 *   - ふつうの async の処理の中だと、後ろの行 (通知・「処理中」を解く) が走らず、
 *     何も起きなかったように見える / 押せないまま残る
 *
 * どちらも「押した瞬間に通信が切れた」だけで起きる。呼び出しをこの包みに通すと、
 * 例外が `{ ok: false, reason }` に直るので、呼ぶ側は今までどおり `ok` を見るだけで
 * 通知を出せる (入力も画面も残る)。
 *
 * 2026-12-09 の監査 RE-12 で動画のお気に入りだけ個別に受け止めていたのを、
 * 全部の呼び出しに広げたもの。新しい呼び出しを足すときは、この包みを通すか
 * 自分で try / catch する (`scripts/check-action-failures.mjs` が CI で見る)。
 */

/** 通信が切れたときに返す理由。英語の訳は `i18n/server-text-en.ts`。 */
export const ACTION_NETWORK_FAILURE_REASON =
  "通信に失敗しました。もう一度お試しください";

export type ActionFailure = { ok: false; reason: string };

/**
 * `{ ok: true, … } | { ok: false, reason }` を返す Server Action 用。
 * 失敗 (reject) を `{ ok: false, reason }` に直して返す。
 */
export async function safeAction<T>(call: Promise<T>): Promise<T | ActionFailure> {
  try {
    return await call;
  } catch (e) {
    // redirect() / notFound() は Next の制御用の例外なので、そのまま通す。
    unstable_rethrow(e);
    console.warn("[action] call failed:", e instanceof Error ? e.name : String(e));
    return { ok: false, reason: ACTION_NETWORK_FAILURE_REASON };
  }
}

/**
 * 失敗の形に `reason` 以外の欄が要る Server Action 用
 * (例: `{ ok: boolean; reason?: string; count: number }` をそのまま状態に入れる所)。
 * 失敗 (reject) のときの値を、呼ぶ側が理由から組み立てる。
 */
export async function safeActionOr<T>(
  call: Promise<T>,
  onFailure: (reason: string) => T,
): Promise<T> {
  try {
    return await call;
  } catch (e) {
    unstable_rethrow(e);
    console.warn("[action] call failed:", e instanceof Error ? e.name : String(e));
    return onFailure(ACTION_NETWORK_FAILURE_REASON);
  }
}

/**
 * 読み取りの Server Action (一覧・設定値などをそのまま返すもの) 用。
 * 失敗 (reject) のときは `fallback` を返す。呼ぶ側は、もともと「取れなかった」を
 * 表している値 (null・空の配列など) を渡す。
 */
export async function safeRead<T, F>(call: Promise<T>, fallback: F): Promise<T | F> {
  try {
    return await call;
  } catch (e) {
    unstable_rethrow(e);
    console.warn("[action] read failed:", e instanceof Error ? e.name : String(e));
    return fallback;
  }
}
