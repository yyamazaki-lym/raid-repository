/**
 * 外部連携 (REST API + MCP) の認可・範囲・入力の検査 (2026-12-23)。
 * 実行: `node scripts/check-api-access.mjs`
 *
 * 口 (route.ts) の実物を、偽の DB・偽の Discord・偽のシートにつないで動かす。
 * 集計の中身は `check-api-pulls.mjs`、書き方の決まりは `check-muse-integration.mjs`。
 *
 *   1. キーは、作った人が Discord の管理者でいる間だけ使える (確かめの間隔・Discord が
 *      答えないとき・戻ったとき)。断るだけで、失効はさせない
 *   2. キーを読めないとき「無効なキー」と答えない
 *   3. 発行は本人の分だけ。形の違う範囲・期限を、既定に読み替えない
 *   4. 失効は、止まったと確かめられたときだけ成功
 *   5. ロール限定のコンテンツは、キーを作った人が画面で見られるものだけ (全部の口)
 *   6. 総数を超えた offset は、空のページと総数
 *   7. 読めない日付・文字列でない引数は、絞り込みを外さずに断る (DB も読まない)
 *   8. 同期式のスケジュールは、これからの予定と過去の日を分け、外した日を返さない
 *   9. 日付メモは、スケジュールにある日だけ・画面と同じ上限
 *  10. 対照: 直した所を元に戻した写しで、上の結果が変わる
 *  11. DB の定義 (メモの上限を外部連携にも掛ける・関数は service role だけ・キーの列)。
 *      動きは PGlite で実際の schema.sql を流して確かめた (PR に結果を残した)
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const require = createRequire(import.meta.url);
let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`);
  }
}
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

// ---- 組み立て --------------------------------------------------------------
/** 偽物に差し替えるもの。中身は `globalThis.__api` から取る。 */
const STUBS = {
  "src/lib/supabase/server.ts": [
    "export function createSupabaseServiceRoleClient() { return globalThis.__api.db; }",
    'export async function createClient() { throw new Error("cookie の client は使わない"); }',
    "",
  ].join("\n"),
  "src/lib/supabase/app-settings.ts":
    "export async function readAppSettingStrict(key) { return globalThis.__api.setting(key); }\n",
  "src/lib/rate-limit.ts":
    "export async function checkRateLimit(...a) { return globalThis.__api.rateLimit(...a); }\n",
  "src/lib/schedule/next-session.ts":
    "export async function fetchScheduleRaw() { return globalThis.__api.sheet(); }\n",
  "src/lib/server/auth.ts":
    "export async function assertAdminResult() { return globalThis.__api.admin(); }\n",
  "src/lib/server/discord-membership.ts": [
    "export async function fetchGuildMember(id) { return globalThis.__api.member(id); }",
    'export async function updateUserAppMetadata() { throw new Error("使わない"); }',
    'export async function readUserAppMetadata() { throw new Error("使わない"); }',
    'export async function markGuildMembershipRevoked() { throw new Error("使わない"); }',
    "",
  ].join("\n"),
  "src/lib/server/sheet-table.ts":
    "export async function fetchSheetTable(url) { return globalThis.__api.sheetTable(url); }\n",
};
const ENTRIES = {
  owner: "src/lib/server/api-key-owner.ts",
  readApi: "src/lib/server/read-api.ts",
  admin: "src/app/api/admin/api-keys/route.ts",
  mcp: "src/app/api/mcp/route.ts",
  categories: "src/app/api/v1/categories/route.ts",
  sessions: "src/app/api/v1/practice-sessions/route.ts",
  progress: "src/app/api/v1/progress-summary/route.ts",
  pulls: "src/app/api/v1/pulls/route.ts",
  schedule: "src/app/api/v1/schedule/route.ts",
  mitigation: "src/app/api/v1/mitigation/route.ts",
  loot: "src/app/api/v1/loot/route.ts",
  videos: "src/app/api/v1/videos/route.ts",
  tags: "src/app/api/v1/videos/tags/route.ts",
  docs: "src/app/api/v1/docs/route.ts",
  memos: "src/app/api/v1/memos/route.ts",
};

/** 口から import をたどって JS を出し、読み込む。`patches` は { パス: 書き換える関数 }。 */
async function build(outRoot, patches = {}) {
  const done = new Set();
  const outOf = (src) => join(outRoot, src.replace(/\.ts$/, ".mjs"));
  const visit = (src) => {
    if (done.has(src)) return;
    done.add(src);
    mkdirSync(dirname(outOf(src)), { recursive: true });
    if (STUBS[src]) return writeFileSync(outOf(src), STUBS[src]);
    let source = read(src);
    if (patches[src]) {
      const edited = patches[src](source);
      if (edited === source) throw new Error(`対照の書き換えが当たらない: ${src}`);
      source = edited;
    }
    const js = ts
      .transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        fileName: posix.basename(src),
      })
      .outputText.replace(/^import\s+["']server-only["'];?[ \t]*$/gm, "")
      .replace(
        /^([ \t]*(?:import|export)\b[^;]*?\bfrom\s+)(["'])([^"']+)\2/gm,
        (all, lead, quote, spec) => {
          if (spec.startsWith("node:")) return all;
          if (!spec.startsWith("@/") && !spec.startsWith(".")) {
            return `${lead}${quote}${pathToFileURL(require.resolve(spec)).href}${quote}`;
          }
          const target = spec.startsWith("@/")
            ? `src/${spec.slice(2)}.ts`
            : `${posix.join(posix.dirname(src), spec)}.ts`;
          visit(target);
          let rel = posix.relative(posix.dirname(src), target.replace(/\.ts$/, ".mjs"));
          if (!rel.startsWith(".")) rel = `./${rel}`;
          return `${lead}${quote}${rel}${quote}`;
        },
      );
    writeFileSync(outOf(src), js);
  };
  const out = {};
  for (const [name, src] of Object.entries(ENTRIES)) {
    visit(src);
    out[name] = await import(pathToFileURL(outOf(src)).href);
  }
  return out;
}

// ---- 偽の DB ---------------------------------------------------------------
/** `.or("a.is.null,a.not.in.(x,y),b.ilike.…")` を読む (使う形だけ)。 */
function parseOr(text) {
  const tests = [];
  let rest = text;
  while (rest) {
    let m;
    if ((m = /^(\w+)\.is\.null(?:,|$)/.exec(rest))) {
      const c = m[1];
      tests.push((r) => r[c] == null);
    } else if ((m = /^(\w+)\.not\.in\.\(([^)]*)\)(?:,|$)/.exec(rest))) {
      const [c, list] = [m[1], m[2].split(",")];
      // SQL と同じく、空の値の行は not in に当たらない。
      tests.push((r) => r[c] != null && !list.includes(r[c]));
    } else if ((m = /^(\w+)\.ilike\."%([^"]*)%"(?:,|$)/.exec(rest))) {
      const [c, q] = [m[1], m[2].toLowerCase()];
      tests.push((r) => String(r[c] ?? "").toLowerCase().includes(q));
    } else throw new Error(`偽の DB は or(${rest}) を知らない`);
    rest = rest.slice(m[0].length);
  }
  return (r) => tests.some((t) => t(r));
}

