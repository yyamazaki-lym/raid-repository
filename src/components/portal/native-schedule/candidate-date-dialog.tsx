"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CalendarPlus, Loader2, Plus, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  createNativeScheduleSessionAction,
  createNativeScheduleSessionsBulkAction,
} from "@/lib/server/native-schedule-actions";
import {
  dowLabel,
  expandRecurringDates,
  localizeDateLabel,
  parseRecurringDows,
  RECURRING_MAX_DATES,
} from "@/lib/schedule/recurring-frames";
import {
  FALLBACK_DEFAULT_END_TIME,
  FALLBACK_DEFAULT_START_TIME,
} from "@/lib/schedule/native-defaults";
import { useServerText } from "@/lib/i18n/use-server-text";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { APP_UTC_OFFSET_MS } from "@/lib/app-timezone";
import { safeAction } from "@/lib/safe-action";

/**
 * TODO #2 phase 2-B: admin が native スケジュールに候補日を追加する dialog。
 *
 * - trigger は ToggleButton 群と並列の 8x8 box icon (Plus)
 * - form: 日付 (`<input type="date">`) + 開始 / 終了時刻 (`<input type="time">`)
 *   + 備考 (任意 textarea)
 * - 曜日は date string から auto 算出 (`["日","月",...,"土"][getDay()]`)
 * - rawDate / parsedDate は sync 互換 format で組立て、`createNativeScheduleSessionAction`
 *   に渡す。同一 raw_date 重複 (PG 23505) は server action 側で「同じ日時の候補日が
 *   すでにあります」に変換済 ([native-schedule-actions.ts:72-74])
 * - 成功時 toast + dialog close + `router.refresh()`
 *
 * TODO #81 follow-up (2.6, 2026-06-10): 時刻初期値の hardcode を撤去し、
 * `app_settings.native_schedule_default_start_time` / `..._end_time` を
 * defaultStartTime / defaultEndTime props 経由で受け取って初期値にする。
 * props 未指定時は `FALLBACK_DEFAULT_*` (= 既存 hardcode 値 21:00 / 23:00)
 * に倒れる graceful degrade。
 *
 * ## W-15 (2026-09-08): 「繰り返し」モード
 *
 * 調査ノート第 4 回 7-B W-15「毎週 X 曜 21:00 を期間 + 曜日で一括生成」。
 * 同じダイアログに 1 日 / 繰り返しの切替を置く — 別ボタンを増やすと
 * 「候補日を足す」導線が 2 つになり、どちらを押すか毎回考えることになる。
 *
 * 繰り返しでは **既にある日付を飛ばす** (上書きしない)。同じ日に手で入れた
 * 候補日や、既に出欠が入っている行を一括操作で潰さないため。件数は送信前に
 * その場で数えて出す (期間と曜日の指定ミスにその場で気付けるように)。
 *
 * 曜日の初期選択は設定画面の**定期枠**に揃える (`recurringDows`)。
 * 「うちは火・木・土」を一度決めたら、期間を入れるだけで済む。
 */

const DOW_LABELS = ["日", "月", "火", "水", "木", "金", "土"] as const;

const JST_OFFSET_MS = APP_UTC_OFFSET_MS;

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

type CandidateDateDialogProps = {
  /**
   * W-15 (2026-09-08): 定期枠の曜日 CSV。「繰り返し」の曜日の初期選択に
   * 使う。未設定なら何も選ばない (期間だけ入れて曜日を選び忘れると
   * 0 件になるので、その場合はボタンを押せなくしてある)。
   */
  recurringDows?: string | null;
  /**
   * `app_settings.native_schedule_default_start_time` の値。
   * 候補日追加時の開始時刻 input の初期値に使う。未指定 / 空 / 無効な
   * HH:MM 形式の場合は FALLBACK_DEFAULT_START_TIME ("21:00") にフォールバック。
   */
  defaultStartTime?: string | null;
  /**
   * `app_settings.native_schedule_default_end_time` の値。
   * 候補日追加時の終了時刻 input の初期値に使う。未指定 / 空 / 無効な
   * HH:MM 形式の場合は FALLBACK_DEFAULT_END_TIME ("23:00") にフォールバック。
   */
  defaultEndTime?: string | null;
};

