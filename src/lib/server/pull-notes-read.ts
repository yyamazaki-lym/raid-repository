import "server-only";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { requireDiscordMember } from "./auth";
import { userIsAdmin } from "./admin-roles";
import type { PullNote } from "@/lib/logs/pull-note-tags";
import {
  toPullNotes,
  type PullNoteRow,
  type PullNoteViewer,
} from "@/lib/logs/pull-note-visibility";

/**
 * ミス注釈 (W-7) の読み取り (2026-09-09 に Server Action から分離)。
 *
 * ⚠ **Server Action ではない素のモジュール**にしてあるのは、練習ログの
 * Server Component から**初期値を直接読む**ため。以前は
 * `PullNotesCard` が mount 後に Server Action を呼んでいて、注釈が 0 件の
 * 固定でも**練習ログを開くたびに往復 1 本**走っていた。
 *
 * 2026-12-08 精査 RB-3: 返す形は `@/lib/logs/pull-note-visibility` の
 * `toPullNotes` (Discord ID を返さない・本人限定の注釈は本人と admin だけ)。
 */

export const PULL_NOTES_LIMIT = 400;

export type NoteRow = PullNoteRow;
export { toPullNotes };

/** 注釈を見ている人 (`requireDiscordMember()` の結果から作る)。 */
export function pullNoteViewerOf(user: {
  discordId: string;
  roles: string[];
}): PullNoteViewer {
  return { discordId: user.discordId, isAdmin: userIsAdmin(user.roles) };
}

/**
 * 公開デモの匿名ゲストに返す形 (2026-10-01 監査 S-4)。
 *
 * この表を policy 0 本 + service role に集めたのは、「誰がどの pull に何の
 * タグを付けたか」を公開 anon key で列挙されると個人責任の可視化になる
 * ため (上の docstring)。ところが読み取りの 2 本はゲストを区別せず、
 * Discord ID ごと返していた。デモの見本 (W-7) は見せたいので注釈そのもの
 * は返し、**本人限定 (scope=self) の注釈は除き、自分のもの扱いにしない**
 * (ゲストは共有の ID を持つので、誰かの注釈を「自分のもの」と見せない)。
 * Discord ID は 2026-12-08 (RB-3) からメンバーにも返さない (`toPullNotes`)。
 */
export function redactPullNotesForGuest(notes: PullNote[]): PullNote[] {
  return notes
    .filter((n) => n.scope !== "self")
    .map((n) => ({ ...n, mine: false }));
}

export type CategoryPullNotesResult =
  | { ok: true; notes: PullNote[]; truncated: boolean }
  | { ok: false; reason: string };

/**
 * コンテンツ単位の注釈 (傾向カード + Discord 用の本文)。
 *
 * 上限 400 件で打ち切る。傾向を見るのに全件は要らず、打ち切りは画面に出す
 * (「直近 400 件」と書く) ので数字の意味が曖昧にならない。
 */
export async function fetchCategoryPullNotes(
  categoryId: string,
): Promise<CategoryPullNotesResult> {
  const user = await requireDiscordMember();
  if (!/^[0-9a-f-]{36}$/i.test(categoryId ?? "")) {
    return { ok: false, reason: "コンテンツの指定が不正です" };
  }
  try {
    const db = createSupabaseServiceRoleClient();
    const { data, error } = await db
      .from("fflogs_pull_notes")
      .select(
        "id, report_code, fight_id, tag, scope, discord_user_id, note, created_by_id, created_at",
      )
      .eq("category_id", categoryId)
      .order("created_at", { ascending: false })
      .limit(PULL_NOTES_LIMIT + 1);
    if (error) return { ok: false, reason: "注釈を取得できませんでした" };
    const rows = (data ?? []) as NoteRow[];
    // 2026-12-08 精査 RB-3: Discord ID は返さず、本人限定の注釈は本人と admin だけ。
    const notes = toPullNotes(rows.slice(0, PULL_NOTES_LIMIT), pullNoteViewerOf(user));
    return {
      ok: true,
      notes: user.isDemoGuest ? redactPullNotesForGuest(notes) : notes,
      truncated: rows.length > PULL_NOTES_LIMIT,
    };
  } catch (e) {
    console.warn("[pull-notes] category fetch failed:", e);
    return { ok: false, reason: "注釈を取得できませんでした" };
  }
}