/** 使う動きだけを持つ偽の PostgREST。`fail(q)` が true を返した照会は失敗する。 */
function makeDb(tables, { fail = () => false, rpc = null } = {}) {
  const log = [];
  const db = {
    tables,
    log,
    writes: () => log.filter((q) => q.op !== "select"),
    async rpc(name, args) {
      log.push({ op: "rpc", name, args });
      return rpc ? rpc(name, args) : { data: null, error: { message: `no function ${name}` } };
    },
    from(table) {
      const q = { op: "select", table, filters: [], orders: [], range: null, limit: null, single: false, count: false, payload: null };
      const run = () => {
        log.push(q);
        if (fail(q)) return { data: null, error: { message: "boom", code: "XX000" }, count: null };
        const all = (tables[table] ??= []);
        const hit = (r) => q.filters.every((f) => f(r));
        const cmp = (a, b) => {
          for (const [c, asc] of q.orders) {
            if (a[c] === b[c]) continue;
            return (a[c] < b[c] ? -1 : 1) * (asc ? 1 : -1);
          }
          return 0;
        };
        let rows;
        if (q.op === "insert") {
          rows = [q.payload].flat().map((r) => ({ id: `new-${all.length + 1}`, ...r }));
          all.push(...rows);
        } else {
          rows = all.filter(hit);
          if (q.op === "update") rows.forEach((r) => Object.assign(r, q.payload));
          if (q.op === "delete") tables[table] = all.filter((r) => !hit(r));
        }
        rows = [...rows].sort(cmp);
        const total = rows.length;
        if (q.range) {
          // PostgREST: 件数つきで、範囲の頭が総数を超えると 416 (PGRST103)。
          if (q.count && q.range[0] > 0 && q.range[0] >= total) {
            return { data: null, count: null, error: { code: "PGRST103", message: "Requested range not satisfiable" } };
          }
          rows = rows.slice(q.range[0], q.range[1] + 1);
        }
        rows = rows.slice(0, Math.min(q.limit ?? 1000, 1000)).map((r) => structuredClone(r));
        if (q.single) return { data: rows[0] ?? null, error: null };
        return { data: rows, error: null, count: q.count ? total : null };
      };
      const time = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : v);
      const where = (test) => (q.filters.push(test), api);
      const api = {
        select: (_c, o) => ((q.count = o?.count === "exact"), api),
        insert: (p) => ((q.op = "insert"), (q.payload = p), api),
        update: (p) => ((q.op = "update"), (q.payload = p), api),
        delete: () => ((q.op = "delete"), api),
        eq: (c, v) => where((r) => r[c] === v),
        is: (c, v) => where((r) => (r[c] ?? null) === v),
        not: (c, op, v) => {
          if (op !== "is" || v !== null) throw new Error(`偽の DB は not(${c}, ${op}) を知らない`);
          return where((r) => r[c] != null);
        },
        in: (c, list) => where((r) => list.includes(r[c])),
        lt: (c, v) => where((r) => r[c] != null && time(r[c]) < time(v)),
        lte: (c, v) => where((r) => r[c] != null && time(r[c]) <= time(v)),
        gte: (c, v) => where((r) => r[c] != null && time(r[c]) >= time(v)),
        or: (text) => where(parseOr(text)),
        ilike: (c, v) => where((r) => String(r[c]).toLowerCase() === v.toLowerCase()),
        order: (c, o) => (q.orders.push([c, o?.ascending !== false]), api),
        limit: (n) => ((q.limit = n), api),
        range: (a, b) => ((q.range = [a, b]), api),
        maybeSingle: () => ((q.single = true), Promise.resolve().then(run)),
        single: () => ((q.single = true), Promise.resolve().then(run)),
        then: (ok, ng) => Promise.resolve().then(run).then(ok, ng),
      };
      return api;
    },
  };
  return db;
}

