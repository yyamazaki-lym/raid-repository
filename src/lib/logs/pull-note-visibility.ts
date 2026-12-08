/**
 * ミス注釈 (W-7) を、見ている人に返してよい形にする (2026-12-08 精査 RB-3)。
 *
 * - 付けた人・対象の人の Discord ID は返さない。代わりに「自分が付けたか」
 *   (`mine`) を server で決めて返す (画面は削除ボタンの出し分けにしか使わない)。
 *   以前は `createdById` / `discordUserId` を全メンバーに返していて、
 *   「誰がどの pull に何のタグを付けたか」をそのまま列挙できた
 * - **本人限定 (scope=self) の注釈は、本人と admin にだけ返す。** 以前は他の
 *   メンバーにも返していた (画面に出す / 出さないは表示側任せだった)
 *
 * 公開デモの匿名ゲスト向けの伏せ方は `server/pull-notes-read.ts` の
 * `redactPullNotesForGuest` (この結果にさらに掛ける)。
 *
 * 相対パスで import する純モジュール (検査 check-audit-2026-12-08-db-rules.mjs が
 * tsc でこのファイルだけを組んで実行する)。
 */
import { isPullNoteScope, type PullNote } from "./pull-note-tags";

/** `fflogs_pull_notes` の行 (service role で読む)。 */
export type PullNoteRow = {
  id: string;
  report_code: string;
  fight_id: number;
  tag: string;
  scope: string;
  discord_user_id: string | null;
  note: string | null;
  created_by_id: string | null;
  created_at: string;
};

/** 注釈を見ている人。 */
export type PullNoteViewer = {
  discordId: string;
  isAdmin: boolean;
};

export function toPullNotes(
  rows: ReadonlyArray<PullNoteRow>,
  viewer: PullNoteViewer,
): PullNote[] {
  const out: PullNote[] = [];
  for (const r of rows) {
    const scope = isPullNoteScope(r.scope) ? r.scope : "team";
    if (scope === "self" && !viewer.isAdmin) {
      // 本人限定の注釈の本人は対象者 (`discord_user_id`)。付けるのは本人だけ
      // なので作成者と同じだが、どちらかが自分なら本人として扱う。
      const owner =
        r.discord_user_id === viewer.discordId || r.created_by_id === viewer.discordId;
      if (!owner) continue;
    }
    out.push({
      id: r.id,
      reportCode: r.report_code,
      fightId: r.fight_id,
      tag: r.tag,
      scope,
      note: r.note ?? null,
      mine: r.created_by_id !== null && r.created_by_id === viewer.discordId,
      createdAt: r.created_at,
    });
  }
  return out;
}
