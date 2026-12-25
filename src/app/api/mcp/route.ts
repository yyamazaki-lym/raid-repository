import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import {
  authorizeApiKey,
  authorizeReadApi,
  type ApiKeyPrincipal,
  type ReadScope,
} from "@/lib/server/api-keys";
import { ReadApiInputError, dateArg, stringArg } from "@/lib/read-api-input";
import {
  getLootHistory,
  getMitigationSheet,
  getProgressSummary,
  listCategories,
  listMemos,
  listPracticeSessions,
  listPulls,
  listVideos,
  searchDocs,
} from "@/lib/server/read-api";
import { getSchedule } from "@/lib/server/read-api-schedule";
import { clientErrorText } from "@/lib/server/api-error-text";

/**
 * Muse 連携 MCP サーバー (Streamable HTTP の最小実装)。
 *
 * 公式 MCP SDK は追加依存とバンドル増を避けるため使わず、JSON-RPC 2.0 の
 * `initialize` / `ping` / `tools/list` / `tools/call` のみを実装する。
 * 1 回の要求に複数のメッセージを入れる「まとめ送り」(配列) も受ける — 名乗っている
 * 版 (2025-03-26) の仕様で、受け取りが必須 (2026-12-25)。
 * 認可は REST API と同じ Bearer API キー + 読み取り専用スコープ。
 * ツールは全て読み取り専用で、書き込み系は定義しない。
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ToolDef = {
  name: string;
  description: string;
  scope: ReadScope;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, principal: ApiKeyPrincipal) => Promise<unknown>;
};

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

const TOOLS: ToolDef[] = [
  {
    name: "list_categories",
    description: "コンテンツ (カテゴリ) 一覧を返す",
    scope: "read:practice",
    inputSchema: { type: "object", properties: {} },
    run: async (_args, principal) => listCategories(principal.ownerRoles),
  },
  {
    name: "list_practice_sessions",
    description: "練習セッション一覧 (日付×カテゴリ集計: pulls/kills/到達フェーズ/残HP)",
    scope: "read:practice",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "開始日 YYYY-MM-DD" },
        to: { type: "string", description: "終了日 YYYY-MM-DD" },
        category: { type: "string", description: "カテゴリ slug" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
    },
    run: async (args, principal) =>
      listPracticeSessions({
        from: dateArg(args, "from"),
        to: dateArg(args, "to"),
        categorySlug: stringArg(args, "category"),
        viewerRoles: principal.ownerRoles,
        page: {
          limit: Math.min(200, Math.max(1, Math.floor(num(args.limit, 50)))),
          offset: Math.max(0, Math.floor(num(args.offset, 0))),
        },
      }),
  },
  {
    name: "get_progress_summary",
    description: "カテゴリ別攻略進捗サマリー (セッション数/pulls/kills/最深到達/直近セッション)",
    scope: "read:practice",
    inputSchema: {
      type: "object",
      properties: { category: { type: "string", description: "カテゴリ slug (省略で全件)" } },
    },
    run: async (args, principal) =>
      getProgressSummary(stringArg(args, "category"), principal.ownerRoles),
  },
  {
    name: "list_pulls",
    description:
      "pull ごとの練習ログ (1 行 = 1 pull、新しい順: 開始時刻/戦闘時間/到達フェーズ/残HP/PT合計DPS/死亡の時系列 (ジョブと致命技)/フェーズの切り替わり/チーム共有のミス注釈 (キーに read:docs もあるときだけ。無ければ null)。プレイヤー名と個人の注釈は含まない。duplicateOf が付いた行は別のログと同じ pull、otherContent が true の行は同じレポートに混ざった別のコンテンツの pull で、どちらも集計には数えない)",
    scope: "read:practice",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "カテゴリ slug" },
        date: { type: "string", description: "練習日 YYYY-MM-DD (1 日だけ。from/to より優先)" },
        from: { type: "string", description: "開始日 YYYY-MM-DD" },
        to: { type: "string", description: "終了日 YYYY-MM-DD" },
        limit: { type: "number", description: "既定 50、最大 200" },
        offset: { type: "number" },
      },
    },
    run: async (args, principal) =>
      listPulls({
        categorySlug: stringArg(args, "category"),
        date: dateArg(args, "date"),
        from: dateArg(args, "from"),
        to: dateArg(args, "to"),
        viewerRoles: principal.ownerRoles,
        page: {
          limit: Math.min(200, Math.max(1, Math.floor(num(args.limit, 50)))),
          offset: Math.max(0, Math.floor(num(args.offset, 0))),
        },
        // 注釈は read:docs の範囲。この道具は read:practice で呼べるので、
        // read:docs もあるキーにだけ付ける (search_docs の pullNotes と同じ扱い)。
        includeTeamNotes: principal.scopes.includes("read:docs"),
      }),
  },
  {
    name: "get_schedule",
    description:
      "これからの予定と出席 (sessions) と、過去の開催日と出欠 (pastSessions。同期式のときだけ)。境目は日本時間の今日 0:00",
    scope: "read:schedule",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "開始日 YYYY-MM-DD (既定は日本時間の今日)" },
        days: { type: "number", description: "何日先まで (既定30)" },
      },
    },
    run: async (args) =>
      getSchedule({ from: dateArg(args, "from"), days: num(args.days, 30) }),
  },
  {
    name: "get_mitigation_sheet",
    description: "軽減表 (フェーズごとの軽減エントリ)",
    scope: "read:mitigation",
    inputSchema: {
      type: "object",
      properties: { category: { type: "string", description: "カテゴリ slug" } },
    },
    run: async (args, principal) =>
      getMitigationSheet(stringArg(args, "category"), principal.ownerRoles),
  },
  {
    name: "get_loot_history",
    description: "ロット履歴 (アイテムごとの優先・取得状況)",
    scope: "read:loot",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "カテゴリ slug" },
        status: { type: "string", description: "次優先/辞退/取得済/未定" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
    },
    run: async (args, principal) =>
      getLootHistory({
        categorySlug: stringArg(args, "category"),
        status: stringArg(args, "status"),
        viewerRoles: principal.ownerRoles,
        page: {
          limit: Math.min(200, Math.max(1, Math.floor(num(args.limit, 50)))),
          offset: Math.max(0, Math.floor(num(args.offset, 0))),
        },
      }),
  },
  {
    name: "list_videos",
    description:
      "動画集積の一覧・検索 (タグ/お気に入り/検索語/ログ対応 reportVideos つき。kind 省略時は video のみ、all で全 kind。isRead はキー所有者本人の既読)",
    scope: "read:videos",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "カテゴリ slug" },
        kind: { type: "string", description: "video/strategy/image/gphoto/all (既定 video)" },
        tag: { type: "string", description: "タグ名 (完全一致)" },
        favorite: { type: "boolean", description: "お気に入りのみ" },
        q: { type: "string", description: "タイトル・説明・URL の部分一致" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
    },
    run: async (args, principal) =>
      listVideos({
        categorySlug: stringArg(args, "category"),
        kind: stringArg(args, "kind"),
        tag: stringArg(args, "tag"),
        favorite: typeof args.favorite === "boolean" ? args.favorite : null,
        q: stringArg(args, "q"),
        ownerDiscordId: principal.ownerDiscordId,
        viewerRoles: principal.ownerRoles,
        page: {
          limit: Math.min(200, Math.max(1, Math.floor(num(args.limit, 50)))),
          offset: Math.max(0, Math.floor(num(args.offset, 0))),
        },
      }),
  },
  {
    name: "search_docs",
    description:
      "攻略ドキュメントの本文検索と、チーム共有 pull 注釈・日付メモの検索 (個人注釈と Discord ID は含まない)",
    scope: "read:docs",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "カテゴリ slug" },
        q: { type: "string", description: "検索語 (部分一致)" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
    },
    run: async (args, principal) => {
      const q = stringArg(args, "q");
      const page = {
        limit: Math.min(200, Math.max(1, Math.floor(num(args.limit, 50)))),
        offset: Math.max(0, Math.floor(num(args.offset, 0))),
      };
      const [docs, memos] = await Promise.all([
        searchDocs({
          categorySlug: stringArg(args, "category"),
          q,
          page,
          viewerRoles: principal.ownerRoles,
        }),
        listMemos({ q, page: { limit: 20, offset: 0 } }),
      ]);
      return { ...docs, memos: memos.memos, memosTotal: memos.total };
    },
  },
];

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

/** 1 回のまとめ送りで受けるメッセージの数。道具の呼び出しは順に動かすので、長く待たせない数にする。 */
const MAX_BATCH = 20;

