"use client";

import { useEffect, useState } from "react";
import { History, Table, ExternalLink } from "lucide-react";
import { NextSessionCard } from "./next-session-card";
// C-2 (2026-07-12): mode==="native" && isAdmin でのみ render されるため
// lazy re-export 経由 (sync モードの TOP からチャンクごと外す)。
import {
  AttendanceSummaryDialog,
  CandidateDateDialog,
} from "./native-schedule/lazy";
import {
  RecruitmentTemplatesButton,
  RecruitmentTopCopyButton,
} from "./recruitment-templates-button";
import { ScheduleList } from "./schedule-list";
import { SchedulePastSimple } from "./schedule-past-simple";
import type { JapaneseHolidaysMap } from "@/lib/japanese-holidays";
import {
  useRealtimeRecruitmentTemplates,
  type RecruitmentTemplate,
} from "@/lib/recruitment-templates-client";
import type { ScheduleSessionMemo } from "@/lib/schedule-memos-client";
import type { MaintenanceWindow } from "@/lib/maintenance-schedule";
import type { NextSessionResult, ScheduleFetchResult } from "@/lib/schedule/next-session";
import type { SessionLogEntry } from "@/lib/schedule/session-logs";
import type { ScheduleSourceMode } from "@/lib/schedule/source-mode";
import type { SessionVideoLink } from "@/lib/server/session-video-link";
import { useMessages } from "@/lib/i18n/client";

/**
 * Client wrapper that owns the past-sessions visibility state and
 * renders the page header (compact icon toggles + ext-site link),
 * the next-session card, and the schedule list.
 *
 * Two independent past-view modes:
 *   - Simple: a compact 10-date chronological strip between the
 *     "next session" card and the upcoming-sessions card. Date-only
 *     by default, no participant columns. Toggled by the History icon.
 *   - Detailed: the full table at the bottom of the page (with
 *     participants + time-of-day). Toggled by the Table icon.
 *
 * Each toggle has its own pinned state (localStorage-persisted) plus
 * a transient hover state for desktop peek.
 */

const SIMPLE_KEY = "raid-repo:show-past";
const DETAIL_KEY = "raid-repo:show-past-detail";

