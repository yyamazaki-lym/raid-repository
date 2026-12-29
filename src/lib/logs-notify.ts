/**
 * 練習ログのイベント検出と通知設定 (W-35)。2026-09-07。
 *
 * 同期のたびに「何が起きたか」を判定して Discord に流す。portal を見に
 * 来る動機を作るのが目的 (調査ノート第 4 回 W-35)。
 *
 * ## 種類を 3 つに絞った理由
 *
 * 調査ノートは「新レポート到着 / ベスト到達更新 / 初クリア / 軽減表・
 * マクロ更新」の 4 つを挙げているが、ここで実装するのは**同期で検出できる
 * 3 つ**だけにした:
 *
 *   - 軽減表は **Google Sheets が正** (portal はデータを持たない)。
 *     ※ 2026-10-05 追記: 公開シートの CSV を毎日ハッシュで比べればタブ単位の
 *     「更新された」は出せると分かったが、ユーザー決定で作らない (backlog F-6 の
 *     B-4 の残り)。
 *   - マクロは portal 側のデータだが、更新頻度が低い一方で保存経路すべてに
 *     フックを入れる必要があり、費用対効果が釣り合わない。
 *
 * 通知は **すべて既定 OFF**。通知過多が調査ノートのデメリット欄そのもの
 * なので、必要なものだけ管理者が ON にする形にする。
 *
 * 検証: `node scripts/check-logs-notify.mjs`
 */
import { phaseName } from "./fflogs-phase";

/** 通知の種類。`app_settings` のキーと 1:1。 */
export const LOGS_NOTIFY_KINDS = [
  /** 新しいレポートを取り込んだ。 */
  "newReport",
  /** 到達度のベストが更新された (より深いフェーズ / より低い残 HP%)。 */
  "bestUpdate",
  /** 初討伐。 */
  "firstClear",
  /**
   * 週のまとめ (2026-10-05、C-4)。同期ごとのイベントではなく週 1 回
   * (`logs-weekly-summary.ts`)。設定の並びと ON/OFF だけを共有する。
   */
  "weeklySummary",
  /**
   * 外部の AI の分析を公開した (2026-12-24)。同期ではなく、公開したときに送る
   * (`server/analysis-memo-notify.ts`)。設定の並びと ON/OFF だけを共有する。
   */
  "analysisMemo",
] as const;
export type LogsNotifyKind = (typeof LOGS_NOTIFY_KINDS)[number];

/**
 * 同期のたびに判定するイベントの種類 (`detectLogsEvents` が出すもの)。
 * 週のまとめと AI の分析は含めない — 含めると、それだけ ON のときにも同期の
 * たびに到達度の読み取りと状態の書き込みが走る。
 */
export const LOGS_EVENT_KINDS = [
  "newReport",
  "bestUpdate",
  "firstClear",
] as const satisfies ReadonlyArray<LogsNotifyKind>;

const LOGS_NOTIFY_KEY_SUFFIX: Record<LogsNotifyKind, string> = {
  newReport: "new_report",
  bestUpdate: "best_update",
  firstClear: "first_clear",
  weeklySummary: "weekly_summary",
  analysisMemo: "analysis_memo",
};

export function isLogsNotifyKind(v: unknown): v is LogsNotifyKind {
  return (
    typeof v === "string" && (LOGS_NOTIFY_KINDS as readonly string[]).includes(v)
  );
}

/**
 * `app_settings` のキー。既存の native スケジュール通知と同じ命名で並べる。
 * 値は `"true"` / `"false"` で、**未設定は false (OFF)**。
 */
export function logsNotifyKey(kind: LogsNotifyKind): string {
  return `logs_notify_${LOGS_NOTIFY_KEY_SUFFIX[kind]}`;
}

/** 未設定 / 不正値は OFF に倒す (通知は「明示的に ON」だけで飛ばす)。 */
export function parseLogsNotifyEnabled(raw: string | null | undefined): boolean {
  return (raw ?? "").trim() === "true";
}

/**
 * カテゴリの到達度スナップショット。同期の前後で比較してイベントを出す。
 *
 * `bestPercentage` は **小さいほど深い** (戦闘全体の残り)。`null` は未取得。
 */
export type LogsSnapshot = {
  /** 到達した最深フェーズ (層モデルのコンテンツでは最深 encounter の層番号)。 */
  bestPhase: number | null;
  /** その最深フェーズでの、戦闘全体の残りの最小 (%)。比べるのはこの値。 */
  bestPercentage: number | null;
  /**
   * 同じ pull の、そのフェーズのボスの残り HP (%、2026-12-29)。文面に出すだけで、
   * 前回の記録 (`fflogs_notify_state`) には持たない。取れていなければ null。
   */
  bestBossPercentage?: number | null;
  /** 同じ pull が、そのフェーズの後の幕間で終わったか (2026-12-29。文面に出すだけ)。 */
  bestIntermission?: boolean;
  /** 討伐があるか。 */
  hasClear: boolean;
};

