/**
 * 練習ログ: 日ごとの行 (見出し + 開いたときの pull 一覧)。
 *
 * 2026-09-07 に `logs-view.tsx` から切り出した (#20)。分割の経緯と依存の
 * 向きは `./README.md` を参照。
 */
"use client";

import { Fragment, useState } from "react";
import {
  Bot,
  ChevronDown,
  ListOrdered,
  PencilLine,
  Plus,
  Skull,
  Trash2,
  Trophy,
  Video,
} from "lucide-react";
import { toast } from "sonner";
import { buildYoutubeChapters, chapterPullLabel } from "@/lib/video-chapters";
import { parseYouTubeId } from "@/lib/youtube";
import { wipeCauseCounts } from "@/lib/fflogs-fight-detail";
import { sessionSummary } from "@/lib/fflogs-session";
import { pullKey } from "@/lib/fflogs-duplicate-pulls";
import { SessionSummaryRow } from "./session-summary-row";
import {
  type DaySummary,
  type FightRow,
  type FloorMap,
  floorHalf,
  floorLabel,
  floorToneClass,
  formatFightDuration,
  formatPercentage,
  manualSegmentIndex,
  percentageToneClass,
  phaseToneClass,
} from "@/lib/fflogs-progress";
import { formatMs } from "@/lib/fflogs-fight-detail";
import type { ManualDay, ManualSegment } from "@/lib/practice-log-manual";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { PERF_TEXT } from "@/lib/perf-tone";
import { phaseRangeLabel } from "@/lib/fflogs-phase";
import { requestShowAnalysis } from "@/lib/portal-commands";
import { type ReportVideoLink } from "@/lib/supabase/fflogs-fights";
import { PullBoxRow } from "./pull-box-row";
import { PullRow, pullAnchorId } from "./pull-row";
import { remainingLabel } from "./remaining-label";
import { formatSignedOffset, videoName } from "./video-link";

/** その日の、公開中の日次の分析 (「AI の分析」のカードの 1 件)。 */
export type DayAnalysis = { id: string; title: string };

