import "server-only";
import { after } from "next/server";
import { storedAnalysisMemoPeriod } from "@/lib/analysis-memo";
import { formatAnalysisMemoNotice, isRecentPeriod } from "@/lib/analysis-memo-notice";
import { jstYmdString } from "@/lib/jst-date";
import { logsNotifyKey, parseLogsNotifyEnabled } from "@/lib/logs-notify";
import { readAppSettingStrict } from "@/lib/supabase/app-settings";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { NOTIFY_CHANNEL_KEY, postToDiscord } from "./logs-notify";

/**
 * 分析メモを公開したときの Discord への投稿 (2026-12-24)。**既定 OFF**
 * (設定 → 練習ログの通知)。投稿先は、練習ログのほかの通知と同じチャンネル。
 *
 * 呼ぶのは公開した所の 2 つだけ (届いた分析の自動の公開・管理者の承認)。文と、
 * 知らせる期間の判定は純関数 (`src/lib/analysis-memo-notice.ts`)。
 *
 * ON でも知らせないもの:
 *
 * - 同じ対象 (日・週) を前に公開している (出し直しのたびに流さない)
 * - 対象の期間が 1 週間より前 (過去の分をまとめて送ったとき)
 * - 見られる人をロールで限ったコンテンツ (チャンネルにはその人たち以外もいる)
 */

/**
 * 応答を返した後で知らせる。Discord が遅い・答えないことで、分析の受け取りや承認を
 * 待たせない。失敗しても投げない (公開は済んでいる)。
 */
export function announceAnalysisMemo(id: string): void {
  try {
    after(() => postAnalysisMemoNotice(id));
  } catch (err) {
    // 要求の外 (検査など) では予約できない。
    console.warn("[analysis-memo-notify] 予約できない:", err);
  }
}

export type AnalysisMemoNoticeResult =
  | "posted"
  | "off"
  | "no_channel"
  | "not_published"
  | "old"
  | "republished"
  | "restricted"
  | "failed";

export async function postAnalysisMemoNotice(id: string): Promise<AnalysisMemoNoticeResult> {
  try {
    const result = await post(id);
    // ON なのに出なかった理由は残す (OFF は毎回なので残さない)。
    if (result !== "posted" && result !== "off") {
      console.warn("[analysis-memo-notify] 投稿しない:", result);
    }
    return result;
  } catch (err) {
    console.warn("[analysis-memo-notify] 投稿できない:", err);
    return "failed";
  }
}

async function post(id: string): Promise<AnalysisMemoNoticeResult> {
  const setting = await readAppSettingStrict(logsNotifyKey("analysisMemo"));
  // 読めないときは送らない (通知は「明示的に ON」のときだけ)。
  if (!setting.ok) throw new Error("setting unreadable");
  if (!parseLogsNotifyEnabled(setting.value)) return "off";

  const db = createSupabaseServiceRoleClient();
  const { data: memo, error } = await db
    .from("analysis_memos")
    .select("category_id, kind, subject_key, status, title, summary")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  // 知らせる前に取り下げられた・消された。
  if (!memo || memo.status !== "approved") return "not_published";
  const period = storedAnalysisMemoPeriod(memo.kind, memo.subject_key);
  if (!period || !isRecentPeriod(period, jstYmdString(new Date()))) return "old";

  const [before, category] = await Promise.all([
    db
      .from("analysis_memos")
      .select("id")
      .eq("category_id", memo.category_id)
      .eq("kind", memo.kind)
      .eq("subject_key", memo.subject_key)
      // 却下したものは公開していない。
      .in("archived_reason", ["replaced", "withdrawn"])
      .limit(1),
    db.from("categories").select("name, slug, required_role_ids").eq("id", memo.category_id).maybeSingle(),
  ]);
  if (before.error || category.error) throw new Error((before.error ?? category.error)!.message);
  if ((before.data ?? []).length > 0) return "republished";
  if (!category.data) return "not_published";
  if (((category.data.required_role_ids as string[] | null) ?? []).length > 0) return "restricted";

  const channel = await readAppSettingStrict(NOTIFY_CHANNEL_KEY);
  if (!channel.ok) throw new Error("channel setting unreadable");
  const botToken = process.env.DISCORD_BOT_TOKEN?.trim();
  const channelId = (channel.value ?? "").trim();
  if (!botToken || !channelId) return "no_channel";

  const base = (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim().replace(/\/+$/, "");
  const posted = await postToDiscord({
    botToken,
    channelId,
    content: formatAnalysisMemoNotice({
      categoryName: category.data.name as string,
      weekly: memo.kind === "weekly",
      period,
      title: memo.title,
      summary: memo.summary,
      url: base ? `${base}/category/${encodeURIComponent(category.data.slug as string)}/logs` : null,
    }),
  });
  if (!posted.ok) throw new Error(posted.reason);
  return "posted";
}
