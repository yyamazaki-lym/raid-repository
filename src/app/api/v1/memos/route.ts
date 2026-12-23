import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { apiError, authorizeApiKey } from "@/lib/server/api-keys";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { MEMO_PER_DATE_LIMIT, MEMO_TOTAL_CHARS_LIMIT, MEMO_TOTAL_LIMIT } from "@/lib/memo-permissions";
import { parsePageParams } from "@/lib/read-api-input";
import { listMemos } from "@/lib/server/read-api";
import { findScheduleDate } from "@/lib/server/read-api-schedule";
import { readApiRoute } from "@/lib/server/read-api-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/v1/memos — スケジュール日付メモを 1 件追加する (write:memo)。
 *
 * `schedule_session_memos` へ、service role で DB の関数
 * (`add_schedule_memo_from_api`) を通して足す。所有者 (`author_user_id`) はキー所有者の Discord ID、
 * 表示名 (`author_name`) はキーの label (連携先名)。編集・削除は
 * 既存 UI の所有者モデルに従う (本人が UI から消せる)。
 * レート制限は認可側のキー単位制限 (120/分) を共有する。
 * MCP には書き込みツールを出さない (REST のみ)。
 *
 * body: { raw_date: string, body: string }
 *   raw_date はメモを紐付ける日付キー (例 "2026/12/20(日) 21:00~23:00")。
 *   rawDate でも受け付ける。長さ制限は DB CHECK と同じ
 *   (body 4000 字 / raw_date 64 字、制御文字不可)。
 *
 * 2026-12-23:
 * - **スケジュールにある日付キーだけ**を受ける (無ければ 400)。どの予定にも無い
 *   日付のメモは画面に出ず、誰も消せないまま溜まる
 * - 画面と同じ上限 (1 日付 10 件・1 人 300 件・合計 20 万字) に当たったら 409。
 *   直接 INSERT していた間は、総数の上限が掛かっていなかった
 */

const BODY_MAX = 4000;
const RAW_DATE_MAX = 64;
const AUTHOR_NAME_MAX = 100;
// 制御文字 (改行・タブは body では許可するので raw_date / author_name 用)。
const CONTROL_RE = /[\u0000-\u001F\u007F]/;

export async function POST(req: NextRequest) {
  const auth = await authorizeApiKey(req, "write:memo");
  if (!auth.ok) return auth.response;

  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return apiError(400, "bad_request", "JSON body required");
  }
  if (typeof parsed !== "object" || parsed === null) {
    return apiError(400, "bad_request", "JSON object required");
  }
  const payload = parsed as Record<string, unknown>;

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

  let found: Awaited<ReturnType<typeof findScheduleDate>>;
  try {
    found = await findScheduleDate(rawDate);
  } catch (err) {
    console.error("[api-memos] 予定を確かめられない:", err);
    found = "unavailable";
  }
  if (found === "missing") {
    return apiError(400, "unknown_date", "raw_date does not match any session in the schedule (see GET /api/v1/schedule)");
  }
  if (found === "unavailable") {
    return apiError(503, "unavailable", "could not read the schedule; try again later");
  }

  const { data: created, error } = await createSupabaseServiceRoleClient().rpc("add_schedule_memo_from_api", {
    p_raw_date: rawDate,
    p_body: body,
    p_author_name: authorName,
    p_author_user_id: auth.principal.ownerDiscordId,
  });
  if (error?.message?.includes("memo_limit_per_date")) {
    return apiError(409, "limit_reached", `at most ${MEMO_PER_DATE_LIMIT} memos per session for one owner`);
  }
  if (error?.message?.includes("memo_limit_total")) {
    return apiError(
      409,
      "limit_reached",
      `at most ${MEMO_TOTAL_LIMIT} memos (${MEMO_TOTAL_CHARS_LIMIT} characters in total) for one owner`,
    );
  }
  const row = created as Record<string, unknown> | null;
  if (error || !row?.id) {
    console.error("[api-memos] メモを足せない:", error?.message ?? "no row");
    return apiError(500, "internal", "memo insert failed");
  }
  // 作った人の Discord ID は返さない。
  const data = {
    id: row.id,
    raw_date: row.raw_date,
    body: row.body,
    author_name: row.author_name,
    created_at: row.created_at,
  };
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
