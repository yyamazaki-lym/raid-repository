import { CalendarCheck2, AlertTriangle, CalendarPlus, Wrench } from "lucide-react";
import type { NextSessionResult } from "@/lib/schedule/next-session";
import { DECISION_BADGE_CLASS } from "@/lib/schedule/status-ui";
import { buildGoogleCalendarUrl } from "@/lib/calendar-link";
import { SessionCountdown } from "./session-countdown";
import { useLocale, useMessages } from "@/lib/i18n/client";
import {
  formatMaintenanceRange,
  overlappingMaintenance,
  type MaintenanceWindow,
} from "@/lib/maintenance-schedule";
import { APP_UTC_OFFSET_MS } from "@/lib/app-timezone";
import { localizeDateLabel } from "@/lib/schedule/recurring-frames";
import {
  dateLabelWithTimes,
  dateLabelWithoutTimes,
} from "@/lib/schedule/attendance-times";
import { useHydrationSafeNow } from "@/lib/use-hydration-safe-now";

export function NextSessionCard({
  result,
  recruitmentTopButton = null,
  maintenanceWindows = [],
  renderedAtMs,
}: {
  result: NextSessionResult;
  /**
   * サーバー描画の時刻 (page が 1 回だけ読む)。「本日 / 明日」「挑戦中」の
   * 判定を hydration でも同じ時刻で行うため (2026-10-01 監査 U-14)。
   */
  renderedAtMs: number;
  /**
   * Optional inline button(s) rendered between the date/time text and
   * the right-aligned 確定 badge. The schedule page passes a
   * top-template recruitment-copy button here so the action is one
   * click away from the most-relevant card.
   */
  recruitmentTopButton?: React.ReactNode;
  /**
   * W-30 (2026-09-07): 登録済みの公式メンテ枠。この開催予定と時間帯が
   * 重なるときに警告を出す (「今夜メンテだった」を防ぐ)。
   */
  maintenanceWindows?: ReadonlyArray<MaintenanceWindow>;
}) {
  const m = useMessages();
  const locale = useLocale();
  const nowMs = useHydrationSafeNow(renderedAtMs);
  if (!result.ok) {
    return (
      <Frame tone="warn" icon={<AlertTriangle className="h-4 w-4" aria-hidden />}>
        <Label>{m.schedule.nextLabel}</Label>
        <Value>{m.schedule.fetchFailed}</Value>
        <Sub>
          {result.reason === "no-url"
            ? m.schedule.reasonNoUrl
            : result.reason === "fetch-failed"
              ? m.schedule.reasonFetchFailed
              : m.schedule.reasonParseFailed}
        </Sub>
      </Frame>
    );
  }

  if (!result.session) {
    return (
      <Frame icon={<CalendarCheck2 className="h-4 w-4" aria-hidden />}>
        <Label>{m.schedule.nextLabel}</Label>
        <Value>{m.schedule.undecided}</Value>
        <Sub>{m.schedule.undecidedSub}</Sub>
      </Frame>
    );
  }

  const { startTime, endTime, date } = result.session;
  // 英語表示では曜日を英語にする (2026-12-09 監査 RI-4)。
  const rawDate = localizeDateLabel(result.session.rawDate, locale);
  // 2026-12-22: 日付の文字は作った時の時刻を含む (`2026/12/23(水) 21:00~23:00`)。
  // 以前は大きい見出しにそのまま出し、横にいまの時刻も出していたので、時刻が
  // 2 回出ていた。時刻を変えた予定では、見出しに古い時刻が残った。見出しは
  // 日付だけにして、時刻は横の「いまの時刻」の 1 か所にする。
  const dateOnly =
    startTime || endTime ? dateLabelWithoutTimes(rawDate) : rawDate;
  // Compare day numbers in JST (UTC+9) so the "today / 明日 / あと N 日" label
  // is correct regardless of where the server runs (Vercel = UTC).
  const jstDayNumber = (utcMs: number) =>
    Math.floor((utcMs + APP_UTC_OFFSET_MS) / 86400000);
  const dayDiff = jstDayNumber(date.getTime()) - jstDayNumber(nowMs);
  const isToday = dayDiff === 0;

  // TODO #39 (2.1, 2026-04-29): 開催時間中は「挑戦中」表記 + 色を amber に
  // 切替えて進行中であることを視覚化する。`date` が start 時刻なので、
  // endTime ("HH:MM" or "0:00" 等の翌日跨ぎ) を加味して end の絶対時刻を
  // 計算し、現在時刻が [start, end) に入っていれば inSession=true。
  // 注: server-render なので 1 ページロード分のスナップショット。session 中
  // にロード済みのページは label が更新されないが、refresh / リアルタイム
  // 更新ボタンで再取得できるので許容。
  // 開催の絶対時刻 [start, end)。inSession の判定と W-30 のメンテ衝突判定で
  // 同じ値を使う (別々に計算すると片方だけ翌日跨ぎを取りこぼす)。
  const range = (() => {
    const startMs = date.getTime();
    const [endH, endM] = endTime.split(":").map((s) => parseInt(s, 10));
    const [startH, startM] = startTime.split(":").map((s) => parseInt(s, 10));
    if (
      !Number.isFinite(endH) ||
      !Number.isFinite(endM) ||
      !Number.isFinite(startH) ||
      !Number.isFinite(startM)
    ) {
      return null;
    }
    // end の HH:MM が start 以下なら翌日跨ぎ (例: 22:00〜0:00) なので +24h。
    const endIsNextDay =
      endH! < startH! || (endH! === startH! && endM! <= startM!);
    const endMs =
      startMs +
      ((endH! - startH!) * 60 + (endM! - startM!)) * 60 * 1000 +
      (endIsNextDay ? 24 * 60 * 60 * 1000 : 0);
    return { startMs, endMs };
  })();

  const inSession = (() => {
    if (!isToday || !range) return false;
    return nowMs >= range.startMs && nowMs < range.endMs;
  })();

  // W-30 (2026-09-07): この開催予定と重なるメンテ枠。
  const conflicts = range
    ? overlappingMaintenance(maintenanceWindows, range.startMs, range.endMs)
    : [];

  const relative = inSession
    ? m.schedule.inSession
    : isToday
      ? m.schedule.today
      : dayDiff === 1
        ? m.schedule.tomorrow
        : dayDiff > 0
          ? m.schedule.inDays(dayDiff)
          : null;

  return (
    <Frame
      tone={inSession ? "inSession" : isToday ? "today" : "active"}
      icon={<CalendarCheck2 className="h-4 w-4" aria-hidden />}
      rightSlot={recruitmentTopButton}
    >
      {/* Header line: label + 確定 badge inline. */}
      <div className="flex flex-wrap items-center gap-2">
        <Label>{m.schedule.nextLabel}</Label>
        {/* 予定表の status 列の「確定」バッジ (schedule-list.tsx) と同一様式。
            同じ意味のバッジが画面内で 2 形態にならないよう揃えている。 */}
        <span className={DECISION_BADGE_CLASS}>
          {m.schedule.decided}
        </span>
      </div>
      {/* W-30: メンテと重なる開催予定への警告。「今夜メンテだった」を
          当日の朝までに気付けるようにするのが目的なので、カードの中で
          日時と同じ視線の流れに置く。 */}
      {conflicts.length > 0 && (
        <p className="flex flex-wrap items-center gap-1.5 rounded-sm border border-orange-400/45 bg-orange-400/10 px-2 py-1 text-[11px] leading-relaxed text-orange-200">
          <Wrench className="h-3 w-3 shrink-0" aria-hidden />
          <span className="font-medium">
            {m.maintenanceSchedule.conflictTitle}
          </span>
          <span className="font-mono text-[12px] opacity-90">
            {conflicts
              .map(
                (w) =>
                  `${formatMaintenanceRange(w, locale)}${w.label ? ` (${w.label})` : ""}`,
              )
              .join(" / ")}
          </span>
        </p>
      )}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Value highlight={isToday} inSession={inSession}>
          {dateOnly}
        </Value>
        {(startTime || endTime) && (
          <span className="font-mono text-sm tabular-nums whitespace-nowrap text-foreground/80">
            {startTime}
            <span className="mx-1 opacity-60">~</span>
            {endTime}
          </span>
        )}
        {/* 2026-08-30 (Tier2-9): スマホのカレンダーにも置きたい人向けの
            導線。1 クリックで Google カレンダーの追加画面へ飛ぶだけで、
            portal 側は何も持たない。アイコン 1 個なので行は増えない。 */}
        <a
          href={buildGoogleCalendarUrl({
            // カレンダーの題も、いまの時刻に合わせた日付で出す。
            title: m.schedule.calendarEventTitle(
              dateLabelWithTimes(rawDate, startTime, endTime),
            ),
            startMs: date.getTime(),
            startTime,
            endTime,
            details: process.env.NEXT_PUBLIC_SITE_URL ?? "",
          })}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={m.schedule.calendarAria}
          title={m.schedule.calendarTitle}
          className="inline-flex tap-target relative h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
        >
          <CalendarPlus className="h-3.5 w-3.5" aria-hidden />
        </a>
        {relative && (
          <span
            className={
              // whitespace-nowrap: 「あと 3」/「日」への分断防止 (枠付きで目立つ)。
              "text-[11px] whitespace-nowrap tracking-normal " +
              (inSession
                ? // 開催時間中: amber で発光 + animate-pulse、本日とは違う緊張感のある色味で「今、戦闘中」を強調。
                  // reduced-motion では点滅を止める (#247 と同方針、online-presence-indicator と同じ motion-reduce:animate-none)。
                  "rounded-sm border border-amber-400/70 bg-amber-400/15 px-1.5 py-px font-bold text-amber-300 shadow-[0_0_14px_-2px_rgba(251,191,36,0.65)] animate-pulse motion-reduce:animate-none"
                : isToday
                  ? "rounded-sm border border-[var(--neon-cyan)]/60 bg-[var(--neon-cyan)]/15 px-1.5 py-px font-bold text-[var(--neon-cyan)] shadow-[0_0_12px_-2px_var(--neon-cyan)] animate-pulse motion-reduce:animate-none"
                  : "text-[var(--neon-cyan)]")
            }
          >
            {relative}
          </span>
        )}
        {/* W-14 (2026-09-06): 本日で開始前なら「開始まで N 時間 M 分」を
            client 側で刻む。開始後は inSession の「挑戦中」が担う。 */}
        {isToday && !inSession && <SessionCountdown startMs={date.getTime()} />}
      </div>
    </Frame>
  );
}

