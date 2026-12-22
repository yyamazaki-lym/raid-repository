"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  returnFocusOnKeyboardClose,
} from "@/components/ui/popover";
import { upsertNativeScheduleAttendanceAction } from "@/lib/server/native-schedule-actions";
import type {
  AttendanceTimes,
  ScheduleAttendanceOptions,
} from "@/lib/schedule/parse";
import {
  formatAttendanceTimesHint,
  normalizeAttendanceTime,
  symbolAllowsTimes,
} from "@/lib/schedule/attendance-times";
import { getAttendanceLabel } from "@/lib/schedule/attendance-ui";
import { useServerText } from "@/lib/i18n/use-server-text";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { safeAction } from "@/lib/safe-action";

/**
 * TODO #2 phase 2-B: native スケジュールの本人専用出欠入力 popover。
 *
 * 自分の出欠 cell click → 開く radio。`upsertNativeScheduleAttendanceAction`
 * (本人 only via RLS self-row policy) を呼んで symbol を upsert する。
 * 空 symbol は server side で row delete (= 「未回答」状態に戻す)。
 *
 * 2.1 (2026-05-12) PR3-C: **click 即保存に変更** (同期式準拠で「保存」「キャンセル」
 * を撤去、radio click 時に即 server action 発火 → close + toast)。comment 欄も
 * popover から外し、メンバー全体コメント (名前 cell の別 popover) に集約。
 *
 * **TODO #72 教訓** (popover DOM 残留 + focus restore outline):
 * - `<Popover open={open} onOpenChange={setOpen}>` controlled mode
 * - `{open && <PopoverContent ...>}` で React level controlled unmount (rapid 連続
 *   close 時の React 19 production batch race で `data-open` 属性が外れない問題を
 *   構造的に排除)
 * - `<PopoverContent finalFocus={returnFocusOnKeyboardClose}>`: マウス・タッチで
 *   閉じたときは focus restore をしない (`:focus-visible` outline ring が trigger に
 *   出るのを抑止)。キーボードで閉じたときだけ trigger へ戻す (2026-12-09 RI-1)
 *
 * 凡例マスター (`attendanceOptions.choices`) に `×` / `－` が含まれる前提で全 choices
 * を radio 表示。`×` 選択は不参加意思の明示、空文字列選択 (= 「未回答に戻す」) は
 * row delete。
 */

const SYMBOL_UNANSWERED = "" as const;

type Props = {
  /** native_schedule_sessions.id (uuid) */
  sessionId: string;
  /** 現在の出欠記号 (cell に表示されている値)。"-" なら未回答扱い。 */
  currentSymbol: string;
  /**
   * 凡例マスター。`choices` 配列の symbol 群を radio 表示。
   * `source` は `"edit-page" | "fallback-from-list" | "unavailable"` で
   * native では `"unavailable"` は到達しないが互換のため許容。
   */
  attendanceOptions: ScheduleAttendanceOptions;
  /** Trigger ボタンに当てるクラス (schedule-list 側 ATT_TONE と一致させる)。 */
  triggerClass: string;
  /** aria-label / 表示名用。 */
  userName: string;
  /** 表示日 (rawDate の date 部分)。aria-label / toast 文言で使用。 */
  displayDate: string;
  /**
   * 2026-09-06 (W-13): 現在の遅刻 / 早退の予定時刻。トリガーに `21:30〜` の
   * ヒントを添え、popover 内の time input の初期値にする。
   */
  currentTimes?: AttendanceTimes | null;
};

