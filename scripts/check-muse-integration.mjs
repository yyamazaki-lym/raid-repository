// 外部連携 (REST API + MCP) の静的検査。
// - /api/v1/* は原則 GET のみで readApiRoute を通ること。
//   例外は memos (POST: write:memo 認可 + GET: read:docs) と
//   videos/tags (POST / DELETE: write:videos 認可) のみ
// - videos / docs はそれぞれ read:videos / read:docs スコープで守られること
// - MCP ツールに書き込み系の名前が無いこと
// - API キー表の SQL がハッシュ保存 + 権限剥奪になっていること
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// URL の pathname は Windows で「/D:/…」になり、join すると「D:\D:\…」で落ちる。
const root = fileURLToPath(new URL("..", import.meta.url));
let failures = 0;
const check = (label, ok) => {
  if (!ok) {
    failures += 1;
    console.error(`NG: ${label}`);
  }
};

const v1Dir = join(root, "src/app/api/v1");
for (const entry of readdirSync(v1Dir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const src = readFileSync(join(v1Dir, entry.name, "route.ts"), "utf8");
  if (entry.name === "memos") {
    // 唯一の書き込み経路。POST は write:memo、GET は read:docs 認可を必須にする。
    check("memos: POST+GET のみ", /export async function POST/.test(src) && /export const GET/.test(src) && !/export (const|async function) (PUT|PATCH|DELETE)/.test(src));
    check("memos: write:memo 認可", src.includes('authorizeApiKey(req, "write:memo")'));
    check("memos: GET は read:docs", src.includes('readApiRoute("read:docs"'));
    continue;
  }
  if (entry.name === "videos") {
    check("videos: read:videos スコープ", src.includes('readApiRoute("read:videos"'));
  }
  if (entry.name === "docs") {
    check("docs: read:docs スコープ", src.includes('readApiRoute("read:docs"'));
  }
  check(`${entry.name}: GET のみ`, /export const GET/.test(src) && !/export (const|async function) (POST|PUT|PATCH|DELETE)/.test(src));
  check(`${entry.name}: readApiRoute 経由`, src.includes("readApiRoute("));
}

// videos/tags は動画タグの書き込み経路。POST / DELETE のみで、
// どちらも write:videos 認可を必須にする (GET 等は出さない)。
{
  const src = readFileSync(join(v1Dir, "videos", "tags", "route.ts"), "utf8");
  check(
    "videos/tags: POST+DELETE のみ",
    /export async function POST/.test(src) &&
      /export async function DELETE/.test(src) &&
      !/export (const|async function) (GET|PUT|PATCH)/.test(src),
  );
  check("videos/tags: write:videos 認可", src.includes('authorizeApiKey(req, "write:videos")'));
}

const mcp = readFileSync(join(root, "src/app/api/mcp/route.ts"), "utf8");
check("mcp: 認可を通る", mcp.includes("authorizeReadApi"));
check("mcp: list_videos ツール", mcp.includes('name: "list_videos"') && mcp.includes('scope: "read:videos"'));
check("mcp: search_docs ツール", mcp.includes('name: "search_docs"') && mcp.includes('scope: "read:docs"'));
check("mcp: 書き込み系ツールなし", !/name: "(create|update|delete|set|add|remove)_/.test(mcp));

const sql = readFileSync(join(root, "supabase/muse-integration.sql"), "utf8");
check("sql: ハッシュ保存", sql.includes("key_hash"));
check("sql: 権限剥奪", sql.includes("REVOKE ALL ON TABLE public.api_keys"));
check("sql: RLS 有効", sql.includes("ENABLE ROW LEVEL SECURITY"));

const apiKeys = readFileSync(join(root, "src/lib/server/api-keys.ts"), "utf8");
check("api-keys: write スコープ定義", apiKeys.includes('WRITE_SCOPES = ["write:memo", "write:videos"]'));
check("api-keys: read:videos 定義", apiKeys.includes('"read:videos"'));
check("api-keys: read:docs 定義", apiKeys.includes('"read:docs"'));
check("api-keys: 既定発行は読み取りのみ", apiKeys.includes("input.scopes ?? [...READ_SCOPES]"));

const proxy = readFileSync(join(root, "src/proxy.ts"), "utf8");
check("proxy: /api/v1/ 公開前段", proxy.includes('"/api/v1/"'));
check("proxy: rate limit", proxy.includes('scope: "api-v1"'));

if (failures > 0) {
  console.error(`check-muse-integration: ${failures} failure(s)`);
  process.exit(1);
}
console.log("check-muse-integration: ok");
