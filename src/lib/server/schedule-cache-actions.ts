"use server";

import { invalidateScheduleHtml } from "@/lib/schedule/next-session";
import { assertAdminResult } from "@/lib/server/auth";

/**
 * 保存してある character-sheets の HTML を捨てる (次の描画がその場で取り直す)。
 *
 * iframe の編集ダイアログを閉じるときに呼び、自分の編集を次の描画で確実に拾う。
 * 2026-12-10: Next の Data Cache (`updateTag`) から、自前のキャッシュ
 * (`redis-swr.ts`) の `invalidate` に替えた (理由は `next-session.ts` の冒頭)。
 * 返る前に await するので、呼んだ側の `router.refresh()` は捨てた後に走る。
 *
 * 認可 (2026-08-05 監査 M-4): **admin gate あり**。
 *
 * 以前は「cache miss を強制するだけで無害」として無ゲートだったが、ここで
 * 捨てるのは**外部ホストから取った HTML** (`next-session.ts` の list + edit 2 本)
 * で、捨てると次の描画が取得を待つ。`PUBLIC_DEMO_MODE=true` では proxy が gate を
 * 外すため未認証ユーザーが next-action ヘッダ付きで連打でき、以降のページ表示が
 * キャッシュを外れて外向き fetch が飛ぶ。この Server Action のパスは
 * `RATE_LIMIT_RULES` のどのルールにもマッチしないため、第三者ホストへの
 * 増幅と Vercel 関数課金の両方に効いてしまう。
 *
 * 唯一の呼び出し元は編集ダイアログ (`schedule-edit-frame-dialog.tsx`) で
 * admin しか開けないため、admin gate を入れても正規の導線には影響しない。
 * CSRF は Next の Server Action layer が body POST + Origin check で防御。
 */
export async function invalidateScheduleCache(): Promise<void> {
  const gate = await assertAdminResult();
  if (!gate.ok) return; // 非 admin は no-op (UI 側にエラーを出す必要はない)
  await invalidateScheduleHtml();
}