// ---- 偽の中身 --------------------------------------------------------------
const MIN = 60_000;
const HOUR = 60 * MIN;
/** 2026-12-24 08:30 JST (UTC では、まだ 12-23)。 */
const NOW = Date.parse("2026-12-23T23:30:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const ADMIN_ROLE = "900000000000000001";
const SECRET_ROLE = "900000000000000002";
const ME = "100000000000000001";
const OTHER = "100000000000000002";
const PLAIN = `rrk_${"a".repeat(43)}`;
const HIDDEN = "HIDDEN-CONTENT-MARKER";
const ALL = [
  "read:practice", "read:schedule", "read:mitigation", "read:loot", "read:videos", "read:docs",
  "write:memo", "write:videos",
];
process.env.DISCORD_ADMIN_ROLE_IDS = ADMIN_ROLE;
delete process.env.DISCORD_MEMBERSHIP_TTL_MS;
delete process.env.DISCORD_MEMBERSHIP_HARD_TTL_MS;

const KEY_ID = "11111111-1111-4111-8111-111111111111";
const LINK_OPEN = "22222222-2222-4222-8222-222222222222";
const LINK_HIDDEN = "33333333-3333-4333-8333-333333333333";

const outDir = mkdtempSync(join(tmpdir(), "api-access-check-"));
const realNow = Date.now;
const quiet = { warn: console.warn, error: console.error };
try {
  Date.now = () => NOW;
  console.warn = () => {};
  console.error = () => {};
  const { NextRequest } = await import(pathToFileURL(require.resolve("next/server")).href);
  const real = await build(join(outDir, "real"));
  const { hashApiKey } = await import(pathToFileURL(join(outDir, "real/src/lib/server/api-keys.mjs")).href);

  const keyRow = (over = {}) => ({
    id: KEY_ID,
    owner_discord_id: ME,
    owner_name: null,
    owner_roles: [ADMIN_ROLE],
    owner_verified_at: ago(HOUR),
    label: "Muse",
    key_prefix: PLAIN.slice(0, 12),
    key_hash: hashApiKey(PLAIN),
    scopes: [...ALL],
    created_at: ago(48 * HOUR),
    last_used_at: null,
    expires_at: null,
    revoked_at: null,
    ...over,
  });
  const category = (id, over = {}) => ({
    id, slug: id.replace("c-", ""), name: `コンテンツ ${id}`, status: "active", sort_order: 1,
    updated_at: null, mitigation_sheet_url: null, loot_sheet_url: null, required_role_ids: null,
    progress_model: "phases", ...over,
  });
  const fight = (code, categoryId, over = {}) => ({
    report_code: code, fight_id: 1, category_id: categoryId, session_date: "2026-12-20", name: "Boss",
    kill: false, fight_percentage: 50, last_phase: 1, encounter_id: 1, party_dps: null, deaths: 0,
    death_events: [], phase_transitions: null, start_ms: 1000, end_ms: 61000, ...over,
  });
  /** 見られるコンテンツ・ロール限定のコンテンツ・未割り当ての 3 種を、全部の表に置く。 */
  const contentTables = () => ({
    api_keys: [keyRow()],
    categories: [
      category("c-open"),
      category("c-hidden", {
        name: HIDDEN, required_role_ids: [SECRET_ROLE], sort_order: 2,
        mitigation_sheet_url: `https://docs.google.com/${HIDDEN}`, loot_sheet_url: `https://docs.google.com/${HIDDEN}`,
      }),
    ],
    fflogs_fights: [
      fight("OPEN0000000000001", "c-open"),
      fight(HIDDEN, "c-hidden", { name: HIDDEN, start_ms: 2000, end_ms: 62000 }),
      fight("NONE0000000000001", null, { start_ms: 3000, end_ms: 63000 }),
    ],
    fflogs_pull_notes: [
      { id: "n1", report_code: "OPEN0000000000001", fight_id: 1, category_id: "c-open", tag: "position", scope: "team", note: "p 見える", created_at: ago(1) },
      { id: "n2", report_code: HIDDEN, fight_id: 1, category_id: "c-hidden", tag: "position", scope: "team", note: `p ${HIDDEN}`, created_at: ago(2) },
      { id: "n3", report_code: "NONE0000000000001", fight_id: 1, category_id: null, tag: "position", scope: "team", note: "p 未割り当て", created_at: ago(3) },
    ],
    mitigation_phases: [
      { id: "p1", category_id: "c-open", name: "P1", sort_order: 1 },
      { id: "p2", category_id: "c-hidden", name: HIDDEN, sort_order: 2 },
    ],
    mitigation_entries: [
      { id: "e1", phase_id: "p1", skill: "見える", sort_order: 1 },
      { id: "e2", phase_id: "p2", skill: HIDDEN, sort_order: 2 },
    ],
    loot_items: [
      { id: "i1", category_id: "c-open", name: "武器", sort_order: 1 },
      { id: "i2", category_id: "c-hidden", name: HIDDEN, sort_order: 2 },
    ],
    loot_entries: [{ id: "le2", loot_item_id: "i2", player_name: HIDDEN, status: "未定", updated_at: ago(1) }],
    loot_weekly_checks: [{ category_id: "c-hidden", week_start: "2026-12-22", display_name: HIDDEN, status: "done", note: null }],
    category_links: [
      { id: LINK_OPEN, category_id: "c-open", kind: "video", title: "p 見える", url: "https://youtu.be/open", posted_at: ago(1), created_at: ago(1), is_favorite: false },
      { id: LINK_HIDDEN, category_id: "c-hidden", kind: "video", title: `p ${HIDDEN}`, url: "https://youtu.be/hidden", posted_at: ago(2), created_at: ago(2), is_favorite: false },
    ],
    tags: [{ target_type: "category_link", target_id: LINK_HIDDEN, label: "P4" }],
    category_link_reads: [],
    fflogs_report_videos: [],
    strategy_docs: [
      { id: "d1", category_id: "c-open", title: "p 見える", body_md: "本文", updated_at: ago(1) },
      { id: "d2", category_id: "c-hidden", title: `p ${HIDDEN}`, body_md: HIDDEN, updated_at: ago(2) },
    ],
    schedule_session_memos: [],
  });

  /** 1 回の呼び出しの舞台。返り値の `calls` で、Discord に聞いた回数などを見る。 */
  function stage(tables, over = {}) {
    const calls = { discord: [], turns: [] };
    globalThis.__api = {
      db: makeDb(tables, over.db),
      setting: over.setting ?? (() => ({ ok: true, value: "sync" })),
      rateLimit: (scope, id, limit) => {
        calls.turns.push([scope, id, limit]);
        return { allowed: !(over.throttled && scope === "api-key-owner"), retryAfterSeconds: 1 };
      },
      sheet: over.sheet ?? (() => ({ ok: false, reason: "fetch-failed" })),
      admin: over.admin ?? (() => ({ ok: true, user: { userId: "u", discordId: ME, roles: [ADMIN_ROLE] } })),
      member: (id) => {
        calls.discord.push(id);
        return over.member ?? { ok: true, roles: [ADMIN_ROLE], name: "作った人" };
      },
      sheetTable: () => ({ ok: true, table: { headers: [HIDDEN], rows: [] } }),
    };
    return { db: globalThis.__api.db, calls };
  }
  const request = (path, { method = "GET", body, token = PLAIN } = {}) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
  const answer = async (res) => {
    const json = await res.json();
    return { status: res.status, json, code: json.error?.code ?? null, data: json.data };
  };
  const get = async (mods, name, query = "") => answer(await mods[name].GET(request(`/api/v1/${name}${query}`)));
  const tool = async (mods, name, args = {}) =>
    answer(await mods.mcp.POST(request("/api/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } })));

  // ---- 1. 作った人の確かめ ----
  console.log("1. キーは、作った人が管理者でいる間だけ使える");
  const DOWN = { ok: false, reason: "discord_error" };
  const GONE = { ok: false, reason: "not_in_guild" };
  const DEMOTED = { ok: true, roles: [SECRET_ROLE], name: "作った人" };
  /** [状態コード・Discord に聞いた回数・表に書いたロール]。 */
  const ownerCase = async (row, over = {}, mods = real) => {
    const tables = { ...contentTables(), api_keys: [keyRow(row)] };
    const { db, calls } = stage(tables, over);
    const r = await get(mods, "categories");
    const wrote = db.writes().filter((q) => q.payload?.owner_verified_at);
    const key = db.tables.api_keys[0];
    return {
      result: [r.status, r.code, calls.discord.length, wrote.length ? wrote[0].payload.owner_roles : null],
      revoked: key.revoked_at,
      key,
    };
  };
  const outcome = async (row, over) => (await ownerCase(row, over)).result;
  check("6 時間以内に確かめてあれば、聞き直さずに通す", await outcome({ owner_verified_at: ago(6 * HOUR - 1000) }), [200, null, 0, null]);
  check("6 時間を過ぎたら聞き直して、結果を書く", await outcome({ owner_verified_at: ago(6 * HOUR) }), [200, null, 1, [ADMIN_ROLE]]);
  check("まだ確かめていないキー (前からあるキー) は、使われたときに確かめる", await outcome({ owner_roles: null, owner_verified_at: null }), [200, null, 1, [ADMIN_ROLE]]);
  check("サーバーを抜けていたら断る (ロールは空にする)", await outcome({ owner_verified_at: ago(7 * HOUR) }, { member: GONE }), [403, "owner_not_admin", 1, []]);
  check("管理者を外れていたら断る", await outcome({ owner_verified_at: ago(7 * HOUR) }, { member: DEMOTED }), [403, "owner_not_admin", 1, [SECRET_ROLE]]);
  check("断っても失効はさせない", (await ownerCase({ owner_verified_at: ago(7 * HOUR) }, { member: GONE })).revoked, null);
  check("管理者でないと分かっているキーは、6 時間以内でも聞き直す (戻れば通る)", await outcome({ owner_roles: [] }), [200, null, 1, [ADMIN_ROLE]]);
  check("聞き直しは 1 分に 1 回まで。その間は覚えている結果で断る", await outcome({ owner_roles: [] }, { throttled: true }), [403, "owner_not_admin", 0, null]);
  check("  └ 管理者と分かっていれば、覚えている結果で通す", await outcome({ owner_verified_at: ago(7 * HOUR) }, { throttled: true }), [200, null, 0, null]);
  check("  └ 一度も確かめていないキーは、間引かずに聞く", await outcome({ owner_roles: null, owner_verified_at: null }, { throttled: true }), [200, null, 1, [ADMIN_ROLE]]);
  check("Discord が答えないときは、72 時間までは通す", await outcome({ owner_verified_at: ago(72 * HOUR - 1000) }, { member: DOWN }), [200, null, 1, null]);
  check("  └ 72 時間を過ぎたら断る (抜けたとは言わない)", await outcome({ owner_verified_at: ago(72 * HOUR) }, { member: DOWN }), [503, "owner_unverified", 1, null]);
  check("  └ 一度も確かめられていないキーも断る", await outcome({ owner_roles: null, owner_verified_at: null }, { member: DOWN }), [503, "owner_unverified", 1, null]);
  check("Discord の ID でない持ち主は、聞かずに断る", await outcome({ owner_discord_id: "../../users/@me", owner_verified_at: null, owner_roles: null }), [403, "owner_not_admin", 0, []]);
  check("一覧に出す名前も書く", (await ownerCase({ owner_verified_at: null })).key.owner_name, "作った人");
  {
    stage({ ...contentTables(), api_keys: [keyRow({ owner_verified_at: ago(7 * HOUR) })] }, { member: GONE });
    const r = await tool(real, "list_categories");
    const init = await answer(await real.mcp.POST(request("/api/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "initialize" } })));
    check("MCP も同じ (道具の呼び出しと接続)", [r.status, r.code, init.status], [403, "owner_not_admin", 403]);
  }

  // ---- 2. キーの読み取り ----
  console.log("\n2. キーの読み取り");
  {
    const failKeys = { db: { fail: (q) => q.table === "api_keys" } };
    stage(contentTables(), failKeys);
    const down = await get(real, "categories");
    stage(contentTables());
    const none = await answer(await real.categories.GET(request("/api/v1/categories", { token: `rrk_${"b".repeat(43)}` })));
    check("DB を読めなければ 503、無いキーは 401", [down.status, down.code, none.status, none.code], [503, "unavailable", 401, "unauthorized"]);
    const states = [];
    for (const over of [{ revoked_at: ago(1) }, { expires_at: ago(1) }, { scopes: ["read:loot"] }]) {
      const { calls } = stage({ ...contentTables(), api_keys: [keyRow({ owner_verified_at: null, ...over })] });
      const r = await get(real, "categories");
      states.push([r.status, r.code, calls.discord.length]);
    }
    check("失効・期限切れ・範囲の外は、Discord に聞く前に断る", states, [[401, "revoked", 0], [401, "expired", 0], [403, "forbidden", 0]]);
  }

  // ---- 3. 発行 ----
  console.log("\n3. 発行");
  const issue = async (body, over) => {
    const { db } = stage({ ...contentTables(), api_keys: [] }, over);
    const r = await answer(await real.admin.POST(request("/api/admin/api-keys", { method: "POST", body })));
    return { r, row: db.tables.api_keys[0] ?? null };
  };
  {
    const ok = await issue({ label: "Muse", scopes: ["read:loot"], expiresAt: "2027-01-31T23:59:59+09:00" });
    check(
      "本人の名義・指定した範囲と期限で発行する",
      [ok.r.status, ok.row.owner_discord_id, ok.row.scopes, ok.row.expires_at],
      [201, ME, ["read:loot"], "2027-01-31T14:59:59.000Z"],
    );
    const defaults = await issue({});
    check("省略したときの既定は読み取り 6 種・期限なし", [defaults.row.scopes, defaults.row.expires_at], [ALL.slice(0, 6), null]);
    check("期限の null は「なし」", (await issue({ expiresAt: null })).r.status, 201);
    check("自分の ID を渡すのは通す", (await issue({ ownerDiscordId: ME })).r.status, 201);
    const bad = {
      "他人の ID": { ownerDiscordId: OTHER },
      "範囲が文字列": { scopes: "read:loot" },
      "範囲が null": { scopes: null },
      "範囲が空": { scopes: [] },
      "知らない範囲が混ざる": { scopes: ["read:loot", "read:everything"] },
      "期限が数値": { expiresAt: 1800000000000 },
      "期限が読めない文字列": { expiresAt: "来月末" },
      "本文が配列": [],
      "本文が null": "null",
    };
    const got = {};
    for (const [name, body] of Object.entries(bad)) {
      const { r, row } = await issue(body);
      got[name] = [r.status, row];
    }
    check("形の違う指定は、既定に読み替えずに 400 (キーを作らない)", got, Object.fromEntries(Object.keys(bad).map((k) => [k, [400, null]])));
    check("管理者でなければ 403", (await issue({}, { admin: () => ({ ok: false }) })).r.status, 403);
  }

  // ---- 4. 失効と一覧 ----
  console.log("\n4. 失効と一覧");
  const revoke = async (mods, id, tables, over) => {
    const { db } = stage(tables, over);
    const r = await answer(await mods.admin.DELETE(request(`/api/admin/api-keys?id=${id}`, { method: "DELETE" })));
    return [r.status, r.data?.revoked ?? null, db.tables.api_keys[0]?.revoked_at ?? null];
  };
  {
    const earlier = ago(HOUR);
    const failUpdate = { db: { fail: (q) => q.op === "update" } };
    check("失効できたら true", (await revoke(real, KEY_ID, contentTables())).slice(0, 2), [200, true]);
    check("  └ 表に失効の時刻が入る", Date.parse((await revoke(real, KEY_ID, contentTables()))[2]) > 0, true);
    check("DB の失敗は 500 (成功と答えない)", await revoke(real, KEY_ID, contentTables(), failUpdate), [500, null, null]);
    check("もう失効していたキーは true のまま、時刻は変えない", await revoke(real, KEY_ID, { api_keys: [keyRow({ revoked_at: earlier })] }), [200, true, earlier]);
    check("無いキーは 404・ID の形が違えば 400", [(await revoke(real, KEY_ID, { api_keys: [] }))[0], (await revoke(real, "x", { api_keys: [] }))[0]], [404, 400]);
    stage({
      api_keys: [
        keyRow(),
        keyRow({ id: "k2", owner_discord_id: OTHER, owner_name: "別の人", owner_roles: [], created_at: ago(72 * HOUR) }),
        keyRow({ id: "k3", owner_discord_id: OTHER, owner_roles: null, owner_verified_at: null, created_at: ago(96 * HOUR) }),
      ],
    });
    const list = await answer(await real.admin.GET(request("/api/admin/api-keys")));
    check(
      "一覧に、作った人・自分のキーか・止まっているかを出す (まだ確かめていないキーは止まり扱いにしない)",
      list.data.map((k) => [k.owner_name, k.is_mine, k.owner_stopped]),
      [[null, true, false], ["別の人", false, true], [null, false, false]],
    );
    check("一覧にハッシュとロールを入れない", list.data.some((k) => "owner_roles" in k || "owner_verified_at" in k), false);
    const ui = read("src/components/portal/settings/external-integrations-section.tsx");
    check(
      "画面は、止まったと確かめられたときだけ「失効しました」と出す",
      /if \(revoked !== true\) throw new Error\(t\.revokeNotConfirmed\);\s*toast\.success\(t\.toastRevoked\);/.test(ui),
      true,
    );
  }

  // ---- 5. ロール限定のコンテンツ ----
  console.log("\n5. ロール限定のコンテンツ");
  const READS = [
    ["categories", "", "list_categories", {}],
    ["sessions", "", "list_practice_sessions", {}],
    ["progress", "", "get_progress_summary", {}],
    ["pulls", "", "list_pulls", {}],
    ["mitigation", "", "get_mitigation_sheet", {}],
    ["loot", "", "get_loot_history", {}],
    ["videos", "", "list_videos", {}],
    ["docs", "", "search_docs", {}],
    ["videos", "?q=p", "list_videos", { q: "p" }],
    ["videos", "?tag=P4", "list_videos", { tag: "P4" }],
    ["docs", "?q=p", "search_docs", { q: "p" }],
  ];
  const SLUG_READS = ["sessions", "progress", "pulls", "mitigation", "loot", "videos", "docs"];
  /** 目印が出た口の一覧。 */
  const leaks = async (mods, roles) => {
    const tables = () => ({ ...contentTables(), api_keys: [keyRow({ owner_roles: roles })] });
    const out = [];
    const errors = [];
    const note = (name, r) => {
      if (r.status !== 200 || r.json.result?.isError) errors.push([name, r.status, r.json]);
      // 日ごとの集計はコンテンツの名前でなく id を返す。
      if (/HIDDEN-CONTENT-MARKER|c-hidden/.test(JSON.stringify(r.json))) out.push(name);
    };
    for (const [name, query, mcpName, args] of READS) {
      stage(tables());
      note(`REST ${name}${query}`, await get(mods, name, query));
      stage(tables());
      note(`MCP ${mcpName}${JSON.stringify(args)}`, await tool(mods, mcpName, args));
    }
    for (const name of SLUG_READS) {
      stage(tables());
      note(`REST ${name}?category=hidden`, await get(mods, name, "?category=hidden"));
    }
    return { out, errors };
  };
  {
    const without = await leaks(real, [ADMIN_ROLE]);
    check("ロールの無い人のキーには、どの口からも出ない (REST と MCP・コンテンツの指定つき)", without, { out: [], errors: [] });
    const withRole = await leaks(real, [ADMIN_ROLE, SECRET_ROLE]);
    check("  └ ロールを持つ人のキーには、全部の口で出る (目印がどの口にも置けている)", [withRole.out.length, withRole.errors], [READS.length * 2 + SLUG_READS.length, []]);
    stage(contentTables());
    const pulls = await get(real, "pulls");
    check("  └ 未割り当ての pull は残す (件数も合う)", [pulls.data.pulls.map((p) => p.reportCode), pulls.data.total], [["NONE0000000000001", "OPEN0000000000001"], 2]);
    stage(contentTables());
    const docs = await get(real, "docs", "?q=p");
    check("  └ 検索と重ねても、両方の絞り込みが効く", docs.data.pullNotes.map((n) => n.id), ["n1", "n3"]);
    const failScope = { db: { fail: (q) => q.table === "categories" } };
    stage(contentTables(), failScope);
    const failed = await get(real, "videos", "?category=open");
    check("コンテンツの表を読めなければ失敗で返す (「無い」にも「全部見える」にもしない)", [failed.status, failed.code], [500, "internal"]);

    // 2026-12-23: 失敗したとき、DB の文 (表の名前・渡した値) を外へ返さない。
    // 元の文はサーバーの記録に残す。こちらで書いた文 (範囲を絞る案内) は返す。
    const DB_TEXT = 'relation "secret_table" does not exist: value 12345';
    const failures500 = async (mods) => {
      const out = { status: [], leaked: [], unlogged: [] };
      const logged = [];
      const keepError = console.error;
      console.error = (...a) => logged.push(a.join(" "));
      try {
        // 認可の表 (api_keys) 以外を、どれも元の文を持つ失敗にする。
        const broken = (over = {}) => {
          const { db } = stage(contentTables(), { setting: () => ({ ok: true, value: "native" }), ...over });
          const from = db.from;
          db.from = (table) => {
            if (table === "api_keys") return from(table);
            const failed = { data: null, count: null, error: { message: DB_TEXT, code: "42P01" } };
            const api = new Proxy({}, {
              get: (_t, k) =>
                k === "then"
                  ? (ok, ng) => Promise.resolve(failed).then(ok, ng)
                  : k === "maybeSingle" || k === "single"
                    ? () => Promise.resolve(failed)
                    : () => api,
            });
            return api;
          };
        };
        const note = (name, r, isError) => {
          const text = JSON.stringify(r.json ?? r);
          if (!isError) out.status.push(name);
          if (/secret_table|12345/.test(text)) out.leaked.push(name);
          if (!logged.some((l) => l.includes(DB_TEXT))) out.unlogged.push(name);
          logged.length = 0;
        };
        for (const [name, query, mcpName, args] of [...READS, ["schedule", "", "get_schedule", {}]]) {
          broken();
          const rest = await get(mods, name, query);
          note(`REST ${name}${query}`, rest, rest.status === 500 && rest.code === "internal");
          broken();
          const mcp = await tool(mods, mcpName, args);
          note(`MCP ${mcpName}`, mcp, mcp.json.result?.isError === true);
        }
        for (const method of ["POST", "DELETE"]) {
          broken();
          const r = await answer(await mods.tags[method](request("/api/v1/videos/tags", { method, body: { videoId: LINK_OPEN, tags: ["P4"] } })));
          note(`REST tags ${method}`, r, r.status === 500 && r.code === "internal");
        }
      } finally {
        console.error = keepError;
      }
      return out;
    };
    check("読み取りに失敗したとき、DB の文を返さず、記録には残す (REST・MCP・動画のタグ)", await failures500(real), { status: [], leaked: [], unlogged: [] });
    {
      const leaky = await build(join(outDir, "leaky-error"), {
        "src/lib/server/api-error-text.ts": (s) => s.replace("  return INTERNAL_ERROR_TEXT;", "  return String(detail);"),
      });
      check("  └ 対照: 元の文を返す写しは、全部の口で漏れる", (await failures500(leaky)).leaked.length, (READS.length + 1) * 2 + 2);
      const { clientErrorText, INTERNAL_ERROR_TEXT, ReadApiFailure } = await import(
        pathToFileURL(join(outDir, "real/src/lib/server/api-error-text.mjs")).href
      );
      check("  └ こちらで書いた文 (範囲を絞る案内) は、そのまま返す", clientErrorText("x", new ReadApiFailure("narrow the range")), "narrow the range");
      check("  └ 文字列や空の失敗も、決まった文にする", ["boom", null, new TypeError("x is undefined")].map((e) => clientErrorText("x", e)), Array(3).fill(INTERNAL_ERROR_TEXT));
      check("  └ 本数が多すぎるときの案内は、こちらで書いた文として投げる", /throw new ReadApiFailure\("too many pulls to aggregate; narrow the range/.test(read("src/lib/server/read-api.ts")), true);
      // 新しい口が DB の文をそのまま渡していないこと (書き方の決まり)。
      const raw = Object.entries(ENTRIES)
        .filter(([, src]) => src.startsWith("src/app/api/"))
        .filter(([, src]) => /apiError\(5\d\d,[^;]*\.message/.test(read(src)))
        .map(([name]) => name);
      check("  └ 口が 5xx にエラーの文をそのまま渡していない", raw, []);
    }

    const tag = async (item, method = "POST") => {
      const { db } = stage(contentTables());
      const r = await answer(await real.tags[method](request("/api/v1/videos/tags", { method, body: { ...item, tags: ["P4"] } })));
      return [r.status, db.writes().filter((q) => q.table === "tags").length];
    };
    check(
      "動画のタグも、見られない動画には付け外しできない (ID・URL)",
      [await tag({ videoId: LINK_HIDDEN }), await tag({ url: "https://youtu.be/hidden" }), await tag({ videoId: LINK_HIDDEN }, "DELETE"), await tag({ videoId: LINK_OPEN })],
      [[400, 0], [400, 0], [400, 0], [200, 1]],
    );
  }

  // ---- 6. ページの終わり ----
  console.log("\n6. 総数を超えた offset");
  {
    const memos = [{ id: "m1", raw_date: "x", body: "p", author_name: "a", created_at: ago(1), updated_at: ago(1) }];
    const beyond = async (name, listKey) => {
      stage({ ...contentTables(), schedule_session_memos: memos });
      const r = await get(real, name, "?offset=500");
      return [r.status, r.data?.[listKey]?.length ?? null, r.data?.total ?? null];
    };
    check(
      "空のページと総数を返す",
      { pulls: await beyond("pulls", "pulls"), loot: await beyond("loot", "items"), videos: await beyond("videos", "videos"), docs: await beyond("docs", "docs"), memos: await beyond("memos", "memos") },
      { pulls: [200, 0, 2], loot: [200, 0, 1], videos: [200, 0, 1], docs: [200, 0, 1], memos: [200, 0, 1] },
    );
    stage(contentTables(), { db: { fail: (q) => q.table === "category_links" } });
    check("ほかの失敗は、空にせず失敗で返す", (await get(real, "videos", "?offset=500")).status, 500);
  }

  // ---- 7. 入力 ----
  console.log("\n7. 読めない絞り込みは断る");
  {
    const touched = (db) => db.log.some((q) => q.table === "fflogs_fights" || q.table === "schedule_past_sessions");
    const rest = {};
    for (const q of ["pulls?from=2026/12/20", "pulls?date=2026-12-1", "pulls?to=2026-02-30", "sessions?from=20261220", "sessions?to=2026-13-01", "schedule?from=tomorrow"]) {
      const [name, query] = q.split("?");
      const { db } = stage(contentTables());
      const r = await get(real, name, `?${query}`);
      rest[q] = [r.status, r.code, touched(db)];
    }
    check("REST は 400 (pull の表を読まない)", rest, Object.fromEntries(Object.keys(rest).map((k) => [k, [400, "bad_request", false]])));
    const mcp = {};
    for (const [name, args] of [["list_pulls", { from: "2026/12/20" }], ["list_pulls", { date: 20261220 }], ["list_practice_sessions", { to: "2026-02-30" }], ["get_schedule", { from: "12/24" }], ["list_pulls", { category: 5 }]]) {
      const { db } = stage(contentTables());
      const r = await tool(real, name, args);
      mcp[`${name} ${JSON.stringify(args)}`] = [r.json.error?.code ?? null, touched(db)];
    }
    check("MCP は -32602 (文字列でない値も)", mcp, Object.fromEntries(Object.keys(mcp).map((k) => [k, [-32602, false]])));
    stage(contentTables());
    const empty = await get(real, "pulls", "?from=&to=");
    stage(contentTables());
    const day = await get(real, "pulls", "?date=2026-12-20");
    check("空の値は「指定なし」、正しい日付は通る", [empty.status, empty.data.total, day.status, day.data.total], [200, 2, 200, 2]);
  }

  // ---- 8. スケジュール ----
  console.log("\n8. 同期式のスケジュール (今は 2026-12-24 08:30 JST)");
  const past = (raw, iso, over = {}) => ({ raw_date: raw, parsed_date: iso, start_time: "21:30", end_time: "0:00", day_of_week: "水", source: "snapshot", attendances: { A: "◯" }, user_names: ["A", "B"], excluded_at: null, ...over });
  const SHEET = {
    ok: true,
    data: {
      users: [{ userId: "U1", name: "A" }, { userId: "U2", name: "B" }],
      sessions: [
        ["2026/12/30(水) 21:30~0:00", "2026-12-30T21:30:00+09:00", "CANDIDATE", {}],
        ["2026/12/24(木) 21:30~0:00", "2026-12-24T21:30:00+09:00", "DECISION", { U1: "◯", U2: "×" }],
        ["2026/12/17(木) 21:30~0:00", "2026-12-17T21:30:00+09:00", "DECISION", { U1: "◯" }],
        ["2027/03/01(月) 21:30~0:00", "2027-03-01T21:30:00+09:00", "CANDIDATE", {}],
      ].map(([rawDate, date, status, attendances]) => ({ rawDate, date: new Date(date), dayOfWeek: rawDate[11], startTime: "21:30", endTime: "0:00", status, attendances, rowIndex: null })),
    },
  };
  const scheduleTables = () => ({
    ...contentTables(),
    schedule_past_sessions: [
      past("2026/12/23(水) 21:30~0:00", "2026-12-23T12:30:00Z"),
      past("2026/12/24(木) 21:30~0:00", "2026-12-24T12:30:00Z"),
      past("2026/12/30(水) 21:30~0:00", "2026-12-30T12:30:00Z"),
      past("2026/12/16(水) 21:30~0:00", "2026-12-16T12:30:00Z", { excluded_at: ago(HOUR) }),
    ],
    native_schedule_sessions: [
      { id: "s0", raw_date: "2026/12/23(水) 21:30~0:00", parsed_date: "2026-12-23T12:30:00Z", status: "DECISION" },
      { id: "s1", raw_date: "2026/12/24(木) 08:00~9:00", parsed_date: "2026-12-23T23:00:00Z", status: "DECISION" },
    ],
    native_schedule_attendances: [{ session_id: "s1", discord_user_id: ME, symbol: "◯", comment: null }],
    native_schedule_members: [{ discord_user_id: ME, display_name: "A", is_active: true, sort_order: 1 }],
  });
  const scheduleOf = async (mods, query = "", over = {}) => {
    stage(scheduleTables(), { sheet: () => SHEET, ...over });
    return (await get(mods, "schedule", query)).data;
  };
  {
    const s = await scheduleOf(real);
    check("過去の日は、今日より前で、外していない日だけ", s.pastSessions.map((p) => p.rawDate), ["2026/12/23(水) 21:30~0:00"]);
    check("これからの予定は、シートから (今日を含む。先の日程は days まで)", s.sessions.map((p) => [p.raw_date, p.status]), [["2026/12/24(木) 21:30~0:00", "DECISION"], ["2026/12/30(水) 21:30~0:00", "CANDIDATE"]]);
    check("出欠は名前で返す (シートの内部の ID を出さない)", [s.sessions[0].attendances, JSON.stringify(s).includes("U1")], [[{ displayName: "A", symbol: "◯", comment: null }, { displayName: "B", symbol: "×", comment: null }], false]);
    check("from の既定は、日本時間の今日", [s.from, s.to, s.sessionsUnavailable], ["2026-12-24", "2027-01-23", null]);
    const old = await scheduleOf(real, "?from=2026-12-01");
    check("from に過去を渡しても、シートに残った過去の行は予定にしない", old.sessions.map((p) => p.raw_date), ["2026/12/24(木) 21:30~0:00", "2026/12/30(水) 21:30~0:00"]);
    const down = await scheduleOf(real, "", { sheet: () => ({ ok: false, reason: "fetch-failed" }) });
    check("シートを読めなければ、そうと伝えて過去の日だけ返す", [down.sessionsUnavailable, down.sessions, down.pastSessions.length], ["fetch-failed", [], 1]);
    const native = await scheduleOf(real, "", { setting: () => ({ ok: true, value: "native" }) });
    check("自前作成式は、日本時間の日の区切りで読む (朝 8 時の予定が今日に入り、昨夜は入らない)", [native.sessions.map((x) => x.id), native.sessions[0].attendances, native.pastSessions], [["s1"], [{ displayName: "A", symbol: "◯", comment: null }], []]);
    stage(scheduleTables(), { setting: () => ({ ok: false }) });
    check("方式を読めなければ失敗で返す (既定の方式と読み違えない)", (await get(real, "schedule")).status, 500);
  }

  // ---- 9. 日付メモ ----
  console.log("\n9. 日付メモの書き込み");
  const memo = async (mods, body, over = {}) => {
    const { db } = stage(scheduleTables(), {
      sheet: () => SHEET,
      ...over,
      db: {
        rpc: over.rpc ?? ((_n, a) => ({ data: { id: "new", raw_date: a.p_raw_date, body: a.p_body, author_name: a.p_author_name, author_user_id: a.p_author_user_id, created_at: ago(0) }, error: null })),
      },
    });
    const r = await answer(await mods.memos.POST(request("/api/v1/memos", { method: "POST", body })));
    return { r, writes: db.writes().filter((q) => q.op === "rpc" || q.table === "schedule_session_memos") };
  };
  {
    const ok = await memo(real, { raw_date: "2026/12/30(水) 21:30~0:00", body: " 内容 " });
    check(
      "シートにある日には、DB の関数を通して 1 件足す",
      [ok.r.status, ok.writes.map((q) => [q.op, q.name, q.args])],
      [201, [["rpc", "add_schedule_memo_from_api", { p_raw_date: "2026/12/30(水) 21:30~0:00", p_body: "内容", p_author_name: "Muse", p_author_user_id: ME }]]],
    );
    check("  └ 返す形は今までどおりで、Discord の ID を入れない", Object.keys(ok.r.data), ["id", "raw_date", "body", "author_name", "created_at"]);
    const outcomes = {};
    const status = async (name, raw_date, over) => {
      const m = await memo(real, { raw_date, body: "x" }, over);
      outcomes[name] = [m.r.status, m.r.code, m.writes.length];
    };
    const OFF = { sheet: () => ({ ok: false, reason: "fetch-failed" }) };
    await status("保存した過去の日", "2026/12/23(水) 21:30~0:00", OFF);
    await status("予定に無い日", "2030/01/01(火) 21:30~0:00");
    await status("外した日", "2026/12/16(水) 21:30~0:00");
    await status("シートを読めない", "2027/03/01(月) 21:30~0:00", OFF);
    await status("自前作成式にある日", "2026/12/24(木) 08:00~9:00", { setting: () => ({ ok: true, value: "native" }) });
    await status("自前作成式に無い日", "2026/12/30(水) 21:30~0:00", { setting: () => ({ ok: true, value: "native" }) });
    await status("機能を止めている", "2026/12/23(水) 21:30~0:00", { setting: () => ({ ok: true, value: "disabled" }) });
    await status("1 日付の上限", "2026/12/30(水) 21:30~0:00", { rpc: () => ({ data: null, error: { message: "memo_limit_per_date" } }) });
    await status("総数の上限", "2026/12/30(水) 21:30~0:00", { rpc: () => ({ data: null, error: { message: "memo_limit_total" } }) });
    await status("DB の失敗", "2026/12/30(水) 21:30~0:00", { rpc: () => ({ data: null, error: { message: "boom" } }) });
    check("スケジュールにある日だけ受け、上限は 409", outcomes, {
      保存した過去の日: [201, null, 1],
      予定に無い日: [400, "unknown_date", 0],
      外した日: [400, "unknown_date", 0],
      シートを読めない: [503, "unavailable", 0],
      自前作成式にある日: [201, null, 1],
      自前作成式に無い日: [400, "unknown_date", 0],
      機能を止めている: [400, "unknown_date", 0],
      "1 日付の上限": [409, "limit_reached", 1],
      総数の上限: [409, "limit_reached", 1],
      "DB の失敗": [500, "internal", 1],
    });
    check("本文が null でも 400", (await memo(real, "null")).r.status, 400);
  }

  // ---- 10. 対照 ----
  console.log("\n10. 対照 (直した所を元に戻した写し)");
  {
    const cut = (from, to) => (s) => s.replace(from, to);
    const noOwner = await build(join(outDir, "no-owner"), {
      "src/lib/server/api-keys.ts": cut("await checkApiKeyOwner({", "await (async () => ({ ok: true, roles: [] }))({"),
    });
    check(
      "作った人を確かめない写しは、抜けた人のキーを通す",
      (await ownerCase({ owner_verified_at: ago(7 * HOUR) }, { member: GONE }, noOwner)).result,
      [200, null, 0, null],
    );
    const noFilter = await build(join(outDir, "no-filter"), {
      "src/lib/server/api-content-scope.ts": cut("return scope.hiddenIds.length === 0\n    ? null", "return true\n    ? null"),
    });
    check("行の絞り込みを外した写しは、限定コンテンツの行を返す", (await leaks(noFilter, [ADMIN_ROLE])).out.length > 0, true);
    const noNull = await build(join(outDir, "no-null"), {
      "src/lib/server/api-content-scope.ts": cut("category_id.is.null,category_id.not.in", "category_id.not.in"),
    });
    stage(contentTables());
    check("「空の行は残す」を外した写しは、未割り当ての pull が落ちる", (await get(noNull, "pulls")).data.total, 1);
    const noRange = await build(join(outDir, "no-range"), {
      "src/lib/server/read-api.ts": cut('if (got.error.code !== "PGRST103") throw', "throw"),
    });
    stage(contentTables());
    check("範囲外を見分けない写しは、最後のページで 500", (await get(noRange, "videos", "?offset=500")).status, 500);
    const looseDate = await build(join(outDir, "loose-date"), {
      "src/lib/read-api-input.ts": cut("  throw new ReadApiInputError(`${name} must be an existing date", "  return null;\n  throw new ReadApiInputError(`${name} must be an existing date"),
    });
    stage(contentTables());
    check("読めない日付を「指定なし」にする写しは、全期間を返す", (await get(looseDate, "pulls", "?from=2027/01/01")).data?.total ?? null, 2);
    const mixed = await build(join(outDir, "mixed"), {
      "src/lib/server/read-api-schedule.ts": (s) =>
        s
          .replace('        .is("excluded_at", null)\n        .lt("parsed_date", new Date(todayMs).toISOString())\n', ""),
    });
    check("絞らない写しは、これからの日と外した日が過去の日に混ざる", (await scheduleOf(mixed)).pastSessions.length, 4);
    const silent = await build(join(outDir, "silent"), {
      "src/lib/server/api-keys.ts": cut("  if (error) throw new Error(`revokeApiKey failed: ${error.message}`);\n  if ((data", "  if (error) return true;\n  if ((data"),
    });
    check("失敗を捨てる写しは、止まっていないキーを「失効した」と答える", await revoke(silent, KEY_ID, contentTables(), { db: { fail: (q) => q.op === "update" } }), [200, true, null]);
  }

  // ---- 11. DB の定義 ----
  console.log("\n11. DB の定義");
  {
    const schema = read("supabase/schema.sql");
    const fn = /CREATE OR REPLACE FUNCTION public\.add_schedule_memo_from_api\([\s\S]*?\$fn\$;/.exec(schema)?.[0] ?? "";
    const trigger = /CREATE OR REPLACE FUNCTION public\.schedule_session_memos_enforce_limit\(\)[\s\S]*?\$fn\$;/.exec(schema)?.[0] ?? "";
    check(
      "メモの関数は、足す前に印を立て、足したら下ろす (取引の間だけ)",
      /PERFORM set_config\('app\.memo_from_api', 'on', true\);\s*INSERT INTO public\.schedule_session_memos[\s\S]*?RETURNING \* INTO created;\s*PERFORM set_config\('app\.memo_from_api', '', true\);/.test(fn),
      true,
    );
    check("  └ 持ち主の無い追加は受けない", /IF p_author_user_id IS NULL OR p_author_user_id = '' THEN\s*RAISE EXCEPTION 'memo_author_required'/.test(fn), true);
    check("  └ SECURITY DEFINER にしない", /SECURITY DEFINER/.test(fn), false);
    check(
      "  └ 呼べるのは service role だけ",
      /REVOKE EXECUTE ON FUNCTION\s*public\.add_schedule_memo_from_api\(text, text, text, text\)\s*FROM PUBLIC, anon, authenticated;\s*GRANT EXECUTE ON FUNCTION\s*public\.add_schedule_memo_from_api\(text, text, text, text\)\s*TO service_role;/.test(schema),
      true,
    );
    check(
      "総数の上限は、ブラウザからと外部連携からの両方に掛ける",
      /from_api boolean := coalesce\(current_setting\('app\.memo_from_api', true\), ''\) = 'on';/.test(trigger) &&
        /IF from_client OR from_api THEN\s*PERFORM pg_advisory_xact_lock\([\s\S]*?total_count >= 300/.test(trigger),
      true,
    );
    const cols = /ALTER TABLE public\.api_keys\s*ADD COLUMN IF NOT EXISTS owner_roles\s+text\[\],\s*ADD COLUMN IF NOT EXISTS owner_verified_at\s+timestamptz,\s*ADD COLUMN IF NOT EXISTS owner_name\s+text;/;
    check("キーの表に、確かめの結果の列がある (単体の定義も同じ)", [cols.test(schema), cols.test(read("supabase/muse-integration.sql"))], [true, true]);
  }
} finally {
  Date.now = realNow;
  console.warn = quiet.warn;
  console.error = quiet.error;
  rmSync(outDir, { recursive: true, force: true });
  delete globalThis.__api;
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
