"use client";

import { useEffect, useEffectEvent, useMemo, useState, useTransition } from "react";
import { discardedPullKeys, type PullNote } from "@/lib/logs/pull-note-tags";
import { useRouter } from "next/navigation";
import {
  Activity,
  BookMarked,
  ClipboardPaste,
  Flag,
  PencilLine,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/portal/empty-state";
import { MirrorActionSlot } from "@/components/portal/action-slot";
import {
  buildFloorMap,
  fightDate,
  filterManualToSegment,
  filterToFloorCluster,
  manualSegmentClears,
  pullSpanByReport,
  floorHalf,
  floorLabel,
  floorTextToneClass,
  floorToneClass,
  formatFightDuration,
  isClearFight,
  observedPhaseCount,
  percentageToneClass,
  phaseTextToneClass,
  phaseToneClass,
  phaseBoundaries,
  progressTimeline,
  pullBreakdown,
  summarize,
  totalLogMs,
  type FightRow,
} from "@/lib/fflogs-progress";
import { PERF_BAR, PERF_BAR_SOFT, perfForProgress } from "@/lib/perf-tone";
import {
  formatMs,
  phaseTimeTotals,
  wipeCauseCounts,
  type PhaseTimeTotal,
  type PhaseFirstReach,
} from "@/lib/fflogs-fight-detail";
import type { PhaseFunnel } from "@/lib/fflogs-phase-totals";
import { wipeCauseWeeks } from "@/lib/wipe-cause-weeks";
import {
  difficultyToneClass,
  resolveDifficultyLabel,
  resolveFloorCount,
  resolveProgressModel,
  type ProgressModel,
} from "@/lib/content-model";
import { teamBadges } from "@/lib/fflogs-session";
import { duplicatePulls, pullKey } from "@/lib/fflogs-duplicate-pulls";
import {
  floorParamValue,
  parseFloorParam,
  parsePhaseParam,
  withParam,
} from "@/lib/logs-filter-url";
import { humanizeFflogsSyncReason } from "@/lib/fflogs-sync-reason";
import type { ReportVideoLink } from "@/lib/supabase/fflogs-fights";
import {
  deleteFflogsReportAction,
  importFflogsReportsAction,
  diagnoseFflogsReportsAction,
  recategorizeFflogsReportsAction,
  assignFflogsReportsToCategoryAction,
  type FflogsReportDiag,
  listBlockedFflogsReportsAction,
  unblockFflogsReportAction,
  type BlockedFflogsReport,
  setCategoryMinDifficultyAction,
  syncFflogsFightsAction,
} from "@/lib/server/fflogs-fights-actions";
import { useConfirm } from "@/components/portal/confirm-dialog";
import {
  extractFflogsReportCodes,
  FFLOGS_REPORT_LINKS_BOOKMARKLET,
} from "@/lib/fflogs-url";
import { Textarea } from "@/components/ui/textarea";
import { phaseLabel, phaseName } from "@/lib/fflogs-phase";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { useServerText } from "@/lib/i18n/use-server-text";
import { DayRow, type DayAnalysis } from "@/components/portal/logs/day-row";
import { pullAnchorId } from "@/components/portal/logs/pull-row";
import { remainingLabel } from "@/components/portal/logs/remaining-label";
import { onShowPull, type ShowPullDetail } from "@/lib/portal-commands";
import { FailedList } from "@/components/portal/logs/failed-list";
import { OffsetDialog } from "@/components/portal/logs/offset-dialog";
import { type VideoSyncAnchor } from "@/lib/video-sync";
import {
  FloorClearCard,
  type FloorClearItem,
} from "@/components/portal/logs/floor-clear-card";
import { PhaseTimeCard } from "@/components/portal/logs/phase-time-card";
import { phaseCardIds } from "@/lib/fflogs-phase-totals";
import { APP_TIME_ZONE, APP_UTC_OFFSET_ISO } from "@/lib/app-timezone";
import { SegmentFilter } from "@/components/portal/logs/segment-filter";
import { PullBreakdownChips, StatCard } from "@/components/portal/logs/stat-card";
import type { OffsetTarget } from "@/components/portal/logs/video-link";
import { TeamBadgesCard } from "@/components/portal/logs/team-badges-card";
import { TrendCard } from "@/components/portal/logs/trend-card";
import { WipeCausesCard } from "@/components/portal/logs/wipe-causes-card";
import { WipeWeeksCard, type SegmentTag } from "@/components/portal/logs/wipe-weeks-card";
import { PullNotesCard } from "@/components/portal/logs/pull-notes-card";
import { MissingDaysCard } from "@/components/portal/logs/missing-days-card";
import {
  ManualDayDialog,
  UNKNOWN_SEGMENT_KEY,
  draftFromManualDay,
  newManualDraft,
  type ManualDayDraft,
  type ManualSegmentChoice,
} from "@/components/portal/logs/manual-day-dialog";
import {
  MANUAL_MAX_PHASE,
  manualDayLogMs,
  manualDayPulls,
  type ManualDay,
  type MissingDaysResult,
} from "@/lib/practice-log-manual";
import {
  floorFirstClearsWithManual,
  mergeManualBadges,
  phaseFirstReachesWithManual,
} from "@/lib/practice-log-manual-merge";
import { jstYmdString } from "@/lib/jst-date";
import { cancelMissingPracticeDayAction } from "@/lib/server/practice-log-manual-actions";
import { safeAction } from "@/lib/safe-action";

/**
 * 練習ログの表示 (TODO #94 / A-1 + A-2)。
 *
 * A-1 (進捗): 上部のサマリ + 日ごとの pull 数バー。「先週より進んでいるか」
 *   が一目で分かることが目的なので、記録更新日にはバッジを立てる。
 * A-2 (振り返り): 日を開くと pull 一覧。各 pull から
 *   - FFLogs の該当 fight
 *   - XIVAnalysis のその pull の解析
 *   - 動画のその瞬間 (オフセット登録済みの report のみ)
 *   に 1 クリックで飛べる。
 *
 * 表示するのは PT としての到達度のみ。個人 DPS は集計も表示もしない
 * (2026-09-03 に加えた PT 合計 DPS / 死亡数も PT 単位の値で、個人の内訳は
 * DB にも無い)。
 *
 * **本モジュールが持つのは状態と組み立てだけ** (2026-09-07 の分割 / #20)。
 * 同期・取り込み・診断・再分類のダイアログ、フィルタ、集計の `useMemo`、
 * 編集中の動画 (`offsetTarget`) を保持し、表示は
 * `@/components/portal/logs/*` の部品に任せる。分割の経緯と依存の向きは
 * `src/components/portal/logs/README.md` を参照。
 */
/** 手動の記録が無いときの既定値 (毎回新しい配列にすると useMemo が毎回走る)。 */
const NO_MANUAL_DAYS: ManualDay[] = [];
const NO_ANALYSES: Record<string, DayAnalysis> = {};

export function LogsView({
  categoryId,
  categoryName,
  initialPullNotes,
  minDifficulty,
  fights,
  totalPulls,
  totalClears,
  truncated,
  progressModel,
  difficultyLabel,
  initialFloorParam = null,
  initialPhaseParam = null,
  phaseTotalsAll = null,
  videoLinks,
  failedSyncs,
  canEdit,
  manualDays = NO_MANUAL_DAYS,
  missingDays = null,
  dailyAnalyses = NO_ANALYSES,
}: {
  categoryId: string;
  categoryName: string;
  /** W-7 の注釈の初期値 (サーバーで読む)。失敗時は null。 */
  initialPullNotes: { notes: PullNote[]; truncated: boolean } | null;
  /** 取り込み難易度の下限 (null = 制限なし)。 */
  minDifficulty: number | null;
  /**
   * カテゴリ全 pull のフェーズ滞在時間 (2026-09-07)。絶のページで server が
   * 全件から集計して渡す。null なら表示中の明細から計算する (従来)。
   */
  phaseTotalsAll?: {
    totals: PhaseTimeTotal[];
    pulls: number;
    firstReach: PhaseFirstReach[];
    /** 直近 2 週の突破の表 (2026-12-16)。 */
    funnel?: PhaseFunnel | null;
  } | null;
  /** 明細。件数が多いカテゴリでは直近分だけが渡る (`truncated`)。 */
  fights: FightRow[];
  /** カテゴリ全体の pull 数 / クリア数 (明細が打ち切られていても正確)。 */
  totalPulls: number;
  totalClears: number;
  truncated: boolean;
  /**
   * W-33 ① (2026-09-07): 進行モデルの明示指定。`auto` のときだけ名前から
   * 推測する (8.0 の新難易度は名称未発表なので人が指定できる経路を残す)。
   */
  progressModel: ProgressModel;
  /** W-33 ① (2026-09-07): 表示用の難易度ラベル (空なら名前から推測)。 */
  difficultyLabel: string | null;
  /**
   * UI-5 (2026-09-08): URL から復元する絞り込み (`?floor=4b` / `?phase=2`)。
   * 検証していない生の文字列で、実在しない値は `logs-filter-url.ts` が
   * null に倒す。層モデルのカテゴリでは floor、絶では phase だけを見る。
   */
  initialFloorParam?: string | null;
  initialPhaseParam?: string | null;
  videoLinks: Record<string, ReportVideoLink[]>;
  failedSyncs: Array<{
    reportCode: string;
    reason: string | null;
    unassigned: boolean;
  }>;
  canEdit: boolean;
  /**
   * 手動の記録 (2026-11-08、ACT が使えなかった日の分)。日単位の要約で、数・到達・
   * 討伐・練習日数・ログ合計に足す (`@/lib/practice-log-manual` の docstring)。
   */
  manualDays?: ManualDay[];
  /** ログが欠けている日 (2026-11-08)。読めなければ null (カードを出さない)。 */
  missingDays?: MissingDaysResult | null;
  /** 練習日 → その日の日次の分析 (2026-12-25)。日の行からカードへ飛ぶリンクに使う。 */
  dailyAnalyses?: Record<string, DayAnalysis>;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const m = useMessages();
  const locale = useLocale();
  // 診断の取得記録に残った失敗理由 (日本語) を表示言語に訳す (2026-12-08 監査 RC-5)。
  const sr = useServerText();
  const [syncing, startSync] = useTransition();
  // 2026-08-30 実機報告「ノーマルのものを登録してしまった際に削除できない」。
  const [deletingCode, setDeletingCode] = useState<string | null>(null);
  const [difficultyOpen, setDifficultyOpen] = useState(false);
  const [difficultyDraft, setDifficultyDraft] = useState(
    minDifficulty === null ? "" : String(minDifficulty),
  );
  const [savingDifficulty, startSaveDifficulty] = useTransition();
  // 直近の手動同期で取得に失敗した report とその理由。失敗行はカテゴリ別の
  // ページにしか表示されず「どこで見ればいいか分からない」ため (2026-08-28
  // 実機報告)、同期を実行したその場にも表示する。
  const [lastSyncFailures, setLastSyncFailures] = useState<
    Array<{ reportCode: string; reason: string }>
  >([]);
  // URL 貼り付けインポート (unlisted の「発見」を人間側で補う導線)。
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  // 2026-09-07: 取り込んだのに出ないときの診断結果 (DB を見るだけ)。
  const [diag, setDiag] = useState<FflogsReportDiag[] | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [assignBusy, setAssignBusy] = useState(false);
  const runDiagnose = async () => {
    setDiagBusy(true);
    const r = await safeAction(diagnoseFflogsReportsAction(importText, categoryId));
    setDiagBusy(false);
    if (!r.ok) {
      toast.error(r.reason);
      return;
    }
    setDiag(r.reports);
  };
  const diagAssignable = (diag ?? []).reduce(
    (acc, d) => acc + d.fights.unassigned + d.fights.otherCategory,
    0,
  );
  // 2026-09-07: 混在レポートの後始末 — いまの分類器で pull ごとに決め直す。
  const [recatBusy, setRecatBusy] = useState(false);
  const runRecategorize = async () => {
    setRecatBusy(true);
    const r = await safeAction(recategorizeFflogsReportsAction(importText));
    setRecatBusy(false);
    if (!r.ok) {
      toast.error(r.reason);
      return;
    }
    toast.success(m.logsImport.recategorized(r.moved, r.unchanged));
    setDiag(null);
    router.refresh();
  };
  const runAssign = async () => {
    setAssignBusy(true);
    const r = await safeAction(assignFflogsReportsToCategoryAction(importText, categoryId));
    setAssignBusy(false);
    if (!r.ok) {
      toast.error(r.reason);
      return;
    }
    toast.success(m.logsImport.assigned(r.reports, r.fights));
    setDiag(null);
    setImportOpen(false);
    router.refresh();
  };
  // 2026-12-09 監査 RF-4: 除外しているレポートの一覧と解除。削除の確認は
  // 「あとで解除できる」と案内していたのに、解除する画面が無かった。
  // ダイアログを開いたときに読む (全コンテンツ共通の一覧。読めなければ出さない)。
  const [blockedReports, setBlockedReports] = useState<BlockedFflogsReport[]>([]);
  const [unblockingCode, setUnblockingCode] = useState<string | null>(null);
  const openImport = () => {
    setImportOpen(true);
    void safeAction(listBlockedFflogsReportsAction()).then((r) => {
      if (r.ok) setBlockedReports(r.reports);
    });
  };
  const onUnblockReport = async (code: string) => {
    setUnblockingCode(code);
    const r = await safeAction(unblockFflogsReportAction(code));
    setUnblockingCode(null);
    if (!r.ok) {
      toast.error(r.reason);
      return;
    }
    setBlockedReports((prev) => prev.filter((b) => b.code !== code));
    // 診断の結果に「除外リストに入っています」が残らないよう、出し直してもらう。
    setDiag(null);
    toast.success(m.logsImport.unblocked);
  };
  const [importing, setImporting] = useState(false);
  const importCodes = useMemo(
    () => extractFflogsReportCodes(importText),
    [importText],
  );

  const runImport = async () => {
    setImporting(true);
    // 2026-09-07: このコンテンツで貼った = このコンテンツのログとして取り込む。
    const result = await safeAction(importFflogsReportsAction(importText, categoryId));
    setImporting(false);
    if (!result.ok) {
      toast.error(result.reason);
      return;
    }
    setLastSyncFailures(result.failures ?? []);
    const done =
      m.logsImport.toastDone(result.codesFound - result.remaining, result.fightsUpserted) +
      (result.videosBridged > 0 ? m.logsSync.videosBridged(result.videosBridged) : "") +
      (result.failed > 0 ? m.logsSync.failedSuffix(result.failed) : "") +
      (result.detailsMissing > 0 ? m.logsSync.detailsMissingSuffix(result.detailsMissing) : "");
    router.refresh();
    if (result.remaining > 0) {
      // 2026-12-29: 時間か FFLogs の回数の上限で残った分は、夜の同期でも拾われない。貼った
      // URL を残して、続きを取り込めるようにする (まだの分から先に取りに行く)。
      toast.warning(done + m.logsImport.remainingSuffix(result.remaining, result.rateLimited));
      return;
    }
    toast.success(done);
    setImportOpen(false);
    setImportText("");
  };
  // 2026-09-07: 1 レポートに複数動画。`id` が null なら「この report に
  // 動画を 1 本追加」、非 null ならその行の編集 (オフセットは行ごと)。
  const [offsetTarget, setOffsetTarget] = useState<OffsetTarget | null>(null);

  // フェーズ (P1〜) 単位で管理するのは実質「絶」だけ (2026-08-28 指摘)。
  // 2026-09-07 (W-33 ①): カテゴリの明示指定 (`progress_model`) が
  // 名前の推測より優先される。8.0 の新難易度は名称が未発表で辞書に
  // 足せないため、admin が「フェーズ管理」を選べる経路を用意した。
  const showPhase = useMemo(
    () => resolveProgressModel(progressModel, categoryName) === "phases",
    [progressModel, categoryName],
  );
  // 絶はフェーズ (P1〜) で管理するので層マップを作らない (別コンテンツの
  // 混入で誤った「◯層」表示が付くのを防ぐ)。零式ティアのみ層モデル。
  // 零式は必ず 4 層構成: 最終層が前半/後半に分かれるティア (encounter が
  // 5 個) を「5層」と誤表示せず「4層前半/後半」に畳む (2026-08-28 指摘)。
  const floors = useMemo(
    () =>
      showPhase
        ? null
        : buildFloorMap(
            fights,
            resolveFloorCount(progressModel, categoryName),
            locale,
          ),
    [showPhase, fights, progressModel, categoryName, locale],
  );
  // クラスタ外 (同じレポートに混ざった別コンテンツの戦闘) は集計から除外。
  const tierFights = useMemo(
    () => filterToFloorCluster(fights, floors),
    [fights, floors],
  );
  // 絶のフェーズ数 (観測値)。層モデルと同じ「区間」として扱う (2026-09-03)。
  // 2026-11-08: 手動の記録の日に初めて着いたフェーズも数える (スパークラインの
  // SQL の phase_meta と同じ)。
  const phaseCount = useMemo(() => {
    if (!showPhase) return null;
    const observed = observedPhaseCount(tierFights);
    const manualMax = Math.max(
      0,
      ...manualDays.flatMap((d) => d.segments.map((s) => s.phase ?? 0)),
    );
    return manualMax > (observed ?? 0) ? manualMax : observed;
  }, [showPhase, tierFights, manualDays]);
  // 2026-10-07 C-3 (ユーザーの選択「集計だけ 1 本に」): 同じ夜を 2 人が上げた
  // ログでは同じ pull が 2 本入る。集計 (数・クリア・ワイプ原因・バッジなど) は
  // `countedFights` で 1 回だけ数え、日の振り返りには両方の行を出して数えない側に
  // 印を付ける (`fflogs-duplicate-pulls.ts` の docstring)。
  const duplicateOf = useMemo(() => duplicatePulls(tierFights), [tierFights]);
  const countedFights = useMemo(
    () =>
      duplicateOf.size === 0
        ? tierFights
        : tierFights.filter((f) => !duplicateOf.has(pullKey(f))),
    [tierFights, duplicateOf],
  );
  // 2026-11-08: 手動の記録も日単位で足す (数・到達・討伐・練習日数)。
  const summary = useMemo(
    () => summarize(tierFights, floors, showPhase, duplicateOf, manualDays),
    [tierFights, floors, showPhase, duplicateOf, manualDays],
  );
  // 手動の記録の合計 (総 pull・クリア数のタイルに足す。DB の数には入っていない)。
  const manualTotals = useMemo(
    () => ({
      pulls: manualDays.reduce((acc, d) => acc + manualDayPulls(d), 0),
      clears: manualDays.reduce(
        (acc, d) => acc + d.segments.reduce((a, s) => a + manualSegmentClears(s, floors), 0),
        0,
      ),
      logMs: manualDays.reduce((acc, d) => acc + manualDayLogMs(d), 0),
    }),
    [manualDays, floors],
  );
  // 2026-10-06: 練習日数の下に出すログの合計時間 (日数と同じ pull から)。
  // 区間の和集合なので、同じ夜の 2 本のログはもともと 1 回だけ数える
  // (数えない側のレポートの開始も入れるため、全 pull のまま渡す)。
  // 2026-11-08: 手動の記録の練習時間を足す (時刻が無いのでログの区間とは重ねない)。
  const logTotalMs = useMemo(
    () => totalLogMs(tierFights) + manualTotals.logMs,
    [tierFights, manualTotals],
  );
  // 2026-09-07 W-31: チーム実績バッジ。層クラスタ外 (別コンテンツの混入) を
  // 除いた pull を対象にする — 混ざった別コンテンツの kill が「初討伐」に
  // なると日付が狂う。明細が打ち切られている場合は「登録ログのうち」の
  // 実績になるので、バッジの title でそう明示している。
  // 2026-10-05: 零式は最終層の kill だけを「討伐」と数える (サマリーのクリア数と
  // 同じ `isClearFight`)。下の層の討伐が「初討伐」になっていた。絶は floors が
  // null なので kill のまま。
  // 2026-11-08: 手動の記録の討伐を「初討伐」の日と「討伐 N 回」に日単位で重ねる
  // (最速・ノーデスはログだけ。`practice-log-manual-merge.ts`)。
  const badges = useMemo(() => {
    const isClear = (f: FightRow) => isClearFight(f, floors);
    // 2026-11-09: 手動の記録と比べる日はログの練習日 (`fightDate`)。バッジの日
    // (`session_date` そのもの) は古い行で null になり、比べると手動の日が勝っていた。
    const clears = countedFights.filter(isClear).sort((a, b) => a.startMs - b.startMs);
    const loggedClearDates =
      clears.length > 0
        ? { first: fightDate(clears[0]!), last: fightDate(clears[clears.length - 1]!) }
        : null;
    return mergeManualBadges(
      teamBadges(countedFights, isClear),
      manualDays,
      floors,
      loggedClearDates,
    );
  }, [countedFights, floors, manualDays]);
  // バーを区切る区間数 = 層数 (零式) / フェーズ数 (絶)。
  const segmentCount = floors ? floors.floorCount : phaseCount;
  // 境目の縦線の位置 (バーの左からの %)。層は等分、絶は戦闘全体の中での実際の位置
  // (2026-12-29。フェーズの重みは同じではない。分からない境目には引かない)。
  const barMarks = useMemo(
    () =>
      floors
        ? Array.from(
            { length: Math.max(0, floors.floorCount - 1) },
            (_, i) => ((i + 1) / floors.floorCount) * 100,
          )
        : phaseBoundaries(summary.phaseScale, phaseCount),
    [floors, summary.phaseScale, phaseCount],
  );
  const totalBest = remainingLabel(
    m,
    showPhase,
    summary.bestPercentage,
    summary.bestBossPercentage,
  );
  // 死亡数の列を確保するか (1 pull も取得できていないカテゴリでは幅を取らない)。
  const anyDeaths = useMemo(
    () => tierFights.some((f) => f.deaths !== null),
    [tierFights],
  );
  // 総 pull の層 / フェーズ内訳 (2026-09-03 実機要望)。明細が打ち切られて
  // いる場合は表示中の分だけの内訳になる (タイルの sub に明記)。
  const breakdown = useMemo(
    () => pullBreakdown(countedFights, floors, showPhase, locale, manualDays),
    [countedFights, floors, showPhase, locale, manualDays],
  );
  // 2026-12-16 (調査 第 5 回): ミス注釈の「数えない」(捨て・リセット) の印が
  // 付いた pull。ワイプ原因の集計 (この下の 3 つと日ごとの上位 3 つ) からだけ
  // 外す — pull 数・討伐・トレンドには入れたまま (数そのものは事実なので)。
  // 注釈は新しい 400 件まで (`initialPullNotes.truncated`)。印の反映は再読み込みの後。
  const discardedPulls = useMemo(
    // 2026-12-23: 別のログと同じ pull の、数えない側に付けた印も数える側に効かせる。
    () => discardedPullKeys(initialPullNotes?.notes ?? [], duplicateOf),
    [initialPullNotes, duplicateOf],
  );
  const wipeCountedFights = useMemo(
    () =>
      discardedPulls.size === 0
        ? countedFights
        : countedFights.filter((f) => !discardedPulls.has(pullKey(f))),
    [countedFights, discardedPulls],
  );
  // 2026-09-06 W-1: ワイプ原因 (初死亡の技) の集計。個人名は持たない。
  // 明細が打ち切られている場合は表示中の分だけの集計 (sub に明記)。
  // 2026-12-17: 5 → 8 件 (隣のフェーズ滞在時間のカードと高さがそろい、下が空かない)。
  const wipeCauses = useMemo(
    () => wipeCauseCounts(wipeCountedFights.map((f) => f.wipe), 8, locale),
    [wipeCountedFights, locale],
  );
  const wipeCount = useMemo(
    () => wipeCountedFights.filter((f) => f.wipe !== null).length,
    [wipeCountedFights],
  );
  // 2026-12-24: 同じ数え方を練習の週 (火〜月) ごとに分けた推移。区間は零式なら層、
  // 絶なら初死亡のフェーズ (行の並びと名札に使う)。
  const wipeWeeks = useMemo(
    () =>
      wipeCauseWeeks(
        wipeCountedFights.map((f) => ({
          date: fightDate(f),
          wipe: f.wipe,
          segment: floors
            ? f.encounterId === null
              ? null
              : (floors.byEncounter.get(f.encounterId) ?? null)
            : showPhase
              ? (f.wipe?.phase ?? null)
              : null,
        })),
        locale,
      ),
    [wipeCountedFights, floors, showPhase, locale],
  );
  const wipeSegmentTag = (segment: number | null): SegmentTag | null => {
    if (segment === null) return null;
    if (!floors) return { label: phaseLabel(segment, locale), className: phaseTextToneClass(segment) };
    return {
      label: floorLabel(floors, segment, locale),
      // 4 層後半だけ色相を分ける (`floor-clear-card.tsx` と同じ扱い)。
      className:
        floorHalf(floors, segment) === "second"
          ? "text-fuchsia-200"
          : floorTextToneClass(floors.displayFloorByIndex.get(segment) ?? segment),
    };
  };
  // 絶: 初死亡が起きたフェーズの回数 (どのフェーズで崩れているか)。
  const wipePhaseCounts = useMemo(() => {
    if (!showPhase) return [] as Array<{ phase: number; count: number }>;
    const m = new Map<number, number>();
    for (const f of wipeCountedFights) {
      if (f.wipe?.phase == null) continue;
      m.set(f.wipe.phase, (m.get(f.wipe.phase) ?? 0) + 1);
    }
    return [...m.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([phase, count]) => ({ phase, count }));
  }, [wipeCountedFights, showPhase]);
  // 2026-09-06 W-2: フェーズ滞在時間の合計 (絶のみ。零式は phases が null)。
  // 全件集計が server から来ていればそれを優先する (2026-09-07: 打ち切り
  // カテゴリで「表示中の分」だけになっていた)。
  const phaseTotals = useMemo(
    () =>
      !showPhase
        ? []
        : phaseTotalsAll
          ? phaseTotalsAll.totals
          : phaseTimeTotals(countedFights.map((f) => f.phases)),
    [countedFights, showPhase, phaseTotalsAll],
  );
  // DB の総数にはクラスタ外の混入分も含まれるため、取得済み明細で判明した
  // 混入数だけ差し引く (未打ち切りなら tierFights.length と一致する)。
  // 2026-10-07 C-3: 別のログと同じ pull も差し引く (未打ち切りなら
  // countedFights.length と一致する)。クリア数 (DB の count) も同じ。
  // 2026-11-08: 手動の記録の pull / クリアを足す (DB の count はログの行だけ)。
  const shownTotalPulls =
    Math.max(0, totalPulls - (fights.length - tierFights.length) - duplicateOf.size) +
    manualTotals.pulls;
  const shownTotalClears = useMemo(
    () =>
      Math.max(
        0,
        totalClears -
          tierFights.filter((f) => duplicateOf.has(pullKey(f)) && isClearFight(f, floors))
            .length,
      ) + manualTotals.clears,
    [totalClears, tierFights, duplicateOf, floors, manualTotals],
  );
  // 動画オフセットの基準: レポートごとの「最初の pull の戦闘開始時刻」。
  // 旧基準は「レポート開始時刻」だったが、ユーザーが動画で見つけて合わせる
  // のは pull #1 の開始なので、レポート開始〜初 pull の準備時間分 (実機で
  // +40 秒) が必ずずれた (2026-08-28 報告)。基準を操作と一致させる。
  // 2026-10-02: オフセットの基準 (pull #1) は、タイトルの録画時刻から秒数を
  // 出すサーバー側と同じ関数で求める (`pullSpanByReport` の docstring)。
  const firstPullStartByReport = useMemo(() => {
    const m = new Map<string, number>();
    for (const [code, span] of pullSpanByReport(tierFights)) {
      m.set(code, span.firstStartMs);
    }
    return m;
  }, [tierFights]);
  // 631 pull / 54 日のような蓄積で縦に伸びすぎる (2026-08-28 実機報告)。
  // 到達度・振り返りとも既定は直近 10 日、トグルで全件。
  // W-11 (2026-09-07): オフセットを動画で合わせるときの基準候補。
  // 編集中のレポートの pull だけを時刻順に渡す (他のレポートの pull を
  // 基準にするとオフセットの意味が変わるため、レポートで絞る)。
  const offsetAnchors = useMemo<VideoSyncAnchor[]>(() => {
    const code = offsetTarget?.reportCode;
    if (!code) return [];
    return tierFights
      .filter((f) => f.reportCode === code)
      .sort((a, b) => a.startMs - b.startMs)
      .map((f, i) => ({ fightId: f.fightId, startMs: f.startMs, index: i + 1 }));
  }, [offsetTarget?.reportCode, tierFights]);
  const [showAllTimeline, setShowAllTimeline] = useState(false);
  const [showAllDays, setShowAllDays] = useState(false);
  // 絞り込みに出す層 / フェーズの一覧 (実データに存在するものだけ、昇順)。
  // 2026-08-30: 4層前半 / 4層後半 は別項目にする (色も分けたので、
  // 「後半だけ見たい」に応えられるようにする)。キーは層 index。
  //
  // UI-5 (2026-09-08): URL から復元する初期値の照合に要るので、フィルタの
  // state より **前** で組み立てる (`useState` の初期化関数から読む)。
  const floorChoices = useMemo(() => {
    if (!floors) return [];
    const set = new Set<number>();
    for (const f of tierFights) {
      if (f.encounterId === null) continue;
      const idx = floors.byEncounter.get(f.encounterId);
      if (idx !== undefined) set.add(idx);
    }
    return [...set]
      .sort((a, b) => a - b)
      .map((idx) => ({
        index: idx,
        label: floorLabel(floors, idx, locale),
        displayFloor: floors.displayFloorByIndex.get(idx) ?? idx,
        half: floorHalf(floors, idx),
      }));
  }, [floors, tierFights, locale]);
  // UI-5 (2026-09-08): 絶はフェーズで絞る (従来は絞り込みが無かった)。
  // 観測された `lastPhase` の集合 (幕間で終わった pull があれば、幕間も選べる)。
  const phaseChoices = useMemo(() => {
    if (!showPhase) return [];
    const set = new Set<number>();
    for (const f of tierFights) {
      if (f.lastPhase !== null && Number.isFinite(f.lastPhase)) set.add(f.lastPhase);
    }
    // 2026-11-09 (レビューで検出): 手動の記録の日にだけ着いたフェーズも選べるように
    // する (内訳・最深到達・区間数には入るのに、絞り込みでは選べなかった)。
    for (const d of manualDays) {
      for (const s of d.segments) if (s.phase !== null) set.add(s.phase);
    }
    return [...set].sort((a, b) => a - b);
  }, [showPhase, tierFights, manualDays]);

  // 2026-08-30 (Tier3-13): 層で pull を絞り込む。層チップに色が付いた
  // ので「4層だけ見たい」を安価に足せる。null = 全層 / 全フェーズ。
  //
  // UI-5 (2026-09-08): 初期値は URL (`?floor=4b` / `?phase=2`) から。実在
  // しない値は null に倒す (`logs-filter-url.ts` の docstring 参照)。
  // `useState` の初期化関数は初回レンダーでしか走らないので、あとから
  // 明細が増えても選択が勝手に戻ることはない。
  const [floorFilter, setFloorFilter] = useState<number | null>(() =>
    parseFloorParam(initialFloorParam, floorChoices),
  );
  const [phaseFilter, setPhaseFilter] = useState<number | null>(() =>
    parsePhaseParam(initialPhaseParam, phaseChoices),
  );

  /**
   * UI-5 (2026-09-08): 絞り込みを URL に反映する。
   *
   * `router.replace` ではなく **`history.replaceState`** を使う。Next の
   * ドキュメント (`linking-and-navigating` の Native History API) が
   * 「pushState / replaceState は Next の router に統合され、
   * usePathname / useSearchParams と同期する」と明記している経路で、
   * サーバーへの往復もページの再取得も起きない — この絞り込みは
   * **すでにブラウザに来ている明細**を間引くだけなので、往復させると
   * 押すたびに数百 KB を取り直すことになる。
   *
   * `push` ではなく `replace` にしているのは、フィルタが「移動」ではなく
   * 「今の画面の状態」だから。連打したぶん戻るボタンを押す羽目になるのは
   * 望ましくない (代わりに戻る / 進むでは選択が変わらない)。
   */
  const syncFilterUrl = (floor: number | null, phase: number | null) => {
    if (typeof window === "undefined") return;
    const choice = floorChoices.find((c) => c.index === floor);
    let q = withParam(
      window.location.search,
      "floor",
      choice ? floorParamValue(choice) : null,
    );
    q = withParam(q, "phase", phase === null ? null : String(phase));
    window.history.replaceState(
      null,
      "",
      window.location.pathname + (q ? `?${q}` : ""),
    );
  };
  const onPickFloor = (next: number | null) => {
    setFloorFilter(next);
    syncFilterUrl(next, null);
  };
  const onPickPhase = (next: number | null) => {
    setPhaseFilter(next);
    syncFilterUrl(null, next);
  };
  // 2026-08-30 実機要望「日時クリックで該当日のセッション振り返りに飛びたい」。
  // 対象日と「何回目の要求か」を持ち、DayRow 側は nonce の変化を見て開く
  // (同じ日を続けて押しても再度開ける)。
  // 2026-12-24: `pull` は、その日の中で光らせる pull (`pullKey`)。日だけなら null。
  const [jump, setJump] = useState<{ date: string; nonce: number; pull: string | null } | null>(
    null,
  );


  // 取り込み済みの難易度の内訳 (2026-08-30)。FFLogs の difficulty は
  // コンテンツ種別で値が変わり公開仕様が無いため、**実データを見せて**
  // admin に下限を選んでもらう。混入したノーマルは値が違うので判別できる。
  const difficultyStats = useMemo(() => {
    const m = new Map<number, { count: number; sample: string | null }>();
    for (const f of fights) {
      if (f.difficulty === null) continue;
      const cur = m.get(f.difficulty);
      if (cur) cur.count += 1;
      else m.set(f.difficulty, { count: 1, sample: f.name ?? null });
    }
    return [...m.entries()]
      .map(([difficulty, v]) => ({ difficulty, ...v }))
      .sort((a, b) => a.difficulty - b.difficulty);
  }, [fights]);

  const onDeleteReport = async (code: string) => {
    const ok = await confirm({
      title: m.logsSync.deleteConfirmTitle(code.slice(0, 8)),
      description: m.logsSync.deleteConfirmDescription,
      confirmText: m.common.delete,
      destructive: true,
    });
    if (!ok) return;
    setDeletingCode(code);
    // 第 2 引数は DB に保存される除外理由 (表示言語に依らず固定)。
    const r = await safeAction(deleteFflogsReportAction(code, "誤取り込み"));
    setDeletingCode(null);
    if (!r.ok) {
      toast.error(m.logsSync.deleteFailed(r.reason));
      return;
    }
    toast.success(m.logsSync.deleted(r.removedFights));
    router.refresh();
  };

  const timeline = useMemo(
    () => progressTimeline(summary.days, floors, phaseCount),
    [summary.days, floors, phaseCount],
  );

  // L-1 (2026-09-08 実機要望): 層ごとの初討伐 (日時 / pull 数 / 所要時間)。
  // 絶の「各フェーズへの初到達」の層版で、既存の明細 (kill / encounter_id)
  // から出せるので新しい取得は要らない。
  //
  // 明細が打ち切られている (`truncated`) ときは出さない — 明細は新しい順に
  // 切られるため、古い pull が落ちると「初討伐」も pull 数も過小になる
  // (サマリータイルの「初クリア」を truncated で伏せているのと同じ理由)。
  // 2026-11-08: 手動の記録の討伐 / pull を日単位で重ねる (`floorFirstClearsWithManual`)。
  const floorClears = useMemo<FloorClearItem[]>(() => {
    if (!floors || truncated) return [];
    const rows = floorFirstClearsWithManual(
      countedFights.flatMap((f) => {
        const index =
          f.encounterId === null ? undefined : floors.byEncounter.get(f.encounterId);
        return index === undefined
          ? []
          : [
              {
                startMs: f.startMs,
                endMs: f.endMs,
                kill: f.kill,
                floorIndex: index,
                // 2026-12-08 監査 RA-1: 練習日 (`fightDate`) で渡す。session_date
                // そのままだと古い行が null になり、手動の記録の日が初討伐に勝っていた
                sessionDate: fightDate(f),
              },
            ];
      }),
      manualDays,
      floors,
    );
    return rows.map((c) => ({
      ...c,
      label: floorLabel(floors, c.index, locale),
      displayFloor: floors.displayFloorByIndex.get(c.index) ?? c.index,
      half: floorHalf(floors, c.index),
    }));
  }, [floors, countedFights, truncated, locale, manualDays]);

  // 2026-11-08: 絶の各フェーズへの初到達にも手動の記録を日単位で重ねる。明細が
  // 打ち切られているときは重ねない (ログ側の母数が表示中の分だけになるため)。
  const phaseFirstReach = useMemo(() => {
    const base = phaseTotalsAll?.firstReach ?? [];
    if (!showPhase || truncated || manualDays.length === 0) {
      return base.map((r) => ({ ...r, manual: null }));
    }
    return phaseFirstReachesWithManual(
      base,
      countedFights.map((f) => ({
        durationMs: Math.max(0, f.endMs - f.startMs),
        date: fightDate(f),
      })),
      manualDays,
    );
  }, [phaseTotalsAll, showPhase, truncated, manualDays, countedFights]);

  // 滞在時間の取れたフェーズが 1 つでも、初到達が 2 つ目以降にあればカードを出す
  // (2026-12-23。滞在時間が 1 つも無いときは、今までどおり出さない)。
  const showPhaseCard =
    phaseTotals.length > 0 && phaseCardIds(phaseTotals, phaseFirstReach).length > 1;

  // 2026-12-17: 直近 2 週の範囲にある手動の記録の pull 数 (表の集計には入らない
  // ので、数だけ添える)。日付は `YYYY-MM-DD` どうしの文字列で比べる。
  const funnelManualPulls = useMemo(() => {
    const f = phaseTotalsAll?.funnel ?? null;
    if (!f) return 0;
    return manualDays
      .filter((d) => d.date >= f.from && d.date <= f.to)
      .reduce((acc, d) => acc + manualDayPulls(d), 0);
  }, [phaseTotalsAll, manualDays]);

  // 絞り込み適用後の日リスト。pull が 1 つも残らない日は出さない
  // (その層に挑んでいない日を空行で並べても意味が無い)。
  //
  // UI-5 (2026-09-08): **`summarize` に通し直す**。以前は `day.fights` だけ
  // 差し替えていたので、見出しの「30 pull / 戦闘 2:10 / 残 12%」は全層の値の
  // ままで、下に並ぶ 12 本の pull と食い違っていた。日の見出しは
  // `DaySummary` の集計値から描かれるので、絞った pull で作り直す必要がある。
  const filteredDays = useMemo(() => {
    const segment = floors ? floorFilter : phaseFilter;
    if (segment === null) return summary.days;
    const kept = tierFights.filter((f) =>
      floors
        ? f.encounterId !== null &&
          floors.byEncounter.get(f.encounterId) === segment
        : f.lastPhase === segment,
    );
    // 別のログと同じ pull の印は絞る前の表を渡す (絞った中だけで比べ直さない)。
    // 2026-11-08: 手動の記録もその区間の分だけに絞る。
    return summarize(
      kept,
      floors,
      showPhase,
      duplicateOf,
      filterManualToSegment(manualDays, floors, showPhase, segment),
      summary.phaseScale,
    ).days;
  }, [
    summary.days,
    summary.phaseScale,
    tierFights,
    floors,
    floorFilter,
    phaseFilter,
    showPhase,
    duplicateOf,
    manualDays,
  ]);

  // 2026-11-08: 手動の記録のダイアログ。区間の選択肢は、零式はログに出てきた層
  // (深い順)、絶は観測したフェーズ + 1 (手動の日に初めて着いたフェーズ)、どちらも
  // 「不明」を最後に置く。区間の無いコンテンツは「不明」だけ (区間の列を出さない)。
  const [manualDraft, setManualDraft] = useState<ManualDayDraft | null>(null);
  const manualChoices = useMemo<ManualSegmentChoice[]>(() => {
    const unknown: ManualSegmentChoice = {
      key: UNKNOWN_SEGMENT_KEY,
      label: m.logsManual.segmentUnknown,
      encounterId: null,
      phase: null,
    };
    if (floors) {
      return [
        ...[...floors.byEncounter.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([encounterId, idx]) => ({
            key: `e${encounterId}`,
            label: floorLabel(floors, idx, locale),
            encounterId,
            phase: null,
          })),
        unknown,
      ];
    }
    if (showPhase) {
      // 最深が幕間 (4.5) なら、次のフェーズ (P5) まで。
      const top = Math.min(MANUAL_MAX_PHASE, Math.floor(phaseCount ?? 0) + 1);
      return [
        ...Array.from({ length: top }, (_, i) => top - i).map((p) => ({
          key: `p${p}`,
          label: `P${p}`,
          encounterId: null,
          phase: p,
        })),
        unknown,
      ];
    }
    return [unknown];
  }, [floors, showPhase, phaseCount, locale, m]);
  // 既定の日付: 欠けている日のいちばん新しい日、無ければ今日 (イベントの中で決める)。
  const openNewManual = (date?: string) =>
    setManualDraft(
      newManualDraft(
        date ?? missingDays?.days[0]?.date ?? jstYmdString(new Date()),
        manualChoices,
      ),
    );

  // 2026-11-08: 練習が中止になった日 (ユーザーの選択「カードから中止にする」)。
  // スケジュールの過去ログのゴミ箱と同じ印 (自前作成式は中止 / 同期式は除外) を
  // 付けて、欠けている日と出席サマリーから外す。取り消しは設定ダイアログの欄。
  const [cancellingDate, setCancellingDate] = useState<string | null>(null);
  const cancelMissingDay = async (date: string) => {
    const ok = await confirm({
      title: m.logsMissing.cancelConfirmTitle(date),
      description: m.logsMissing.cancelConfirmDescription,
      confirmText: m.logsMissing.cancelConfirmButton,
      destructive: true,
    });
    if (!ok) return;
    setCancellingDate(date);
    const r = await safeAction(cancelMissingPracticeDayAction({ date }));
    setCancellingDate(null);
    if (!r.ok) {
      toast.error(m.logs.saveFailed(r.reason));
      return;
    }
    toast.success(m.logsMissing.toastCancelled(date));
    router.refresh();
  };

  /** いま効いている絞り込み (層 / フェーズのどちらか)。 */
  const segmentFilter = floors ? floorFilter : phaseFilter;
  const clearSegmentFilter = () => {
    setFloorFilter(null);
    setPhaseFilter(null);
    syncFilterUrl(null, null);
  };

  const jumpToDay = (date: string, pull: ShowPullDetail | null = null) => {
    const key = pull && pullKey(pull);
    // 折りたたみ中 / フィルタで隠れている日 (と pull) にも飛べるようにする。
    setShowAllDays(true);
    if (segmentFilter !== null) {
      const stillVisible = filteredDays.some(
        (d) => d.date === date && (key === null || d.fights.some((f) => pullKey(f) === key)),
      );
      if (!stillVisible) clearSegmentFilter();
    }
    setJump((cur) => ({ date, nonce: (cur?.nonce ?? 0) + 1, pull: key }));
    // 展開後にレイアウトが決まってからスクロールする。
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const target = document.getElementById(
          pull ? pullAnchorId(pull.reportCode, pull.fightId) : `log-day-${date}`,
        );
        target?.scrollIntoView({ behavior: "smooth", block: pull ? "center" : "start" });
        // 離れた所から飛んで来るので、キーボードでも続きからたどれるようにする。
        if (pull) target?.querySelector("button")?.focus({ preventScroll: true });
        // 済んだ合図は消す (絞り込みなどで行が作り直されたときに、閉じた日を開き直さない)。
        setJump(null);
      });
    });
  };
  // 2026-12-24: 「AI の分析」の根拠の pull から飛んで来る。
  const showPull = useEffectEvent((pull: ShowPullDetail) => {
    const day = summary.days.find((d) => d.fights.some((f) => pullKey(f) === pullKey(pull)));
    if (day) jumpToDay(day.date, pull);
    else toast.error(m.logs.pullNotListed(pull.fightId));
  });
  useEffect(() => onShowPull((pull) => showPull(pull)), []);

  const runSync = () => {
    startSync(async () => {
      const result = await safeAction(syncFflogsFightsAction());
      if (!result.ok) {
        toast.error(result.reason);
        return;
      }
      setLastSyncFailures(result.failures ?? []);
      // W-5 (2026-09-07): 自動発見の結果は成功トーストと別に出す。件数 0 の
      // 理由 (guild ID 未設定 / 新着なし / API エラー) を混ぜると本文が
      // 読みにくくなるうえ、設定を直す人と同期を押す人が別なことが多い。
      if (result.discovered > 0) {
        toast.success(m.logsSync.discovered(result.discovered));
      } else if (result.discoveryNote) {
        toast.warning(m.logsSync.discoveryNote(result.discoveryNote));
      }
      // W-6 (2026-09-08): 出席の自動突合。**0 / 0 のときも出す** — 参加者名が
      // Summary table のどの項目に入るかは実データでしか確かめられないので、
      // 「1 件も拾えていない」状態が画面から分かる必要がある (対応表の
      // 問題ではなく取得側の問題だと切り分けられるようにするため)。
      if (result.attendanceUnresolved > 0) {
        toast.warning(
          m.logsSync.attendanceUnresolved(
            result.attendanceMatched,
            result.attendanceUnresolvedNames.join(" / "),
          ),
        );
      } else if (result.attendanceMatched > 0) {
        toast.success(m.logsSync.attendanceMatched(result.attendanceMatched));
      }
      // 2026-10-06: 上のコメントの「0 / 0 のときも出す」は実装されておらず、
      // 名前を 1 つも読めなかったときは何も出ていなかった。取得側の問題は
      // 対応表 (ログ名) では直らないので、別の知らせとして出す。
      if (result.attendanceNoNameReports > 0) {
        toast.warning(m.logsSync.attendanceNoNames(result.attendanceNoNameReports));
      }
      toast.success(
        m.logsSync.toastDone(result.reportsFetched, result.fightsUpserted) +
          (result.reattributed > 0 ? m.logsSync.reattributed(result.reattributed) : "") +
          (result.videosBridged > 0 ? m.logsSync.videosBridged(result.videosBridged) : "") +
          (result.failed > 0 ? m.logsSync.failedSuffix(result.failed) : "") +
          // 2026-10-05: 詳細 (死亡数・ワイプ原因) を取れなかった pull があれば出す
          // (以前は黙って「同期済み」になり、解析が空のまま残った)。
          (result.detailsMissing > 0
            ? m.logsSync.detailsMissingSuffix(result.detailsMissing)
            : "") +
          // 2026-10-06: FFLogs の保管扱い (古いレポート) は取り直さないので別に出す。
          (result.detailsArchived > 0
            ? m.logsSync.detailsArchivedSuffix(result.detailsArchived)
            : "") +
          // 2026-09-07: 代替経路 (v1 / cookie) で取れたレポートにはフェーズ遷移 /
          // 死亡イベントが入らない。理由が見えるように内訳を出す。
          (result.fetchedViaFallback > 0
            ? m.logsSync.routeSuffix(result.fetchedViaV2, result.fetchedViaFallback)
            : "") +
          // 2026-09-07: 取り直しが溜まって 1 回の枠に入らないときは残件数と
          // 「もう一度押す」を明示する。
          (result.remaining > 0
            ? m.logsSync.remainingSuffix(result.remaining)
            : result.truncated
              ? m.logsSync.truncatedSuffix
              : ""),
      );
      router.refresh();
    });
  };

  const importButton = canEdit ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={openImport}
      className="gap-1.5 text-[11px] tracking-normal"
    >
      <ClipboardPaste className="h-3.5 w-3.5" aria-hidden />
      {m.logsImport.button}
    </Button>
  ) : null;

  // 2026-11-08: 手動の記録 (admin のみ。「ログを同期」と同じ権限)。
  const manualButton = canEdit ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => openNewManual()}
      className="gap-1.5 text-[11px] tracking-normal"
      title={m.logsManual.buttonTitle}
    >
      <PencilLine className="h-3.5 w-3.5" aria-hidden />
      {m.logsManual.button}
    </Button>
  ) : null;

  const manualDialog = (
    <ManualDayDialog
      draft={manualDraft}
      categoryId={categoryId}
      choices={manualChoices}
      segmentKind={floors ? "floor" : showPhase ? "phase" : null}
      onChange={setManualDraft}
      onSaved={() => {
        setManualDraft(null);
        router.refresh();
      }}
    />
  );

  const importDialog = (
    <Dialog
      open={importOpen}
      onOpenChange={(open) => {
        if (!open) setImportOpen(false);
      }}
    >
      {/* ブックマークレット手順で縦に長いので、画面高を超えたら
          ダイアログ内でスクロールさせる (2026-08-28 実機報告「縦も見切れ」)。 */}
      <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{m.logsImport.title}</DialogTitle>
          <DialogDescription>
            {m.logsImport.descA}
            <a
              href="https://www.fflogs.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="mx-1 text-[var(--neon-cyan)] underline underline-offset-2 hover:text-foreground"
            >
              {m.logsImport.descLink}
            </a>
            {m.logsImport.descB}
            <strong>{m.logsImport.descStrong}</strong>
            {m.logsImport.descC}
          </DialogDescription>
        </DialogHeader>
        {/* ブックマークレット: FFLogs の一覧ページ上で実行すると、表示中の
            全レポート URL がクリップボードに入る。fflogs.com 側 (本人の
            ブラウザセッション) で動くので unlisted / private の一覧も拾える。 */}
        <div className="flex flex-col gap-1.5 rounded-md border border-border/40 bg-secondary/15 px-3 py-2">
          <p className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase">
            {m.logsImport.bookmarkletTitle}
          </p>
          <ol className="ml-4 flex list-decimal flex-col gap-0.5 text-[11px] leading-relaxed text-muted-foreground">
            <li>{m.logsImport.step1}</li>
            <li>{m.logsImport.step2}</li>
            <li>{m.logsImport.step3}</li>
            <li>{m.logsImport.step4}</li>
          </ol>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1 w-fit gap-1.5 text-[11px] tracking-normal"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  FFLOGS_REPORT_LINKS_BOOKMARKLET,
                );
                toast.success(m.logsImport.toastCopied);
              } catch {
                toast.error(m.logsImport.toastCopyFailed);
              }
            }}
          >
            <BookMarked className="h-3.5 w-3.5" aria-hidden />
            {m.logsImport.copyBookmarklet}
          </Button>
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="import-text">{m.logsImport.pasteLabel}</Label>
          {/* Textarea 基底の field-sizing-content は内容に合わせて幅まで
              広がり、長い URL でダイアログを突き破る (2026-08-28 実機報告
              「見切れている」)。fixed に戻して幅を親に固定する。 */}
          <Textarea
            id="import-text"
            value={importText}
            rows={6}
            placeholder={m.logsImport.pastePlaceholder}
            className="max-w-full font-mono text-[11px] break-all [field-sizing:fixed]"
            onChange={(e) => setImportText(e.target.value)}
          />
          <p className="text-[11px] text-muted-foreground">
            {importCodes.length > 0
              ? m.logsImport.detected(importCodes.length)
              : m.logsImport.notDetected}
          </p>
        </div>
        {/* 2026-09-07: 診断 — 台帳と pull の保存先を見せる (FFLogs は叩かない)。
            分類器で決められないレポートは「このコンテンツに割り当て」で最終手段。 */}
        <div className="flex flex-col gap-1.5 rounded-md border border-border/40 bg-secondary/10 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {m.logsImport.diagHint}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 text-[11px] tracking-normal"
              onClick={runDiagnose}
              disabled={diagBusy || importCodes.length === 0}
            >
              {diagBusy ? m.logsImport.diagnosing : m.logsImport.diagnose}
            </Button>
          </div>
          {diag && (
            <ul className="flex flex-col gap-1.5 text-[11px] leading-relaxed">
              {diag.map((d) => (
                <li key={d.code} className="flex flex-col gap-0.5 border-t border-border/30 pt-1.5">
                  <a
                    href={`https://www.fflogs.com/reports/${encodeURIComponent(d.code)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-foreground underline underline-offset-2"
                  >
                    {d.code}
                  </a>
                  <span className="text-muted-foreground">
                    {d.blocked
                      ? m.logsImport.diagBlocked
                      : !d.ledger
                        ? m.logsImport.diagNotInLedger
                        : !d.ledger.ok
                          ? m.logsImport.diagFailed(sr(d.ledger.reason) || "?")
                          : m.logsImport.diagOk(
                              d.ledger.zoneName ?? m.logsImport.diagNone,
                              d.ledger.title ?? m.logsImport.diagNone,
                              d.ledger.categoryName ?? m.logsImport.diagNone,
                            )}
                  </span>
                  {d.fights.total > 0 && (
                    <span className="text-muted-foreground">
                      {m.logsImport.diagFights(
                        d.fights.total,
                        d.fights.inCategory,
                        d.fights.otherCategory,
                        d.fights.unassigned,
                      )}
                    </span>
                  )}
                  {d.ledger?.zoneCategoryName && (
                    <span className="text-muted-foreground">
                      {m.logsImport.diagZoneCategory(d.ledger.zoneCategoryName)}
                    </span>
                  )}
                  {d.fights.total > 0 && (
                    <span className="text-muted-foreground">
                      {m.logsImport.diagProgress(
                        d.fights.progress.kills,
                        d.fights.progress.noPercentage,
                        d.fights.progress.noPhase,
                      )}
                      {d.fights.progress.rawMin !== null &&
                      d.fights.progress.rawMax !== null
                        ? m.logsImport.diagProgressRaw(
                            d.fights.progress.rawMin,
                            d.fights.progress.rawMax,
                          )
                        : ""}
                    </span>
                  )}
                  {d.fights.progress.sessionDates.length > 0 && (
                    <span className="text-muted-foreground">
                      {m.logsImport.diagDates(
                        d.fights.progress.sessionDates.join(", "),
                      )}
                    </span>
                  )}
                  {d.fights.names.map((n) => (
                    <span key={n.name ?? ""} className="pl-2 font-mono text-[12px] text-muted-foreground/85">
                      {m.logsImport.diagName(
                        n.name ?? m.logsImport.diagUnnamed,
                        n.count,
                        n.resolvedCategoryName ?? m.logsImport.diagUnresolved,
                      )}
                      {n.difficulty !== null ? ` · difficulty ${n.difficulty}` : ""}
                      {n.encounterId !== null ? ` · encounter ${n.encounterId}` : ""}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          )}
          {diag && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-[11px] tracking-normal"
                onClick={runRecategorize}
                disabled={recatBusy}
              >
                {recatBusy
                  ? m.logsImport.recategorizeBusy
                  : m.logsImport.recategorize}
              </Button>
              {diagAssignable > 0 && (
                <Button
                  type="button"
                  size="sm"
                  className="text-[11px] tracking-normal"
                  onClick={runAssign}
                  disabled={assignBusy}
                >
                  {assignBusy
                    ? m.logsImport.assignBusy
                    : m.logsImport.assign(diagAssignable)}
                </Button>
              )}
            </div>
          )}
        </div>
        {/* 2026-12-09 監査 RF-4: 除外しているレポート。1 件も無ければ出さない。 */}
        {blockedReports.length > 0 && (
          <section
            aria-labelledby="blocked-reports-title"
            className="flex flex-col gap-1.5 rounded-md border border-border/40 bg-secondary/10 px-3 py-2"
          >
            <h3
              id="blocked-reports-title"
              className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase"
            >
              {m.logsImport.blockedTitle(blockedReports.length)}
            </h3>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {m.logsImport.blockedHint}
            </p>
            <ul className="flex flex-col text-[11px] leading-relaxed">
              {blockedReports.map((b) => (
                <li
                  key={b.code}
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-border/30 py-1.5"
                >
                  <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <a
                      href={`https://www.fflogs.com/reports/${encodeURIComponent(b.code)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono break-all text-foreground underline underline-offset-2"
                    >
                      {b.code}
                    </a>
                    <span className="text-muted-foreground">
                      {m.logsImport.blockedOn(b.blockedOn)}
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 text-[11px] tracking-normal"
                    onClick={() => onUnblockReport(b.code)}
                    disabled={unblockingCode !== null}
                    aria-label={m.logsImport.unblockLabel(b.code.slice(0, 8))}
                  >
                    {unblockingCode === b.code
                      ? m.logsImport.unblocking
                      : m.logsImport.unblock}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => setImportOpen(false)}
            disabled={importing}
          >
            {m.common.cancel}
          </Button>
          <Button
            type="button"
            onClick={runImport}
            disabled={importing || importCodes.length === 0}
          >
            {importing
              ? m.logsImport.submitBusy
              : m.logsImport.submit(Math.min(importCodes.length, 25))}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  const difficultyButton = canEdit ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => setDifficultyOpen(true)}
      className="gap-1.5 text-[11px] tracking-normal"
      title={m.logsDifficulty.buttonTitle}
    >
      <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
      {m.logsDifficulty.button}
    </Button>
  ) : null;

  const difficultyDialog = (
    <Dialog
      open={difficultyOpen}
      onOpenChange={(open) => {
        if (!open) setDifficultyOpen(false);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.logsDifficulty.title}</DialogTitle>
          <DialogDescription>
            {m.logsDifficulty.descA}
            <strong>{m.logsDifficulty.descStrong}</strong>
            {m.logsDifficulty.descB}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="rounded-md border border-border/40 bg-secondary/15 px-3 py-2">
            <p className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase">
              {m.logsDifficulty.observedTitle}
            </p>
            {difficultyStats.length === 0 ? (
              <p className="mt-1 text-[11px] text-muted-foreground">
                {m.logsDifficulty.observedEmpty}
              </p>
            ) : (
              <ul className="mt-1 flex flex-col gap-0.5">
                {difficultyStats.map((d) => (
                  <li
                    key={d.difficulty}
                    className="flex items-center gap-2 text-[11px]"
                  >
                    <span className="font-mono tabular-nums text-foreground/90">
                      {d.difficulty}
                    </span>
                    <span className="text-muted-foreground">
                      {m.logs.pulls(d.count)}
                    </span>
                    {d.sample && (
                      <span className="min-w-0 truncate text-muted-foreground/80">
                        {d.sample}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="min-difficulty">{m.logsDifficulty.minLabel}</Label>
            <Input
              id="min-difficulty"
              value={difficultyDraft}
              inputMode="numeric"
              placeholder={m.logsDifficulty.minPlaceholder}
              onChange={(e) => setDifficultyDraft(e.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">
              {m.logsDifficulty.hint}
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => setDifficultyOpen(false)}
            disabled={savingDifficulty}
          >
            {m.common.cancel}
          </Button>
          <Button
            type="button"
            disabled={savingDifficulty}
            onClick={() => {
              const trimmed = difficultyDraft.trim();
              const value = trimmed === "" ? null : Number.parseInt(trimmed, 10);
              if (value !== null && !Number.isInteger(value)) {
                toast.error(m.logsDifficulty.errNotNumber);
                return;
              }
              startSaveDifficulty(async () => {
                const r = await safeAction(setCategoryMinDifficultyAction(
                  categoryId,
                  value,
                ));
                if (!r.ok) {
                  toast.error(m.logs.saveFailed(r.reason));
                  return;
                }
                toast.success(
                  value === null
                    ? m.logsDifficulty.toastCleared
                    : m.logsDifficulty.toastSet(value),
                );
                setDifficultyOpen(false);
                router.refresh();
              });
            }}
          >
            {savingDifficulty ? m.logs.savingDots : m.common.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  const syncButton = canEdit ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={runSync}
      disabled={syncing}
      className="gap-1.5 text-[11px] tracking-normal"
    >
      <RefreshCw
        className={"h-3.5 w-3.5 " + (syncing ? "animate-spin" : "")}
        aria-hidden
      />
      {syncing ? m.logsSync.buttonBusy : m.logsSync.button}
    </Button>
  ) : null;

  const lastSyncFailuresBlock =
    lastSyncFailures.length > 0 ? (
      <section className="rounded-md border border-rose-400/35 bg-rose-400/5 px-3 py-2">
        <h3 className="font-mono text-[11px] tracking-[0.16em] text-rose-200 uppercase">
          {m.logsSync.failuresTitle(lastSyncFailures.length)}
        </h3>
        <ul className="mt-1 flex flex-col gap-1">
          {lastSyncFailures.map((f) => (
            <li
              key={f.reportCode}
              className="text-[11px] leading-relaxed text-muted-foreground"
            >
              <a
                href={`https://www.fflogs.com/reports/${encodeURIComponent(f.reportCode)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-rose-200/90 underline underline-offset-2 hover:text-rose-100"
              >
                {f.reportCode}
              </a>
              <span className="block pl-2">
                {/* 2026-12-09 監査 RI-3: 理由は日本語で保存されるので、英語表示では訳す */}
                {sr(humanizeFflogsSyncReason(f.reason))}
              </span>
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  // 2026-11-08: 手動の記録だけのコンテンツ (ティアの最初の日に ACT が使えなかった)
  // も集計を出すので、空の表示はログも手動の記録も無いときだけ。
  if (fights.length === 0 && manualDays.length === 0) {
    return (
      <div className="flex flex-col gap-3 p-3">
        <div className="flex flex-wrap justify-end gap-2">
          {manualButton}
          {importButton}
          {syncButton}
        </div>
        {importDialog}
        {manualDialog}
        {lastSyncFailuresBlock}
        <div className="flex flex-col gap-2">
          {/* 2026-09-04 実機要望「分かりにくい文章の修正」。旧文は 1 段落に
              5 文を詰め込み、しかも「割り当てられる条件」という **仕組みの説明**
              から始まっていた。ここで読む人が知りたいのは「どうすれば出るか」
              なので、押すボタンを先に書き、仕組みは括弧に落とす。 */}
          <EmptyState
            icon={Activity}
            title={m.logsEmpty.title}
            description={
              // 2026-09-06 実機指摘「若干左寄りに見える」: 中央寄せの箱の中で
              // 本文だけ text-left にしていたため、行末の余白ぶん左に寄って
              // 見えていた。見出しと同じく中央寄せに揃える。
              <span className="flex flex-col gap-2 text-center">
                <span>{m.logsEmpty.intro}</span>
                <span className="flex flex-col gap-1.5">
                  <span>
                    <strong className="font-medium text-foreground/85">
                      {m.logsEmpty.syncStrong}
                    </strong>
                    {m.logsEmpty.syncText}
                  </span>
                  <span>
                    <strong className="font-medium text-foreground/85">
                      {m.logsEmpty.importStrong}
                    </strong>
                    {m.logsEmpty.importText}
                  </span>
                </span>
                <span className="text-muted-foreground/80">
                  {m.logsEmpty.privateNote}
                </span>
              </span>
            }
          />
          <p className="text-center text-[11px] text-muted-foreground">
            {m.logsEmpty.dataSource}{" "}
            <a
              href="https://www.fflogs.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--neon-cyan)] underline underline-offset-2 hover:text-foreground"
            >
              FFLogs
            </a>
            {m.logsEmpty.analysis}
            <a
              href="https://xivanalysis.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--neon-cyan)] underline underline-offset-2 hover:text-foreground"
            >
              XIVAnalysis
            </a>
          </p>
        </div>
        {failedSyncs.length > 0 && (
          <FailedList failedSyncs={failedSyncs} />
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-[var(--neon-cyan)]" aria-hidden />
          <h2 className="font-display text-base">{m.logs.title}</h2>
          <span className="font-mono text-[11px] tracking-[0.18em] text-muted-foreground">
            {categoryName}
          </span>
          {/* W-33 ① (2026-09-07): 難易度バッジ。明示設定が無ければ名前から
              推測する (絶 / 零式)。8.0 の新難易度は名前から拾えないので、
              コンテンツ編集で入れたラベルがそのまま出る。 */}
          {(() => {
            const label = resolveDifficultyLabel(
              difficultyLabel,
              categoryName,
              locale,
            );
            if (!label) return null;
            return (
              <span
                className={
                  "rounded-sm border px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap " +
                  difficultyToneClass(label)
                }
                title={m.logs.difficultyTitle}
              >
                {label}
              </span>
            );
          })()}
        </div>
        {/* 2026-10-01 監査 U-3: 375px で右端の「ログを同期」が切れていた
            (header は折り返すが、この 3 つの並びは折り返さなかった)。 */}
        <span className="flex flex-wrap items-center justify-end gap-2">
          {difficultyButton}
          {manualButton}
          {importButton}
          {syncButton}
        </span>
        {/* スクロールで SubTabs が stuck 化したとき右端に複製されるボタン。
            2026-08-28 実機報告「ログを同期しか追従しない」— 取り込みボタンも
            同じ頻度で使うので両方を portal する。 */}
        {canEdit && (
          <MirrorActionSlot>
            <span className="flex items-center gap-1">
              {importButton}
              {syncButton}
            </span>
          </MirrorActionSlot>
        )}
      </header>

      {importDialog}
      {difficultyDialog}
      {manualDialog}

      {lastSyncFailuresBlock}

      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <StatCard
          label={m.logs.statTotalPulls}
          value={String(shownTotalPulls)}
          // 2026-11-08: 手動の記録の pull があれば「うち手動 N」を添える。
          sub={
            [
              truncated ? m.logs.statRecentShown(summary.totalPulls) : null,
              manualTotals.pulls > 0 ? m.logsManual.statIncluded(manualTotals.pulls) : null,
            ]
              .filter((s): s is string => s !== null)
              .join(" / ") || undefined
          }
          detail={
            breakdown.length > 1 ? (
              <PullBreakdownChips items={breakdown} truncated={truncated} />
            ) : undefined
          }
        />
        <StatCard
          label={m.logs.statPracticeDays}
          // 2026-10-07 C-3: 数える pull がある日だけ (別のログと同じ pull だけの日は
          // 行は出すが数えない。到達度の推移・週のまとめと同じ)。
          value={m.logs.daysValue(summary.days.filter((d) => d.pulls > 0).length)}
          // 2026-10-06 実機要望: 戦闘時間ではなくログの合計時間 (pull の間の
          // 休憩を含む)。日数と同じ pull (tierFights) から出すので、明細が
          // 打ち切られているときは「表示中の分」と添える。
          sub={
            logTotalMs > 0
              ? m.logs.statLogTotal(formatMs(logTotalMs)) +
                (truncated ? m.logs.shownOnly : "")
              : undefined
          }
          title={logTotalMs > 0 ? m.logs.statLogTotalTitle : undefined}
        />
        <StatCard
          label={m.logs.statBest}
          value={
            // クリア済みなら「残 0%」ではなく「討伐」と言い切る。
            shownTotalClears > 0
              ? m.logs.kill
              : showPhase && summary.bestPhase !== null
                ? phaseLabel(summary.bestPhase, locale)
                : floors && summary.days.length > 0
                  ? (() => {
                      const maxIdx = Math.max(
                        ...summary.days.map((d) => d.bestFloor ?? 0),
                      );
                      return maxIdx > 0 ? floorLabel(floors, maxIdx, locale) : "—";
                    })()
                  : summary.bestPercentage !== null
                    ? totalBest.full
                    : "—"
          }
          sub={
            shownTotalClears > 0
              ? undefined
              : showPhase && summary.bestPhase !== null
                ? totalBest.full
                : floors
                  ? totalBest.full
                  : undefined
          }
          title={shownTotalClears > 0 ? undefined : totalBest.title}
        />
        <StatCard
          label={floors ? m.logs.statFloorClear(floors.finalFloorLabel) : m.logs.statClear}
          value={shownTotalClears > 0 ? m.logs.clearCount(shownTotalClears) : "—"}
          sub={
            // 明細が打ち切られている場合の「初クリア」は表示範囲内の最古の
            // クリアでしかないので出さない (誤情報を作らない)。
            summary.fastestClearSeconds !== null
              ? m.logs.fastestClear(formatFightDuration(summary.fastestClearSeconds))
              : !truncated && summary.firstClearDate
                ? m.logs.firstClear(
                    // 2026-11-08: 手動の記録の討伐がログより前の日なら、その日 (時刻は
                    // 無いので練習日の正午として JST で書く)。ログなら従来どおり。
                    new Date(
                      summary.firstKill && fightDate(summary.firstKill) === summary.firstClearDate
                        ? summary.firstKill.startMs
                        : Date.parse(`${summary.firstClearDate}T12:00:00${APP_UTC_OFFSET_ISO}`),
                    ).toLocaleDateString(locale === "en" ? "en-US" : "ja-JP", {
                      timeZone: APP_TIME_ZONE,
                    }),
                  )
                : undefined
          }
          highlight={shownTotalClears > 0}
        />
      </ul>

      {/* 2026-11-08: ログが欠けている日 (開催日でどこにもログも手動の記録も無い日)。
          集計の数字が欠けていることが分かるよう、サマリーの直下に置く。
          欠けている日が無ければ何も描かない。 */}
      {missingDays && (
        <MissingDaysCard
          missing={missingDays}
          onRecord={canEdit ? (date) => openNewManual(date) : undefined}
          onCancel={canEdit ? (date) => void cancelMissingDay(date) : undefined}
          busyDate={cancellingDate}
        />
      )}

      {/* 2026-09-06 W-1 / W-2: ワイプ原因の内訳とフェーズ滞在時間。
          どちらも「PT として何で止まっているか」の指標で、個人の値は無い。
          データが 1 つも無いコンテンツでは丸ごと出さない (旧データのみの
          カテゴリで空セクションを並べない)。 */}
      {/* 2026-09-07 W-4: 進行トレンド。2 セッション未満では傾向が存在しない
          ので TrendCard 側で何も描かない。グラフライブラリは入れず
          インライン SVG で描く (bundle を増やさない)。 */}
      <TrendCard days={timeline} truncated={truncated} />

      {/* 2026-09-07 W-31: チーム実績バッジ。討伐が無いカテゴリでは何も
          出さない (空の枠が「まだ何も無い」ことだけを主張しないように)。
          個人の実績は作らない — 個人 DPS / 出席率のランキングを出さない
          方針と揃える。 */}
      <TeamBadgesCard badges={badges} />

      {/* W-7 (2026-09-08): ミス注釈の傾向 + Discord 用の振り返り。
          注釈が 1 件も無い固定ではカードごと出ない (自前で消える)。
          ワイプ原因カード (致命技ベース) と同じ問いに人の判断で答える
          位置づけなので、その直前に置く。 */}
      <PullNotesCard
        categoryName={categoryName}
        initial={initialPullNotes}
        // 2026-10-06: 行の hover に注釈の pull の日時・ティア通算の番号を出す。
        // 番号は初討伐カードと同じく、明細が打ち切られていれば出さない。
        fights={fights}
        numberedFights={truncated ? null : countedFights}
        duplicateOf={duplicateOf}
      />

      {(wipeCauses.length > 0 ||
        showPhaseCard ||
        floorClears.length > 0) && (
        <section className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {wipeCauses.length > 0 && (
            <WipeCausesCard
              causes={wipeCauses}
              wipeCount={wipeCount}
              phaseCounts={wipePhaseCounts}
              truncated={truncated}
              manualPulls={manualTotals.pulls}
            />
          )}
          {showPhaseCard && (
            <PhaseTimeCard
              totals={phaseTotals}
              firstReach={phaseFirstReach}
              truncated={truncated}
              allPulls={phaseTotalsAll?.pulls ?? null}
              totalPulls={shownTotalPulls}
              manualPulls={manualTotals.pulls}
              funnel={phaseTotalsAll?.funnel ?? null}
              funnelManualPulls={funnelManualPulls}
            />
          )}
          {/* L-1 (2026-09-08): 零式の各層の初討伐。絶で `PhaseTimeCard` が
              占める枠に置く — 「初到達まで」と同じ位置に同じ性質の情報が
              来るようにする。1 項目の実測幅と、値を足すときに何を hover へ
              退避するかは `floor-clear-card.tsx` の docstring を参照。 */}
          <FloorClearCard clears={floorClears} />
        </section>
      )}
      {wipeWeeks && (
        <WipeWeeksCard data={wipeWeeks} segmentTag={wipeSegmentTag} truncated={truncated} />
      )}

      {/* A-1: 日ごとの到達度の推移。
          バーの長さ = その日のベスト到達度 (100 − 戦闘全体の残り)。バーが右端に
          届いたらクリア、伸びていく様子がそのまま「進んでいる実感」になる。
          旧実装はバー = pull 数で「量」しか見えず、肝心の「どこまで行けたか」
          が読み取れなかった (2026-08-28 ユーザー指摘)。 */}
      <section className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="font-mono text-[11px] tracking-[0.18em] text-muted-foreground uppercase">
            {m.logs.timelineTitle}
          </h3>
          <span className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground/70">
            {m.logs.timelineLegend}
            {barMarks.length > 0 &&
              (floors ? m.logs.timelineLegendFloors : m.logs.timelineLegendPhases)}
          </span>
        </div>
        <ul className="flex flex-col gap-1">
          {[...timeline]
            .reverse()
            .slice(0, showAllTimeline ? undefined : 10)
            .map((t) => ({
              ...t,
              best: remainingLabel(m, showPhase, t.bestPercentage, t.bestBossPercentage),
            }))
            .map((t) => (
              <li key={t.date} className="flex items-center gap-1.5 sm:gap-2">
                {/* 2026-08-30: 10px の灰色一辺倒で読みにくい (実機報告) —
                    データ行は 11px に上げ、日付は foreground 寄りに。
                    日付クリックでその日のセッション振り返りへ飛ぶ。 */}
                <button
                  type="button"
                  onClick={() => jumpToDay(t.date)}
                  title={m.logs.openDayTitle(t.date)}
                  // 2026-12-21: スマホの幅では日付 (MM-DD、約 33px) の欄を 52px に。
                  // 72px のままだと決まった幅の欄の合計が 296px になり、幅 320 で
                  // 行がはみ出した (4px)。
                  className="w-[3.25rem] shrink-0 rounded text-left font-mono text-[11px] text-foreground/75 tabular-nums underline decoration-dotted underline-offset-2 transition-colors hover:text-[var(--neon-cyan)] sm:w-[4.5rem]"
                >
                  {t.date.slice(5)}
                </button>
                <span className="relative flex h-4 min-w-0 flex-1 items-center rounded-sm bg-secondary/40">
                  {/* 区間の区切り線 — 零式は層、絶はフェーズ (2026-09-03
                      実機要望「絶も P 毎に線を引いて見やすくできるか」)。
                      バーの上にも乗るよう明色 (border/60 では薄すぎた —
                      2026-08-28 指摘)。 */}
                  {barMarks.map((left, i) => (
                    <span
                      key={i}
                      className="absolute top-0 h-full w-px bg-foreground/50"
                      style={{ left: `${left}%` }}
                      aria-hidden
                    />
                  ))}
                  {/* 2026-09-06 (UI-12): バーの色は到達度を 5 段階スケール
                      (perf-tone.ts) に乗せる。記録更新の日は濃く、それ以外は
                      薄く (旧実装の cyan 濃淡の役割を引き継ぐ)。討伐 = best。 */}
                  <span
                    className={
                      "h-full rounded-sm " +
                      (t.hasClear
                        ? PERF_BAR.best
                        : t.isRecord
                          ? PERF_BAR[perfForProgress(t.progress)]
                          : PERF_BAR_SOFT[perfForProgress(t.progress)])
                    }
                    style={{ width: `${Math.max(2, t.progress)}%` }}
                    aria-hidden
                  />
                </span>
                <span
                  // 2026-12-21: 幅 360 未満だけ 80px に (104px のままだと幅 320 で
                  // バーの幅が 0 になった)。「4層後半 残 32.4%」は 80px では 2 行に
                  // 折り返すので、360 以上は 104px の 1 行のまま。
                  className="w-[6.5rem] shrink-0 text-right font-mono text-[11px] tabular-nums max-[359px]:w-[5rem]"
                  title={
                    t.hasClear
                      ? floors
                        ? m.logs.statFloorClear(floors.finalFloorLabel)
                        : m.logs.kill
                      : [m.logs.dayBestTitle, t.best.title].filter(Boolean).join(" — ")
                  }
                >
                  {/* 残% は値に応じた熱量色 (討伐 = emerald)。層ラベルは
                      層の識別色 (floorToneClass のテキスト色相当)。 */}
                  {t.hasClear ? (
                    <span className="font-medium text-emerald-300">{m.logs.kill}</span>
                  ) : (
                    <>
                      {floors && t.bestFloor !== null && (
                        // 2026-08-30 実機要望「右側の 1層 / 2層 なども層ごとに
                        // 色分けしたい」。チップの識別色と同じ色相をテキストに
                        // 当てる (背景まで付けると行が窮屈になるため文字色のみ)。
                        <span
                          className={floorTextToneClass(
                            floors.displayFloorByIndex.get(t.bestFloor) ?? null,
                          )}
                        >
                          {floorLabel(floors, t.bestFloor, locale)}{" "}
                        </span>
                      )}
                      {!floors && showPhase && t.bestPhase !== null && (
                        // 2026-09-03: 層ラベルと同じ扱いで、フェーズも識別色に。
                        <span
                          className={phaseTextToneClass(t.bestPhase)}
                        >
                          {phaseLabel(t.bestPhase, locale)}{" "}
                        </span>
                      )}
                      <span className={percentageToneClass(t.bestPercentage)}>
                        {t.best.compact}
                      </span>
                    </>
                  )}
                </span>
                <span className="w-14 shrink-0 text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                  {m.logs.pulls(t.pulls)}
                </span>
                {/* 2026-11-08: 手動の記録を含む日の印 (無い日も幅を取って縦をそろえる)。 */}
                <span
                  className="w-3 shrink-0"
                  title={t.manual ? m.logsManual.timelineMarkTitle : undefined}
                >
                  {t.manual && (
                    <PencilLine
                      className="h-3 w-3 text-amber-200/80"
                      aria-label={m.logsManual.timelineMarkTitle}
                    />
                  )}
                </span>
                {/* 2026-09-07 実機質問「右端のフラグの意味は」。読み上げ用の
                    aria しか無く hover で何も出なかったので、包む span に
                    title を付ける (lucide のアイコンは title prop を取らない)。 */}
                <span
                  className="w-3 shrink-0"
                  title={
                    t.isRecord
                      ? t.isFirstClear
                        ? m.logs.firstKillFlagTitle
                        : m.logs.recordFlagTitle
                      : undefined
                  }
                >
                  {t.isRecord && (
                    <Flag
                      className={
                        "h-3 w-3 " +
                        (t.isFirstClear
                          ? "text-emerald-300"
                          : "text-[var(--neon-cyan)]")
                      }
                      aria-label={t.isFirstClear ? m.logs.firstKillAria : m.logs.recordAria}
                    />
                  )}
                </span>
              </li>
            ))}
        </ul>
        {timeline.length > 10 && (
          <button
            type="button"
            onClick={() => setShowAllTimeline((v) => !v)}
            className="self-start rounded px-1 font-mono text-[11px] tracking-[0.12em] text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            {showAllTimeline
              ? m.logs.showRecentOnly
              : m.logs.showRemainingDays(timeline.length - 10)}
          </button>
        )}
      </section>

      {/* A-2: 日 → pull 一覧 → FFLogs / XIVAnalysis / 動画時刻。 */}
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-mono text-[11px] tracking-[0.18em] text-muted-foreground uppercase">
            {m.logs.sessionsTitle}
          </h3>
          {/* UI-5 (2026-09-08): 区間の絞り込みを 1 段のセグメントに。零式は
              層 (1..4、最終層は前半 / 後半)、絶はフェーズ (P1〜)。選択は
              URL (`?floor=4b` / `?phase=2`) に載るので、Discord に貼ると
              その状態で開く。区間が 1 つしか無いカテゴリでは
              `SegmentFilter` 側が何も描かない。 */}
          {floors ? (
            <SegmentFilter
              ariaLabel={m.logs.floorFilterAria}
              allTitle={m.logs.floorFilterAllTitle}
              value={floorFilter}
              onChange={onPickFloor}
              choices={floorChoices.map((f) => ({
                value: f.index,
                label: f.label,
                toneClass: floorToneClass(f.displayFloor, f.half),
                title: m.logs.floorFilterTitle(f.label),
              }))}
            />
          ) : (
            <SegmentFilter
              ariaLabel={m.logs.phaseFilterAria}
              allTitle={m.logs.phaseFilterAllTitle}
              value={phaseFilter}
              onChange={onPickPhase}
              choices={phaseChoices.map((p) => ({
                value: p,
                label: phaseLabel(p, locale),
                toneClass: phaseToneClass(p),
                title: m.logs.phaseFilterTitle(phaseName(p, locale)),
              }))}
            />
          )}
        </div>
        <ul className="flex flex-col gap-2">
          {filteredDays.slice(0, showAllDays ? undefined : 10).map((day) => (
            <DayRow
              key={day.date}
              day={day}
              analysis={dailyAnalyses[day.date] ?? null}
              categoryId={categoryId}
              jumpNonce={jump?.date === day.date ? jump.nonce : null}
              jumpPull={jump?.date === day.date ? jump.pull : null}
              onDeleteReport={canEdit ? onDeleteReport : undefined}
              deletingCode={deletingCode}
              videoLinks={videoLinks}
              canEdit={canEdit}
              showPhase={showPhase}
              reserveDeaths={anyDeaths}
              floors={floors}
              segmentCount={segmentCount}
              firstPullStartByReport={firstPullStartByReport}
              discardedPulls={discardedPulls}
              onEditManual={
                canEdit
                  ? (d) => {
                      // 絞り込み中の日は区間が絞られているので、元の記録から開く。
                      const full = manualDays.find((x) => x.id === d.id) ?? d;
                      setManualDraft(draftFromManualDay(full, manualChoices));
                    }
                  : undefined
              }
              onEditOffset={(reportCode, videoId) => {
                const existing =
                  videoId === null
                    ? null
                    : ((videoLinks[reportCode] ?? []).find((v) => v.id === videoId) ??
                      null);
                setOffsetTarget({
                  id: existing?.id ?? null,
                  reportCode,
                  videoUrl: existing?.videoUrl ?? "",
                  offset: String(existing?.offsetSeconds ?? 0),
                  label: existing?.label ?? "",
                });
              }}
            />
          ))}
        </ul>
        {filteredDays.length > 10 && (
          <button
            type="button"
            onClick={() => setShowAllDays((v) => !v)}
            className="self-start rounded px-1 font-mono text-[11px] tracking-[0.12em] text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            {showAllDays
              ? m.logs.showRecentOnly
              : m.logs.showRemainingDays(filteredDays.length - 10)}
          </button>
        )}
      </section>

      {failedSyncs.length > 0 && <FailedList failedSyncs={failedSyncs} />}

      <OffsetDialog
        target={offsetTarget}
        anchors={offsetAnchors}
        firstPullStartMs={
          offsetTarget
            ? (firstPullStartByReport.get(offsetTarget.reportCode) ?? null)
            : null
        }
        onChange={setOffsetTarget}
        onSaved={() => {
          setOffsetTarget(null);
          router.refresh();
        }}
      />
    </div>
  );
}
