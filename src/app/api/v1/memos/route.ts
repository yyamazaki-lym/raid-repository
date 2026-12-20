import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { apiError, authorizeApiKey } from "@/lib/server/api-keys";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { readApiRoute } from "@/lib/server/read-api-route";
import { listMemos, parsePageParams } from "@/lib/server/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/v1/memos — スケジュール日付メモを 1 件追加する (write:memo)。
 *
 * 外部連携で唯一の書き込み。`schedule_session_memos` へ service role で
 * INSERT する。所有者 (`author_user_id`) はキー所有者の Discord ID、
 * 表示名 (`author_name`) はキーの label (連携先名)。編集・削除は
 * 既存 UI の所有者モデルに従う (本人が UI から消せる)。
 * レート制限は認可側のキー単位制限 (120/分) を共有する。
 * MCP には書き込みツールを出さない (REST のみ)。
 *
 * body: { raw_date: string, body: string }
 *   raw_date はメモを紐付ける日付キー (例 "2026/12/20(日) 21:00~23:00")。
 *   rawDate でも受け付ける。長さ制限は DB CHECK と同じ
 *   (body 4000 字 / raw_date 64 字、制御文字不可)。
 */

const BODY_MAX = 4000;
const RAW_DATE_MAX = 64;
const AUTHOR_NAME_MAX = 100;
// 制御文字 (改行・タブは body では許可するので raw_date / author_name 用)。
const CONTROL_RE = /[\u0000-\u001F\u007F]/;

export async function POST(req: NextRequest) {
  const auth = await authorizeApiKey(req, "write:memo");
  if (!auth.ok) return auth.response;

  let payload: Record<string, unknown>;
  try {
    payload = (await req.json()) as Record<string, unknown>;
  } catch {
    return apiError(400, "bad_request", "JSON body required");
  }

  const rawDateRaw = payload.raw_date ?? payload.rawDate;
  const rawDate = typeof rawDateRaw === "string" ? rawDateRaw.trim() : "";
  if (!rawDate || rawDate.length > RAW_DATE_MAX || CONTROL_RE.test(rawDate)) {
    return apiError(400, "bad_request", "raw_date is required (max 64 chars, no control chars)");
  }
  const body = typeof payload.body === "string" ? payload.body.trim() : "";
  if (!body || body.length > BODY_MAX) {
    return apiError(400, "bad_request", `body is required (max ${BODY_MAX} chars)`);
  }

  const authorName =
    auth.principal.label.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, AUTHOR_NAME_MAX) ||
    "外部連携";

  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("schedule_session_memos")
    .insert({
      raw_date: rawDate,
      body,
      author_name: authorName,
      author_user_id: auth.principal.ownerDiscordId,
    })
    .select("id, raw_date, body, author_name, created_at")
    .single();
  if (error || !data) {
    return apiError(500, "internal", error?.message ?? "memo insert failed");
  }
  return NextResponse.json(
    { data },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * GET /api/v1/memos?q=&limit=&offset= — 日付メモの直近分・検索 (read:docs)。
 * author_name は返すが author_user_id (Discord ID) は返さない。
 */
export const GET = readApiRoute("read:docs", async (req: NextRequest) => {
  const params = req.nextUrl.searchParams;
  return listMemos({ q: params.get("q"), page: parsePageParams(params) });
});
