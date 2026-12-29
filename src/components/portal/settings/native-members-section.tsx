"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Users, Trash2, Plus, Loader2, Save, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  addNativeScheduleMemberAction,
  updateNativeScheduleMemberAction,
  deleteNativeScheduleMemberAction,
} from "@/lib/server/native-schedule-actions";
import {
  getMemberDataCountsAction,
  purgeMemberPersonalDataAction,
} from "@/lib/server/member-data-actions";
import { MEMBER_DATA_TARGETS, memberDataTotal } from "@/lib/member-data";
import type { NativeMemberRowFull } from "@/lib/schedule/native-admin-client";
import { useConfirm } from "@/components/portal/confirm-dialog";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { isSubmitEnter } from "@/lib/enter-key";
import { CollapsibleSection } from "./collapsible-section";
import { UnresolvedLogNames } from "./unresolved-log-names";
import { MEMBER_ROLES } from "@/lib/member-roles";
import { JOBS, jobLabel } from "@/lib/jobs";
import type { ScheduleSourceMode } from "@/lib/schedule/source-mode";
import {
  normalizeScheduleAliases,
  splitScheduleAliasInput,
} from "@/lib/schedule/attendance-sync-symbols";
import { safeAction } from "@/lib/safe-action";

/**
 * TODO #2 phase 2-C (2026-05-07): native スケジュール member CRUD section。
 *
 * - 一覧 (Discord ID またはローカルキー + 表示名 + sort_order + is_active toggle + delete)
 * - 「+ 追加」inline form (キー入力 + ローカルキー自動生成 button + 表示名 + sort_order + 追加)
 *
 * メンバーキーは下記 2 種を受け付ける:
 *   - 17〜20 桁数字 = 通常 Discord ID (本人 popover / 個別通知の対象)
 *   - `local_<英数字_->{3,32}` = Discord アカウント未取得メンバー用ローカルキー。
 *     本人 popover は出ない (一致しないため) ので admin が代理運用する想定。
 *
 * 表示名 / sort_order は inline 編集 (drafts state)、変更後に「保存」ボタンを
 * 出して `updateNativeScheduleMemberAction` を呼ぶ。is_active toggle と削除
 * は即時 commit。client / server で同一の regex で 2 重 validate。
 *
 * CRUD 後は `onChanged()` callback で settings-dialog の adminAux fetch を
 * 再走させ、`router.refresh()` でトップ schedule-list も更新。
 */

const MEMBER_KEY_RE = /^(?:\d{17,20}|local_[A-Za-z0-9_-]{3,32})$/;

const generateLocalKey = () =>
  // 衝突しにくく短めの suffix。Date.now base36 (約 8 文字) + random base36 4 文字。
  `local_${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4)
    .toString(36)
    .padStart(4, "0")}`;

type DraftMap = Record<
  string,
  {
    displayName: string;
    sortOrder: string;
    dataCenter: string;
    characterName: string;
    /** 2026-10-06: シートでの旧名 (カンマ区切りの入力のまま持つ)。 */
    scheduleAliases: string;
    role: string;
    job: string;
  }
>;

/** 旧名の入力を比べるための鍵 (区切り・空白の違いを無視する)。 */
const aliasesKey = (text: string) =>
  splitScheduleAliasInput(text)
    .map((a) => a.trim())
    .filter(Boolean)
    .join("\n");