type Props = {
  result: ScheduleFetchResult;
  nextResult: NextSessionResult;
  /**
   * sync モードでは character-sheets URL、native モードでは `null`。
   * 「元サイトを開く」リンクの表示有無に使う。
   */
  scheduleUrl: string | null;
  /**
   * TODO #2 phase 1 (2026-05-07): スケジュールソースモード。
   * `disabled` のときはこのコンポーネントは render されない (page で
   * 別 notice 表示)。`native` は phase 1 では skeleton (空 sessions)。
   */
  mode: ScheduleSourceMode;
  /** Pre-fetched Japanese holidays map (date → holiday name). */
  holidays?: JapaneseHolidaysMap;
  /** Pre-fetched PT-募集 templates (server-rendered initial state). */
  recruitmentTemplates?: RecruitmentTemplate[];
  /**
   * Categories for the recruitment-templates popover. `slug` is used
   * by the per-category macro-page link icon shown next to each
   * category header inside the popover.
   */
  recruitmentCategories?: { id: string; name: string; slug: string }[];
  /**
   * Pre-built map of `session.rawDate` → matching video page link.
   * Used by the schedule date cells to deep-link into the video.
   */
  sessionVideoLinks?: Record<string, SessionVideoLink[]>;
  /**
   * Pre-built map of `session.rawDate` → FFLogs URL entries stored in
   * the `schedule_past_session_logs` child table. Surfaced as a Logs
   * icon in the date cell even when no matching video exists. TODO #64
   * (2.1, 2026-05-02 part5): array form replaces the legacy single
   * `string` to allow multiple URLs per date.
   */
  sessionLogsByDate?: Record<string, SessionLogEntry[]>;
  /**
   * True if the group has at least one cleared Ultimate (`絶...` +
   * status = `クリア済`). Drives the schedule-legend label MEMBERS
   * → LEGENDS swap (1.9.16).
   */
  hasUltimateClear?: boolean;
  /**
   * 運用ルール / 注意事項のローカル override (`schedule_top_text_override`)。
   * 設定済みなら scraped 値 (`result.data.topText`) より優先表示。
   */
  topTextOverride?: string | null;
  /**
   * W-30 (2026-09-07): 登録済みの公式メンテ枠。次回開催カードの衝突警告に
   * 渡すだけで、この階層では使わない。
   */
  maintenanceWindows?: ReadonlyArray<MaintenanceWindow>;
  /**
   * サーバー描画の時刻 (page が `Date.now()` を 1 回だけ読んで渡す)。
   * 次回開催カード・予定表・過去チップが「今」を判定するときに、
   * サーバー描画と hydration で同じ値を使うため (2026-10-01 監査 U-14)。
   */
  renderedAtMs: number;
  /**
   * TODO #11: server で一括 prefetch した memos (rawDate → memos[])。
   * 各 chip / row が個別 SELECT をかけずにここから初期表示できるので
   * メモバッジが即時に表示される。realtime subscription は live 更新
   * 用にそのまま維持。
   */
  initialMemosByDate?: Record<string, ScheduleSessionMemo[]>;
  /**
   * TODO #2 phase 2-A (2026-05-07): 認証済 Discord メンバーの ID。
   * native mode の出欠入力 popover で「自分の行のみ編集可」判定に使う。
   * sync mode では参照しない (popover は character-sheets iframe が持つ)。
   * Phase 2-A では prop drill のみで UI 改修は次 phase。
   */
  currentDiscordId?: string | null;
  /**
   * TODO #2 phase 2-A (2026-05-07): admin role 持ちか。
   * native mode の候補日追加 / status 切替 / member 編集 UI 表示判定に使う。
   * Phase 2-A では prop drill のみで UI 改修は次 phase。
   */
  isAdmin?: boolean;
  /**
   * TODO #81 follow-up (2.6, 2026-06-10): native スケジュールの候補日追加
   * dialog (`CandidateDateDialog`) で時刻 input の初期値に使う app_settings
   * default 値。`app_settings.native_schedule_default_start_time` /
   * `..._end_time` の値そのまま (page.tsx で prefetch 済)。未設定なら null。
   */
  nativeDefaultStartTime?: string | null;
  nativeDefaultEndTime?: string | null;
  /**
   * W-15 (2026-09-08): 定期枠の曜日 CSV
   * (`app_settings.native_schedule_recurring_dows`)。候補日ダイアログの
   * 「繰り返し」の既定選択と、予定表の「臨時 / 今回だけ」バッジに使う。
   */
  nativeRecurringDows?: string | null;
};

