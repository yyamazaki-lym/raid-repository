"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, RotateCcw, Save } from "lucide-react";
import { toast } from "sonner";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  returnFocusOnKeyboardClose,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  updateNativeScheduleSessionNoteAction,
  updateNativeScheduleSessionOptionalAction,
  updateNativeScheduleSessionTimeAction,
} from "@/lib/server/native-schedule-actions";
import { useServerText } from "@/lib/i18n/use-server-text";
import { useMessages } from "@/lib/i18n/client";
import { safeAction } from "@/lib/safe-action";

/**
 * 2.1 (2026-05-12): native スケジュールの日個別 raid time を admin が編集する popover。
 *
 * - default 時刻 (app_settings.native_schedule_default_*) を「現在の既定」として
 *   表示し、override されていない (= DB が NULL) row は default の文字列を
 *   placeholder 風に薄く出す。
 * - 入力が default と一致する or 両方 NULL = 「default に戻す」(`startTime: null,
 *   endTime: null` で UPDATE)。
 * - 入力が default と異なる string なら override (`startTime / endTime` 値で UPDATE)。
 *
 * 2.8 (2026-06-10) TODO #81 follow-up: 同 popover に note (備考) Textarea を
 * 追加。save 時に「時刻 diff だけ」「note diff だけ」「両方 diff」で対応する
 * action を呼び分け、無駄な UPDATE と revalidatePath を抑止。「default に戻す」
 * は時刻専用 (note は空文字保存で NULL 化、別経路)。
 *
 * W-18 (2026-09-08): 「有志練習 (任意参加)」チェックボックスを同 popover に
 * 追加。種別テーブルや enum を作らず boolean 1 列にしたので、入口も
 * 「備考のとなりのチェックボックス」1 つで足りる。save は時刻 / 備考 /
 * 有志の 3 つを差分のあるものだけ順次呼ぶ。
 *
 * popover 構造は `native-attendance-popover.tsx` の TODO #72 教訓踏襲:
 *   - `<Popover open={open} onOpenChange={setOpen}>` controlled
 *   - `{open && <PopoverContent>}` で close 時 DOM 残留を回避
 *   - フォーカスは、キーボードで閉じたときだけ開いたボタンへ戻す (RI-1)
 */

const HHMM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const NOTE_MAX_LENGTH = 200;

type Props = {
  /** native_schedule_sessions.id (uuid) */
  sessionId: string;
  /** DB に保存されている override 値 (NULL = default 追従) */
  overrideStart: string | null;
  overrideEnd: string | null;
  /** app_settings の default 時刻 (HH:MM)。trigger 文言や placeholder 表示に使用。 */
  defaultStartTime: string;
  defaultEndTime: string;
  /** 表示日 (rawDate の date 部分)。aria-label / toast 文言で使用。 */
  displayDate: string;
  /**
   * 2.8 (2026-06-10) TODO #81 follow-up: 現在の note (NULL = 未設定)。
   * Textarea の初期値 + 「未変更時に action 呼ばない」差分判定に使う。
   */
  note?: string | null;
  /**
   * W-18 (2026-09-08): 現在の有志練習 (任意参加) フラグ。チェックボックスの
   * 初期値 + 「未変更時に action を呼ばない」差分判定に使う。
   */
  isOptional?: boolean;
  /** trigger の追加クラス。schedule-list 側で色味を寄せたい場合用。 */
  triggerClass?: string;
};