export function NativeAttendancePopover({
  sessionId,
  currentSymbol,
  attendanceOptions,
  triggerClass,
  userName,
  displayDate,
  currentTimes = null,
}: Props) {
  const sr = useServerText();
  const m = useMessages();
  const locale = useLocale();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // PR3-C: click 即保存に変わり、draft state は busy 中の視覚 hint のみで活用。
  // current 値の同期は不要 (再 open 時に props 経由で表示が反映される)。
  const [pendingSymbol, setPendingSymbol] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  // W-13: 予定時刻の下書き。time input はフォーカスが外れた時に保存する
  // (時→分と入力する途中で何度も保存しないため)。
  const [arriveDraft, setArriveDraft] = useState(currentTimes?.arriveAt ?? "");
  const [leaveDraft, setLeaveDraft] = useState(currentTimes?.leaveAt ?? "");
  const effectiveSymbol =
    pendingSymbol ?? (currentSymbol === "－" ? SYMBOL_UNANSWERED : currentSymbol);
  const timesAllowed = symbolAllowsTimes(effectiveSymbol);
  const timesHint = formatAttendanceTimesHint(currentTimes);
  /** 記号に、分かっていれば意味を添える (「○ 参加可」)。自由に足した記号は記号だけ。 */
  const describeSymbol = (symbol: string): string => {
    const meaning = getAttendanceLabel(symbol, locale);
    return meaning ? `${symbol} ${meaning}` : symbol;
  };

  // open=false 化時に error / pending 表示をリセット (controlled unmount で
  // popover の内部 state は破棄されるが、念のため明示クリア)。
  useEffect(() => {
    if (!open) {
      setError(null);
      setPendingSymbol(null);
      // 再 open 時に props の最新値で time input を初期化し直す。
      setArriveDraft(currentTimes?.arriveAt ?? "");
      setLeaveDraft(currentTimes?.leaveAt ?? "");
    }
  }, [open, currentTimes?.arriveAt, currentTimes?.leaveAt]);

  const applySymbol = (nextSymbol: string) => {
    setError(null);
    setPendingSymbol(nextSymbol);
    // 記号を変えても入力済みの予定時刻は保持する (× / 未回答は server 側で
    // 落ちる)。
    const keepTimes = symbolAllowsTimes(nextSymbol);
    startTransition(async () => {
      const result = await safeAction(upsertNativeScheduleAttendanceAction({
        sessionId,
        symbol: nextSymbol,
        arriveAt: keepTimes ? arriveDraft || null : null,
        leaveAt: keepTimes ? leaveDraft || null : null,
      }));
      if (!result.ok) {
        setError(sr(result.reason));
        setPendingSymbol(null);
        return;
      }
      toast.success(
        nextSymbol === SYMBOL_UNANSWERED
          ? m.attendance.toastReset(displayDate)
          : m.attendance.toastSaved(displayDate, nextSymbol),
      );
      setOpen(false);
      router.refresh();
    });
  };

  /**
   * W-13: 予定時刻の保存 (フォーカスが外れた時)。記号はそのまま、時刻だけ
   * 上書きする。値が変わっていなければ何もしない。
   */
  const applyTimes = (next: { arriveAt: string; leaveAt: string }) => {
    if (!timesAllowed || !effectiveSymbol) return;
    const nextArrive = normalizeAttendanceTime(next.arriveAt);
    const nextLeave = normalizeAttendanceTime(next.leaveAt);
    if (next.arriveAt && !nextArrive) {
      setError(m.attendance.errArriveFormat);
      return;
    }
    if (next.leaveAt && !nextLeave) {
      setError(m.attendance.errLeaveFormat);
      return;
    }
    if (
      nextArrive === (currentTimes?.arriveAt ?? null) &&
      nextLeave === (currentTimes?.leaveAt ?? null)
    ) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await safeAction(upsertNativeScheduleAttendanceAction({
        sessionId,
        symbol: effectiveSymbol,
        arriveAt: nextArrive,
        leaveAt: nextLeave,
      }));
      if (!result.ok) {
        setError(sr(result.reason));
        return;
      }
      const hint = formatAttendanceTimesHint({
        arriveAt: nextArrive,
        leaveAt: nextLeave,
      });
      toast.success(
        hint
          ? m.attendance.toastTimesSaved(displayDate, hint)
          : m.attendance.toastTimesCleared(displayDate),
      );
      router.refresh();
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={
          "inline-flex h-5 min-w-[1.75rem] items-center justify-center rounded-sm border px-1 text-[12px] leading-none transition-transform hover:scale-105 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--neon-cyan)]/60 active:scale-95 " +
          triggerClass
        }
        aria-label={m.attendance.editAria(
          userName,
          displayDate,
          timesHint,
          describeSymbol(currentSymbol),
        )}
        title={m.attendance.editTitle(userName, timesHint)}
      >
        {currentSymbol}
        {timesHint && (
          <span className="ml-1 font-mono text-[11px] leading-none opacity-80 tabular-nums">
            {timesHint}
          </span>
        )}
      </PopoverTrigger>
      {/* TODO #72 案 J: open=false 時に <PopoverContent> を React tree から完全除外。
          rapid 連続 close 時の React 19 batch race で data-open 属性が外れない問題を
          構造的に排除。詳細は comment-popover.tsx:145-152 を参照。 */}
      {open && (
        <PopoverContent
          side="bottom"
          align="center"
          sideOffset={6}
          className="glass-popup w-72 max-w-[80vw] p-0"
          // TODO #72 案 K3 → 2026-12-09 監査 RI-1: マウス・タッチで閉じたときは
          // trigger へフォーカスを戻さない (戻すと `:focus-visible` の枠線が残る)。
          // キーボードで閉じたとき (Esc・Enter で選んだ保存) だけ戻す。以前は常に
          // 戻さなかったので、キーボードの利用者は閉じるたびにフォーカスが
          // ページの先頭へ飛び、表の中の自分のセルを見失っていた。
          finalFocus={returnFocusOnKeyboardClose}
        >
          <div className="flex flex-col gap-3 p-3">
            <div className="flex items-center gap-1.5 border-b border-border/50 pb-1.5">
              <span
                className="min-w-0 truncate font-mono text-[11px] tracking-[0.2em] text-muted-foreground uppercase"
                title={`${userName} — ${displayDate}`}
              >
                {userName} — {displayDate}
              </span>
              {busy && (
                <Loader2
                  className="ml-auto h-3 w-3 animate-spin text-muted-foreground"
                  aria-hidden
                />
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] tracking-normal text-muted-foreground">
                {m.attendance.statusLabel}
              </span>
              <div className="flex flex-wrap gap-1">
                {attendanceOptions.choices.map((sym) => (
                  <SymbolRadio
                    key={sym || "__empty"}
                    value={sym}
                    label={sym}
                    name={describeSymbol(sym)}
                    selected={
                      pendingSymbol !== null
                        ? pendingSymbol === sym
                        : (currentSymbol === "－"
                            ? SYMBOL_UNANSWERED
                            : currentSymbol) === sym
                    }
                    disabled={busy}
                    onSelect={() => applySymbol(sym)}
                  />
                ))}
                <SymbolRadio
                  key="__unanswered"
                  value={SYMBOL_UNANSWERED}
                  label={m.attendance.unanswered}
                  selected={
                    pendingSymbol !== null
                      ? pendingSymbol === SYMBOL_UNANSWERED
                      : (currentSymbol === "－"
                          ? SYMBOL_UNANSWERED
                          : currentSymbol) === SYMBOL_UNANSWERED
                  }
                  disabled={busy}
                  onSelect={() => applySymbol(SYMBOL_UNANSWERED)}
                />
              </div>
            </div>

            {/* W-13 (2026-09-06): 遅刻 / 早退の予定時刻。○△⏰ など「出る」記号の
                ときだけ入力できる。フォーカスが外れた時に保存 (時→分の途中で
                保存が走らないように)。 */}
            <div className="flex flex-col gap-1.5 border-t border-border/40 pt-2">
              <span className="text-[11px] tracking-normal text-muted-foreground">
                {m.attendance.timesLabel}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1 text-[12px] text-muted-foreground">
                  {m.attendance.arrive}
                  <input
                    type="time"
                    value={arriveDraft}
                    disabled={busy || !timesAllowed}
                    onChange={(e) => setArriveDraft(e.target.value)}
                    onBlur={() =>
                      applyTimes({ arriveAt: arriveDraft, leaveAt: leaveDraft })
                    }
                    aria-label={m.attendance.arriveAria}
                    className="h-6 rounded-sm border border-border/60 bg-background/40 px-1 font-mono text-[11px] text-foreground tabular-nums [color-scheme:dark] disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </label>
                <label className="inline-flex items-center gap-1 text-[12px] text-muted-foreground">
                  {m.attendance.leave}
                  <input
                    type="time"
                    value={leaveDraft}
                    disabled={busy || !timesAllowed}
                    onChange={(e) => setLeaveDraft(e.target.value)}
                    onBlur={() =>
                      applyTimes({ arriveAt: arriveDraft, leaveAt: leaveDraft })
                    }
                    aria-label={m.attendance.leaveAria}
                    className="h-6 rounded-sm border border-border/60 bg-background/40 px-1 font-mono text-[11px] text-foreground tabular-nums [color-scheme:dark] disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </label>
                {(arriveDraft || leaveDraft) && timesAllowed && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setArriveDraft("");
                      setLeaveDraft("");
                      applyTimes({ arriveAt: "", leaveAt: "" });
                    }}
                    className="rounded-sm border border-border/60 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                  >
                    {m.attendance.clearTimes}
                  </button>
                )}
              </div>
              <p className="text-[12px] leading-relaxed text-muted-foreground/80">
                {timesAllowed
                  ? m.attendance.timesHintEnabled
                  : m.attendance.timesHintDisabled}
              </p>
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

            <p className="text-[12px] leading-relaxed text-muted-foreground/80">
              {m.attendance.commentHint}
            </p>
          </div>
        </PopoverContent>
      )}
    </Popover>
  );
}

function SymbolRadio({
  value,
  label,
  name,
  selected,
  disabled = false,
  onSelect,
}: {
  value: string;
  label: string;
  /**
   * 読み上げと title に出す名前 (2026-12-09 監査 RI-10)。記号だけだと「まる」
   * 「かける」としか読まれないので、意味の分かっている記号は「○ 参加可」の形で渡す。
   */
  name?: string;
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
}) {
  const named = name !== undefined && name !== label;
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      aria-pressed={selected}
      aria-label={named ? name : undefined}
      title={named ? name : undefined}
      className={
        "inline-flex max-w-[7rem] min-w-[2.4rem] items-center justify-center truncate rounded-sm border px-2 py-1 font-mono text-[11px] tabular-nums whitespace-nowrap leading-none transition-colors disabled:opacity-50 disabled:cursor-not-allowed " +
        (selected
          ? "border-[var(--neon-cyan)]/70 bg-[var(--neon-cyan)]/15 text-[var(--neon-cyan)] shadow-[0_0_8px_-3px_var(--neon-cyan)]"
          : "border-border/60 bg-background/40 text-muted-foreground hover:border-[var(--neon-cyan)]/40 hover:text-foreground")
      }
      data-value={value}
    >
      {label}
    </button>
  );
}
