"use server";

import { invalidateScheduleHtml } from "@/lib/schedule/next-session";
import { requireDiscordMember } from "@/lib/server/auth";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * 保存してある character-sheets の HTML を捨てる (次の描画がその場で取り直す)。
 *
 * iframe の編集ダイアログを閉じるときに呼び、自分の編集を次の描画で確実に拾う。
 * 2026-12-10: Next の Data Cache (`updateTag`) から、自前のキャッシュ
 * (`redis-swr.ts`) の `invalidate` に替えた (理由は `next-session.ts` の冒頭)。
 * 返る前に await するので、呼んだ側の `router.refresh()` は捨てた後に走る。
 *
 * 認可: **ログイン済みのメンバー + 回数の上限**。
 *
 * ここで捨てるのは**外部ホストから取った HTML** (`next-session.ts` の list + edit
 * 2 本) で、捨てると次の描画が取得を待つ。`PUBLIC_DEMO_MODE=true` では proxy が gate を
 * 外すため、無条件にすると未認証ユーザーが next-action ヘッダ付きで連打でき、
 * 第三者ホストへの増幅と Vercel 関数課金の両方に効いてしまう (2026-08-05 監査 M-4)。
 *
 * 2026-12-23: 監査 M-4 では admin に限っていた。「編集ダイアログは admin しか開けない」と
 * 見ていたが、出欠の表は権限を見ずに全員へ開く (自分の出欠を入れる導線)。admin で
 * ない人は捨てられず、保存済みの古い HTML が返るので、入れた出欠が反映されて見え
 * なかった。公開デモのゲストだけを断り、メンバーは人ごとに回数で絞る。
 *
 * CSRF は Next の Server Action layer が body POST + Origin check で防御。
 */
const INVALIDATE_LIMIT = 10;
const INVALIDATE_WINDOW_MS = 60_000;

export async function invalidateScheduleCache(): Promise<void> {
  const user = await requireDiscordMember();
  if (user.isDemoGuest) return; // 公開デモのゲストは no-op
  const gate = await checkRateLimit(
    "schedule-invalidate",
    user.discordId,
    INVALIDATE_LIMIT,
    INVALIDATE_WINDOW_MS,
  );
  if (!gate.allowed) return; // 超えた分は 1 分ほど遅れて反映される (今までと同じ)
  await invalidateScheduleHtml();
}