function Frame({
  children,
  icon,
  tone = "default",
  rightSlot = null,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  tone?: "default" | "active" | "today" | "warn" | "inSession";
  /**
   * 1.9.27: optional right-edge content (e.g. recruitment button).
   * Hoisted out of the content block so it sits at the same flex level
   * as the icon — both `items-center` so they share the same vertical
   * alignment with equal top / bottom whitespace.
   */
  rightSlot?: React.ReactNode;
}) {
  const toneClass =
    tone === "inSession"
      ? // 開催時間中: amber 寄りで「進行中」感を出す。tone === "today" の cyan
        // との差別化を強調するため inset shadow も amber 系に。
        "border-amber-400/80 bg-amber-400/[0.06] shadow-[0_0_46px_-6px_rgba(251,191,36,0.7),inset_0_0_24px_-10px_rgba(251,191,36,0.7)]"
      : tone === "today"
        ? "border-[var(--neon-cyan)]/80 bg-[var(--neon-cyan)]/[0.05] shadow-[0_0_42px_-6px_var(--neon-cyan),inset_0_0_24px_-10px_var(--neon-cyan)]"
        : tone === "active"
          ? "border-[var(--neon-cyan)]/55 shadow-[0_0_32px_-8px_var(--neon-cyan)]"
          : tone === "warn"
            ? "border-destructive/40"
            : "border-border/50";

  return (
    <div
      className={`glass relative flex items-center gap-3 rounded-lg border p-3 sm:p-4 ${toneClass}`}
    >
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-[var(--neon-cyan)]/40 bg-background/40 text-[var(--neon-cyan)] shadow-[inset_0_0_12px_-4px_var(--neon-cyan)]">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">{children}</div>
      {rightSlot && (
        <div className="ml-auto flex shrink-0 items-center">{rightSlot}</div>
      )}
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[11px] font-medium tracking-normal text-muted-foreground">
      {children}
    </span>
  );
}

function Value({
  children,
  highlight = false,
  inSession = false,
}: {
  children: React.ReactNode;
  highlight?: boolean;
  /** 開催時間中なら amber で表示 (TODO #39)。 */
  inSession?: boolean;
}) {
  return (
    <span
      className={
        "font-display tabular-nums leading-tight " +
        (inSession
          ? "text-xl font-bold text-amber-300 drop-shadow-[0_0_10px_rgba(251,191,36,0.55)]"
          : highlight
            ? "text-xl font-bold text-[var(--neon-cyan)] drop-shadow-[0_0_8px_color-mix(in_oklch,var(--neon-cyan)_50%,transparent)]"
            : "text-lg text-foreground")
      }
    >
      {children}
    </span>
  );
}

function Sub({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-xs leading-relaxed text-muted-foreground">
      {children}
    </span>
  );
}