export function NativeMembersSection({
  canEdit,
  mode,
  members,
  loaded,
  onChanged,
}: {
  canEdit: boolean;
  /**
   * 2026-10-01 監査 F-1: どのモードでも出すようになったので、説明文を
   * 切り替える。自前作成式ではスケジュール表の出欠列そのもの、それ以外では
   * 本人判定 (自分のページ / BiS / 欲しい人行列 / 軽減表 / 出席サマリー) の
   * 表としてだけ使う。
   */
  mode: ScheduleSourceMode;
  members: NativeMemberRowFull[];
  loaded: boolean;
  onChanged: () => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const m = useMessages();
  const locale = useLocale();
  const [pending, startTransition] = useTransition();
  const [newDiscordId, setNewDiscordId] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newSortOrder, setNewSortOrder] = useState("0");
  const [drafts, setDrafts] = useState<DraftMap>({});

  const draftFor = (mem: NativeMemberRowFull) =>
    drafts[mem.discord_user_id] ?? {
      displayName: mem.display_name,
      sortOrder: String(mem.sort_order),
      dataCenter: mem.data_center ?? "",
      characterName: mem.fflogs_character_name ?? "",
      scheduleAliases: (mem.schedule_aliases ?? []).join(", "),
      role: mem.role ?? "",
      job: mem.job ?? "",
    };

  const setDraft = (
    id: string,
    patch: Partial<{
      displayName: string;
      sortOrder: string;
      dataCenter: string;
      characterName: string;
      scheduleAliases: string;
      role: string;
      job: string;
    }>,
  ) => {
    setDrafts((prev) => {
      const mem = members.find((x) => x.discord_user_id === id);
      const cur =
        prev[id] ??
        (mem
          ? {
              displayName: mem.display_name,
              sortOrder: String(mem.sort_order),
              dataCenter: mem.data_center ?? "",
              characterName: mem.fflogs_character_name ?? "",
              scheduleAliases: (mem.schedule_aliases ?? []).join(", "),
              role: mem.role ?? "",
              job: mem.job ?? "",
            }
          : {
              displayName: "",
              sortOrder: "0",
              dataCenter: "",
              characterName: "",
              scheduleAliases: "",
              role: "",
              job: "",
            });
      return { ...prev, [id]: { ...cur, ...patch } };
    });
  };

  const clearDraft = (id: string) =>
    setDrafts((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });

  const onAdd = () => {
    const discordUserId = newDiscordId.trim();
    const displayName = newDisplayName.trim();
    const sortOrder = Number(newSortOrder);
    if (!MEMBER_KEY_RE.test(discordUserId)) {
      toast.error(m.nativeMembers.keyReason);
      return;
    }
    if (!displayName) {
      toast.error(m.nativeMembers.errDisplayName);
      return;
    }
    if (!Number.isFinite(sortOrder)) {
      toast.error(m.nativeMembers.errSortOrder);
      return;
    }
    startTransition(async () => {
      const r = await safeAction(addNativeScheduleMemberAction({
        discordUserId,
        displayName,
        sortOrder,
      }));
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      toast.success(m.nativeMembers.toastAdded(displayName));
      setNewDiscordId("");
      setNewDisplayName("");
      setNewSortOrder("0");
      onChanged();
      router.refresh();
    });
  };

  const onSaveRow = (mem: NativeMemberRowFull) => {
    const draft = draftFor(mem);
    const patch: {
      displayName?: string;
      sortOrder?: number;
      dataCenter?: string | null;
      fflogsCharacterName?: string | null;
      scheduleAliases?: string[];
      role?: string | null;
      job?: string | null;
    } = {};
    if (draft.displayName.trim() !== mem.display_name) {
      const v = draft.displayName.trim();
      if (!v) {
        toast.error(m.nativeMembers.errDisplayName);
        return;
      }
      patch.displayName = v;
    }
    if (draft.sortOrder !== String(mem.sort_order)) {
      const n = Number(draft.sortOrder);
      if (!Number.isFinite(n)) {
        toast.error(m.nativeMembers.errSortOrder);
        return;
      }
      patch.sortOrder = n;
    }
    // W-33 ③ (2026-09-07): DC 表記。空文字列は「未設定に戻す」なので、
    // 現在値が null のときだけ「変更なし」と見なす。
    if (draft.dataCenter.trim() !== (mem.data_center ?? "")) {
      patch.dataCenter = draft.dataCenter.trim();
    }
    // W-6 (2026-09-08): 出席突合の対応表。DC と同じく空文字列 = 未設定に戻す。
    if (draft.characterName.trim() !== (mem.fflogs_character_name ?? "")) {
      patch.fflogsCharacterName = draft.characterName.trim();
    }
    // 2026-10-06: シートでの旧名。空にすると全部消す。数・長さはここでも
    // 確かめてから送る (Server Action も同じ規則で確かめる)。
    if (aliasesKey(draft.scheduleAliases) !== aliasesKey((mem.schedule_aliases ?? []).join(","))) {
      const r = normalizeScheduleAliases(splitScheduleAliasInput(draft.scheduleAliases));
      if (!r.ok) {
        toast.error(m.nativeMembers.aliasError(r.error));
        return;
      }
      patch.scheduleAliases = r.aliases;
    }
    // UI-4 (2026-09-08): ロール。空文字は「未設定に戻す」。
    if (draft.role !== (mem.role ?? "")) {
      patch.role = draft.role;
    }
    // L-8 (2026-09-08): ジョブ。本人も `/me` と軽減表タブから変えられるが、
    // 幹部が代わりに埋められる経路も残す。空文字は「未設定に戻す」。
    if (draft.job !== (mem.job ?? "")) {
      patch.job = draft.job;
    }
    if (Object.keys(patch).length === 0) {
      clearDraft(mem.discord_user_id);
      return;
    }
    startTransition(async () => {
      const r = await safeAction(updateNativeScheduleMemberAction(
        mem.discord_user_id,
        patch,
      ));
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      toast.success(m.nativeMembers.toastUpdated(mem.display_name));
      clearDraft(mem.discord_user_id);
      onChanged();
      router.refresh();
    });
  };

  const onToggleActive = (mem: NativeMemberRowFull, next: boolean) => {
    startTransition(async () => {
      const r = await safeAction(updateNativeScheduleMemberAction(mem.discord_user_id, {
        isActive: next,
      }));
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      toast.success(
        next
          ? m.nativeMembers.toastActivated(mem.display_name)
          : m.nativeMembers.toastDeactivated(mem.display_name),
      );
      onChanged();
      router.refresh();
    });
  };

  const onDelete = async (mem: NativeMemberRowFull) => {
    if (
      !(await confirm({
        title: m.nativeMembers.confirmDeleteTitle,
        description: m.nativeMembers.confirmDeleteDescription(
          mem.display_name,
          mem.discord_user_id,
        ),
        confirmText: m.common.delete,
        destructive: true,
      }))
    )
      return;
    // 2026-10-01 監査 F-4: FK の無い表に残る関連データの件数を見せ、
    // 消すかどうかを選んでもらう (既定 = 「残す」、schema の設計どおり)。
    // 件数が読めなければ削除しない (何が残るか分からないまま消さない)。
    const counts = await safeAction(getMemberDataCountsAction(mem.discord_user_id));
    if (!counts.ok) {
      toast.error(counts.reason);
      return;
    }
    let purge = false;
    if (memberDataTotal(counts.counts) > 0) {
      const lines = MEMBER_DATA_TARGETS.filter((t) => counts.counts[t.id] > 0)
        .map((t) => m.nativeMembers.purgeItem(t.id, counts.counts[t.id]))
        .join("\n");
      purge = await confirm({
        title: m.nativeMembers.purgeConfirmTitle,
        description: m.nativeMembers.purgeConfirmDescription(mem.display_name, lines),
        confirmText: m.nativeMembers.purgeConfirmButton,
        cancelText: m.nativeMembers.purgeKeepButton,
        destructive: true,
      });
    }
    startTransition(async () => {
      if (purge) {
        // メンバー行より先に消す (途中で失敗しても、メンバーが残っていれば
        // もう一度削除からやり直せる)。
        const p = await safeAction(purgeMemberPersonalDataAction(mem.discord_user_id));
        if (!p.ok) {
          toast.error(p.reason);
          return;
        }
        toast.success(m.nativeMembers.toastPurged(p.affected));
      }
      const r = await safeAction(deleteNativeScheduleMemberAction(mem.discord_user_id));
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      toast.success(m.nativeMembers.toastDeleted(mem.display_name));
      clearDraft(mem.discord_user_id);
      onChanged();
      router.refresh();
    });
  };

  return (
    <CollapsibleSection
      id="native-members"
      icon={<Users className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />}
      title={m.nativeMembers.title}
    >
      <p className="text-[12px] leading-relaxed text-muted-foreground">
        {mode === "native"
          ? m.nativeMembers.description
          : m.nativeMembers.descriptionOtherModes}
        {mode === "native" && (
          <>
            <br />
            <span className="text-muted-foreground/80">
              {m.nativeMembers.localKeyNoteBefore}
              <code className="font-mono">local_*</code>
              {m.nativeMembers.localKeyNoteAfter}
            </span>
          </>
        )}
      </p>

      {!loaded ? (
        <div className="text-[11px] text-muted-foreground italic">
          {m.common.loading}
        </div>
      ) : members.length === 0 ? (
        <div className="rounded-md border border-border/30 px-3 py-2 text-[11px] text-muted-foreground">
          {m.nativeMembers.empty}
        </div>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {members.map((mem) => {
            const draft = draftFor(mem);
            const dirty =
              draft.displayName !== mem.display_name ||
              draft.sortOrder !== String(mem.sort_order) ||
              draft.dataCenter.trim() !== (mem.data_center ?? "") ||
              draft.characterName.trim() !== (mem.fflogs_character_name ?? "") ||
              aliasesKey(draft.scheduleAliases) !==
                aliasesKey((mem.schedule_aliases ?? []).join(",")) ||
              draft.role !== (mem.role ?? "") ||
              // 2026-12-29: ジョブが抜けていて、ジョブだけを変えると「保存」が出なかった。
              draft.job !== (mem.job ?? "");
            return (
              <li
                key={mem.discord_user_id}
                className={
                  // sm:flex-wrap (2026-09-18): 横並びの列は合計 613px あり、
                  // 設定ダイアログの内側 (519px) には収まらない。wrap が無い
                  // と行がはみ出してダイアログ全体に横スクロールが出ていた
                  // (実測: 48 要素が最大 120px はみ出し)。足りない幅は折り
                  // 返して吸収する。
                  "flex flex-col gap-2 rounded-md border px-3 py-2 transition-colors sm:flex-row sm:flex-wrap sm:items-center " +
                  (mem.is_active
                    ? "border-border/40"
                    : "border-border/20 bg-secondary/30 opacity-70")
                }
              >
                {/* sm:w-1/3 だと固定幅の兄弟に押し出されて **幅 0 まで潰れ**、
                    Discord ID も表示名も見えなくなっていた (2026-09-18 実測)。
                    下限を持たせたうえで余りを取る形にする。 */}
                <div className="flex min-w-0 flex-col gap-0.5 sm:min-w-[11rem] sm:flex-1">
                  {/* Discord ID / local_ キーは最長 38 文字の 1 トークンで
                      折り返せないため truncate (full 値は title で参照可)。 */}
                  <span
                    className="truncate font-mono text-[11px] text-muted-foreground/70"
                    title={mem.discord_user_id}
                  >
                    {mem.discord_user_id}
                  </span>
                  <Input
                    type="text"
                    value={draft.displayName}
                    onChange={(e) =>
                      setDraft(mem.discord_user_id, {
                        displayName: e.target.value,
                      })
                    }
                    disabled={!canEdit || pending}
                    // 2026-12-09 監査 RI-7: 欄の名前が placeholder だけだった
                    // (入力すると消える)。どの行の欄かも分かるようにキーを添える。
                    aria-label={`${m.nativeMembers.displayNamePlaceholder} (${mem.discord_user_id})`}
                    placeholder={m.nativeMembers.displayNamePlaceholder}
                    className="h-7 text-xs"
                  />
                  {/* W-6 (2026-09-08): 出席の自動突合の対応表。FFLogs のログに
                      出る名前と表示名が違う人だけ入れればよい (空なら表示名で
                      一致を試す)。名前はこの列にだけ保存され、突合結果の表は
                      名前を持たない (schema.sql 6b-9 節)。
                      ⚠ 独立した列にすると行が横に溢れる (実測: 1440px 幅でも
                      ダイアログに横スクロールが出た) ので、**表示名の下に積む**。
                      ラベルは placeholder に含めて 1 行に収めている。 */}
                  <Input
                    type="text"
                    value={draft.characterName}
                    maxLength={64}
                    onChange={(e) =>
                      setDraft(mem.discord_user_id, {
                        characterName: e.target.value,
                      })
                    }
                    disabled={!canEdit || pending}
                    placeholder={m.nativeMembers.charNamePlaceholder}
                    title={m.nativeMembers.charNameHint}
                    aria-label={m.nativeMembers.charNameLabel}
                    className="h-7 text-xs"
                  />
                  {/* 2026-10-06: シートでの旧名。名前が変わる前の日の回答を、
                      過去ログの表示と出席サマリーで今のメンバーに結びつける。
                      ログ名と同じく表示名の下に積む (行を横に溢れさせない)。 */}
                  <Input
                    type="text"
                    value={draft.scheduleAliases}
                    maxLength={220}
                    onChange={(e) =>
                      setDraft(mem.discord_user_id, {
                        scheduleAliases: e.target.value,
                      })
                    }
                    disabled={!canEdit || pending}
                    placeholder={m.nativeMembers.aliasPlaceholder}
                    title={m.nativeMembers.aliasHint}
                    aria-label={m.nativeMembers.aliasLabel}
                    className="h-7 text-xs"
                  />
                </div>
                {/* UI-4 (2026-09-08): ロール。軽減表のカードを「自分のロール
                    だけ」に絞るのに使う。3 値固定 (ゲームの構造なので DC 名
                    のような自由記述にしない)。未設定のままでも従来どおり。 */}
                <div className="flex shrink-0 items-center gap-1.5 sm:w-32">
                  <span className="text-[12px] whitespace-nowrap text-muted-foreground">
                    {m.nativeMembers.roleLabel}
                  </span>
                  <select
                    value={draft.role}
                    onChange={(e) =>
                      setDraft(mem.discord_user_id, { role: e.target.value })
                    }
                    disabled={!canEdit || pending}
                    aria-label={m.nativeMembers.roleLabel}
                    className="h-7 rounded-md border border-border/50 bg-background/60 px-1 text-xs text-foreground"
                  >
                    <option value="">{m.nativeMembers.roleUnset}</option>
                    {MEMBER_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {m.roles[r]}
                      </option>
                    ))}
                  </select>
                </div>
                {/* L-8 (2026-09-08): ジョブ。**ロールの導出元**で、軽減表の
                    列 (シートのジョブ名) と本人を結ぶキーでもある。本人が
                    `/me` と軽減表タブから設定できるが、幹部が代わりに
                    埋められる経路もここに残す。ジョブが入っている行では
                    左のロールは使われない (導出値が優先)。 */}
                <div className="flex shrink-0 items-center gap-1.5 sm:w-40">
                  <span className="text-[12px] whitespace-nowrap text-muted-foreground">
                    {m.myJob.label}
                  </span>
                  <select
                    value={draft.job}
                    onChange={(e) =>
                      setDraft(mem.discord_user_id, { job: e.target.value })
                    }
                    disabled={!canEdit || pending}
                    aria-label={m.myJob.label}
                    // min-w-0 flex-1: ジョブ名は選択肢が長く (「暗黒騎士 (DRK)」)
                    // select の内容幅が親の枠を 29px 超えていた (2026-09-18 実測)。
                    // 枠に収めて、あふれる分は select 自身の省略表示に任せる。
                    className="h-7 min-w-0 flex-1 rounded-md border border-border/50 bg-background/60 px-1 text-xs text-foreground"
                  >
                    <option value="">{m.myJob.unset}</option>
                    {MEMBER_ROLES.map((r) => (
                      <optgroup key={r} label={m.roles[r]}>
                        {JOBS.filter((j) => j.role === r).map((j) => (
                          <option key={j.key} value={j.key}>
                            {jobLabel(j.key, locale)} ({j.abbr})
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                {/* W-33 ③ (2026-09-07): データセンター。8.0 で Switch 2 版を
                    含むクロスプレイ前提が固まり、別 DC のメンバーが混在する
                    固定が増えている。名前は運営の再編で増減するので自由記述。 */}
                <div className="flex shrink-0 items-center gap-1.5 sm:w-36">
                  <span className="text-[12px] whitespace-nowrap text-muted-foreground">
                    {m.nativeMembers.dcLabel}
                  </span>
                  <Input
                    type="text"
                    value={draft.dataCenter}
                    maxLength={20}
                    onChange={(e) =>
                      setDraft(mem.discord_user_id, {
                        dataCenter: e.target.value,
                      })
                    }
                    disabled={!canEdit || pending}
                    placeholder={m.nativeMembers.dcPlaceholder}
                    className="h-7 w-20 text-xs"
                  />
                </div>
                <div className="flex shrink-0 items-center gap-1.5 sm:w-28">
                  <span className="text-[12px] whitespace-nowrap text-muted-foreground">
                    {m.nativeMembers.sortLabel}
                  </span>
                  <Input
                    type="number"
                    value={draft.sortOrder}
                    onChange={(e) =>
                      setDraft(mem.discord_user_id, {
                        sortOrder: e.target.value,
                      })
                    }
                    disabled={!canEdit || pending}
                    className="h-7 w-16 text-xs"
                  />
                </div>
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px]">
                  <input
                    type="checkbox"
                    checked={mem.is_active}
                    onChange={(e) => onToggleActive(mem, e.target.checked)}
                    disabled={!canEdit || pending}
                    className="accent-[var(--neon-cyan)]"
                  />
                  {m.nativeMembers.active}
                </label>
                <div className="ml-auto flex shrink-0 gap-1.5">
                  {dirty && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!canEdit || pending}
                      onClick={() => onSaveRow(mem)}
                      className="h-7 gap-1 px-2 text-[11px] tracking-normal"
                    >
                      <Save className="h-3 w-3" aria-hidden />
                      {m.common.save}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={!canEdit || pending}
                    onClick={() => onDelete(mem)}
                    aria-label={m.nativeMembers.deleteAria(mem.display_name)}
                    className="tap-target relative h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* 2026-10-06: ログに出たがどのメンバーにも一致しなかった名前。選ぶと
          そのメンバーの「ログ名」の下書きに入る (保存は行の「保存」)。 */}
      {canEdit && loaded && members.length > 0 && (
        <UnresolvedLogNames
          members={members}
          disabled={pending}
          onAssign={(id, name) => setDraft(id, { characterName: name })}
        />
      )}

      {canEdit && (
        <div className="flex flex-col gap-2 rounded-md border border-dashed border-border/40 px-3 py-2.5">
          <span className="font-mono text-[11px] tracking-[0.18em] text-muted-foreground uppercase">
            Add member
          </span>
          <div
            className="flex flex-col gap-1.5 sm:flex-row sm:items-center"
            onKeyDown={(e) => {
              // 2026-12-08 監査 RC-7: 3 つの欄のどれでも Enter で「追加」する
              // (この行の操作は追加だけ。変換確定の Enter は除く)。
              if (!(e.target instanceof HTMLInputElement) || !isSubmitEnter(e)) {
                return;
              }
              e.preventDefault();
              if (!pending) onAdd();
            }}
          >
            <div className="flex items-center gap-1 sm:flex-1">
              <Input
                type="text"
                value={newDiscordId}
                onChange={(e) => setNewDiscordId(e.target.value)}
                disabled={pending}
                aria-label={m.nativeMembers.keyPlaceholder}
                placeholder={m.nativeMembers.keyPlaceholder}
                className="h-7 text-xs"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => setNewDiscordId(generateLocalKey())}
                aria-label={m.nativeMembers.generateKeyAria}
                title={m.nativeMembers.generateKeyTitle}
                className="tap-target relative h-7 w-7 shrink-0 p-0 text-muted-foreground hover:text-foreground"
              >
                <Wand2 className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </div>
            <Input
              type="text"
              value={newDisplayName}
              onChange={(e) => setNewDisplayName(e.target.value)}
              disabled={pending}
              aria-label={m.nativeMembers.displayNamePlaceholder}
              placeholder={m.nativeMembers.displayNamePlaceholder}
              className="h-7 text-xs sm:flex-1"
            />
            <Input
              type="number"
              value={newSortOrder}
              onChange={(e) => setNewSortOrder(e.target.value)}
              disabled={pending}
              aria-label={m.nativeMembers.sortPlaceholder}
              placeholder={m.nativeMembers.sortPlaceholder}
              className="h-7 text-xs sm:w-20"
            />
            <Button
              type="button"
              size="sm"
              disabled={pending}
              onClick={onAdd}
              className="h-7 gap-1 px-3 text-[11px] tracking-normal"
            >
              {pending ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              ) : (
                <Plus className="h-3 w-3" aria-hidden />
              )}
              {m.common.add}
            </Button>
          </div>
        </div>
      )}
    </CollapsibleSection>
  );
}
