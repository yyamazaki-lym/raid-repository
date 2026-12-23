// 外部連携 (REST API + MCP) の静的検査。
// - /api/v1/* は原則 GET のみで readApiRoute を通ること。
//   例外は memos (POST: write:memo 認可 + GET: read:docs)、
//   analysis-memos (POST: write:analysis 認可 + GET: read:docs)、
//   videos/tags (POST / DELETE: write:videos 認可) のみ
// - 分析メモの公開を、外部連携の側から選べないこと (決めるのはポータルの設定と確かめ)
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
    // 書き込み経路。POST は write:memo、GET は read:docs 認可を必須にする。
    check("memos: POST+GET のみ", /export async function POST/.test(src) && /export const GET/.test(src) && !/export (const|async function) (PUT|PATCH|DELETE)/.test(src));
    check("memos: write:memo 認可", src.includes('authorizeApiKey(req, "write:memo")'));
    check("memos: GET は read:docs", src.includes('readApiRoute("read:docs"'));
    continue;
  }
  if (entry.name === "analysis-memos") {
    // 分析メモの下書き (2026-12-23)。動かした結果は check-api-access.mjs。
    check("analysis-memos: POST+GET のみ", /export async function POST/.test(src) && /export const GET/.test(src) && !/export (const|async function) (PUT|PATCH|DELETE)/.test(src));
    check("analysis-memos: write:analysis 認可", src.includes('authorizeApiKey(req, "write:analysis")'));
    check("analysis-memos: GET は read:docs", src.includes('readApiRoute("read:docs"'));
    const store = readFileSync(join(root, "src/lib/server/analysis-memos.ts"), "utf8");
    check(
      "analysis-memos: 外部連携から呼ぶ側に、承認・更新・削除を直に書いていない",
      !/rpc\("approve_analysis_memo"|\.from\([^)]*\)\s*\.(insert|update|upsert|delete)\(/.test(src + store) &&
        !/from "[^"]*analysis-memo-actions"/.test(src + store),
    );
    // 公開は 1 か所だけ。設定を読めたときに限り、承認の関数を呼ぶ前に確かめを終える。
    // 動かした結果は check-api-access.mjs。
    const auto = readFileSync(join(root, "src/lib/server/analysis-memo-auto-publish.ts"), "utf8");
    const at = (text) => auto.indexOf(text);
    check(
      "analysis-memos: 自動の公開は、設定 → 名前 → 前の却下の順に確かめてから",
      at("await readAppSettingStrict(ANALYSIS_MEMO_APPROVAL_KEY)") > 0 &&
        at("if (!setting.ok) return hold(") > at("await readAppSettingStrict(") &&
        at("input.names === null || input.names.length > 0") > at("if (!setting.ok) return hold(") &&
        at('rpc("approve_analysis_memo"') > at('archived_reason === "rejected"') &&
        !/\.(insert|update|upsert|delete)\(/.test(auto),
    );
    continue;
  }
  if (entry.name === "videos") {
    check("videos: read:videos スコープ", src.includes('readApiRoute("read:videos"'));
  }
  if (entry.name === "docs") {
    check("docs: read:docs スコープ", src.includes('readApiRoute("read:docs"'));
  }
  if (entry.name === "pulls") {
    // pull ごとの読み取り (2026-12-22)。返す中身は check-api-pulls.mjs が動かして確かめる。
    check("pulls: read:practice スコープ", src.includes('readApiRoute("read:practice"'));
    // チームの注釈は read:docs の範囲 (docs の pullNotes)。read:practice だけのキーには付けない。
    check(
      "pulls: 注釈は read:docs もあるキーだけ",
      src.includes('includeTeamNotes: principal.scopes.includes("read:docs"),') &&
        !/includeTeamNotes:\s*true/.test(src),
    );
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
check("mcp: list_pulls ツール", mcp.includes('name: "list_pulls"') && mcp.includes("listPulls({"));
check(
  "mcp: list_pulls の注釈は read:docs もあるキーだけ",
  mcp.includes('includeTeamNotes: principal.scopes.includes("read:docs"),') &&
    !/includeTeamNotes:\s*true/.test(mcp),
);
check("mcp: 書き込み系ツールなし", !/name: "(create|update|delete|set|add|remove)_/.test(mcp));

// pull ごとの読み取りは、個人の注釈と ID を返さない (2026-12-22)。
// 書き方だけをここで見る。動かした結果は check-api-pulls.mjs。
{
  const readApi = readFileSync(join(root, "src/lib/server/read-api.ts"), "utf8").replace(/\r\n/g, "\n");
  const start = readApi.indexOf("async function teamNotesForPulls(");
  const end = readApi.indexOf("async function pullChecksForCategories(");
  const notes = start >= 0 && end > start ? readApi.slice(start, end) : "";
  check("read-api: pull の注釈はチームの帰属で絞る", notes.includes('.eq("scope", "team")'));
  check(
    "read-api: 注釈を読む範囲が無いときは注釈の表を読まない",
    readApi.includes("input.includeTeamNotes ? teamNotesForPulls(reportCodes, fightIds) : null,"),
  );
  check(
    "read-api: pull の注釈で ID の列を選ばない",
    notes.includes('.select("report_code, fight_id, tag, note")') &&
      !/discord_user_id|created_by_id/.test(notes),
  );
  const columns = /const PULL_COLUMNS =\s*"([^"]+)"/.exec(readApi)?.[1] ?? "";
  check(
    "read-api: pull で選ぶ列に ID・名前の列が無い",
    columns !== "" && !/(^|, )(id|created_by\w*|discord\w*|player\w*)(,|$)/.test(columns),
  );
}

const sql = readFileSync(join(root, "supabase/muse-integration.sql"), "utf8");
check("sql: ハッシュ保存", sql.includes("key_hash"));
check("sql: 権限剥奪", sql.includes("REVOKE ALL ON TABLE public.api_keys"));
check("sql: RLS 有効", sql.includes("ENABLE ROW LEVEL SECURITY"));

const apiKeys = readFileSync(join(root, "src/lib/server/api-keys.ts"), "utf8");
check("api-keys: write スコープ定義", apiKeys.includes('WRITE_SCOPES = ["write:memo", "write:videos", "write:analysis"]'));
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