function rpcResult(id: JsonRpcRequest["id"], result: unknown) {
  return NextResponse.json(
    { jsonrpc: "2.0", id: id ?? null, result },
    { headers: { "Cache-Control": "no-store" } },
  );
}

function rpcError(id: JsonRpcRequest["id"], code: number, message: string, status = 200) {
  return NextResponse.json(
    { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** 返事の要らないメッセージだけのときの答え (本文なし)。 */
const accepted = () => new NextResponse(null, { status: 202 });

/** メッセージの形をしているか (`null`・数値・文字列・配列は違う)。 */
const isMessage = (v: unknown): v is JsonRpcRequest =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** 返事をしないメッセージか (通知と、こちらから頼んでいない「答え」)。 */
function needsNoReply(message: JsonRpcRequest): boolean {
  if (typeof message.method === "string") return message.method.startsWith("notifications/");
  return "result" in message || "error" in message;
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return rpcError(null, -32700, "parse error", 400);
  }
  if (Array.isArray(body)) return answerBatch(req, body);
  if (!isMessage(body)) return rpcError(null, -32600, "invalid request", 400);
  return needsNoReply(body) ? accepted() : answerRequest(req, body);
}

/**
 * まとめ送り。1 つずつ順に答え、返事を配列で返す。
 *
 * - 先にキーを確かめる (キーの無い相手の配列は動かさない)。キーそのものの失敗は、
 *   単体のときと同じ応答を返す
 * - 1 つが断られても、残りは動かす (範囲の外の道具・回数の上限は、その 1 つの
 *   失敗として返す)。回数の上限には、道具の呼び出し 1 つずつが数えられる
 * - `id` の無いメッセージには返事をしない (配列の中では、どれへの返事か分からない)
 */
async function answerBatch(req: NextRequest, messages: unknown[]) {
  if (messages.length === 0) return rpcError(null, -32600, "invalid request: empty batch", 400);
  if (messages.length > MAX_BATCH) {
    return rpcError(null, -32600, `invalid request: up to ${MAX_BATCH} messages in a batch`, 400);
  }
  const auth = await authorizeApiKey(req, null);
  if (!auth.ok) return auth.response;
  const replies: unknown[] = [];
  for (const message of messages) {
    if (!isMessage(message)) {
      replies.push(await rpcError(null, -32600, "invalid request").json());
      continue;
    }
    if (needsNoReply(message) || message.id === undefined) continue;
    // 仕様で、接続の始まりはまとめに入れられない。
    const response =
      message.method === "initialize"
        ? rpcError(message.id, -32600, "initialize must not be part of a batch")
        : await answerRequest(req, message);
    const reply = (await response.json()) as { jsonrpc?: string; error?: { message?: string } };
    // 認可の失敗は REST と同じ形で返ってくるので、この 1 つの失敗に直す。
    replies.push(
      reply.jsonrpc
        ? reply
        : await rpcError(message.id, -32000, reply.error?.message ?? "request refused").json(),
    );
  }
  if (replies.length === 0) return accepted();
  return NextResponse.json(replies, { headers: { "Cache-Control": "no-store" } });
}

/** 返事の要るメッセージ 1 つに答える。 */
async function answerRequest(req: NextRequest, { id, method, params }: JsonRpcRequest) {
  if (method === "initialize") {
    // 認証は tools/call 時にも行うが、接続時点で無効キーを弾く。
    // スコープは問わない (read:videos のみのキーでも接続できる)。
    const auth = await authorizeApiKey(req, null);
    if (!auth.ok) return auth.response;
    return rpcResult(id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "raid-repository", version: "1.0.0" },
    });
  }
  if (method === "ping") return rpcResult(id, {});
  if (method === "tools/list") {
    const auth = await authorizeApiKey(req, null);
    if (!auth.ok) return auth.response;
    return rpcResult(id, {
      tools: TOOLS.filter((t) => auth.principal.scopes.includes(t.scope)).map(
        ({ name, description, inputSchema }) => ({ name, description, inputSchema }),
      ),
    });
  }
  if (method === "tools/call") {
    const name = typeof params?.name === "string" && params.name ? params.name : null;
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) return rpcError(id, -32602, `unknown tool: ${name ?? ""}`);
    const auth = await authorizeReadApi(req, tool.scope);
    if (!auth.ok) return auth.response;
    const args =
      params?.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      const data = await tool.run(args, auth.principal);
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(data) }],
        structuredContent: { data },
        isError: false,
      });
    } catch (err) {
      // 引数の誤り (日付の形など)。絞り込みを外した結果を返さない。
      if (err instanceof ReadApiInputError) return rpcError(id, -32602, err.message);
      return rpcResult(id, {
        content: [{ type: "text", text: clientErrorText(`mcp ${tool.name}`, err) }],
        isError: true,
      });
    }
  }
  return rpcError(id, -32601, `method not found: ${method ?? ""}`);
}

/** SSE ストリームは提供しない (ステートレス運用)。 */
export async function GET() {
  return rpcError(null, -32000, "method not allowed", 405);
}
