import "server-only";
import { timingSafeEqual } from "node:crypto";
import { after, NextResponse, type NextRequest } from "next/server";
import {
  cronJobFromRouteLabel,
  shouldRecordCronAuthFailure,
  type CronAuthFailureKind,
} from "@/lib/cron-status";
import { recordCronAuthFailure } from "./cron-status";

/**
 * タイミング攻撃耐性のある文字列比較。
 *
 * 素の `a === b` は先頭から 1 文字ずつ短絡比較するため、理論上は応答時間差
 * から secret を 1 文字ずつ推測されうる。`timingSafeEqual` は同長 Buffer 同士を
 * 定数時間で比較する。長さが異なる場合は即 false を返す (長さの差はタイミング
 * 非依存で漏れるが、secret の長さ自体は低機微なので許容)。
 */
function timingSafeStringEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

/**
 * 弾いた呼び出しを、応答の後で記録に残す (2026-12-14、監査 RJ-5)。
 *
 * 合言葉を付けてきたのに合わない呼び出し (= 呼び出し側の設定が古い) と、
 * サーバーに CRON_SECRET が無い場合だけを残す (条件は
 * `shouldRecordCronAuthFailure`)。**届いたヘッダの中身は渡さない** — 渡すのは
 * 「Bearer の形だったか」の真偽だけ。記録は `after()` に予約し、401 / 503 の
 * 応答は待たせない。要求の外 (検査など) で呼ばれて予約できないときは、
 * 記録をあきらめて認証の結果だけを返す。
 */
function noteRefusedCall(
  routeLabel: string,
  kind: CronAuthFailureKind,
  bearer: boolean,
  vercelCron: boolean,
): void {
  const job = cronJobFromRouteLabel(routeLabel);
  if (!job || !shouldRecordCronAuthFailure({ kind, bearer, vercelCron })) return;
  try {
    after(() => recordCronAuthFailure(job, { kind, bearer }));
  } catch {
    // 予約できない環境では記録しない (認証の判定には関係しない)。
  }
}

/**
 * Vercel Cron entrypoint 用の認証ヘルパ (2.x, 2026-06-09)。
 *
 * 旧設計では `/api/cron/*` の各 route が「`CRON_SECRET` trim →
 * `Authorization: Bearer` 比較 → `x-vercel-cron` ヘッダ確認」を独立に
 * 書いており、1 箇所だけ check 抜け / typo が混入してもレビューで
 * 気付きづらかった。ここに 1 本化することで cron 認証は本ファイルだけ
 * 見ればよくなる。
 *
 * 認証の判定:
 *   - 環境変数 `CRON_SECRET` が未設定 → 503 を返す (deploy ミス検知)
 *   - `Authorization: Bearer ${CRON_SECRET}` ヘッダが一致 → 通過
 *   - `x-vercel-cron` ヘッダ存在 → **Vercel の preview (VERCEL_ENV='preview' かつ
 *     NODE_ENV='production') でのみ** 通過 (Dashboard "Run" / preview 検証用)。
 *     本番・Vercel 以外・ローカルの dev では Bearer を必須にする (2026-10-07 に
 *     「本番以外」から許可リスト型へ、2026-10-08 にローカルの dev を除外)。
 *     `x-vercel-cron` はヘッダ存在のみで通るため「Vercel が外部リクエストの
 *     x-vercel-* を edge で剥がす」というプラットフォーム挙動への単一依存に
 *     なる。Vercel は `CRON_SECRET` 設定時に scheduled cron へ Bearer を自動
 *     付与する (本プロジェクトは設定済 = 未設定なら上で 503) ので、本番の 3
 *     cron は Bearer 経路で通る。非 Vercel デプロイ / 将来のプラットフォーム
 *     挙動変更で `x-vercel-cron: 1` を付けるだけの起動を防ぐための fail-safe。
 *   - いずれも満たさない → 401 を返す
 *
 * `routeLabel` はログ識別用の短い名前 (例 "cron/discord")。
 *
 * 使い方:
 *   export async function GET(req: NextRequest) {
 *     const denied = assertCronAuth(req, "cron/discord");
 *     if (denied) return denied;
 *     // ...本処理
 *   }
 *
 * -------------------------------------------------------------------
 * 全 cron スケジュール表 (TODO #13, 2.x — 1 箇所集約):
 *
 * | route                              | schedule (UTC)  | JST    | 発火元    | 設定ファイル            |
 * | ---------------------------------- | --------------- | ------ | --------- | ----------------------- |
 * | /api/cron/import-discord           | `0 16 * * *`    | 01:00  | Vercel    | vercel.json             |
 * | /api/cron/snapshot-schedule        | `50 12 * * *`   | 21:50  | Vercel    | vercel.json             |
 * | /api/cron/fflogs-sync              | `0 19 * * *`    | 04:00  | Vercel    | vercel.json             |
 * | /api/cron/notify-native-schedule   | `0 * * * *`     | 毎時00 | pg_cron   | supabase/schema.sql §13 |
 * | /api/cron/attendance-reminder      | `0 * * * *`     | 毎時00 | pg_cron   | supabase/schema.sql §13 |
 *
 * (2026-12-09: attendance-reminder がこの表から漏れていた。5 本の名前は
 * `src/lib/cron-status.ts` の `CRON_JOBS` と同じ。)
 *
 * Vercel Hobby plan は cron 頻度 sub-daily (= 日 1 回以下) に限定されるため、
 * 毎時発火が必要な notify-native-schedule と attendance-reminder は Supabase
 * pg_cron 経由で起動。pg_cron 側は `pg_net.http_get` で各 route を
 * `Authorization: Bearer ${CRON_SECRET}` 付きで叩く (`CRON_SECRET` は Supabase
 * vault に登録、運用前提は schema.sql §13 参照)。
 *
 * notify-native-schedule route 内では `app_settings.native_schedule_discord_notify_hour`
 * (default 12 JST) と現在時刻を比較し、**目標時より前**は早期 return。目標時
 * **以降**は当日のうち毎時やり直す (2026-06-24 から。二重送信は
 * `last_notified_at` で止める。実効の目標時は 20 時で頭打ち —
 * `native-schedule-discord.ts` の `dispatchNoonNotifyForToday`)。
 *
 * fflogs-sync route は `app_settings.fflogs_cron_enabled='false'` で skip
 * (未設定 / 'true' は実行)。OAuth token 失敗時は 200 で silent skip
 * (「5xx を返すと Vercel cron が再試行する」という当時の前提による。再試行が
 * 実際に起きるかは確かめていない。ほかの 4 本は失敗で 503 を返す)。
 * -------------------------------------------------------------------
 */
