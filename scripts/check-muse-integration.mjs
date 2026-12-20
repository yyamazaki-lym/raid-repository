// Muse 連携 (読み取り専用 API + MCP) の静的検査。
// - /api/v1/* は GET のみで、認可ヘルパを通っていること
// - MCP ツールに書き込み系の名前が無いこと
// - API キー表の SQL がハッシュ保存 + 権限剥奪になっていること
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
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
  check(`${entry.name}: GET のみ`, /export const GET/.test(src) && !/export (const|async function) (POST|PUT|PATCH|DELETE)/.test(src));
  check(`${entry.name}: readApiRoute 経由`, src.includes("readApiRoute("));
}

const mcp = readFileSync(join(root, "src/app/api/mcp/route.ts"), "utf8");
check("mcp: 認可を通る", mcp.includes("authorizeReadApi"));
check("mcp: 書き込み系ツールなし", !/name: "(create|update|delete|set|add|remove)_/.test(mcp));

const sql = readFileSync(join(root, "supabase/muse-integration.sql"), "utf8");
check("sql: ハッシュ保存", sql.includes("key_hash"));
check("sql: 権限剥奪", sql.includes("REVOKE ALL ON TABLE public.api_keys"));
check("sql: RLS 有効", sql.includes("ENABLE ROW LEVEL SECURITY"));

const proxy = readFileSync(join(root, "src/proxy.ts"), "utf8");
check("proxy: /api/v1/ 公開前段", proxy.includes('"/api/v1/"'));
check("proxy: rate limit", proxy.includes('scope: "api-v1"'));

if (failures > 0) {
  console.error(`check-muse-integration: ${failures} failure(s)`);
  process.exit(1);
}
console.log("check-muse-integration: ok");
