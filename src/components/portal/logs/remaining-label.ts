/**
 * 練習ログ: 「残◯%」の文言 (2026-12-29)。
 *
 * 絶はフェーズ (P5) と並べて出すので、FFLogs の画面と同じ「そのフェーズのボスの残り HP」。
 * 戦闘全体の残りは hover に添える。取れていない pull は「全体◯%」と書き分ける
 * (`shownRemaining`)。日の見出し・pull の行・箱列・到達度の推移・最深到達の欄が同じ
 * 決め方になるように、ここだけで決める。
 */
import { formatPercentage, shownRemaining } from "@/lib/fflogs-progress";
import type { Messages } from "@/lib/i18n/messages";

export function remainingLabel(
  m: Messages,
  /** フェーズで管理するコンテンツ (絶) か。 */
  showPhase: boolean,
  /** 戦闘全体の残り (%)。 */
  whole: number | null,
  /** そのフェーズのボスの残り HP (%)。 */
  boss: number | null,
): { compact: string; full: string; title: string | undefined } {
  const shown = shownRemaining(showPhase, whole, boss);
  const pct = formatPercentage(shown.pct);
  if (shown.whole) {
    return {
      compact: m.logs.hpLeftWholeCompact(pct),
      full: m.logs.hpLeftWhole(pct),
      title: m.logs.hpLeftWholeTitle,
    };
  }
  return {
    compact: m.logs.hpLeftCompact(pct),
    full: m.logs.hpLeft(pct),
    title:
      showPhase && shown.pct !== null && whole !== null
        ? m.logs.hpLeftBossTitle(formatPercentage(whole))
        : undefined,
  };
}
