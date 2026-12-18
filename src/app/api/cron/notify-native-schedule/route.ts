import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { dispatchNoonNotifyForToday } from "@/lib/server/native-schedule-discord";
import { assertCronAuth } from "@/lib/server/cron-auth";
import { recordCronRun } from "@/lib/server/cron-status";

/**
 * native スケジュールの DECISION セッションを Discord 通知する route
 * (TODO #2 phase 4, 2026-05-08)。
 *
 * 発火元は Vercel Cron ではなく **Supabase pg_cron**
 * (`supabase/schema.sql` Section 13 の `notify-native-schedule-hourly`、
 * 毎時 0 分 UTC = JST 毎時 0 分発火、`pg_net.http_get` で本 route を叩く)。
 * Vercel Hobby cron が sub-daily 限定のため毎時発火を pg_cron に逃がしている。
 *
 * 当日通知の目標時刻は `app_settings.native_schedule_discord_notify_hour`
 * (default 12 = 12:00 JST)。目標時より前は 0 投稿で early return し、目標時
 * 以降は当日のうち毎時やり直す (2026-06-24 から。送れた予定は
 * `last_notified_at` で二度送らない。実効の目標時は 20 時で頭打ち)。
 *
 * Authorization は `assertCronAuth` (src/lib/server/cron-auth.ts) に集約。
 * `Authorization: Bearer ${CRON_SECRET}` (pg_cron が vault から取得) で通過。
 * `x-vercel-cron` ヘッダだけで通るのは Vercel の preview のデプロイだけ
 * (本番は Bearer が必須)。
 *
 * `app_settings.native_schedule_discord_notify_enabled='false'` の
 * ときは早期 return (`{ ok: true, skipped: "disabled" }`) で Discord 投稿 0。
 *
 * 2026-12-18 (監査 RG-5): スケジュールの方式が自前作成式でないとき (同期式・
 * 使わない) は何も送らず、自動処理の記録に `mode not native` を残す。方式を
 * 読めなかったときは失敗として記録する (`dispatchNoonNotifyForToday`)。
 *
 * 2.x (2026-06-09): maxDuration を 60 → 300 に揃える (1 投稿あたりは軽量
 * だが、対象セッション数 × Discord API レイテンシで稀にスパイクする)。
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const denied = assertCronAuth(req, "cron/notify-native-schedule");
  if (denied) return denied;

  const result = await dispatchNoonNotifyForToday();
  if (!result.ok) {
    await recordCronRun("notify-native-schedule", "error", result.reason);
    return NextResponse.json({ error: result.reason }, { status: 503 });
  }
  // 毎時呼ばれ、通知時刻以外の回は投稿 0 (= skipped)。
  // 2026-12-18 (RG-5): 方式が自前作成式でないときは理由 (`mode not native`) も残す
  // (設定の「自動処理」で、方式で止めているのか送る予定が無いだけなのかが分かる)。
  await recordCronRun(
    "notify-native-schedule",
    result.posted > 0 ? "ok" : "skipped",
    result.skippedReason,
  );
  return NextResponse.json({
    ok: true,
    posted: result.posted,
    skipped: result.skipped,
  });
}
