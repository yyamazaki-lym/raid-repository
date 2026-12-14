import { NextResponse, type NextRequest } from "next/server";
import { requireDiscordMember } from "@/lib/server/auth";
import { appendClientError } from "@/lib/server/client-error-log";
import {
  CLIENT_ERROR_BODY_MAX_BYTES,
  sanitizeClientErrorReport,
  type ClientErrorEntry,
} from "@/lib/client-error-report";

/**
 * POST /api/client-error — 画面のエラーの記録 (2026-12-14)。
 *
 * エラー画面 (`(portal)/error.tsx`) が出たときに、ブラウザが 1 回送る。
 * 何を残すか・残さないかは `src/lib/client-error-report.ts`。
 *
 * Server Action にしなかった理由: 配信の切り替わりの途中 (古い画面 × 新しい
 * サーバー) では、古い画面の Server Action の ID が新しいサーバーに無く、
 * いちばん残したい場面で記録が落ちる。Route Handler の URL は版をまたいで同じ。
 *
 * 守り:
 * - 送れるのはポータルを開ける人だけ (`proxy.ts` の gate + ここでも
 *   `requireDiscordMember()`)。公開デモは匿名のゲストも送れる (デモで出た
 *   エラーも残したい) が、DB には書かない (保存先は Upstash)
 * - 回数は `proxy.ts` の `RATE_LIMIT_RULES` (`/api/client-error`: IP ごとに
 *   10 回 / 60 秒)。残る件数は保存先が新しい順 30 件に切る
 * - 別のサイトからの送信は断る (`Origin` が自分のホストでない要求)
 * - 本文は 16KB まで。中身は型・長さ・件数を決め直してから残す
 *   (`sanitizeClientErrorReport`)。誰が送ったかは残さない
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

function reply(status: number): NextResponse {
  return new NextResponse(null, { status, headers: NO_STORE });
}

/** `Origin` があるなら、自分のホストと同じであること (無い要求は通す)。 */
function isSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return host !== null && new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  // proxy.ts の matcher に依存しない defense-in-depth (`/api/page-title` と同じ)。
  // 非メンバーは redirect() が throw されるので、ここから先へは進めない。
  await requireDiscordMember();
  if (!isSameOrigin(req)) return reply(403);

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > CLIENT_ERROR_BODY_MAX_BYTES) return reply(413);
  let text: string;
  try {
    text = await req.text();
  } catch {
    return reply(400);
  }
  if (Buffer.byteLength(text, "utf8") > CLIENT_ERROR_BODY_MAX_BYTES) return reply(413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return reply(400);
  }
  const report = sanitizeClientErrorReport(body);
  if (!report) return reply(400);

  const entry: ClientErrorEntry = {
    ...report,
    at: new Date().toISOString(),
    // `next.config.ts` の `deploymentId` と同じ切り方 (先頭 12 文字)。
    serverBuild: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || null,
  };
  // runtime logs にも 1 行残す (保存先に書けなかったときの手がかり)。
  console.error("[client-error]", JSON.stringify(entry));
  const stored = await appendClientError(entry);
  return reply(stored ? 204 : 202);
}