export function assertCronAuth(
  req: NextRequest,
  routeLabel: string,
): NextResponse | null {
  const secret = process.env.CRON_SECRET?.trim();
  const authHeader = req.headers.get("authorization");
  const isVercelCron = req.headers.get("x-vercel-cron") !== null;
  const hasBearerScheme = authHeader?.startsWith("Bearer ") ?? false;
  if (!secret) {
    console.warn(`[${routeLabel}] CRON_SECRET not configured`);
    noteRefusedCall(routeLabel, "not-configured", hasBearerScheme, isVercelCron);
    return NextResponse.json({ error: "not configured" }, { status: 503 });
  }

  const expected = `Bearer ${secret}`;
  const headerOk =
    authHeader !== null &&
    (timingSafeStringEqual(authHeader, expected) ||
      timingSafeStringEqual(authHeader.trim(), expected));
  // x-vercel-cron ヘッダ単独通過は Vercel の preview に限定 (Dashboard "Run" /
  // preview 検証用)。本番は Bearer 必須にしてプラットフォーム単一依存を断つ。
  // 2026-10-07 セキュリティ精査: 以前は「production 以外なら許す」だったため、
  // `VERCEL_ENV` が無い環境 (Vercel 以外での `next start`・ローカルの dev) では
  // ヘッダを付けるだけで cron が service role で動いた。許可リスト型にする
  // (ローカルで試すときは `Authorization: Bearer <CRON_SECRET>` を付ける)。
  // 2026-10-08: `NODE_ENV === "production"` も条件にする。`vercel env pull` で
  // 作った `.env.local` には `VERCEL_ENV="preview"` が入り、`next dev` はそれを
  // process.env に読むので、ローカルの dev でもヘッダだけで通っていた。Vercel の
  // preview のデプロイは本番ビルド (NODE_ENV=production) で動き、`next dev` は
  // development なので、これで Vercel の preview だけに絞れる。
  const allowHeaderOnly =
    isVercelCron &&
    process.env.VERCEL_ENV === "preview" &&
    process.env.NODE_ENV === "production";

  if (!headerOk && !allowHeaderOnly) {
    // 詳細は本体ログにのみ吐く (response body には載せない)。
    // 2026-10-16 セキュリティ精査: 届いた値の先頭をログに残さない (以前は
    // `slice(0, 14)` = "Bearer " + secret の先頭 7 文字が平文で残っていた。
    // 古い / ローテーション前の secret や惜しい不一致のとき本物の一部になる)。
    console.warn(
      `[${routeLabel}] auth failed`,
      JSON.stringify({
        receivedHeaderLength: authHeader?.length ?? 0,
        receivedBearerScheme: hasBearerScheme,
        expectedSecretLength: secret.length,
        hasVercelCronHeader: isVercelCron,
      }),
    );
    noteRefusedCall(routeLabel, "unauthorized", hasBearerScheme, isVercelCron);
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  return null;
}
