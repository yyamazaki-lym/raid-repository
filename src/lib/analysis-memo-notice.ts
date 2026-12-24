/**
 * 分析メモを公開したことを Discord に知らせる文と、知らせるかの判定 (2026-12-24、純関数)。
 *
 * 載せるのは題名・要約・練習ログへのリンクだけ (項目と根拠は画面で読む)。文は外の AI が
 * 書いたものなので、**文字としてだけ**出す: メンション・Markdown・リンクのどれも
 * 効かなくする。押せるリンクは、ポータルの側で組んだ練習ログの URL だけ。
 *
 * `@/` を import しない (scripts/check-analysis-memos.mjs が実物を動かす)。
 */
import type { AnalysisMemoPeriod } from "./analysis-memo";
import {
  escapeDiscordMarkdown,
  neutralizeLinks,
  neutralizeMentions,
  toSingleLine,
} from "./discord-text";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * 対象の期間の終わりから、この日数までのものだけを知らせる。過去の週をまとめて
 * 送ったときに、何週分もの投稿が並ばないように。週次は終わった翌朝に届き、承認を
 * 挟む設定でも、次の週次が届くまでは入る長さ。
 */
export const NOTICE_MAX_AGE_DAYS = 7;

/** `todayJst` は今日 (JST の `YYYY-MM-DD`)。 */
export function isRecentPeriod(period: AnalysisMemoPeriod, todayJst: string): boolean {
  const oldest = new Date(Date.parse(`${todayJst}T00:00:00Z`) - NOTICE_MAX_AGE_DAYS * DAY_MS);
  return period.to >= oldest.toISOString().slice(0, 10);
}

/** 行の途中に入る文を、文字としてだけ出す。 */
function plain(s: string): string {
  return escapeDiscordMarkdown(neutralizeLinks(neutralizeMentions(toSingleLine(s))));
}

/** 改行を残す文。行頭でだけ効く記号 (見出し・引用・箇条書き・小さい文字) も文字にする。 */
function plainLines(s: string): string {
  return s
    .split("\n")
    .map((line) => plain(line).replace(/^[#>-]/, "\\$&"))
    .filter((line) => line !== "")
    .join("\n");
}

export function formatAnalysisMemoNotice(input: {
  categoryName: string;
  weekly: boolean;
  period: AnalysisMemoPeriod;
  title: string;
  summary: string;
  /** 練習ログへの絶対 URL (無ければ省く)。 */
  url: string | null;
}): string {
  const { from, to } = input.period;
  const when = `${input.weekly ? "週次" : "日次"} ${from === to ? from : `${from}〜${to}`}`;
  return [
    `🧭 **${plain(input.categoryName)}** の AI の分析 (${when})`,
    `**${plain(input.title)}**`,
    plainLines(input.summary),
    ...(input.url ? [input.url] : []),
  ].join("\n");
}