export type LogsEvent =
  | { kind: "newReport"; reports: number }
  | {
      kind: "bestUpdate";
      /** 更新後の到達度。 */
      phase: number | null;
      percentage: number | null;
      /** そのフェーズのボスの残り HP (%)。取れていなければ null。 */
      bossPercentage: number | null;
      /** そのフェーズの後の幕間か。 */
      intermission: boolean;
      /** フェーズ自体が進んだか (残 HP% だけの更新と区別する)。 */
      phaseAdvanced: boolean;
    }
  | { kind: "firstClear" };

/**
 * 前後のスナップショットからイベントを出す (純関数)。
 *
 * 判定の順序は firstClear → bestUpdate → newReport で、UI / 通知文では
 * この順に並べる (初討伐が一番大きいニュース)。
 *
 * ベスト更新の判定:
 *   - フェーズが進んだ → 更新 (残りは比較しない)
 *   - フェーズが同じ → 戦闘全体の残りが下がったときだけ更新 (同じフェーズの中では、
 *     ボスの残り HP で比べるのと同じ順番になる)
 *   - フェーズが下がった → 更新ではない (その日の調子が悪かっただけ)
 *
 * `prev` が null (初回同期) のときは **ベスト更新を出さない** — 初めて
 * 取り込んだ全ログが「更新」として一斉に飛ぶのを避ける。
 *
 * ⚠ `prev` が null で新しいレポートが無いときも初討伐は出す (2026-10-06 に
 * 一度止めて戻した)。取り込み済みのレポートの pull が、後から作ったカテゴリへ
 * 分類し直されて初めて入る場合 (新しい tier の初日のログを先に取り込んだ等)
 * があり、止めると本物の初討伐が二度と出ない。出席の突合の取り直しで古い
 * コンテンツに触れる問題は、呼び出し側で保存済みの pull のカテゴリを渡さない
 * ことで防いでいる (`fflogs-fights.ts`)。
 */
export function detectLogsEvents(
  prev: LogsSnapshot | null,
  next: LogsSnapshot,
  newReports: number,
): LogsEvent[] {
  const out: LogsEvent[] = [];

  if (next.hasClear && !(prev?.hasClear ?? false)) {
    out.push({ kind: "firstClear" });
  }

  if (prev !== null) {
    const phaseAdvanced =
      next.bestPhase !== null &&
      (prev.bestPhase === null || next.bestPhase > prev.bestPhase);
    const samePhase =
      next.bestPhase !== null && next.bestPhase === prev.bestPhase;
    const pctImproved =
      samePhase &&
      next.bestPercentage !== null &&
      (prev.bestPercentage === null || next.bestPercentage < prev.bestPercentage);
    if (phaseAdvanced || pctImproved) {
      out.push({
        kind: "bestUpdate",
        phase: next.bestPhase,
        percentage: next.bestPercentage,
        bossPercentage: next.bestBossPercentage ?? null,
        intermission: next.bestIntermission === true,
        phaseAdvanced,
      });
    }
  }

  if (newReports > 0) {
    out.push({ kind: "newReport", reports: newReports });
  }
  return out;
}

/**
 * 通知本文を組む (純関数)。
 *
 * `<t:unix:R>` などの Discord 記法は使わない — 練習ログのイベントは「いつ」
 * より「何が」が主題で、相対時刻を付けると読み手が時刻に目を取られる。
 * リンクは呼び出し側が組んだ URL をそのまま埋める。
 */
export function formatLogsNotifyMessage(input: {
  categoryName: string;
  events: ReadonlyArray<LogsEvent>;
  /** 練習ログへの絶対 URL (空なら省略)。 */
  url?: string | null;
}): string {
  const lines: string[] = [];
  for (const e of input.events) {
    if (e.kind === "firstClear") {
      lines.push(`🏆 **${input.categoryName}** を初討伐しました!`);
    } else if (e.kind === "bestUpdate") {
      const where = e.phase !== null ? phaseName(e.intermission ? e.phase + 0.5 : e.phase) : null;
      // フェーズと並べるのは、FFLogs の画面と同じ「そのフェーズのボスの残り HP」。
      // 取れていなければ戦闘全体の残りだと分かるように書く (2026-12-29)。
      const pct =
        e.phase !== null && e.bossPercentage != null
          ? `残り ${formatPercent(e.bossPercentage)}%`
          : e.percentage === null
            ? null
            : e.phase !== null && e.phase > 0
              ? `全体の残り ${formatPercent(e.percentage)}%`
              : `残り ${formatPercent(e.percentage)}%`;
      const detail = [where, pct].filter(Boolean).join(" / ");
      lines.push(
        e.phaseAdvanced
          ? `📈 **${input.categoryName}** の到達フェーズが更新されました${detail ? ` (${detail})` : ""}`
          : `📈 **${input.categoryName}** のベスト到達が更新されました${detail ? ` (${detail})` : ""}`,
      );
    } else {
      lines.push(
        `🆕 **${input.categoryName}** の練習ログに新しいレポートを ${e.reports} 件取り込みました`,
      );
    }
  }
  if (input.url) lines.push(input.url);
  return lines.join("\n");
}

/** 残 HP% の表示 (小数 2 桁まで、末尾の 0 は落とす)。 */
function formatPercent(v: number): string {
  const rounded = Math.round(v * 100) / 100;
  return String(rounded);
}