const normalizeTime = (value: string | null | undefined, fallback: string) => {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (!trimmed || !TIME_RE.test(trimmed)) return fallback;
  return trimmed;
};

export function CandidateDateDialog({
  defaultStartTime,
  defaultEndTime,
  recurringDows,
}: CandidateDateDialogProps = {}) {
  const initialStart = normalizeTime(defaultStartTime, FALLBACK_DEFAULT_START_TIME);
  const initialEnd = normalizeTime(defaultEndTime, FALLBACK_DEFAULT_END_TIME);

  const sr = useServerText();
  const m = useMessages();
  const locale = useLocale();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [startTime, setStartTime] = useState(initialStart);
  const [endTime, setEndTime] = useState(initialEnd);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  // W-15 (2026-09-08): 繰り返しモード。
  const initialDows = parseRecurringDows(recurringDows);
  const [repeat, setRepeat] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [dows, setDows] = useState<number[]>(initialDows);

  // Reset on dialog open (新規追加 dialog なので、開くたびに blank に戻す)。
  // 時刻は app_settings default に追従するため、render 時に解決した値を再利用。
  useEffect(() => {
    if (open) {
      setDate("");
      setStartTime(initialStart);
      setEndTime(initialEnd);
      setNote("");
      setError(null);
      setRepeat(false);
      setFrom("");
      setTo("");
      setDows(parseRecurringDows(recurringDows));
    }
  }, [open, initialStart, initialEnd, recurringDows]);

  // 送信前に件数をその場で数えて出す (期間と曜日の指定ミスに気付けるように)。
  // 既存日付の除外はサーバー側でしか分からないので、ここは「作ろうとする数」。
  const preview = repeat
    ? expandRecurringDates(from, to, dows)
    : { dates: [], truncated: false };

  const onSubmitBulk = () => {
    setError(null);
    if (!from.trim() || !to.trim()) {
      setError(m.candidateDate.errRangeRequired);
      return;
    }
    if (dows.length === 0) {
      setError(m.candidateDate.errDowRequired);
      return;
    }
    if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
      setError(m.candidateDate.errTimeFormat);
      return;
    }
    if (startTime === endTime) {
      setError(m.candidateDate.errSameTime);
      return;
    }
    if (preview.dates.length === 0) {
      setError(m.candidateDate.errNoMatch);
      return;
    }
    startTransition(async () => {
      const result = await safeAction(createNativeScheduleSessionsBulkAction({
        from,
        to,
        dows,
        startTime,
        endTime,
        note: note.trim() || undefined,
      }));
      if (!result.ok) {
        setError(sr(result.reason));
        return;
      }
      toast.success(
        m.candidateDate.toastBulk(result.created, result.skipped) +
          (result.truncated ? m.candidateDate.toastTruncated(RECURRING_MAX_DATES) : ""),
      );
      setOpen(false);
      router.refresh();
    });
  };

  const onSubmit = () => {
    setError(null);

    const trimmedDate = date.trim();
    if (!trimmedDate) {
      setError(m.candidateDate.errDateRequired);
      return;
    }
    const [y, mo, d] = trimmedDate.split("-").map(Number);
    if (!y || !mo || !d) {
      setError(m.candidateDate.errDateFormat);
      return;
    }

    if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
      setError(m.candidateDate.errTimeFormat);
      return;
    }
    const [sh, sm] = startTime.split(":").map(Number);
    const [eh, em] = endTime.split(":").map(Number);
    const startMinutes = sh * 60 + sm;
    const endMinutes = eh * 60 + em;
    // 終了時刻が開始時刻と同じ or 翌日 (eh < sh) は許容。
    // (例: 22:00~0:00 のような深夜またぎ運用がある)
    if (startMinutes === endMinutes) {
      setError(m.candidateDate.errSameTime);
      return;
    }

    // 曜日 auto 算出。`<input type="date">` の y/m/d は user 視点のカレンダー日付なので
    // local-TZ Date でその日付の getDay() を取ればユーザーが期待する曜日になる。
    const dayOfWeek = DOW_LABELS[new Date(y, mo - 1, d).getDay()] ?? "日";

    // rawDate: sync 互換 format。`yyyy/MM/dd(曜) HH:MM~HH:MM`。
    // sync 側 RAW_DATE_RE は `\d{1,2}` で 1〜2 桁許容なので、ゼロパディングは
    // 統一感のために常時付ける (character-sheets demo は month/day を 2 桁で出すため)。
    const padded = (n: number) => String(n).padStart(2, "0");
    const rawDate = `${y}/${padded(mo)}/${padded(d)}(${dayOfWeek}) ${startTime}~${endTime}`;

    // parsedDate: 開始時刻を JST で表した瞬間の UTC ISO string。
    // sync 側 parse.ts:434-444 と同じ式で組立てる。
    const parsedDate = new Date(
      Date.UTC(y, mo - 1, d, sh, sm, 0, 0) - JST_OFFSET_MS,
    ).toISOString();

    startTransition(async () => {
      const result = await safeAction(createNativeScheduleSessionAction({
        rawDate,
        parsedDate,
        startTime,
        endTime,
        dayOfWeek,
        note: note.trim() || undefined,
      }));
      if (!result.ok) {
        setError(sr(result.reason));
        return;
      }
      // 保存する値 (rawDate) は変えず、通知に出すときだけ曜日を表示言語に合わせる。
      toast.success(m.candidateDate.toastAdded(localizeDateLabel(rawDate, locale)));
      setOpen(false);
      router.refresh();
    });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border/60 text-muted-foreground transition-colors hover:border-[var(--neon-cyan)]/60 hover:text-foreground"
        aria-label={m.candidateDate.trigger}
        title={m.candidateDate.trigger}
      >
        <Plus className="h-4 w-4" aria-hidden />
      </DialogTrigger>

      {/* 2026-12-23: 全体に「画面の下端まで」の上限を置き、本文だけを縮める
          (設定のダイアログと同じ。以前は低い画面で保存のボタンが外に出た)。 */}
      <DialogContent className="glass top-[8svh] flex max-h-[calc(92svh-0.75rem)] max-w-[calc(100%-1.5rem)] translate-y-0 flex-col gap-0 p-0 sm:top-20 sm:max-h-[calc(100svh-6rem)] sm:max-w-md">
        <DialogHeader className="shrink-0 flex-row items-start gap-3 border-b border-border/40 p-5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[var(--neon-cyan)]/40 bg-background/40 text-[var(--neon-cyan)] shadow-[0_0_18px_-6px_var(--neon-cyan)]">
            <CalendarPlus className="h-4 w-4" aria-hidden />
          </span>
          <div className="flex flex-col gap-0.5">
            <DialogTitle className="font-display text-base tracking-[0.16em] uppercase">
              {m.candidateDate.title}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {m.candidateDate.description}
            </DialogDescription>
          </div>
        </DialogHeader>

        <div className="flex max-h-[70svh] min-h-0 flex-col gap-4 overflow-y-auto p-5">
          {/* W-15 (2026-09-08): 1 日 / 繰り返しの切替。導線を 1 つに保つため
              別ボタンにはせず、このダイアログの中で切り替える。 */}
          <div
            role="group"
            aria-label={m.candidateDate.modeAria}
            className="inline-flex w-fit divide-x divide-border/40 overflow-hidden rounded-md border border-border/50"
          >
            {[false, true].map((v) => (
              <button
                key={String(v)}
                type="button"
                onClick={() => {
                  setRepeat(v);
                  setError(null);
                }}
                aria-current={repeat === v ? "true" : undefined}
                className={
                  "px-3 py-1 font-mono text-[11px] tracking-normal transition-colors " +
                  (repeat === v
                    ? "bg-[var(--neon-cyan)]/12 text-[var(--neon-cyan)]"
                    : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground")
                }
              >
                {v ? m.candidateDate.modeRepeat : m.candidateDate.modeSingle}
              </button>
            ))}
          </div>

          {!repeat ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="candidate-date" className="text-xs text-foreground/80">
                {m.candidateDate.dateLabel}
              </Label>
              <Input
                id="candidate-date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="font-mono text-[12px]"
                autoFocus
              />
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs text-foreground/80">
                  {m.candidateDate.rangeLabel}
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    type="date"
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                    className="font-mono text-[12px]"
                    aria-label={m.candidateDate.rangeFromAria}
                    autoFocus
                  />
                  <span className="text-xs text-muted-foreground">〜</span>
                  <Input
                    type="date"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                    className="font-mono text-[12px]"
                    aria-label={m.candidateDate.rangeToAria}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label className="text-xs text-foreground/80">
                  {m.candidateDate.dowLabel}
                </Label>
                <div
                  role="group"
                  aria-label={m.candidateDate.dowLabel}
                  className="flex flex-wrap gap-1"
                >
                  {DOW_LABELS.map((label, i) => {
                    const on = dows.includes(i);
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() =>
                          setDows((cur) =>
                            cur.includes(i)
                              ? cur.filter((d) => d !== i)
                              : [...cur, i].sort((a, b) => a - b),
                          )
                        }
                        aria-pressed={on}
                        className={
                          "h-8 min-w-8 rounded-md border px-1 font-mono text-[12px] transition-colors " +
                          (on
                            ? "border-[var(--neon-cyan)]/60 bg-[var(--neon-cyan)]/12 text-[var(--neon-cyan)]"
                            : "border-border/50 text-muted-foreground hover:text-foreground")
                        }
                      >
                        {/* 英語表示では Sun / Mon … (2026-12-09 監査 RI-4)。
                            保存する曜日は index なので表示だけ変える。 */}
                        {dowLabel(i, locale)}
                      </button>
                    );
                  })}
                </div>
                <p className="text-muted-foreground text-[11px] leading-relaxed">
                  {m.candidateDate.dowHelp}
                </p>
              </div>
            </>
          )}

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-foreground/80">{m.candidateDate.timeLabel}</Label>
            <div className="flex items-center gap-2">
              <Input
                id="candidate-start"
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-32 font-mono text-[12px]"
                aria-label={m.candidateDate.startAria}
              />
              <span className="text-xs text-muted-foreground">〜</span>
              <Input
                id="candidate-end"
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-32 font-mono text-[12px]"
                aria-label={m.candidateDate.endAria}
              />
            </div>
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.candidateDate.timeHelpPrefix}<span className="whitespace-nowrap">22:00〜00:00</span>{m.candidateDate.timeHelpSuffix}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="candidate-note" className="text-xs text-foreground/80">
              {m.candidateDate.noteLabel}
            </Label>
            <Textarea
              id="candidate-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={m.candidateDate.notePlaceholder}
              rows={2}
              className="text-sm"
              spellCheck={false}
              maxLength={200}
            />
          </div>

          {/* 送信前の件数。既存日付の除外はサーバー側でしか分からないので
              「作ろうとする数」と明記する (docstring 参照)。 */}
          {repeat && preview.dates.length > 0 && (
            <p className="rounded-md border border-border/40 bg-secondary/20 px-3 py-2 font-mono text-[11px] tabular-nums text-muted-foreground">
              {m.candidateDate.previewCount(preview.dates.length)}
              {preview.truncated
                ? m.candidateDate.previewTruncated(RECURRING_MAX_DATES)
                : ""}
            </p>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground/90"
            >
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive"
                aria-hidden
              />
              <span>{error}</span>
            </div>
          )}
        </div>

        <DialogFooter className="-mx-0 -mb-0 mt-0 shrink-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t border-border/40 bg-secondary/30 p-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
            disabled={busy}
            className="text-[11px] tracking-normal"
          >
            {m.common.cancel}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={repeat ? onSubmitBulk : onSubmit}
            disabled={busy || (repeat && preview.dates.length === 0)}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Save className="h-3.5 w-3.5" aria-hidden />
            )}
            {busy
              ? m.common.saving
              : repeat
                ? m.candidateDate.submitBulk(preview.dates.length)
                : m.candidateDate.submit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