export function DayRow({
  day,
  analysis,
  categoryId,
  jumpNonce,
  jumpPull,
  onDeleteReport,
  deletingCode,
  videoLinks,
  canEdit,
  showPhase,
  reserveDeaths,
  floors,
  segmentCount,
  firstPullStartByReport,
  onEditOffset,
  onEditManual,
  discardedPulls,
}: {
  /**
   * 2026-12-16: ミス注釈の「数えない」の印が付いた pull (`<report>:<fight>`)。
   * この日のワイプ原因の上位 3 つからだけ外す。
   */
  discardedPulls?: ReadonlySet<string>;
  /** W-7 (2026-09-08): ミス注釈の集計キー。PullRow へ drill する。 */
  categoryId: string | null;
  day: DaySummary;
  /** この日の日次の分析 (2026-12-25)。無ければリンクを出さない。 */
  analysis: DayAnalysis | null;
  /**
   * 「日ごとの到達度」の日付クリックで飛んできたときに増える値
   * (自分の日でなければ null)。値が変わったら開く。
   */
  jumpNonce: number | null;
  /** 飛んできた先の pull (`pullKey`)。日だけなら null (2026-12-24)。 */
  jumpPull: string | null;
  /** admin のみ: このレポートを練習ログから削除する。 */
  onDeleteReport?: (reportCode: string) => void;
  deletingCode: string | null;
  videoLinks: Record<string, ReportVideoLink[]>;
  canEdit: boolean;
  showPhase: boolean;
  /** カテゴリ全体で死亡数が 1 つでも取得済みか (見出しの列幅の確保用)。 */
  reserveDeaths: boolean;
  floors: FloorMap;
  /**
   * 区間の総数 (層数 / フェーズ数)。UI-1 のプル・ボックス列の色と略号に使う。
   * null なら箱列を出さない (`pull-box-row.tsx` の docstring 参照)。
   */
  segmentCount: number | null;
  firstPullStartByReport: Map<string, number>;
  /** videoId=null で「この report に動画を追加」、非 null でその行の編集。 */
  onEditOffset: (reportCode: string, videoId: string | null) => void;
  /** admin のみ (2026-11-08): その日の手動の記録を直す。 */
  onEditManual?: (day: ManualDay) => void;
}) {
  const m = useMessages();
  const locale = useLocale();
  // 2026-11-08: 手動の記録 (日単位の要約)。見出しの数・到達・討伐には
  // `summarize` が足し込み済み。区間の範囲チップにもここで足す。
  const manual = day.manual;
  const manualSegs: ManualSegment[] = manual?.segments ?? [];
  const dayBest = remainingLabel(m, showPhase, day.bestPercentage, day.bestBossPercentage);
  const manualLabel = (s: ManualSegment): string => {
    if (floors) {
      const idx = manualSegmentIndex(s, floors, false);
      return idx === null ? m.logsManual.segmentUnknown : floorLabel(floors, idx, locale);
    }
    if (showPhase && s.phase !== null) return `P${s.phase}`;
    return m.logsManual.segmentUnknown;
  };

  /**
   * 2026-10-07 C-3: pull の番号は数える pull だけに振り、別のログと同じ pull
   * (`day.duplicateOf`) には数える側と同じ番号を出す。どちらの行を見ても
   * 「その夜の何本目か」が分かり、見出しの pull 数と最後の番号がそろう。
   * 数える側が別の日にある (2 本のレポートで練習日の付き方が違った) ときは
   * 番号を出さない。
   */
  const pullNumbers = new Map<string, number>();
  day.countedFights.forEach((f, i) => pullNumbers.set(pullKey(f), i + 1));
  const numberOf = (f: FightRow): number | null => {
    const key = pullKey(f);
    const counted = day.duplicateOf.get(key);
    return pullNumbers.get(counted ?? key) ?? null;
  };

  /**
   * 2026-10-05 (F-6 の C-2): その動画の YouTube のチャプターをコピーする。
   * そのレポートの pull を日の行と同じ番号で並べ、動画の時刻は pull 行の
   * リンクと同じ式で出す (`src/lib/video-chapters.ts`)。
   */
  const copyChapters = async (code: string, video: ReportVideoLink) => {
    const first = firstPullStartByReport.get(code);
    // 番号は pull 行と同じ (別のログと同じ pull は数える側の番号)。
    const pulls = day.fights
      .filter((f) => f.reportCode === code)
      .map((f) => ({
        startMs: f.startMs,
        label: chapterPullLabel(f, numberOf(f), floors, showPhase, locale),
      }));
    const lines =
      first === undefined
        ? null
        : buildYoutubeChapters(pulls, video.offsetSeconds, first, m.logs.chaptersIntro);
    if (!lines) {
      toast.error(m.logs.chaptersNone);
      return;
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success(m.logs.chaptersCopied(lines.length));
    } catch {
      toast.error(m.logs.chaptersCopyFailed);
    }
  };
  const [open, setOpen] = useState(false);
  // L-5 ③ (2026-09-08): プル・ボックス列から飛んだ pull を短くハイライト
  // する。`nonce` は「何回目の選択か」で、同じ pull を続けて選んでも
  // アニメを出し直せるようにするためのもの (`pull-row.tsx` の docstring)。
  const [flash, setFlash] = useState<{ key: string; nonce: number } | null>(
    null,
  );
  const flashPull = (key: string) =>
    setFlash((prev) => ({ key, nonce: (prev?.nonce ?? 0) + 1 }));
  // jumpNonce の変化で開く。effect で setState するとカスケードレンダー
  // (react-hooks/set-state-in-effect) になるため、React 公式の
  // 「レンダー中に前回値と比較して調整する」形にする。
  // 2026-12-24: 初期値は null。畳んでいて出ていなかった日 (11 日目以降) は、飛ぶ合図と
  // 同時に現れるので、合図の値から始めると開かなかった。
  const [lastJump, setLastJump] = useState<number | null>(null);
  if (jumpNonce !== lastJump) {
    setLastJump(jumpNonce);
    if (jumpNonce !== null) {
      if (!open) setOpen(true);
      if (jumpPull !== null) flashPull(jumpPull);
    }
  }
  const codes = Array.from(new Set(day.fights.map((f) => f.reportCode)));
  // その日の死亡数の合計 (2026-09-03)。1 pull も取得できていない日は出さない。
  // 2026-10-07 C-3: 集計 (死亡数・ワイプ原因・サマリー・プル箱) は数える pull から。
  const counted = day.countedFights;
  const dayDeaths = counted.some((f) => f.deaths !== null)
    ? counted.reduce((acc, f) => acc + (f.deaths ?? 0), 0)
    : null;
  // 2026-09-03 実機要望「もう少し綺麗に揃えられないか」。pull 行は列幅を
  // 固定して縦に揃えるが、**その日に 1 つも無い列は幅を取らない** (PT 指標が
  // 未取得の古い日や、動画が紐づいていない日で無駄な空白を作らないため)。
  const reserve = {
    metrics: day.fights.some((f) => f.partyDps !== null || f.deaths !== null),
    // L-6 (2026-09-08): PT 合計 DPS はクリア pull だけに出すので、列幅も
    // **その日にクリアがあるときだけ**確保する。クリアの無い日 (練習だけの
    // 日 = ほとんどの日) はこの列が消えて、行が 1 行に収まりやすくなる。
    metricsDps: day.fights.some((f) => f.kill && f.partyDps !== null),
    // 2026-09-07: 1 レポートに複数動画。列幅はその日の最大本数ぶん確保して
    // おき、本数の少ない report の pull は空きスロットで埋める (LOGS /
    // ANALYSIS の位置が行ごとにずれないのを維持するため)。
    videoSlots: day.fights.reduce(
      (max, f) =>
        Math.max(
          max,
          (videoLinks[f.reportCode] ?? []).filter((v) => v.videoUrl).length,
        ),
      0,
    ),
    // 絶はフェーズを層と同じ位置のチップで出すので、その列を確保する。
    phase: showPhase && day.fights.some((f) => f.lastPhase !== null),
    // 2026-09-06 W-2: フェーズ滞在バー (絶で遷移が取れた日のみ)。
    phaseBar:
      showPhase && day.fights.some((f) => f.phases !== null && f.phases.length > 1),
  };
  // 2026-09-06 W-1: この日のワイプ原因 (初死亡の技) 上位 3 つ。
  // 2026-12-16: 「数えない」の印の pull は外す (ページ全体のワイプ原因と同じ)。
  const wipeCounted =
    discardedPulls && discardedPulls.size > 0
      ? counted.filter((f) => !discardedPulls.has(pullKey(f)))
      : counted;
  const dayWipeCauses = wipeCauseCounts(wipeCounted.map((f) => f.wipe), 3, locale);
  // 2026-09-07 W-3: この日の拘束 / 実戦闘 / 戦闘外 / 平均プル長。
  const daySession = sessionSummary(counted);

  return (
    <li
      id={`log-day-${day.date}`}
      className="scroll-mt-24 rounded-md border border-border/40 bg-secondary/15"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-left hover:bg-secondary/25"
      >
        <ChevronDown
          className={
            "h-3 w-3 shrink-0 text-muted-foreground transition-transform " +
            (open ? "rotate-0" : "-rotate-90")
          }
          aria-hidden
        />
        {/* 2026-09-03 実機要望「見出しの層・残 HP・CLEAR も揃えられるか」。
            日付は表記がデータ由来で長さが揃わない (「2026-09-01」のことも
            「2026/09/01(火) 22:00-2:00」のこともある) ため、日付列に余りを
            吸わせ (flex-1)、以降の列は固定幅にして行ごとに同じ位置で始める。 */}
        {/* 2026-10-01 監査 U-1: スマホ幅 (375px) では日付列が 69px まで
            縮められ「2026-…」と省略されて、どの日の行か分からなかった
            (日付はこの行の唯一の識別子)。縮めずに、狭い幅では同じページの
            「日ごとの到達度」と同じ月日 (09-04) を出す。読み上げには常に
            年付きを渡す。 */}
        <span className="flex-1 shrink-0 font-display text-sm whitespace-nowrap tabular-nums">
          <span aria-hidden className="sm:hidden">
            {day.date.slice(5)}
          </span>
          <span className="sr-only sm:not-sr-only">{day.date}</span>
          {/* 2026-11-08: 手動の記録のある日。数・到達・討伐に入っている。 */}
          {manual && (
            <span
              className="ml-1.5 inline-flex items-center gap-0.5 rounded-sm border border-amber-400/40 px-1 py-px align-middle font-mono text-[11px] text-amber-200"
              title={m.logsManual.badgeTitle}
            >
              <PencilLine className="h-2.5 w-2.5 shrink-0" aria-hidden />
              {m.logsManual.badge}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
          {/* 「12 pull」を右寄せで固定幅に入れると、数字の右端も単位も揃う。 */}
          <span className="w-14 text-right">{m.logs.pulls(day.pulls)}</span>
          {/* 戦闘時間はログの pull だけ。手動の記録だけの日は分からないので —。 */}
          <span className="w-20 text-right">
            {counted.length > 0
              ? m.logs.combatTime(formatFightDuration(day.fightSeconds))
              : "—"}
          </span>
          {reserveDeaths && (
            <span
              className="inline-flex w-11 items-center justify-end gap-0.5"
              title={dayDeaths !== null ? m.logs.dayDeathsTitle : m.logs.dayDeathsMissing}
            >
              {dayDeaths !== null && (
                <>
                  <Skull className="h-2.5 w-2.5 shrink-0" aria-hidden />
                  {dayDeaths}
                </>
              )}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {/* 何層 / どのフェーズに挑んだ日かを常時表示 (2026-08-28 実機
              フィードバック / 絶は 2026-09-03 追加)。複数に跨る日は範囲表記
              (例: 1-4層 / P1-P3)。幅は固定して右の結果チップを揃える。 */}
          {(() => {
            const chipClass =
              "w-[3.75rem] shrink-0 rounded-sm border px-1 py-0.5 text-center font-mono text-[11px] whitespace-nowrap tabular-nums ";
            // 2026-10-07 C-3: 範囲も数える pull から (見出しの数・結果のチップと同じ。
            // 別のログと同じ pull だけの日はチップを出さない)。
            if (floors && day.bestFloor !== null) {
              const dayFloors = [
                ...counted.map((f) =>
                  f.encounterId !== null
                    ? (floors.byEncounter.get(f.encounterId) ?? null)
                    : null,
                ),
                // 2026-11-08: 手動の記録の層も範囲に入れる。
                ...manualSegs.map((s) => manualSegmentIndex(s, floors, false)),
              ].filter((v): v is number => v !== null);
              const minF = Math.min(...dayFloors);
              const maxF = Math.max(...dayFloors);
              // 範囲は表示層番号 (前半/後半とも 4) で出す。単一 index の
              // 日だけ「4層前半」のようなフルラベルで区別する。
              const minD = floors.displayFloorByIndex.get(minF) ?? minF;
              const maxD = floors.displayFloorByIndex.get(maxF) ?? maxF;
              // 2026-08-30: 単一層はその層の識別色、複数層 (複合) は cyan
              // (floorToneClass(null))。どの層の日かが色で拾えるように。
              const singleFloor = minD === maxD ? maxD : null;
              // その日が 1 つの層 index に収まるときだけ前半/後半色にする
              // (「4層前半と後半の両方に挑んだ日」は複合扱いのまま)。
              const singleHalf = minF === maxF ? floorHalf(floors, maxF) : null;
              return (
                <span className={chipClass + floorToneClass(singleFloor, singleHalf)}>
                  {minF === maxF
                    ? floorLabel(floors, maxF, locale)
                    : minD === maxD
                      ? m.logs.floorShort(maxD)
                      : m.logs.floorRange(minD, maxD)}
                </span>
              );
            }
            if (!showPhase) return null;
            const dayPhases = [
              ...counted.map((f) => f.lastPhase),
              ...manualSegs.map((s) => s.phase),
            ].filter((v): v is number => v !== null);
            if (dayPhases.length === 0) return null;
            const minP = Math.min(...dayPhases);
            const maxP = Math.max(...dayPhases);
            return (
              <span className={chipClass + phaseToneClass(minP === maxP ? maxP : null)}>
                {phaseRangeLabel(minP, maxP, locale)}
              </span>
            );
          })()}
          {/* 結果 (CLEAR / 残%) も固定幅・中央寄せ。フェーズは上のチップが
              担うので、ここでは残% だけを出す (層と同じ組み立て)。 */}
          {day.clears > 0 ? (
            <span className="inline-flex w-[4.5rem] shrink-0 items-center justify-center gap-1 rounded-sm border border-emerald-400/45 bg-emerald-400/10 px-1 py-0.5 font-mono text-[11px] whitespace-nowrap text-emerald-200">
              <Trophy className="h-3 w-3 shrink-0" aria-hidden />
              CLEAR
            </span>
          ) : (
            <span
              className={
                "w-[4.5rem] shrink-0 text-center font-mono text-[11px] whitespace-nowrap tabular-nums " +
                percentageToneClass(day.bestPercentage)
              }
              title={dayBest.title}
            >
              {dayBest.compact}
            </span>
          )}
        </span>
      </button>

      {/* UI-1 (2026-09-08): プル・ボックス列。**日を開かなくても**見えるので
          見出しの直下に置く (開閉ボタンの外 — 箱自体が押せるボタンなので、
          ボタンの入れ子にはできない)。箱を押すとその日を開いて該当 pull まで
          スクロールする。 */}
      <PullBoxRow
        fights={counted}
        floors={floors}
        segmentCount={segmentCount}
        showPhase={showPhase}
        onPick={(reportCode, fightId) => {
          setOpen(true);
          // L-5 ③ (2026-09-08): 飛んだ先を短く光らせる。nonce を進めるので
          // **同じ箱を続けて押しても**光り直す (真偽値だと 2 回目が無反応)。
          flashPull(`${reportCode}:${fightId}`);
          // 展開後にレイアウトが決まってからスクロールする
          // (`logs-view.tsx` の日付ジャンプと同じ 2 段 rAF)。
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              document
                .getElementById(pullAnchorId(reportCode, fightId))
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
            });
          });
        }}
      />

      {open && (
        <div className="flex flex-col gap-2 border-t border-border/30 px-3 py-2">
          {/* 2026-12-25: 上の「AI の分析」の、この日の日次へ。 */}
          {analysis && (
            <button
              type="button"
              onClick={() => requestShowAnalysis(analysis.id)}
              title={m.logsAnalysis.fromDayTitle(day.date)}
              className="inline-flex max-w-full items-center gap-1.5 self-start rounded-sm border border-violet-400/30 px-1.5 py-0.5 text-[12px] text-foreground/85 transition-colors hover:bg-violet-400/15"
            >
              <Bot className="h-3 w-3 shrink-0 text-violet-300/80" aria-hidden />
              <span className="shrink-0 text-muted-foreground">{m.logsAnalysis.fromDay}</span>
              <span className="truncate">{analysis.title}</span>
            </button>
          )}
          {/* 2026-11-08: 手動の記録 (区間ごとの pull・討伐・最良の残%、練習時間、メモ)。 */}
          {manual && (
            <div className="flex flex-col gap-1 rounded-sm border border-amber-400/25 bg-amber-400/5 px-2 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 font-mono text-[11px] tracking-[0.14em] text-amber-200/90 uppercase">
                  <PencilLine className="h-3 w-3 shrink-0" aria-hidden />
                  {m.logsManual.panelTitle}
                </span>
                {canEdit && onEditManual && (
                  <button
                    type="button"
                    onClick={() => onEditManual(manual)}
                    className="rounded-sm border border-amber-400/40 px-1.5 py-0.5 font-mono text-[11px] text-amber-200 transition-colors hover:bg-amber-400/15"
                  >
                    {m.logsManual.edit}
                  </button>
                )}
              </div>
              <ul className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[12px] tabular-nums">
                {manualSegs.map((s, i) => (
                  <li key={i} className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                    <span className="text-foreground/85">{manualLabel(s)}</span>
                    <span className="text-muted-foreground">{m.logs.pulls(s.pulls)}</span>
                    {s.kills > 0 && (
                      <span className="text-emerald-200">{m.logsManual.killsValue(s.kills)}</span>
                    )}
                    {s.kills === 0 && s.bestPercentage !== null && (
                      <span className={percentageToneClass(s.bestPercentage)}>
                        {m.logsManual.bestValue(formatPercentage(s.bestPercentage))}
                      </span>
                    )}
                  </li>
                ))}
                {manual.logMinutes !== null && (
                  <li className="whitespace-nowrap text-muted-foreground">
                    {m.logsManual.minutesValue(formatMs(manual.logMinutes * 60_000))}
                  </li>
                )}
              </ul>
              {manual.note && (
                <p className="text-[12px] leading-relaxed text-muted-foreground">{manual.note}</p>
              )}
            </div>
          )}
          {canEdit && codes.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase">
                {m.logs.videoOffset}
              </span>
              {/* 2026-09-07 実機要望 2 点:
                  (1) 同じ日に複数の動画 (前半/後半・視点違い) を紐づけたい。
                      → report ごとに 1 行を持ち、動画チップを横に並べる。
                        チップを押すとその動画の URL / オフセットだけを編集
                        するので、オフセットは動画ごとに独立して入れられる。
                  (2) 「ログ削除」がオフセットの真横だと押し間違えそう。
                      → 同じ行の右端 (ml-auto) へ離した。 */}
              {codes.map((code) => {
                const links = videoLinks[code] ?? [];
                return (
                  <div key={code} className="flex w-full flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[12px] text-muted-foreground/70">
                      {code.slice(0, 6)}
                    </span>
                    {links.map((v, i) => {
                      const name = videoName(v, m.logs.videoNth(i + 1));
                      return (
                        <Fragment key={v.id}>
                          <button
                            type="button"
                            onClick={() => onEditOffset(code, v.id)}
                            className={
                              "inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-[11px] transition-colors " +
                              (v.videoUrl
                                ? "border-violet-400/45 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20"
                                : "border-border/50 text-muted-foreground hover:text-foreground")
                            }
                            title={m.logs.editVideoTitle}
                          >
                            <Video className="h-3 w-3 shrink-0" aria-hidden />
                            {name}
                            <span className="text-muted-foreground tabular-nums">
                              {formatSignedOffset(v.offsetSeconds)}
                            </span>
                          </button>
                          {/* 2026-10-05 (F-6 の C-2): YouTube のチャプターをコピー。
                              オフセットが動画ごとに違うので、YouTube の動画チップの
                              すぐ右に 1 つずつ置く (どの動画のものか見て分かるように)。 */}
                          {v.videoUrl && parseYouTubeId(v.videoUrl) && (
                            <button
                              type="button"
                              onClick={() => void copyChapters(code, v)}
                              title={m.logs.chaptersTitle(name)}
                              aria-label={m.logs.chaptersTitle(name)}
                              className="-ml-1 inline-flex items-center gap-1 rounded-sm border border-violet-400/30 px-1.5 py-0.5 font-mono text-[11px] text-violet-200/80 transition-colors hover:bg-violet-400/15"
                            >
                              <ListOrdered className="h-3 w-3 shrink-0" aria-hidden />
                              {m.logs.chapters}
                            </button>
                          )}
                        </Fragment>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => onEditOffset(code, null)}
                      title={m.logs.addVideoTitle}
                      className="inline-flex items-center gap-1 rounded-sm border border-dashed border-border/60 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:border-violet-400/45 hover:text-violet-200"
                    >
                      <Plus className="h-3 w-3 shrink-0" aria-hidden />
                      {m.logs.addVideo}
                    </button>
                    {/* 2026-08-30: 誤って取り込んだレポート (ノーマル等) を
                        ここから消せるようにする。削除 = pull を消したうえで
                        以後の同期でも取り込まない (除外リスト行き)。 */}
                    {onDeleteReport && (
                      <button
                        type="button"
                        onClick={() => onDeleteReport(code)}
                        disabled={deletingCode === code}
                        aria-label={m.logs.deleteReportAria(code)}
                        title={m.logs.deleteReportTitle}
                        className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-sm border border-rose-500/30 px-1.5 py-0.5 font-mono text-[11px] text-rose-300/80 transition-colors hover:bg-rose-500/15 hover:text-rose-200 disabled:opacity-40"
                      >
                        <Trash2 className="h-3 w-3 shrink-0" aria-hidden />
                        {m.logs.deleteReport}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {dayWipeCauses.length > 0 && (
            <p
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[12px] tabular-nums"
              title={m.logs.dayWipeCausesTitle}
            >
              <span className="tracking-[0.14em] text-muted-foreground uppercase">
                {m.logs.wipeCauses}
              </span>
              {dayWipeCauses.map((c) => (
                <span key={c.ability} className="inline-flex items-baseline gap-1">
                  <span className={PERF_TEXT.bad}>{c.ability}</span>
                  <span className="text-muted-foreground">×{c.count}</span>
                </span>
              ))}
            </p>
          )}
          {/* 2026-09-07 W-3: セッションサマリー。pull 一覧の直上に置く
              (「この日は何をどれだけやったか」を読んでから明細に入る流れ)。 */}
          <SessionSummaryRow summary={daySession} />
          <ul className="flex flex-col gap-1">
            {day.fights.map((f) => (
              <PullRow
                key={`${f.reportCode}:${f.fightId}`}
                index={numberOf(f)}
                duplicate={day.duplicateOf.has(pullKey(f))}
                fight={f}
                categoryId={categoryId}
                videos={videoLinks[f.reportCode] ?? []}
                showPhase={showPhase}
                floors={floors}
                firstPullStartMs={firstPullStartByReport.get(f.reportCode) ?? null}
                flashNonce={
                  flash !== null && flash.key === `${f.reportCode}:${f.fightId}`
                    ? flash.nonce
                    : null
                }
                reserve={reserve}
              />
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}