export function SchedulePageBody({
  result,
  nextResult,
  scheduleUrl,
  mode,
  holidays,
  recruitmentTemplates = [],
  recruitmentCategories = [],
  sessionVideoLinks,
  sessionLogsByDate,
  hasUltimateClear = false,
  topTextOverride = null,
  maintenanceWindows = [],
  renderedAtMs,
  initialMemosByDate = {},
  // Phase 2-B (2026-05-07): native UI 第 1 弾で実利用開始。
  // - currentDiscordId: ScheduleList → SessionRow に drill、本人 cell 判定で popover trigger 化に使う。
  // - isAdmin: ScheduleList → SessionRow に drill、status toggle の表示判定 + header の候補日追加 dialog の表示判定に使う。
  currentDiscordId = null,
  isAdmin = false,
  nativeDefaultStartTime = null,
  nativeDefaultEndTime = null,
  nativeRecurringDows = null,
}: Props) {
  const m = useMessages();
  // 2026-07-12 監査 C-3: recruitment_templates の realtime 購読はここで
  // 1 本だけ張り、live 値を RecruitmentTemplatesButton /
  // RecruitmentTopCopyButton の両方へ props で配る。従来は両ボタンが
  // それぞれ購読しており (同一テーブル 2 channel)、変更のたびに全件
  // refetch が 2 回走っていた。副次修正: TopCopy の表示ゲートが server
  // initial 固定 → live 追従になる (テンプレ 0→1 件目の追加が
  // リロードなしでボタンに反映される)。
  const liveTemplates = useRealtimeRecruitmentTemplates(recruitmentTemplates);

  // Two-toggle state: simple list (top) and detailed table (bottom).
  // Both default to off; pinned values persist via localStorage.
  //
  // Simple toggle is click-only — the hover-peek pattern was found
  // disorienting (the strip flickering in/out as the cursor crossed
  // the icon). Detail keeps the hover-peek since it's a more drastic
  // change the user typically wants to glance at before pinning.
  const [pinnedSimple, setPinnedSimple] = useState(false);

  const [pinnedDetail, setPinnedDetail] = useState(false);
  const [hoveredDetail, setHoveredDetail] = useState(false);
  const showDetail = pinnedDetail || hoveredDetail;

  useEffect(() => {
    try {
      if (window.localStorage.getItem(SIMPLE_KEY) === "1") setPinnedSimple(true);
      if (window.localStorage.getItem(DETAIL_KEY) === "1") setPinnedDetail(true);
    } catch {
      // ignore — localStorage unavailable in some embedded contexts
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIMPLE_KEY, pinnedSimple ? "1" : "0");
    } catch {
      // ignore
    }
  }, [pinnedSimple]);

  useEffect(() => {
    try {
      window.localStorage.setItem(DETAIL_KEY, pinnedDetail ? "1" : "0");
    } catch {
      // ignore
    }
  }, [pinnedDetail]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-xl leading-tight text-foreground sm:text-2xl">
            Schedule
          </h1>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Simple toggle: click-only. Tooltip phrasing chosen to be
              short and unambiguous about "this shows past sessions". */}
          <ToggleButton
            pinned={pinnedSimple}
            hovered={false}
            onPin={() => setPinnedSimple((v) => !v)}
            onHover={() => {}}
            ariaLabel={
              pinnedSimple ? m.schedule.pastSimpleHide : m.schedule.pastSimpleShow
            }
            title={
              pinnedSimple
                ? m.schedule.pastSimpleTitleOn
                : m.schedule.pastSimpleTitleOff
            }
            Icon={History}
          />
          {/* Detail toggle (出欠表全件): sync / native の双方で同じ UX。
              TODO #77 (2.1, 2026-05-12) で native の月別 accordion を撤去し
              sync 同等のフラット表に統一した時点で、Table icon の mode 分岐
              ガードも撤去 (native でも過去詳細表を見られるようにする)。 */}
          <ToggleButton
            pinned={pinnedDetail}
            hovered={hoveredDetail}
            onPin={() => setPinnedDetail((v) => !v)}
            onHover={setHoveredDetail}
            ariaLabel={
              pinnedDetail ? m.schedule.pastDetailHide : m.schedule.pastDetailShow
            }
            title={
              pinnedDetail
                ? m.schedule.pastDetailTitleOn
                : m.schedule.pastDetailTitleOff
            }
            Icon={Table}
          />
          {/* Phase 2-B: native + admin の時のみ「候補日追加」trigger を表示。
              dialog 内で日時 + 備考を入力して createNativeScheduleSessionAction を呼ぶ。
              2.6 (2026-06-10): 時刻初期値を app_settings default に追従させる
              ため defaultStart/EndTime を drill。null fallback は dialog 側で
              FALLBACK_DEFAULT_* (21:00 / 23:00) に倒す。 */}
          {mode === "native" && isAdmin && (
            <CandidateDateDialog
              defaultStartTime={nativeDefaultStartTime}
              defaultEndTime={nativeDefaultEndTime}
              recurringDows={nativeRecurringDows}
            />
          )}
          {/* W-19 (2026-09-08): 出席サマリー (ログとの突合)。native だけ —
              集計は native_schedule_* と練習ログの突合で、sync (外部シート)
              モードでは対応表が無い。可視範囲 (幹部=全員 / 本人=自分だけ) は
              Server Action 側で決める。 */}
          {/* L-18 (2026-09-09): 同期式でも出す。回答は
              `schedule_past_sessions.attendances` (スナップショット) から
              引く (詳細は `server/attendance-summary-actions.ts`)。
              `disabled` のときだけ出さない。 */}
          {mode !== "disabled" && <AttendanceSummaryDialog />}
          <RecruitmentTemplatesButton
            templates={liveTemplates}
            categories={recruitmentCategories}
            canEdit={isAdmin}
          />
          {scheduleUrl && (
            <a
              href={scheduleUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={m.schedule.openSource}
              title={m.schedule.openSource}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border/60 text-muted-foreground transition-colors hover:border-[var(--neon-cyan)]/60 hover:text-foreground"
            >
              <ExternalLink className="h-4 w-4" aria-hidden />
            </a>
          )}
        </div>
      </div>

      <NextSessionCard
        result={nextResult}
        maintenanceWindows={maintenanceWindows}
        renderedAtMs={renderedAtMs}
        recruitmentTopButton={
          liveTemplates.length > 0 ? (
            <RecruitmentTopCopyButton
              templates={liveTemplates}
              // W-28 (2026-09-07): portal が知っている値だけを自動で埋める。
              // カテゴリ名は「募集文に紐づいたコンテンツ」を使う (テンプレは
              // カテゴリ単位で登録できる)。フェーズ / 武器 / DC は portal が
              // 知りようがないのでコピー時に聞く。
              autoValues={{
                content: liveTemplates[0]?.categoryName ?? null,
                date: nextResult.ok ? (nextResult.session?.rawDate ?? null) : null,
                time_start: nextResult.ok
                  ? (nextResult.session?.startTime ?? null)
                  : null,
                time_end: nextResult.ok
                  ? (nextResult.session?.endTime ?? null)
                  : null,
                site_url:
                  typeof window === "undefined" ? null : window.location.origin,
              }}
            />
          ) : null
        }
      />

      {/* Simple past strip — fits between NextSession and Upcoming
          without disturbing the main layout. Shown only when the
          History toggle is pinned (no hover-peek for this one). */}
      {pinnedSimple && result.ok && (
        <SchedulePastSimple
          sessions={result.data.sessions}
          renderedAtMs={renderedAtMs}
          holidays={holidays}
          sessionVideoLinks={sessionVideoLinks}
          sessionLogsByDate={sessionLogsByDate}
          initialMemosByDate={initialMemosByDate}
          // L-18 (2026-09-09): メモの編集・削除ボタンの表示判定に要る。
          // TODO #92 でこの 2 つを渡し忘れていて、過去チップの popover
          // だけ **admin でもボタンが出ない** 状態だった。
          currentDiscordId={currentDiscordId}
          isAdmin={isAdmin}
          // 2026-12-08 監査 RC-1: 日付メモの FFLogs URL 欄は sync だけ。
          mode={mode}
        />
      )}

      {/* TODO #77 (2.1, 2026-05-12): native の月別 accordion を撤去し、
          sync と同じ <ScheduleList> 一本道に統一。mode prop を drill するだけで
          schedule-list.tsx 側が両モード対応 (確定列の status toggle / 本人 cell
          の出欠 popover) を出し分ける。 */}
      <ScheduleList
        result={result}
        renderedAtMs={renderedAtMs}
        showDetailedPast={showDetail}
        scheduleUrl={scheduleUrl}
        holidays={holidays}
        sessionVideoLinks={sessionVideoLinks}
        sessionLogsByDate={sessionLogsByDate}
        hasUltimateClear={hasUltimateClear}
        topTextOverride={topTextOverride}
        initialMemosByDate={initialMemosByDate}
        mode={mode}
        currentDiscordId={currentDiscordId}
        isAdmin={isAdmin}
        recurringDows={nativeRecurringDows}
      />
    </div>
  );
}