export function SessionTimeEditPopover({
  sessionId,
  overrideStart,
  overrideEnd,
  defaultStartTime,
  defaultEndTime,
  displayDate,
  note = null,
  isOptional = false,
  triggerClass = "",
}: Props) {
  const sr = useServerText();
  const m = useMessages();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draftStart, setDraftStart] = useState<string>(
    overrideStart ?? defaultStartTime,
  );
  const [draftEnd, setDraftEnd] = useState<string>(
    overrideEnd ?? defaultEndTime,
  );
  const [draftNote, setDraftNote] = useState<string>(note ?? "");
  const [draftOptional, setDraftOptional] = useState<boolean>(isOptional);
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  // open=true 化時に props で local state を再初期化。
  useEffect(() => {
    if (open) {
      setDraftStart(overrideStart ?? defaultStartTime);
      setDraftEnd(overrideEnd ?? defaultEndTime);
      setDraftNote(note ?? "");
      setDraftOptional(isOptional);
      setError(null);
    }
  }, [
    open,
    overrideStart,
    overrideEnd,
    defaultStartTime,
    defaultEndTime,
    note,
    isOptional,
  ]);

  const isOverridden = overrideStart !== null || overrideEnd !== null;

  /**
   * 時刻 + note + 有志練習を Save する複合ハンドラ。
   * - time 差分あり → updateNativeScheduleSessionTimeAction
   * - note 差分あり → updateNativeScheduleSessionNoteAction
   * - 有志 差分あり → updateNativeScheduleSessionOptionalAction (W-18)
   * - 複数差分あり → 順次呼び出し (途中失敗で残りは skip して error 表示)
   * - 無差分 → 何もせず close
   */
  const onSave = () => {
    setError(null);

    // time validate
    if (!HHMM_RE.test(draftStart)) {
      setError(m.sessionTime.errStartFormat);
      return;
    }
    if (!HHMM_RE.test(draftEnd)) {
      setError(m.sessionTime.errEndFormat);
      return;
    }
    if (draftStart === draftEnd) {
      setError(m.sessionTime.errSameTime);
      return;
    }

    // note validate (長さは Textarea maxLength でも縛っているが二重 guard)
    const normalizedNote = draftNote.trim();
    if (normalizedNote.length > NOTE_MAX_LENGTH) {
      setError(m.sessionTime.errNoteLength(NOTE_MAX_LENGTH));
      return;
    }
    const nextNote = normalizedNote || null;

    // diff 判定: 現在の DB 値と比較
    const currentDisplayStart = overrideStart ?? defaultStartTime;
    const currentDisplayEnd = overrideEnd ?? defaultEndTime;
    const timeChanged =
      draftStart !== currentDisplayStart || draftEnd !== currentDisplayEnd;
    const noteChanged = nextNote !== (note ?? null);
    const optionalChanged = draftOptional !== isOptional;

    if (!timeChanged && !noteChanged && !optionalChanged) {
      // 何も変わってないので action なしで close
      setOpen(false);
      return;
    }

    startTransition(async () => {
      if (timeChanged) {
        const r = await safeAction(updateNativeScheduleSessionTimeAction({
          sessionId,
          startTime: draftStart,
          endTime: draftEnd,
        }));
        if (!r.ok) {
          setError(sr(r.reason));
          return;
        }
      }
      if (noteChanged) {
        const r = await safeAction(updateNativeScheduleSessionNoteAction({
          sessionId,
          note: nextNote,
        }));
        if (!r.ok) {
          setError(sr(r.reason));
          return;
        }
      }
      if (optionalChanged) {
        const r = await safeAction(updateNativeScheduleSessionOptionalAction({
          sessionId,
          isOptional: draftOptional,
        }));
        if (!r.ok) {
          setError(sr(r.reason));
          return;
        }
      }
      const msgs: string[] = [];
      if (timeChanged) msgs.push(m.sessionTime.changedTime(draftStart, draftEnd));
      if (noteChanged) {
        msgs.push(
          nextNote === null
            ? m.sessionTime.changedNoteCleared
            : m.sessionTime.changedNoteUpdated,
        );
      }
      if (optionalChanged) {
        msgs.push(
          draftOptional
            ? m.sessionTime.changedOptionalOn
            : m.sessionTime.changedOptionalOff,
        );
      }
      toast.success(m.sessionTime.toastChanged(displayDate, msgs.join(" / ")));
      setOpen(false);
      router.refresh();
    });
  };

  /**
   * 「default に戻す」は時刻のみ対象 (note は空文字保存で別経路の NULL 化)。
   */
  const onResetToDefault = () => {
    setError(null);
    startTransition(async () => {
      const r = await safeAction(updateNativeScheduleSessionTimeAction({
        sessionId,
        startTime: null,
        endTime: null,
      }));
      if (!r.ok) {
        setError(sr(r.reason));
        return;
      }
      toast.success(m.sessionTime.toastReset(displayDate));
      setOpen(false);
      router.refresh();
    });
  };

  const onCancel = () => setOpen(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={
          "tap-target relative inline-flex h-5 w-5 items-center justify-center rounded-sm border text-[11px] leading-none transition-all hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--neon-cyan)]/60 active:scale-95 " +
          (isOverridden
            ? "border-[var(--neon-cyan)]/50 bg-[var(--neon-cyan)]/10 text-[var(--neon-cyan)]"
            : "border-border/40 text-muted-foreground/70 hover:text-foreground ") +
          " " +
          triggerClass
        }
        aria-label={m.sessionTime.ariaLabel(
          displayDate,
          isOverridden
            ? m.sessionTime.currentOverride(
                overrideStart ?? defaultStartTime,
                overrideEnd ?? defaultEndTime,
              )
            : m.sessionTime.currentDefault(defaultStartTime, defaultEndTime),
        )}
        title={
          isOverridden ? m.sessionTime.titleOverride : m.sessionTime.titleDefault
        }
      >
        <ClockIcon />
      </PopoverTrigger>
      {open && (
        <PopoverContent
          side="bottom"
          align="start"
          sideOffset={6}
          className="glass-popup w-72 max-w-[80vw] p-0"
          // 2026-12-09 監査 RI-1: キーボードで閉じたとき (Esc・Enter での保存) だけ
          // 開いたボタンへフォーカスを戻す。マウス・タッチで閉じたときは戻さない
          // (戻すとボタンに枠線が残る = TODO #72 で `false` にした理由)。
          finalFocus={returnFocusOnKeyboardClose}
        >
          <div className="flex flex-col gap-3 p-3">
            <div className="flex items-center gap-1.5 border-b border-border/50 pb-1.5">
              <span className="text-[11px] font-medium tracking-normal text-muted-foreground">
                {m.sessionTime.header(displayDate)}
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] tracking-normal text-muted-foreground">
                {m.sessionTime.rangeLabel}
              </span>
              <div className="flex items-center gap-1.5">
                <Input
                  type="time"
                  value={draftStart}
                  onChange={(e) => setDraftStart(e.target.value)}
                  disabled={busy}
                  aria-label={m.candidateDate.startAria}
                  className="h-7 w-24 text-xs"
                />
                <span aria-hidden className="font-mono text-muted-foreground">〜</span>
                <Input
                  type="time"
                  value={draftEnd}
                  onChange={(e) => setDraftEnd(e.target.value)}
                  disabled={busy}
                  aria-label={m.candidateDate.endAria}
                  className="h-7 w-24 text-xs"
                />
              </div>
              <span className="text-[12px] text-muted-foreground/80">
                {m.sessionTime.defaultPrefix}{" "}
                {/* nowrap: 「21:00 / 〜24:00」の分断を防ぐ (〜 は改行可能文字)。 */}
                <span className="whitespace-nowrap">
                  {defaultStartTime}〜{defaultEndTime}
                </span>
                {isOverridden ? (
                  <span className="ml-1 text-[var(--neon-cyan)]">
                    {m.sessionTime.overrideNote}
                  </span>
                ) : null}
              </span>
            </div>

            {/* 2.8 (2026-06-10) TODO #81 follow-up: note Textarea。空文字で
                NULL 化 (= 備考削除)。CandidateDateDialog と同じ maxLength=200。 */}
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] tracking-normal text-muted-foreground">
                {m.sessionTime.noteLabel}
              </span>
              <Textarea
                value={draftNote}
                onChange={(e) => setDraftNote(e.target.value)}
                disabled={busy}
                rows={2}
                maxLength={NOTE_MAX_LENGTH}
                aria-label={m.sessionTime.noteLabel}
                placeholder={m.sessionTime.notePlaceholder}
                spellCheck={false}
                className="text-sm"
              />
            </div>

            {/* W-18 (2026-09-08): 有志練習 (任意参加)。自動確定・催促・
                出席集計から外れるので、何が外れるかを下に明記する
                (チェックだけでは「印が付くだけ」に見える)。 */}
            <div className="flex flex-col gap-1">
              <label className="inline-flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--neon-violet)]"
                  checked={draftOptional}
                  disabled={busy}
                  onChange={(e) => setDraftOptional(e.target.checked)}
                />
                <span className="text-[12px] leading-snug text-foreground">
                  {m.sessionTime.optionalLabel}
                </span>
              </label>
              <span className="pl-6 text-[11px] leading-snug text-muted-foreground/80">
                {m.sessionTime.optionalHint}
              </span>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive-foreground/90"
              >
                <AlertTriangle
                  className="mt-0.5 h-3 w-3 shrink-0 text-destructive"
                  aria-hidden
                />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-border/40 pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onResetToDefault}
                disabled={busy || !isOverridden}
                className="gap-1 text-[11px] tracking-normal"
                title={m.sessionTime.resetTitle}
              >
                <RotateCcw className="h-3 w-3" aria-hidden />
                {m.sessionTime.reset}
              </Button>
              <div className="flex-1" />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onCancel}
                disabled={busy}
                className="text-[11px] tracking-normal"
              >
                {m.common.cancel}
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={onSave}
                disabled={busy}
                className="gap-1 text-[11px] tracking-normal"
              >
                <Save className="h-3 w-3" aria-hidden />
                {busy ? m.common.saving : m.common.save}
              </Button>
            </div>
          </div>
        </PopoverContent>
      )}
    </Popover>
  );
}

// lucide-react Clock icon は描画パスが重いので小さい inline SVG を使う。
function ClockIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3 w-3"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}