/**
 * Compact toggle button used for both past-view modes. Shares the
 * three-state visual treatment (off / hover-peek / pinned-on) so the
 * user gets consistent feedback regardless of which toggle they're
 * interacting with.
 */
function ToggleButton({
  pinned,
  hovered,
  onPin,
  onHover,
  ariaLabel,
  title,
  Icon,
}: {
  pinned: boolean;
  hovered: boolean;
  onPin: () => void;
  onHover: (value: boolean) => void;
  ariaLabel: string;
  title: string;
  Icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
}) {
  const active = pinned || hovered;
  return (
    <button
      type="button"
      onClick={onPin}
      // 2026-12-21: 載せたら開く (覗き見) はマウスのときだけ。指で押すと互換の
      // mouseenter が来て「載った」状態が立ち、ほかを触るまで mouseleave が来ない。
      // そのため、もう一度押して閉じても表が出たまま残っていた (Android の実機報告)。
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") onHover(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") onHover(false);
      }}
      aria-pressed={pinned}
      aria-label={ariaLabel}
      title={title}
      className={
        "inline-flex h-8 w-8 items-center justify-center rounded-md border transition-colors " +
        (pinned
          ? "border-[var(--neon-cyan)]/60 bg-[var(--neon-cyan)]/10 text-[var(--neon-cyan)] shadow-[0_0_10px_-4px_var(--neon-cyan)]"
          : "border-border/60 text-muted-foreground hover:border-[var(--neon-cyan)]/60 hover:text-foreground")
      }
    >
      <Icon
        className={
          "h-4 w-4 transition-transform " +
          (active && !pinned ? "scale-110" : "")
        }
        aria-hidden
      />
    </button>
  );
}
