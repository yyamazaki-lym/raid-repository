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
 *   7. 読めない日付・数・真偽・種類は、絞り込みを外さずに断る (DB も読まない)。空は指定なし。
 *      検索語の記号は文字そのもの、タグは今の名前そのもので外す
 *   8. 同期式のスケジュールは、これからの予定と過去の日を分け、外した日を返さない。
 *      時刻違いの同じ日は 1 件にまとめる。自前作成式は、いまの時刻での開始を返す
 *   9. 日付メモは、スケジュールにある日だけ・画面と同じ上限
 *  10. 分析メモは、下書きで受ける。根拠の pull が無ければ断り、下書きは自分の分だけ
 *      読める。公開は、ポータルの設定が自動で確かめを通ったときか、管理者の画面の操作だけ
 *      (根拠の動画・技名で探す・Discord への投稿・日次が届いていない日は 10 節の後ろ)
 *  11. 対照: 直した所を元に戻した写しで、上の結果が変わる
 *  12. DB の定義 (メモの上限を外部連携にも掛ける・関数は service role だけ・キーの列)。
 *      動きは PGlite で実際の schema.sql を流して確かめた (PR に結果を残した)
 *  13. 1000 行を超える読み取りを、印なしで切らない。一覧のページを送っても、行が
 *      重ならず抜けない
 *  14. MCP の受け口: 形の違う本文・まとめ送り・返事の要らないメッセージ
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
  "src/lib/supabase/app-settings.ts": [
    "export async function readAppSettingStrict(key) { return globalThis.__api.setting(key); }",
    'export async function fetchAppSettings() { throw new Error("使わない"); }',
    "",
  ].join("\n"),
  "src/lib/rate-limit.ts":
    "export async function checkRateLimit(...a) { return globalThis.__api.rateLimit(...a); }\n",
  "src/lib/schedule/next-session.ts":
    "export async function fetchScheduleRecent() { const result = globalThis.__api.sheet(); return { result, asOf: result.ok ? globalThis.__api.sheetAt : null }; }\n",
  "src/lib/server/auth.ts": [
    "export async function assertAdminResult() { return globalThis.__api.admin(); }",
    "export async function requireDiscordMember() { return globalThis.__api.viewer; }",
    "",
  ].join("\n"),
  "src/lib/server/external-fetch-guard.ts":
    "export async function limitDemoGuest(...a) { return globalThis.__api.guest(...a); }\n",
  "src/lib/server/discord-membership.ts": [
    "export async function fetchGuildMember(id) { return globalThis.__api.member(id); }",
    'export async function updateUserAppMetadata() { throw new Error("使わない"); }',
    'export async function readUserAppMetadata() { throw new Error("使わない"); }',
    'export async function markGuildMembershipRevoked() { throw new Error("使わない"); }',
    "",
  ].join("\n"),
  "src/lib/server/sheet-table.ts":
    "export async function fetchSheetTableRecent(url) { return globalThis.__api.sheetTable(url); }\n",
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
  analysis: "src/app/api/v1/analysis-memos/route.ts",
  memoActions: "src/lib/server/analysis-memo-actions.ts",
  memoStore: "src/lib/server/analysis-memos.ts",
  memoNotify: "src/lib/server/analysis-memo-notify.ts",
  linkActions: "src/lib/server/category-link-actions.ts",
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
/** SQL の `ILIKE` (PostgREST なので `*` も `%`)。`\X` は X という文字。 */
function likeTest(pattern) {
  let re = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    if (c === "%" || c === "*") re += "[^]*";
    else if (c === "_") re += "[^]";
    else re += (c === "\\" ? (pattern[(i += 1)] ?? "") : c).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  const whole = new RegExp(`^${re}$`, "i");
  return (text) => whole.test(text);
}
/** 応答のヘッダーが Node の上限 (16KB) を超えない、照会の値の長さ。 */
const URL_LIMIT = 15_000;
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
    } else if ((m = /^(\w+)\.ilike\."((?:[^"\\]|\\.)*)"(?:,|$)/.exec(rest))) {
      // PostgREST は、引用符の中の `\X` を X に解いてから、`*` を `%` に読み替える。
      const [c, like] = [m[1], likeTest(m[2].replace(/\\(.)/g, "$1"))];
      tests.push((r) => like(String(r[c] ?? "")));
    } else throw new Error(`偽の DB は or(${rest}) を知らない`);
    rest = rest.slice(m[0].length);
  }
  return (r) => tests.some((t) => t(r));
}

/**
 * 使う動きだけを持つ偽の PostgREST。`fail(q)` が true を返した照会は失敗する。
 *
 * `looseTies` を渡すと、並びの決まらない行 (`order` の列がどれも同じ行) の順が、照会の
 * たびに変わる。本物の Postgres も決めない。既定の「いつも置いた順」では、並びの列が
 * 足りない一覧のページ送りも通ってしまう。
 */
function makeDb(tables, { fail = () => false, rpc = null, looseTies = false } = {}) {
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
      const q = { op: "select", table, filters: [], orders: [], range: null, limit: null, single: false, count: false, payload: null, inList: 0, inChars: 0 };
      const run = () => {
        log.push(q);
        if (fail(q)) return { data: null, error: { message: "boom", code: "XX000" }, count: null };
        // PostgREST は照会の全文をヘッダーで返す。長すぎると Node が受けられない。
        if (q.inChars > URL_LIMIT) return { data: null, error: { message: "TypeError: fetch failed" }, count: null };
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
          // upsert の ignoreDuplicates: 鍵の同じ行があれば足さない。
          const same = (p) => q.keys && all.some((r) => q.keys.every((k) => r[k] === p[k]));
          rows = [q.payload].flat().filter((p) => !same(p)).map((r) => ({ id: `new-${all.length + 1}`, ...r }));
          all.push(...rows);
        } else {
          rows = all.filter(hit);
          if (q.op === "update") rows.forEach((r) => Object.assign(r, q.payload));
          if (q.op === "delete") tables[table] = all.filter((r) => !hit(r));
        }
        if (looseTies && rows.length > 0) {
          const turn = log.filter((x) => x.table === table).length % rows.length;
          rows = [...rows.slice(turn), ...rows.slice(0, turn)];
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
        upsert: (p, o) => ((q.op = "insert"), (q.payload = p), (q.keys = o?.ignoreDuplicates ? o.onConflict.split(",") : null), api),
        delete: () => ((q.op = "delete"), api),
        eq: (c, v) => where((r) => r[c] === v),
        neq: (c, v) => where((r) => r[c] != null && r[c] !== v),
        match: (o) => where((r) => Object.entries(o).every(([c, v]) => r[c] === v)),
        is: (c, v) => where((r) => (r[c] ?? null) === v),
        not: (c, op, v) => {
          if (op !== "is" || v !== null) throw new Error(`偽の DB は not(${c}, ${op}) を知らない`);
          return where((r) => r[c] != null);
        },
        in: (c, list) => {
          const wanted = new Set(list);
          q.inList = Math.max(q.inList, list.length);
          q.inChars += list.reduce((n, v) => n + encodeURIComponent(v).length + 1, 0);
          return where((r) => wanted.has(r[c]));
        },
        lt: (c, v) => where((r) => r[c] != null && time(r[c]) < time(v)),
        lte: (c, v) => where((r) => r[c] != null && time(r[c]) <= time(v)),
        gte: (c, v) => where((r) => r[c] != null && time(r[c]) >= time(v)),
        or: (text) => where(parseOr(text)),
        ilike: (c, v) => where((r) => likeTest(v)(String(r[c]))),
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
  "write:memo", "write:videos", "write:analysis",
];
process.env.DISCORD_ADMIN_ROLE_IDS = ADMIN_ROLE;
delete process.env.DISCORD_MEMBERSHIP_TTL_MS;
delete process.env.DISCORD_MEMBERSHIP_HARD_TTL_MS;

const KEY_ID = "11111111-1111-4111-8111-111111111111";
const LINK_OPEN = "22222222-2222-4222-8222-222222222222";
const LINK_HIDDEN = "33333333-3333-4333-8333-333333333333";

const outDir = mkdtempSync(join(tmpdir(), "api-access-check-"));
/**
 * 時計を止めた `Date`。`Date.now` だけを差し替えると、`new Date()` は本物の今日のままで、
 * 日付が進むと検査が落ちる (2026-12-25 に「まだ来ていない日」が来て、実際に落ちた)。
 */
const RealDate = Date;
class StoppedDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(NOW);
    else super(...args);
  }
  static now() {
    return NOW;
  }
}
const quiet = { warn: console.warn, error: console.error };
try {
  globalThis.Date = StoppedDate;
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
      sheetAt: "2026-12-23T23:29:30.000Z",
      sheetTable: () => ({ ok: true, table: { headers: [HIDDEN], rows: [] }, asOf: "2026-12-23T23:29:00.000Z" }),
      viewer: over.viewer ?? { userId: "u", discordId: ME, roles: [ADMIN_ROLE] },
      guest: over.guest ?? (() => null),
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

  // 件数・位置・真偽・種類 (2026-12-29)。空は指定なし、読めない値は断る。
  const links = (n) => Array.from({ length: n }, (_, i) => ({ id: `l${String(i).padStart(2, "0")}`, category_id: "c-open", kind: "video", title: `t${i}`, url: `https://youtu.be/${i}`, posted_at: ago((i + 1) * MIN), created_at: ago(1), is_favorite: i === 0 }));
  const listed = async (mods, query) => {
    stage({ ...contentTables(), category_links: links(60) });
    const r = await get(mods, "videos", query);
    return r.data ? [r.data.total, r.data.videos.length, r.data.videos[0]?.title ?? null] : [r.status, r.code];
  };
  const asked = async (mods, args) => {
    stage({ ...contentTables(), category_links: links(60) });
    const r = await tool(mods, "list_videos", args);
    const data = r.json.result?.structuredContent?.data;
    return data ? [data.total, data.videos.length, data.videos[0]?.title ?? null] : r.json.error?.code ?? null;
  };
  {
    check(
      "空の limit・offset・kind・favorite は指定なし",
      [await listed(real, "?limit=&offset=&kind=&favorite="), await asked(real, { limit: null, offset: "", kind: "", favorite: null })],
      [[60, 50, "t0"], [60, 50, "t0"]],
    );
    check("  └ 正しい値は、今までどおり効く (範囲の外は、いちばん近い値)", [await listed(real, "?limit=2&offset=3&favorite=false"), await listed(real, "?limit=999&offset=-5"), await listed(real, "?favorite=1"), await asked(real, { limit: 2, offset: 3, favorite: false })], [[59, 2, "t4"], [60, 60, "t0"], [1, 1, "t0"], [59, 2, "t4"]]);
    const refusedRest = {};
    for (const q of ["?limit=many", "?offset=x", "?favorite=yes", "?kind=movie"]) refusedRest[q] = await listed(real, q);
    check("  └ 読めない値は、REST は 400", refusedRest, Object.fromEntries(Object.keys(refusedRest).map((k) => [k, [400, "bad_request"]])));
    const refusedMcp = {};
    for (const args of [{ limit: "2" }, { offset: "50" }, { favorite: "true" }, { kind: "movie" }, { limit: Number.MAX_VALUE, offset: [1] }]) refusedMcp[JSON.stringify(args)] = await asked(real, args);
    check("  └ 読めない値は、MCP は -32602 (先頭のページや、絞り込みなしを返さない)", refusedMcp, Object.fromEntries(Object.keys(refusedMcp).map((k) => [k, -32602])));
    const days = {};
    for (const [q, ...want] of [["?days=", 200, "2027-01-23"], ["?days=1", 200, "2026-12-25"], ["?days=soon", 400, null]]) {
      stage(contentTables());
      const r = await get(real, "schedule", q);
      days[q] = [r.status, r.data?.to ?? null];
      check(`  └ スケジュールの${q}`, days[q], want);
    }
    stage(contentTables());
    check("  └ MCP の days が文字なら断る", (await tool(real, "get_schedule", { days: "7" })).json.error?.code, -32602);
  }

  // 検索語の記号 (2026-12-29)。
  const TITLES = ["P3_x 練習", "P3-x 練習", "残り 100% 練習", "残り 1000 練習", "a*b 練習", "aXXb 練習", 'a"b 練習', "a\\b 練習"];
  const found = async (mods, q) => {
    stage({ ...contentTables(), category_links: TITLES.map((title, i) => ({ id: `l${i}`, category_id: "c-open", kind: "video", title, url: `https://youtu.be/${i}`, posted_at: ago((i + 1) * MIN), created_at: ago(1), is_favorite: false })) });
    return (await get(mods, "videos", `?q=${encodeURIComponent(q)}`)).data.videos.map((v) => v.title);
  };
  {
    const hits = {};
    for (const q of ["P3_x", "100%", 'a"b', "a\\b", "練習"]) hits[q] = await found(real, q);
    check("検索語の記号は、文字そのものとして探す", hits, { "P3_x": [TITLES[0]], "100%": [TITLES[2]], 'a"b': [TITLES[6]], "a\\b": [TITLES[7]], 練習: TITLES });
    check("  └ * だけは「何か 1 文字」(PostgREST に逃がす書き方が無い)", await found(real, "a*b"), [TITLES[4], TITLES[6], TITLES[7]]);
  }

  // タグの付け外し (2026-12-29)。
  const TAGS = ["P*", "P3", "p4", "散開"];
  const untag = async (mods, body) => {
    const { db } = stage({ ...contentTables(), tags: TAGS.map((label, i) => ({ id: `t${i}`, target_type: "category_link", target_id: LINK_OPEN, label })) });
    const r = await answer(await mods.tags.DELETE(request("/api/v1/videos/tags", { method: "DELETE", body })));
    return [r.status, r.code, db.tables.tags.map((t) => t.label)];
  };
  {
    check("* を含むタグを外しても、ほかのタグは残る", await untag(real, { videoId: LINK_OPEN, tags: ["P*"] }), [200, null, ["P3", "p4", "散開"]]);
    check("  └ 大文字と小文字だけ違うタグは、同じものとして外す", await untag(real, { videoId: LINK_OPEN, tags: ["P4"] }), [200, null, ["P*", "P3", "散開"]]);
    const { db } = stage({ ...contentTables(), tags: TAGS.map((label, i) => ({ id: `t${i}`, target_type: "category_link", target_id: LINK_OPEN, label })) });
    const onScreen = [(await real.linkActions.removeCategoryLinkTagAction(LINK_OPEN, "p*")).ok, db.tables.tags.map((t) => t.label)];
    check("  └ 画面から外すときも同じ", onScreen, [true, ["P3", "p4", "散開"]]);
    check("  └ 本文が object でなければ 400 (落ちない)", [await untag(real, "null"), await untag(real, "[]"), await untag(real, "5")], Array(3).fill([400, "bad_request", TAGS]));
  }

  // 注釈と日付メモは、最初のページにだけ付ける (2026-12-29)。
  const NOTES = Array.from({ length: 80 }, (_, i) => ({ id: `n${i}`, report_code: "R", fight_id: i, category_id: "c-open", scope: "team", tag: "散開", note: `${i}`, created_at: ago(i * MIN) }));
  {
    const page = async (query) => {
      stage({ ...contentTables(), fflogs_pull_notes: NOTES });
      const { data } = await get(real, "docs", query);
      return [data.pullNotes.length, data.pullNotesTotal, data.pullNotes[0]?.id ?? null];
    };
    check("攻略ドキュメントに付く注釈は新しい 50 件。全部の数も返し、続きのページには付けない", [await page(""), await page("?offset=1")], [[50, 80, "n0"], [0, 80, null]]);
    const memosAt = async (args) => {
      stage({ ...contentTables(), schedule_session_memos: [{ id: "m1", raw_date: "x", body: "b", author_name: "a", created_at: ago(1), updated_at: ago(1) }] });
      const { data } = (await tool(real, "search_docs", args)).json.result.structuredContent;
      return [data.memos.length, data.memosTotal];
    };
    check("  └ MCP の日付メモも同じ", [await memosAt({}), await memosAt({ offset: 50 })], [[1, 1], [0, 1]]);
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
    check("シートを取った時刻を添える (古い表しか無いときに、読む側が分かる)", s.sessionsAsOf, "2026-12-23T23:29:30.000Z");
    const old = await scheduleOf(real, "?from=2026-12-01");
    check("from に過去を渡しても、シートに残った過去の行は予定にしない", old.sessions.map((p) => p.raw_date), ["2026/12/24(木) 21:30~0:00", "2026/12/30(水) 21:30~0:00"]);
    const down = await scheduleOf(real, "", { sheet: () => ({ ok: false, reason: "fetch-failed" }) });
    check("シートを読めなければ、そうと伝えて過去の日だけ返す", [down.sessionsUnavailable, down.sessions, down.pastSessions.length, down.sessionsAsOf], ["fetch-failed", [], 1, null]);
    const native = await scheduleOf(real, "", { setting: () => ({ ok: true, value: "native" }) });
    check("自前作成式は、日本時間の日の区切りで読む (朝 8 時の予定が今日に入り、昨夜は入らない)", [native.sessions.map((x) => x.id), native.sessions[0].attendances, native.pastSessions], [["s1"], [{ displayName: "A", symbol: "◯", comment: null }], []]);
    stage(scheduleTables(), { setting: () => ({ ok: false }) });
    check("方式を読めなければ失敗で返す (既定の方式と読み違えない)", (await get(real, "schedule")).status, 500);
  }

  /** 過去の日だけを差し替えて読む。 */
  const pastOf = async (mods, rows) => {
    stage({ ...scheduleTables(), schedule_past_sessions: rows }, { sheet: () => SHEET });
    return (await get(mods, "schedule")).data.pastSessions;
  };
  // 21:30 を 22:00 に変えた日 (残すのは、後から作った 22:00 の行)。
  const RETIMED = [
    past("2026/12/21(月) 21:30~0:00", "2026-12-21T12:30:00Z", { created_at: ago(90 * HOUR) }),
    past("2026/12/21(月) 22:00~0:00", "2026-12-21T13:00:00Z", { start_time: "22:00", created_at: ago(70 * HOUR) }),
  ];
  const TWICE = [
    past("2026/12/20(日) 14:00~16:00", "2026-12-20T05:00:00Z", { start_time: "14:00", end_time: "16:00" }),
    past("2026/12/20(日) 21:30~0:00", "2026-12-20T12:30:00Z"),
  ];
  const DROPPED = [
    past("2026/12/18(金) 21:30~0:00", "2026-12-18T12:30:00Z", { excluded_at: ago(HOUR) }),
    past("2026/12/18(金) 22:00~0:00", "2026-12-18T13:00:00Z", { start_time: "22:00" }),
  ];
  const brief = (rows) => rows.map((p) => [p.rawDate.slice(5), p.mergedRawDates.map((d) => d.slice(5))]);
  {
    check("時刻違いで 2 行になった同じ日は、後から作った行 1 件にまとめる (まとめた日付キーも返す)", brief(await pastOf(real, RETIMED)), [["12/21(月) 22:00~0:00", ["12/21(月) 21:30~0:00"]]]);
    check("  └ 昼と夜の 2 回開催は、まとめない", brief(await pastOf(real, TWICE)), [["12/20(日) 14:00~16:00", []], ["12/20(日) 21:30~0:00", []]]);
    check("  └ 外した日と同じ開催の行も返さない", brief(await pastOf(real, DROPPED)), []);
    // 70 日ぶんを、どの日も時刻違いの 2 行で置く。
    const many = Array.from({ length: 70 }, (_, i) => {
      const day = new Date(Date.parse("2026-12-20T00:00:00Z") - i * 24 * HOUR).toISOString().slice(0, 10);
      const label = day.replaceAll("-", "/");
      return [
        past(`${label}(日) 22:00~0:00`, `${day}T13:00:00Z`, { start_time: "22:00", created_at: ago(9 * HOUR) }),
        past(`${label}(日) 21:30~0:00`, `${day}T12:30:00Z`, { created_at: ago(8 * HOUR) }),
      ];
    }).flat();
    const kept = await pastOf(real, many);
    check("  └ 60 件に切るのは、まとめた後 (新しい 60 日が、古い順に並ぶ)", [kept.length, new Set(kept.map((p) => p.rawDate.slice(0, 10))).size, kept[0].rawDate.slice(0, 10), kept.at(-1).rawDate.slice(0, 10)], [60, 60, "2026/10/22", "2026/12/20"]);
  }

  // 自前作成式: `parsed_date` は予定を作った時の時刻のまま残るので、いまの時刻で組み立てる。
  const NATIVE = { setting: (key) => ({ ok: true, value: key === "schedule_source_mode" ? "native" : key === "native_schedule_default_start_time" ? "20:00" : null }) };
  const nativeRow = (id, day, iso, start_time) => ({ id, raw_date: `2026/12/${day} 21:00~23:00`, parsed_date: iso, start_time, end_time: null, day_of_week: "金", status: "DECISION", note: null });
  const nativeOf = async (mods, tables, over = NATIVE, query = "") => {
    const { db } = stage({ ...scheduleTables(), ...tables }, over);
    const r = await get(mods, "schedule", query);
    return { status: r.status, sessions: r.data?.sessions ?? null, db };
  };
  const RETIMED_NATIVE = {
    native_schedule_sessions: [
      nativeRow("late", "25(金)", "2026-12-25T12:00:00+00:00", "23:30"),
      nativeRow("default", "26(土)", "2026-12-26T12:00:00+00:00", null),
      { ...nativeRow("early", "25(金)", "2026-12-25T13:00:00+00:00", "19:00"), raw_date: "2026/12/25(金) 22:00~23:00" },
    ],
    native_schedule_attendances: [],
  };
  const starts = (r) => r.sessions.map((s) => [s.id, s.parsed_date, s.start_time]);
  check("自前作成式の parsed_date は、いまの時刻での開始 (日ごとの変更・既定の変更)。並びもその順", starts(await nativeOf(real, RETIMED_NATIVE)), [
    ["early", "2026-12-25T10:00:00.000Z", "19:00"],
    ["late", "2026-12-25T14:30:00.000Z", "23:30"],
    ["default", "2026-12-26T11:00:00.000Z", null],
  ]);
  check("  └ 既定の時刻を読めなければ、古い時刻を返さずに失敗で返す", (await nativeOf(real, RETIMED_NATIVE, { setting: (key) => (key === "schedule_source_mode" ? { ok: true, value: "native" } : { ok: false }) })).status, 500);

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
  /** 過ぎた日・中止の扱い (2026-12-29)。画面に出る行と同じ日だけを受ける。 */
  const memoDays = async (mods) => {
    const past16 = "2026/12/16(水) 21:30~0:00"; // 外した日。シートに行が残っている
    const past17 = "2026/12/17(木) 21:30~0:00"; // シートの過去の行。開催した記録が無い
    const LEFT = { ...SHEET, data: { ...SHEET.data, sessions: [...SHEET.data.sessions, { ...SHEET.data.sessions[2], rawDate: past16, date: new Date("2026-12-16T21:30:00+09:00") }] } };
    const at = async (raw_date, rows, over = {}) => {
      const tables = { ...scheduleTables(), schedule_past_sessions: [...scheduleTables().schedule_past_sessions, ...rows] };
      stage({ ...tables, ...over.tables }, { sheet: () => LEFT, ...over, db: { rpc: (_n, a) => ({ data: { id: "new", raw_date: a.p_raw_date }, error: null }) } });
      return (await answer(await mods.memos.POST(request("/api/v1/memos", { method: "POST", body: { raw_date, body: "x" } })))).status;
    };
    const cancelled = { ...NATIVE, tables: { native_schedule_sessions: [{ ...nativeRow("x", "26(土)", "2026-12-26T12:00:00+00:00", null), status: "CANCELLED" }] } };
    return {
      "外した日 (シートに行が残っている)": await at(past16, []),
      開催しなかった候補日: await at(past17, []),
      外した日の時刻違い: await at(DROPPED[1].raw_date, DROPPED),
      まとめて返した日: await at(RETIMED[1].raw_date, RETIMED),
      "まとめられた側の日付キー (mergedRawDates)": await at(RETIMED[0].raw_date, RETIMED),
      今日から先のシートの行: await at("2026/12/24(木) 21:30~0:00", []),
      自前作成式で中止にした予定: await at("2026/12/26(土) 21:00~23:00", [], cancelled),
    };
  };
  const SHOWN_DAYS = {
    "外した日 (シートに行が残っている)": 400,
    開催しなかった候補日: 400,
    外した日の時刻違い: 400,
    まとめて返した日: 201,
    "まとめられた側の日付キー (mergedRawDates)": 201,
    今日から先のシートの行: 201,
    自前作成式で中止にした予定: 400,
  };
  check("画面に出ない日のメモは受けない", await memoDays(real), SHOWN_DAYS);

  // ---- 10. 分析メモ ----
  console.log("\n10. 分析メモ");
  const EVIDENCE = [{ type: "pull", reportCode: "OPEN0000000000001", fightId: 1 }];
  const FINDING = { type: "problem", text: "散開が遅れる", count: { hit: 3, of: 10 }, evidence: EVIDENCE };
  const INPUT = {
    category: "open", kind: "weekly", subject: "2026-12-15", title: "突破率は横ばい", summary: "要約",
    findings: [FINDING], generator: "Muse", dataAsOf: "2026-12-22T08:54:00+09:00",
  };
  const MEMO = {
    draft: "44444444-4444-4444-8444-444444444441",
    approved: "44444444-4444-4444-8444-444444444442",
    rejected: "44444444-4444-4444-8444-444444444443",
    hidden: "44444444-4444-4444-8444-444444444444",
    others: "44444444-4444-4444-8444-444444444445",
  };
  const HASH = "a".repeat(64);
  const memoRow = (id, over = {}) => ({
    id, category_id: "c-open", kind: "weekly", subject_key: "2026-12-15", status: "approved", title: "題名",
    summary: "要約", findings: [FINDING, { ...FINDING, type: "next", text: "塔の順を決める", count: null, evidence: [] }],
    body: "長文", generator: "Muse", data_as_of: ago(HOUR), pulls_at_post: 4, content_hash: HASH, edited: false,
    archived_reason: null, review_note: null, owner_discord_id: ME, author_label: "Muse", reviewed_by_id: OTHER,
    reviewed_at: null, created_at: ago(HOUR), updated_at: ago(HOUR), ...over,
  });
  const memoTables = (over = {}) => ({
    ...contentTables(),
    native_schedule_members: [
      { display_name: "たろう", fflogs_character_name: "Taro Yamada", schedule_aliases: ["旧たろう"] },
    ],
    analysis_memos: [
      memoRow(MEMO.draft, { status: "draft", subject_key: "2026-12-22", title: "下書き" }),
      memoRow(MEMO.approved),
      memoRow(MEMO.rejected, { status: "archived", archived_reason: "rejected", review_note: "4 本目が抜けている", subject_key: "2026-12-08" }),
      memoRow(MEMO.hidden, { category_id: "c-hidden", title: HIDDEN }),
      memoRow(MEMO.others, { status: "draft", subject_key: "2026-12-01", owner_discord_id: OTHER, title: "別の連携先" }),
    ],
    ...over,
  });
  const CREATED = () => ({ data: { id: MEMO.draft, status: "draft", result: "created" }, error: null });
  const send = async (mods, body, over = {}) => {
    const { db } = stage(memoTables(over.tables), { ...over, db: { rpc: over.rpc ?? CREATED, fail: over.fail } });
    const r = await answer(await mods.analysis.POST(request("/api/v1/analysis-memos", { method: "POST", body })));
    return { r, rpc: db.log.filter((q) => q.op === "rpc"), writes: db.writes().filter((q) => q.table !== "api_keys") };
  };
  {
    const ok = await send(real, INPUT);
    const a = ok.rpc[0]?.args ?? {};
    check("下書きを DB の関数で 1 件だけ書き、201", [ok.r.status, ok.r.data, ok.writes.length, ok.rpc.map((q) => q.name)], [201, { id: MEMO.draft, status: "draft", result: "created", warnings: [] }, 1, ["save_analysis_memo_draft"]]);
    check(
      "  └ 対象・持ち主・期間の pull 数・上限を渡す",
      [a.p_category_id, a.p_kind, a.p_subject_key, a.p_owner_discord_id, a.p_author_label, a.p_pulls_at_post, a.p_draft_limit, a.p_data_as_of],
      ["c-open", "weekly", "2026-12-15", ME, "Muse", 1, 30, "2026-12-21T23:54:00.000Z"],
    );
    const hashOf = async (body) => (await send(real, body)).rpc[0]?.args.p_content_hash;
    const reordered = Object.fromEntries(Object.entries({ ...INPUT, dataAsOf: "2026-12-22T09:30:00+09:00" }).reverse());
    check("  └ データの時刻と欄の順が違うだけなら、同じ内容とみなす", [/^[0-9a-f]{64}$/.test(a.p_content_hash), await hashOf(reordered) === a.p_content_hash], [true, true]);
    check("  └ 文が違えば、違う内容とみなす", (await hashOf({ ...INPUT, summary: "別の要約" })) === a.p_content_hash, false);
    const again = await send(real, INPUT, { rpc: () => ({ data: { id: MEMO.rejected, status: "archived", result: "unchanged" }, error: null }) });
    check("同じ内容の再送は 200 で、今ある状態を返す", [again.r.status, again.r.data.status, again.r.data.result], [200, "archived", "unchanged"]);

    const refused = {};
    const refuse = async (name, body, over) => {
      const x = await send(real, body, over);
      refused[name] = [x.r.status, x.r.code, x.rpc.length];
    };
    const other = { ...INPUT, findings: [{ ...FINDING, evidence: [{ type: "pull", reportCode: "NONE0000000000001", fightId: 1 }] }] };
    await refuse("範囲が無い", INPUT, { tables: { api_keys: [keyRow({ scopes: ALL.filter((x) => x !== "write:analysis") })] } });
    await refuse("ロール限定のコンテンツ", { ...INPUT, category: "hidden" });
    await refuse("無いコンテンツ", { ...INPUT, category: "nothing" });
    await refuse("別のコンテンツの pull が根拠", other);
    await refuse("無い番号の pull が根拠", { ...INPUT, findings: [{ ...FINDING, evidence: [...EVIDENCE, { type: "pull", reportCode: "OPEN0000000000001", fightId: 99 }] }] });
    await refuse("知らない欄", { ...INPUT, status: "approved" });
    await refuse("週次の対象が火曜でない", { ...INPUT, subject: "2026-12-16" });
    await refuse("まだ来ていない日", { ...INPUT, kind: "session-review", subject: "2026-12-25" });
    await refuse("本文が null", "null");
    await refuse("本文が JSON でない", "{");
    check("断るときは DB の関数を呼ばない", refused, {
      範囲が無い: [403, "forbidden", 0],
      ロール限定のコンテンツ: [400, "bad_request", 0],
      無いコンテンツ: [400, "bad_request", 0],
      "別のコンテンツの pull が根拠": [400, "bad_request", 0],
      "無い番号の pull が根拠": [400, "bad_request", 0],
      知らない欄: [400, "bad_request", 0],
      週次の対象が火曜でない: [400, "bad_request", 0],
      まだ来ていない日: [400, "bad_request", 0],
      "本文が null": [400, "bad_request", 0],
      "本文が JSON でない": [400, "bad_request", 0],
    });
    const secret = await send(real, { ...INPUT, category: "hidden" });
    const absent = await send(real, { ...INPUT, category: "nothing" });
    check("  └ ロール限定のコンテンツは、無いコンテンツと同じ答え (あることを教えない)", secret.r.json, absent.r.json);

    const failed = {};
    for (const message of ["analysis_memo_draft_taken", "analysis_memo_draft_limit", "relation secret_table"]) {
      const x = await send(real, INPUT, { rpc: () => ({ data: null, error: { message } }) });
      failed[message] = [x.r.status, x.r.code, JSON.stringify(x.r.json).includes(message)];
    }
    check("別の連携先の下書き・上限は 409、DB の失敗は 500 (DB の文は返さない)", failed, {
      analysis_memo_draft_taken: [409, "draft_exists", false],
      analysis_memo_draft_limit: [409, "limit_reached", false],
      "relation secret_table": [500, "internal", false],
    });
    const named = await send(real, { ...INPUT, body: "旧たろうと taro yamada の位置" });
    check("メンバーの名前に当たる語は、受けたうえで知らせる (名前は返さない)", [named.r.status, named.r.data.warnings.map((w) => w.code), /たろう|yamada/i.test(JSON.stringify(named.r.json))], [201, ["member_name"], false]);
    const partial = await send(real, INPUT, { fail: (q) => q.table === "native_schedule_members" || (q.table === "fflogs_fights" && q.count) });
    check("名前と pull 数を確かめられなくても、下書きは受ける", [partial.r.status, partial.r.data?.warnings.map((w) => w.code), partial.rpc[0]?.args.p_pulls_at_post], [201, ["member_name_unchecked"], null]);
    check("根拠を確かめられないときは受けない", [(await send(real, INPUT, { fail: (q) => q.table === "fflogs_fights" })).r.status], [500]);
  }
  // 設定ごとの公開 (上の試しは、設定が「承認してから」の側の値で動いている)。
  const AUTO = { setting: () => ({ ok: true, value: null }) };
  const rpcOf = (approve = { data: "ok", error: null }, saved = CREATED()) => (name) => (name === "approve_analysis_memo" ? approve : saved);
  const publish = async (mods, body, over = {}) => {
    const x = await send(mods, body, { ...AUTO, rpc: rpcOf(), ...over });
    const call = x.rpc.find((q) => q.name === "approve_analysis_memo");
    return { ...x, call, seen: [x.r.status, x.r.data?.status, x.r.data?.warnings.map((w) => w.code), Boolean(call)] };
  };
  const OPEN_DRAFT = [201, "draft", ["needs_approval"], false];
  const priorMemo = (over) => ({ tables: { analysis_memos: [memoRow("past", over)] } });
  {
    const ok = await publish(real, INPUT);
    const a = ok.call?.args ?? {};
    check("設定が無ければ、届いたら公開する", ok.seen, [201, "approved", [], true]);
    check(
      "  └ 保存した下書きを、届いた内容のまま公開する (承認した人の欄は固定の値)",
      [ok.rpc.map((q) => q.name), a.p_id, a.p_expected_hash === ok.rpc[0].args.p_content_hash, a.p_title, a.p_findings?.length, a.p_edited, a.p_reviewer_id],
      [["save_analysis_memo_draft", "approve_analysis_memo"], MEMO.draft, true, INPUT.title, 1, false, "auto"],
    );
    const asked = [];
    const by = {};
    for (const value of ["auto", "manual", "unknown"]) by[value] = (await publish(real, INPUT, { setting: (key) => (asked.push(key), { ok: true, value }) })).seen;
    check("設定が「承認してから」・知らない値なら、下書きのまま", [by, [...new Set(asked)]], [{ auto: [201, "approved", [], true], manual: [201, "draft", [], false], unknown: [201, "draft", [], false] }, ["analysis_memos_approval"]]);
    const held = {
      設定を読めない: await publish(real, INPUT, { setting: () => ({ ok: false }) }),
      前に却下した: await publish(real, INPUT, priorMemo({ status: "archived", archived_reason: "rejected" })),
      前に取り下げた: await publish(real, INPUT, priorMemo({ status: "archived", archived_reason: "withdrawn" })),
      公開中の文を直している: await publish(real, INPUT, priorMemo({ edited: true })),
      前のメモを読めない: await publish(real, INPUT, { fail: (q) => q.table === "analysis_memos" }),
    };
    check("自動でも、下書きのまま残して理由を返すもの", Object.fromEntries(Object.entries(held).map(([k, v]) => [k, v.seen])), Object.fromEntries(Object.keys(held).map((k) => [k, OPEN_DRAFT])));
    check("  └ 名前がある・名前を確かめられない", [(await publish(real, { ...INPUT, summary: "旧たろうの位置" })).seen, (await publish(real, INPUT, { fail: (q) => q.table === "native_schedule_members" })).seen], [[201, "draft", ["member_name", "needs_approval"], false], [201, "draft", ["member_name_unchecked", "needs_approval"], false]]);
    // 名簿に無い人 (抜けた人・代理の人) の名前も、同期式のシートから保存した日の分で見つける。
    const PAST_NAMES = { tables: { schedule_past_sessions: [{ raw_date: "2026/12/01(火) 21:30~0:00", user_names: ["たろう", "助っ人さん"] }, { raw_date: "2026/12/02(水) 21:30~0:00", user_names: null }] } };
    check(
      "  └ 名簿に無くても、過去の日のシートにある名前・その名前を読めない",
      [(await publish(real, { ...INPUT, summary: "助っ人さんの位置" }, PAST_NAMES)).seen, (await publish(real, INPUT, PAST_NAMES)).seen, (await publish(real, INPUT, { fail: (q) => q.table === "schedule_past_sessions" })).seen],
      [[201, "draft", ["member_name", "needs_approval"], false], [201, "approved", [], true], [201, "draft", ["member_name_unchecked", "needs_approval"], false]],
    );
    const NO_ROSTER = { tables: { native_schedule_members: [{ display_name: "位", fflogs_character_name: null, schedule_aliases: null }] } };
    check("  └ 名簿に探せる名前が無い・出力元の名前に入っている", [(await publish(real, INPUT, NO_ROSTER)).seen, (await publish(real, { ...INPUT, generator: "たろうの Muse" })).seen], [[201, "draft", ["member_name_unchecked", "needs_approval"], false], [201, "draft", ["member_name", "needs_approval"], false]]);
    const late = [];
    for (const got of [{ data: null, error: { message: "relation secret_table" } }, { data: "changed", error: null }]) {
      const x = await publish(real, INPUT, { rpc: rpcOf(got) });
      late.push([x.seen, JSON.stringify(x.r.json).includes("secret_table")]);
    }
    check("公開だけに失敗したら、下書きで受けたと答える (DB の文は返さない)", late, [[[201, "draft", ["needs_approval"], true], false], [[201, "draft", ["needs_approval"], true], false]]);
    const free = {
      置き換わった旧版: await publish(real, INPUT, priorMemo({ status: "archived", archived_reason: "replaced" })),
      別の週の却下: await publish(real, INPUT, priorMemo({ status: "archived", archived_reason: "rejected", subject_key: "2026-12-08" })),
      別の種別の却下: await publish(real, INPUT, priorMemo({ status: "archived", archived_reason: "rejected", kind: "session-review" })),
      直していない公開中のメモ: await publish(real, INPUT, priorMemo({})),
    };
    check("関係の無い前のメモでは止めない", Object.values(free).map((v) => v.seen[1]), Object.keys(free).map(() => "approved"));
    const again = async (status) => (await publish(real, INPUT, { rpc: rpcOf(undefined, { data: { id: MEMO.draft, status, result: "unchanged" }, error: null }) })).seen;
    check("同じ内容の再送は、下書きのままなら公開し、却下済みなら触らない", [await again("draft"), await again("archived")], [[200, "approved", [], true], [200, "archived", [], false]]);
  }
  const listAt = async (mods, query, keyOver) => {
    stage(memoTables({ api_keys: [keyRow(keyOver)] }));
    return answer(await mods.analysis.GET(request(`/api/v1/analysis-memos${query}`)));
  };
  {
    const ids = (r) => (r.data ? [r.data.memos.map((x) => x.id), r.data.total] : [r.status, r.code]);
    const all = await listAt(real, "");
    check("既定は承認済みだけ・ロール限定のコンテンツは出ない", ids(all), [[MEMO.approved], 1]);
    check(
      "  └ 期間・項目・長文を返し、人の ID と却下の理由の欄は無い",
      [all.data.memos[0].period, all.data.memos[0].findings.length, all.data.memos[0].body, new RegExp(`${ME}|${OTHER}|reviewNote|reviewed_by`).test(JSON.stringify(all.json))],
      [{ from: "2026-12-15", to: "2026-12-21" }, 2, "長文", false],
    );
    check("  └ ロールを持つ人のキーには出る (目印を置けている)", ids(await listAt(real, "", { owner_roles: [ADMIN_ROLE, SECRET_ROLE] }))[1], 2);
    stage({ ...memoTables(), analysis_memos: [memoRow("auto", { reviewed_by_id: "auto", reviewed_at: ago(HOUR) }), memoRow("person", { subject_key: "2026-12-08", reviewed_at: ago(HOUR) })] });
    const marks = (await answer(await real.analysis.GET(request("/api/v1/analysis-memos")))).data.memos;
    check("  └ 自動で公開したものは印を付け、確かめた時刻を付けない", marks.map((x) => [x.id, x.autoPublished, x.reviewedAt === null]), [["auto", true, true], ["person", false, false]]);
    const READ_ONLY = { scopes: ["read:docs"] };
    check("読み取りだけのキーでも承認済みは読める", ids(await listAt(real, "", READ_ONLY)), [[MEMO.approved], 1]);
    check("  └ 下書きと却下済みは断る", [ids(await listAt(real, "?status=draft", READ_ONLY)), ids(await listAt(real, "?status=archived", READ_ONLY))], [[403, "forbidden"], [403, "forbidden"]]);
    check("read:docs の無いキーには返さない", ids(await listAt(real, "", { scopes: ["write:analysis"] })), [403, "forbidden"]);
    check("下書きは、自分が送った分だけ", ids(await listAt(real, "?status=draft")), [[MEMO.draft], 1]);
    check("  └ 作った人が同じでも、名前の違うキーには返さない", ids(await listAt(real, "?status=draft", { label: "別の AI" })), [[], 0]);
    const archived = await listAt(real, "?status=archived");
    check("却下した分は、理由つきで読める", [ids(archived), archived.data.memos[0].archivedReason, archived.data.memos[0].reviewNote], [[[MEMO.rejected], 1], "rejected", "4 本目が抜けている"]);
    check("検索は項目の文と長文にも当たる", [ids(await listAt(real, "?q=塔の順")), ids(await listAt(real, "?q=長文")), ids(await listAt(real, "?q=無い語"))], [[[MEMO.approved], 1], [[MEMO.approved], 1], [[], 0]]);
    check("種別・コンテンツで絞る", [ids(await listAt(real, "?kind=session-review")), ids(await listAt(real, "?category=open&kind=weekly")), ids(await listAt(real, "?category=hidden"))], [[[], 0], [[MEMO.approved], 1], [[], 0]]);
    check("知らない種別・状態は 400", [ids(await listAt(real, "?kind=daily")), ids(await listAt(real, "?status=all"))], [[400, "bad_request"], [400, "bad_request"]]);
    check("総数を超えた offset は、空のページと総数", ids(await listAt(real, "?offset=50")), [[], 1]);
  }
  const NOT_ADMIN = { admin: () => ({ ok: false, reason: "not_admin" }), viewer: { userId: "u", discordId: ME, roles: [] } };
  // 過去の分をまとめて送った形: 週次 65 件を古い順に承認し (新しい週ほど先に届いた)、日次 40 件を足す。
  const OPEN = "55555555-5555-4555-8555-555555555551";
  const CLOSED = "55555555-5555-4555-8555-555555555552";
  const dayOf = (first, i, step) => new Date(Date.parse(first) + i * step * 24 * HOUR).toISOString().slice(0, 10);
  const WEEKS = Array.from({ length: 65 }, (_, i) => dayOf("2025-09-23", i, 7));
  const DAYS = Array.from({ length: 40 }, (_, i) => dayOf("2026-11-01", i, 1));
  const backfill = () => ({
    ...contentTables(),
    categories: [category(OPEN, { slug: "open" }), category(CLOSED, { slug: "hidden", required_role_ids: [SECRET_ROLE] })],
    analysis_memos: [
      ...WEEKS.map((d, i) => memoRow(`w${i}`, { category_id: OPEN, subject_key: d, created_at: ago((i + 1) * HOUR) })),
      ...DAYS.map((d, i) => memoRow(`d${i}`, { category_id: OPEN, kind: "session-review", subject_key: d, created_at: ago((i + 1) * HOUR) })),
      memoRow("draft", { category_id: OPEN, status: "draft", subject_key: "2026-12-22" }),
      memoRow("secret", { category_id: CLOSED }),
    ],
  });
  const older = async (mods, input, over = {}) => {
    const { db } = stage(backfill(), over);
    return { r: await mods.memoActions.fetchOlderAnalysisMemosAction(input), queries: db.log.length };
  };
  {
    stage(backfill());
    const first = await real.memoStore.fetchAnalysisMemoOverview(OPEN, false);
    const newest = (list) => [...list].sort().reverse();
    const subjects = (page) => page.memos.map((x) => x.subject);
    check("一覧は週次と日次を別々に、対象の日の新しい順で 30 件ずつ (総数つき)", [subjects(first.approved.weekly), first.approved.weekly.total, subjects(first.approved.daily), first.approved.daily.total], [newest(WEEKS).slice(0, 30), 65, newest(DAYS).slice(0, 30), 40]);
    check("  └ メンバーには下書きを渡さない", first.drafts, []);
    const all = subjects(first.approved.weekly);
    for (const offset of [30, 60]) all.push(...subjects((await older(real, { categoryId: OPEN, group: "weekly", offset }, NOT_ADMIN)).r));
    check("「もっと読む」でつなぐと、いちばん古い週まで抜けも重なりも無い", all, newest(WEEKS));
    check("  └ 総数を超えた位置は、空と総数", (await older(real, { categoryId: OPEN, group: "daily", offset: 90 })).r, { ok: true, memos: [], total: 40 });
    const refused = {};
    for (const [name, input, over] of [
      ["ロール限定のコンテンツ", { categoryId: CLOSED, group: "weekly", offset: 0 }, NOT_ADMIN],
      ["知らない見出し", { categoryId: OPEN, group: "draft", offset: 0 }],
      ["位置が負", { categoryId: OPEN, group: "weekly", offset: -1 }],
      ["位置が小数", { categoryId: OPEN, group: "weekly", offset: 1.5 }],
      ["形が違う", null],
      ["デモのゲストの回数", { categoryId: OPEN, group: "weekly", offset: 0 }, { ...NOT_ADMIN, guest: () => "待ってください" }],
    ]) refused[name] = (await older(real, input, over)).r.ok;
    check("断るもの", refused, Object.fromEntries(Object.keys(refused).map((k) => [k, false])));
  }
  const act = async (mods, name, input, over = {}) => {
    const { db } = stage(memoTables(), { ...over, db: { rpc: over.rpc ?? (() => ({ data: "ok", error: null })) } });
    const r = await mods.memoActions[name](input);
    return { r, rpc: db.log.filter((q) => q.op === "rpc"), writes: db.writes(), queries: db.log.length, row: (id) => db.tables.analysis_memos.find((x) => x.id === id) };
  };
  const REVIEW = { title: "直した題名", summary: "要約", findings: [{ index: 0, text: "散開が遅れる" }], includeBody: false };
  {
    const seen = async (id, over) => (await act(real, "fetchAnalysisMemoDetailAction", id, over)).r;
    const mine = await seen(MEMO.approved, NOT_ADMIN);
    check("メンバーは承認済みの中身を読める (照合の値・名前の確かめは渡さない)", [mine.ok, mine.detail?.findings.length, mine.detail?.contentHash, mine.detail?.memberNames], [true, 2, null, []]);
    check("  └ 同じ期間のポータルの数字と、届いたときの pull 数を付ける", [mine.detail?.stats?.pulls, mine.detail?.pullsAtPost], [1, 4]);
    check("メンバーは下書き・却下済み・ロール限定のメモを読めない", [(await seen(MEMO.draft, NOT_ADMIN)).ok, (await seen(MEMO.rejected, NOT_ADMIN)).ok, (await seen(MEMO.hidden, NOT_ADMIN)).ok], [false, false, false]);
    check("管理者は下書きを読める (照合の値つき)。ロール限定は管理者でも読めない", [(await seen(MEMO.draft)).detail?.contentHash, (await seen(MEMO.hidden)).ok], [HASH, false]);
    // 画面を開いた後に送り直された下書き: 照合の値と同じ版の題名・要約・出力元を渡す。
    stage(memoTables({ analysis_memos: [memoRow(MEMO.draft, { status: "draft", title: "2 版の題名", summary: "2 版の要約", generator: "2 版の出力元", data_as_of: ago(0), content_hash: "b".repeat(64) })] }));
    const second = (await real.memoActions.fetchAnalysisMemoDetailAction(MEMO.draft)).detail;
    check("  └ 題名・要約・出力元も、照合の値と同じ版のものを渡す", [second?.title, second?.summary, second?.generator, second?.dataAsOf, second?.contentHash], ["2 版の題名", "2 版の要約", "2 版の出力元", ago(0), "b".repeat(64)]);
    const guest = await act(real, "fetchAnalysisMemoDetailAction", MEMO.approved, { ...NOT_ADMIN, guest: () => "待ってください" });
    check("デモのゲストは回数で止まる (止まったら DB を読まない)", [guest.r, guest.queries], [{ ok: false, reason: "待ってください" }, 0]);

    const approve = (mods, over, input = {}) => act(mods, "approveAnalysisMemoAction", { id: MEMO.draft, contentHash: HASH, review: REVIEW, ...input }, over);
    const ok = await approve(real);
    const a = ok.rpc[0]?.args ?? {};
    check(
      "承認は DB の関数を 1 回。直した文・採用した項目・承認した人を渡し、直したことを印す",
      [ok.r, ok.rpc.map((q) => q.name), a.p_expected_hash, a.p_title, a.p_findings?.length, a.p_body, a.p_edited, a.p_reviewer_id],
      [{ ok: true }, ["approve_analysis_memo"], HASH, "直した題名", 1, null, true, ME],
    );
    const stopped = {
      管理者でない: await approve(real, NOT_ADMIN),
      見た内容と違う: await approve(real, {}, { contentHash: "b".repeat(64) }),
      もう承認済み: await approve(real, {}, { id: MEMO.approved }),
      ロール限定のコンテンツ: await approve(real, {}, { id: MEMO.hidden }),
      採用した項目が無い: await approve(real, {}, { review: { ...REVIEW, findings: [] } }),
      題名が空: await approve(real, {}, { review: { ...REVIEW, title: " " } }),
      無い項目を指す: await approve(real, {}, { review: { ...REVIEW, findings: [{ index: 9, text: "x" }] } }),
    };
    check("承認を止めるときは DB の関数を呼ばない", Object.fromEntries(Object.entries(stopped).map(([k, v]) => [k, [v.r.ok, v.rpc.length]])), Object.fromEntries(Object.keys(stopped).map((k) => [k, [false, 0]])));
    const late = [];
    for (const data of ["changed", "not_draft", "missing", null]) late.push((await approve(real, { rpc: () => ({ data, error: null }) })).r.ok);
    check("DB の関数が ok 以外を返したら、成功にしない", late, [false, false, false, false]);

    const reject = await act(real, "rejectAnalysisMemoAction", { id: MEMO.draft, contentHash: HASH, note: " 抜けがある " });
    const rejected = reject.row(MEMO.draft);
    check("却下は下書きを引っ込め、理由と操作した人を残す", [reject.r, rejected.status, rejected.archived_reason, rejected.review_note, rejected.reviewed_by_id], [{ ok: true }, "archived", "rejected", "抜けがある", ME]);
    const moved = await act(real, "rejectAnalysisMemoAction", { id: MEMO.draft, contentHash: "b".repeat(64), note: "" });
    check("  └ 見た内容と違えば書かず、失敗を返す", [moved.r.ok, moved.row(MEMO.draft).status], [false, "draft"]);
    const withdraw = await act(real, "withdrawAnalysisMemoAction", { id: MEMO.approved, note: "" });
    check("取り下げは承認済みだけ", [withdraw.r.ok, withdraw.row(MEMO.approved).archived_reason, (await act(real, "withdrawAnalysisMemoAction", { id: MEMO.draft, note: "" })).r.ok], [true, "withdrawn", false]);
    const gone = (r) => [r.status, r.archived_reason, r.title, r.summary, r.findings, r.body, r.generator, r.review_note, r.subject_key, r.content_hash === HASH];
    const erase = {};
    for (const [name, id] of [["承認済み", MEMO.approved], ["下書き", MEMO.draft], ["却下済み", MEMO.rejected]]) {
      const x = await act(real, "deleteAnalysisMemoAction", id);
      erase[name] = [x.r.ok, gone(x.row(id)), x.writes.length];
    }
    check("完全な削除は、文を全部消し、対象の日と断ったことだけを残す", erase, {
      承認済み: [true, ["archived", "withdrawn", "-", "-", [], null, "-", null, "2026-12-15", true], 1],
      下書き: [true, ["archived", "rejected", "-", "-", [], null, "-", null, "2026-12-22", true], 1],
      却下済み: [true, ["archived", "rejected", "-", "-", [], null, "-", null, "2026-12-08", true], 1],
    });
    const whole = [];
    for (const over of [{ archived_reason: "replaced" }, { archived_reason: "withdrawn", title: "-", summary: "-", findings: [] }]) {
      const { db } = stage(memoTables({ analysis_memos: [memoRow(MEMO.approved, { status: "archived", ...over }), memoRow(MEMO.draft)] }));
      whole.push([(await real.memoActions.deleteAnalysisMemoAction(MEMO.approved)).ok, db.tables.analysis_memos.map((r) => r.id)]);
    }
    check("  └ 置き換わった旧版と、中身を消した行は、行ごと消える (ほかの行は残る)", whole, [[true, [MEMO.draft]], [true, [MEMO.draft]]]);
    const dash = { status: "archived", archived_reason: "withdrawn", title: "-", summary: "-" };
    const { db: fake } = stage(memoTables({ analysis_memos: [memoRow(MEMO.approved, dash), memoRow("blank", { ...dash, findings: [] })] }));
    const shown = (await real.memoStore.fetchAnalysisMemoOverview("c-open", true)).archived.map((x) => [x.id, x.erased, "findings" in x]);
    await real.memoActions.deleteAnalysisMemoAction(MEMO.approved);
    check("  └ 題名と要約を - にして送ったメモは、消した行とみなさない (消すと、断った印が残る)", [shown, fake.tables.analysis_memos.find((r) => r.id === MEMO.approved)?.findings], [[[MEMO.approved, false, false], ["blank", true, false]], []]);
    const past = (id, reason, h) => memoRow(id, { status: "archived", archived_reason: reason, updated_at: ago(h * HOUR) });
    const many = () => stage(memoTables({ analysis_memos: [...Array.from({ length: 35 }, (_, i) => past(`r${i}`, "replaced", i + 1)), past("no", "rejected", 99), past("back", "withdrawn", 98)] }));
    const split = async (mods, isAdmin = true) => {
      many();
      const o = await mods.memoStore.fetchAnalysisMemoOverview("c-open", isAdmin);
      return [o.archived.map((x) => x.id), o.replaced.length, o.replaced[0]?.id];
    };
    check("置き換わった版は分けて渡す (送り直しがいくら増えても、却下と取り下げが押し出されない)", [await split(real), await split(real, false)], [[["back", "no"], 30, "r0"], [[], 0, undefined]]);
    stage(memoTables({ analysis_memos: [memoRow(MEMO.draft, { status: "draft", generator: "たろうの Muse" })] }));
    check("承認の画面にも、出力元の名前に入った名前を渡す", (await real.memoActions.fetchAnalysisMemoDetailAction(MEMO.draft)).detail?.memberNames, ["たろう"]);
    const denied = [];
    for (const [name, input] of [
      ["rejectAnalysisMemoAction", { id: MEMO.draft, contentHash: HASH, note: "" }],
      ["withdrawAnalysisMemoAction", { id: MEMO.approved, note: "" }],
      ["deleteAnalysisMemoAction", MEMO.approved],
    ]) {
      const x = await act(real, name, input, NOT_ADMIN);
      denied.push([x.r.ok, x.writes.length]);
    }
    check("管理者でなければ、却下・取り下げ・削除のどれもできない", denied, [[false, 0], [false, 0], [false, 0]]);

    const setTo = async (mode, over) => {
      const x = await act(real, "setAnalysisMemoApprovalAction", mode, over);
      return [x.r.ok, x.writes.map((q) => [q.table, q.payload])];
    };
    check(
      "公開の設定は、管理者が決まった値だけを書ける",
      [await setTo("manual"), await setTo("off"), await setTo("auto", NOT_ADMIN)],
      [[true, [["app_settings", { key: "analysis_memos_approval", value: "manual" }]]], [false, []], [false, []]],
    );
    const mode = async (over) => (await act(real, "fetchAnalysisMemoApprovalAction", undefined, over)).r;
    check(
      "  └ 読めないときは、既定の「自動」と答えない",
      [(await mode(AUTO)).mode, (await mode({ setting: () => ({ ok: false }) })).ok, (await mode({ ...AUTO, ...NOT_ADMIN })).ok],
      ["auto", false, false],
    );
  }

  // 根拠の pull の動画。秒数 = オフセット + (その pull の開始 − ログの最初の pull の開始)。
  const CODE = "OPEN0000000000001";
  const videoRow = (id, over) => ({ id, report_code: CODE, video_url: "https://youtu.be/open", offset_seconds: 0, label: null, sort_order: 0, updated_at: ago(1), ...over });
  const videoTables = (over = {}) => memoTables({
    fflogs_fights: [
      fight(CODE, "c-open", { start_ms: 100_000, end_ms: 160_000 }),
      fight(CODE, "c-open", { fight_id: 2, start_ms: 400_500, end_ms: 460_000 }),
      // 同じログに先に入っていた、別のコンテンツの pull (基準にしない)。
      fight(CODE, "c-other", { fight_id: 9, start_ms: 1_000, end_ms: 61_000 }),
    ],
    analysis_memos: [memoRow(MEMO.approved, { findings: [{ ...FINDING, text: "https://evil.example/x を見て", evidence: [{ type: "pull", reportCode: CODE, fightId: 1 }, { type: "pull", reportCode: CODE, fightId: 2 }] }] })],
    fflogs_report_videos: [
      videoRow("v1", { offset_seconds: 30, label: "前半" }),
      videoRow("v2", { video_url: "https://youtu.be/late", offset_seconds: -200, sort_order: 1 }),
      videoRow("v3", { video_url: "javascript:alert(1)", sort_order: 2 }),
      videoRow("v4", { report_code: "ELSE0000000000001", video_url: "https://youtu.be/else" }),
    ],
    ...over,
  });
  const videosOf = async (mods, tables, over = {}) => {
    const { db } = stage(tables, { ...NOT_ADMIN, ...over });
    const r = await mods.memoActions.fetchAnalysisMemoDetailAction(MEMO.approved);
    return { ok: r.ok, videos: r.detail?.videos, dates: r.detail?.dates, read: db.log.map((q) => q.table) };
  };
  {
    const got = await videosOf(real, videoTables());
    const short = (list) => (list ?? []).map((v) => [v.href, v.nth, v.label, v.seconds]);
    check("根拠の pull に、始まる場面からの動画を付ける (練習ログの行と同じ秒数)", [short(got.videos[`${CODE}:1`]), short(got.videos[`${CODE}:2`])], [
      [["https://youtu.be/open?t=30s", 1, "前半", 30]],
      [["https://youtu.be/open?t=330s", 1, "前半", 330.5], ["https://youtu.be/late?t=100s", 2, null, 100.5]],
    ]);
    check("  └ 録画が始まる前の pull・http でない URL・ほかのログの動画・AI の文の URL は出さない", /late.*OPEN0000000000001:2|javascript|else|evil/.test(JSON.stringify(got.videos)), false);
    const none = await videosOf(real, videoTables({ fflogs_report_videos: [] }));
    check("  └ 動画の無いログなら、空で返す", [none.ok, none.videos], [true, {}]);
    const broken = await videosOf(real, videoTables(), { db: { fail: (q) => q.table === "fflogs_report_videos" } });
    check("  └ 動画を読めなくても、分析は読める", [broken.ok, broken.videos], [true, {}]);
    const dated = videoTables({
      fflogs_fights: [
        fight(CODE, "c-open", { session_date: "2026/12/20(日)" }),
        // 予定に紐づいていない pull は、始まった時刻の日本の日付 (UTC では前の日)。
        fight(CODE, "c-open", { fight_id: 2, session_date: null, start_ms: Date.parse("2026-12-20T15:30:00Z") }),
        fight(CODE, "c-open", { fight_id: 3 }),
      ],
    });
    check("根拠の pull に、練習ログの見出しと同じ練習日を付ける (根拠に無い pull は返さない)", (await videosOf(real, dated)).dates, { [`${CODE}:1`]: "2026-12-20", [`${CODE}:2`]: "2026-12-21" });
    const undated = await videosOf(real, dated, { db: { fail: (q) => q.table === "fflogs_fights" } });
    check("  └ 練習日を読めなくても、分析は読める", [undated.ok, undated.dates], [true, {}]);
  }

  // 技名などで探す。
  const find = async (mods, query, over = {}) => {
    const { db } = stage(backfill(), over);
    db.tables.analysis_memos.push(
      memoRow("ability", { category_id: OPEN, subject_key: "2026-12-15", findings: [{ ...FINDING, text: "光の波動で崩れる" }, FINDING] }),
      memoRow("body", { category_id: OPEN, kind: "session-review", subject_key: "2026-12-16", body: "補足: 光の波動の後" }),
      memoRow("wait", { category_id: OPEN, status: "draft", subject_key: "2026-12-17", title: "光の波動" }),
      memoRow("gone", { category_id: OPEN, status: "archived", archived_reason: "withdrawn", subject_key: "2026-12-08", title: "光の波動" }),
      memoRow("secret2", { category_id: CLOSED, title: "光の波動" }),
    );
    const r = await mods.memoActions.searchAnalysisMemosAction({ categoryId: OPEN, query, ...over.input });
    return { r, queries: db.log.length };
  };
  {
    const hit = (await find(real, " 光の波動 ", NOT_ADMIN)).r;
    check(
      "探すと、公開中の分析だけを新しい順に、語が出てくる項目だけつきで返す",
      [hit.total, hit.hits?.map((h) => [h.memo.id, h.findings.map((f) => f.text), h.bodyOnly])],
      [2, [["body", [], true], ["ability", ["光の波動で崩れる"], false]]],
    );
    const many = (await find(real, "塔の順", NOT_ADMIN)).r;
    check("  └ 出すのは 50 件まで (総数は全部)", [many.hits?.length, many.total], [50, 106]);
    const refused = {};
    for (const [name, query, over] of [
      ["空", "  "],
      ["長すぎる", "あ".repeat(61)],
      ["文字列でない", { a: 1 }],
      ["ロール限定のコンテンツ", "光の波動", { input: { categoryId: CLOSED } }],
      ["形の違うコンテンツ", "光の波動", { input: { categoryId: "x" } }],
      ["デモのゲストの回数", "光の波動", { guest: () => "待ってください" }],
    ]) {
      const x = await find(real, query, { ...NOT_ADMIN, ...over });
      refused[name] = [x.r.ok, name === "ロール限定のコンテンツ" || x.queries === 0];
    }
    check("  └ 断るもの (範囲を確かめる前の断りは、DB を読まない)", refused, Object.fromEntries(Object.keys(refused).map((k) => [k, [false, true]])));
  }

  // 見ている人ごとの新着。
  const VIEW = (over) => ({ category_id: OPEN, discord_user_id: ME, seen_at: ago(5 * HOUR), ...over });
  const viewTables = (views) => ({
    ...contentTables(),
    categories: [category(OPEN, { slug: "open" }), category(CLOSED, { slug: "hidden", required_role_ids: [SECRET_ROLE] })],
    analysis_memos: [
      memoRow("n1", { category_id: OPEN, subject_key: "2026-12-15", reviewed_at: ago(HOUR) }),
      memoRow("n2", { category_id: OPEN, kind: "session-review", subject_key: "2026-12-22", reviewed_at: ago(3 * HOUR) }),
      memoRow("n3", { category_id: OPEN, subject_key: "2026-12-08", reviewed_at: ago(24 * 20 * HOUR) }),
      memoRow("n4", { category_id: OPEN, status: "draft", subject_key: "2026-12-22", reviewed_at: null }),
    ],
    analysis_memo_views: views,
  });
  const overviewOf = async (mods, views, viewerId, over) => {
    stage(viewTables(views), over);
    const o = await mods.memoStore.fetchAnalysisMemoOverview(OPEN, true, viewerId);
    const isNew = (x) => x.publishedAt !== null && o.newSince !== null && Date.parse(x.publishedAt) > Date.parse(o.newSince);
    return [[...o.approved.weekly.memos, ...o.approved.daily.memos, ...o.drafts].filter(isNew).map((x) => x.id), o.seenUpTo];
  };
  // 日次が届いていない練習日 (今は 12-24 08:30 JST。12-23 の分は、まだ昼を待っている)。
  const pullOf = (day, importedAt, over = {}) =>
    fight(`LOG${day}`, "c-open", { id: `f-${day}`, session_date: day, start_ms: Date.parse(`${day}T12:30:00Z`), created_at: importedAt, ...over });
  const dailyOf = (day, over = {}) => memoRow(`daily-${day}`, { kind: "session-review", subject_key: day, ...over });
  const missingOf = async (mods, isAdmin = true, over = {}) => {
    const { db } = stage(memoTables({
      fflogs_fights: [
        pullOf("2026-12-17", "2026-12-17T19:00:00+00:00"),
        pullOf("2026-12-20", "2026-12-20T19:00:00+00:00"),
        pullOf("2026-12-21", "2026-12-21T19:00:00+00:00"),
        // 日付をまたいだ pull は前の日に入る。後から足したログは、待つ時刻を延ばさない。
        pullOf("2026-12-22", ago(HOUR)),
        pullOf("2026-12-22", "2026-12-22T19:00:00.123456+00:00", { fight_id: 2, id: "f-late", session_date: "2026/12/22(火) 21:30~0:00", start_ms: Date.parse("2026-12-22T15:30:00Z") }),
        pullOf("2026-12-23", "2026-12-23T19:00:00+00:00"),
        pullOf("2026-12-19", "2026-12-19T19:00:00+00:00", { category_id: "c-hidden" }),
      ],
      analysis_memos: [
        dailyOf("2026-12-17"),
        dailyOf("2026-12-20", { status: "archived", archived_reason: "rejected" }),
        dailyOf("2026-12-21", { status: "draft" }),
        // 別のコンテンツの日次と、同じ日に始まる週次は、届いたことにしない。
        dailyOf("2026-12-22", { id: "other", category_id: "c-hidden" }),
        memoRow("weekly", { subject_key: "2026-12-22" }),
      ],
    }), over);
    const o = await mods.memoStore.fetchAnalysisMemoOverview("c-open", isAdmin);
    return [o.missingDaily, db.log.some((q) => q.table === "fflogs_fights")];
  };
  check("日次が届いていない練習日を、管理者にだけ渡す (承認待ちと却下は「届いた」)", [await missingOf(real), await missingOf(real, false)], [[["2026-12-22"], true], [[], false]]);
  const unreadable = [];
  for (const fail of [(q) => q.table === "fflogs_fights", (q) => q.table === "analysis_memos" && q.orders.length === 2 && q.range !== null]) {
    unreadable.push((await missingOf(real, true, { db: { fail } }))[0]);
  }
  check("  └ 確かめられないときは出さず、カードはそのまま出す", unreadable, [[], []]);
  // 同じ夜を 2 人が上げた: 片方は予定 (12-21) に紐づき、もう片方は 0 時過ぎの録り直しで
  // 始まった日 (12-22) に入る。12-22 は practice-sessions に出ず、日次も届きようがない。
  const twoLogs = async (mods, over = {}) => {
    const at = Date.parse("2026-12-21T15:30:00Z");
    const log = (code, n, day) => pullOf("2026-12-21", "2026-12-21T19:00:00+00:00", { id: `${code}-${n}`, report_code: code, fight_id: n, session_date: day, start_ms: at + n * 10 * MIN, end_ms: at + n * 10 * MIN + MIN });
    stage(memoTables({
      fflogs_fights: [log("LONG", 1, "2026-12-21"), log("LONG", 2, "2026-12-21"), log("LONG", 3, "2026-12-21"), log("SHORT", 2, null), log("SHORT", 3, null)],
      analysis_memos: [dailyOf("2026-12-17"), dailyOf("2026-12-21")],
      ...over.tables,
    }), over);
    return (await mods.memoStore.fetchAnalysisMemoOverview("c-open", true)).missingDaily;
  };
  check("  └ 数えない pull しか無い日は「届いていない」に入れない", await twoLogs(real), []);
  check("  └ 数える pull がある日は、これまでどおり出す", await twoLogs(real, { tables: { analysis_memos: [dailyOf("2026-12-17")] } }), ["2026-12-21"]);
  check("  └ 数えない pull を確かめられないときは出さない", await twoLogs(real, { tables: { analysis_memos: [dailyOf("2026-12-17")] }, db: { fail: (q) => q.table === "categories" && q.inList > 0 } }), []);
  const mark = async (mods, input, { views = [VIEW()], ...over } = {}) => {
    const { db } = stage(viewTables(views), { ...NOT_ADMIN, ...over });
    const r = await mods.memoActions.markAnalysisMemosSeenAction(input);
    return [r.ok, db.tables.analysis_memo_views.map((x) => [x.discord_user_id === ME ? "自分" : "ほかの人", x.seen_at])];
  };
  {
    check("新着は、見ている人が前に見た時刻より後に公開したもの", await overviewOf(real, [VIEW({ seen_at: ago(2 * HOUR) }), VIEW({ discord_user_id: OTHER, seen_at: ago(0) })], ME), [["n1"], ago(HOUR)]);
    check("  └ 初めて見る人には、この 1 週間に公開したものだけ", await overviewOf(real, [], ME), [["n1", "n2"], ago(HOUR)]);
    check("  └ 全部見た人には何も出さず、記録もしない", await overviewOf(real, [VIEW({ seen_at: ago(HOUR) })], ME), [[], null]);
    check("  └ 見ている人が決まらない (デモのゲスト)・記録を読めないときは、印を出さない", [await overviewOf(real, [], null), await overviewOf(real, [], ME, { db: { fail: (q) => q.table === "analysis_memo_views" } })], [[[], null], [[], null]]);
    const UP = { categoryId: OPEN, upTo: ago(HOUR) };
    check("開くと、本人の時刻だけを進める", [await mark(real, UP), await mark(real, UP, { views: [] }), await mark(real, UP, { views: [VIEW({ discord_user_id: OTHER })] })], [
      [true, [["自分", ago(HOUR)]]],
      [true, [["自分", ago(HOUR)]]],
      [true, [["ほかの人", ago(5 * HOUR)], ["自分", ago(HOUR)]]],
    ]);
    check("  └ 古い画面からは戻さない・先の時刻は今までにする", [await mark(real, { ...UP, upTo: ago(9 * HOUR) }), await mark(real, { ...UP, upTo: "2099-01-01T00:00:00Z" })], [[true, [["自分", ago(5 * HOUR)]]], [true, [["自分", ago(0)]]]]);
    check(
      "  └ 書かないもの (ロール限定・形の違う値・デモのゲスト)",
      [
        await mark(real, { ...UP, categoryId: CLOSED }, { views: [] }),
        await mark(real, { ...UP, categoryId: "x" }, { views: [] }),
        await mark(real, { ...UP, upTo: "きのう" }, { views: [] }),
        await mark(real, null, { views: [] }),
        await mark(real, UP, { views: [], viewer: { userId: "g", discordId: "guest", roles: [], isDemoGuest: true } }),
      ],
      [[false, []], [false, []], [false, []], [false, []], [true, []]],
    );
  }

  // 公開したときの Discord への投稿。
  const ON = { logs_notify_analysis_memo: "true", native_schedule_discord_notify_channel_id: "123" };
  const NOTICE_ID = MEMO.approved;
  const notify = async (mods, memos, { settings = ON, over = {}, status = 200 } = {}) => {
    const sent = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      sent.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response("{}", { status });
    };
    process.env.DISCORD_BOT_TOKEN = "test-token";
    process.env.NEXT_PUBLIC_SITE_URL = "https://portal.example/";
    try {
      stage(memoTables({ analysis_memos: memos }), { setting: (key) => ({ ok: true, value: settings[key] ?? null }), ...over });
      return { result: await mods.memoNotify.postAnalysisMemoNotice(NOTICE_ID), sent };
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.DISCORD_BOT_TOKEN;
      delete process.env.NEXT_PUBLIC_SITE_URL;
    }
  };
  const PRIOR = (reason) => [memoRow(NOTICE_ID), memoRow("past", { status: "archived", archived_reason: reason })];
  {
    const ok = await notify(real, [memoRow(NOTICE_ID, { title: "[P4](https://evil.example) @everyone", summary: "一行目\n# 二行目" })]);
    check("ON なら、題名・要約・練習ログへのリンクを 1 通だけ送る (メンションは飛ばさない)", [ok.result, ok.sent.length, ok.sent[0]?.url, ok.sent[0]?.body.allowed_mentions], ["posted", 1, "https://discord.com/api/v10/channels/123/messages", { parse: [] }]);
    const lines = (ok.sent[0]?.body.content ?? "").replaceAll("\u200b", "<Z>").split("\n");
    check("  └ AI の文は文字としてだけ・押せるのはポータルの URL だけ・項目の文は載せない", lines, [
      "🧭 **コンテンツ c-open** の AI の分析 (週次 2026-12-15〜2026-12-21)",
      "**\\[P4\\]\\(https:<Z>//evil.example\\) @<Z>everyone**",
      "一行目",
      "\\# 二行目",
      "https://portal.example/category/open/logs",
    ]);
    const quiet = {
      未設定: await notify(real, [memoRow(NOTICE_ID)], { settings: {} }),
      設定を読めない: await notify(real, [memoRow(NOTICE_ID)], { over: { setting: () => ({ ok: false }) } }),
      投稿先が無い: await notify(real, [memoRow(NOTICE_ID)], { settings: { logs_notify_analysis_memo: "true" } }),
      出し直し: await notify(real, PRIOR("replaced")),
      取り下げた後の公開: await notify(real, PRIOR("withdrawn")),
      "1 週間より前の週": await notify(real, [memoRow(NOTICE_ID, { subject_key: "2026-12-08" })]),
      ロール限定のコンテンツ: await notify(real, [memoRow(NOTICE_ID, { category_id: "c-hidden" })]),
      もう取り下げた: await notify(real, [memoRow(NOTICE_ID, { status: "archived", archived_reason: "withdrawn" })]),
      前の公開を読めない: await notify(real, [memoRow(NOTICE_ID)], { over: { db: { fail: (q) => q.table === "analysis_memos" && q.limit === 1 } } }),
    };
    check("送らないもの", Object.fromEntries(Object.entries(quiet).map(([k, v]) => [k, [v.result, v.sent.length]])), {
      未設定: ["off", 0],
      設定を読めない: ["failed", 0],
      投稿先が無い: ["no_channel", 0],
      出し直し: ["republished", 0],
      取り下げた後の公開: ["republished", 0],
      "1 週間より前の週": ["old", 0],
      ロール限定のコンテンツ: ["restricted", 0],
      もう取り下げた: ["not_published", 0],
      前の公開を読めない: ["failed", 0],
    });
    check("  └ 前に却下しただけなら送る・Discord が断っても投げない", [(await notify(real, PRIOR("rejected"))).result, (await notify(real, [memoRow(NOTICE_ID)], { status: 403 })).result], ["posted", "failed"]);

    // 呼ぶ所: 公開できたときだけ、その 1 件を知らせる。
    const wired = await build(join(outDir, "wired"), {
      "src/lib/server/analysis-memo-notify.ts": (s) => s.replace("after(() => postAnalysisMemoNotice(id));", "(globalThis.__announced ??= []).push(id);"),
    });
    const announced = async (run) => {
      globalThis.__announced = [];
      await run();
      return globalThis.__announced;
    };
    check(
      "知らせるのは、自動の公開と管理者の承認のとき (下書き・公開の失敗・却下では知らせない)",
      [
        await announced(() => publish(wired, INPUT)),
        await announced(() => act(wired, "approveAnalysisMemoAction", { id: MEMO.draft, contentHash: HASH, review: REVIEW })),
        await announced(() => send(wired, INPUT)),
        await announced(() => publish(wired, INPUT, { rpc: rpcOf({ data: "changed", error: null }) })),
        await announced(() => act(wired, "approveAnalysisMemoAction", { id: MEMO.draft, contentHash: HASH, review: REVIEW }, { rpc: () => ({ data: "changed", error: null }) })),
        await announced(() => act(wired, "rejectAnalysisMemoAction", { id: MEMO.draft, contentHash: HASH, note: "" })),
      ],
      [[MEMO.draft], [MEMO.draft], [], [], [], []],
    );
  }

  // ---- 11. 対照 ----
  console.log("\n11. 対照 (直した所を元に戻した写し)");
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
          .replace('      .lt("parsed_date", new Date(todayMs).toISOString())\n', "")
          .replace("toMs: number = todayMs", "toMs: number")
          .replace("readPastRows(todayMs))", "readPastRows(todayMs, todayMs))")
          .replace("excluded: rows.filter((r) => r.excluded_at).map(candidate),", "excluded: [],")
          .replace("      .filter((r) => !r.excluded_at)\n", ""),
    });
    check("絞らない写しは、これからの日と外した日が過去の日に混ざる", (await scheduleOf(mixed)).pastSessions.length, 4);
    const anyDay = await build(join(outDir, "any-day"), {
      "src/lib/server/read-api-schedule.ts": (s) => s.replace(" && s.date.getTime() >= todayMs)", ")").replace('.neq("status", "CANCELLED")', ""),
    });
    check("今日より前のシートの行・中止を見分けない写しは、画面に出ない日のメモを受ける", Object.values(await memoDays(anyDay)), [201, 201, 400, 201, 201, 201, 201]);
    const input = "src/lib/read-api-input.ts";
    const lenient = await build(join(outDir, "lenient"), {
      [input]: (s) => s.replace('if (typeof v !== "number" || !Number.isFinite(v)) {\n    throw', 'if (typeof v !== "number" || !Number.isFinite(v)) {\n    return fallback;\n    throw').replace("if (!raw) return fallback;\n  const n", "const n"),
    });
    check("読めない数を既定にする写しは、先頭のページを返し、空の limit で 1 件だけになる", [await asked(lenient, { offset: "50" }), await listed(lenient, "?limit=&offset=")], [[60, 50, "t0"], [60, 1, "t0"]]);
    const oneLevel = await build(join(outDir, "one-level"), {
      "src/lib/server/read-api.ts": cut('/[\\\\"]/g', '/"/g'),
    });
    check("1 段しか逃がさない写しは、記号を「何でも」と読む", [await found(oneLevel, "P3_x"), await found(oneLevel, "100%")], [[TITLES[0], TITLES[1]], [TITLES[2], TITLES[3]]]);
    const byLike = await build(join(outDir, "by-like"), {
      "src/app/api/v1/videos/tags/route.ts": cut('.eq("label", label)', '.ilike("label", label)'),
    });
    check("ilike で外す写しは、* を含むタグと一緒にほかのタグも消す", await untag(byLike, { videoId: LINK_OPEN, tags: ["P*"] }), [200, null, ["散開"]]);
    const unmerged = await build(join(outDir, "unmerged"), {
      "src/lib/server/read-api-schedule.ts": cut(".filter((r) => kept.has(r.raw_date))", ".filter((r) => !r.excluded_at)"),
    });
    check("まとめない写しは、同じ日を 2 件返し、外した日の片割れも出す", [(await pastOf(unmerged, RETIMED)).length, (await pastOf(unmerged, DROPPED)).length], [2, 1]);
    const asStored = await build(join(outDir, "as-stored"), {
      "src/lib/server/read-api-schedule.ts": cut("parsed_date: nativeSessionStart(s, defaultStart).toISOString(),", ""),
    });
    check("保存した時刻のまま返す写しは、変える前の時刻と順になる", starts(await nativeOf(asStored, RETIMED_NATIVE)).map(([id, at]) => [id, at.slice(11, 16)]), [["late", "12:00"], ["early", "13:00"], ["default", "12:00"]]);
    const silent = await build(join(outDir, "silent"), {
      "src/lib/server/api-keys.ts": cut("  if (error) throw new Error(`revokeApiKey failed: ${error.message}`);\n  if ((data", "  if (error) return true;\n  if ((data"),
    });
    check("失敗を捨てる写しは、止まっていないキーを「失効した」と答える", await revoke(silent, KEY_ID, contentTables(), { db: { fail: (q) => q.op === "update" } }), [200, true, null]);
    const store = "src/lib/server/analysis-memos.ts";
    const noEvidence = await build(join(outDir, "no-evidence"), { [store]: cut("if (missing.length > 0) {", "if (false) {") });
    check(
      "根拠を確かめない写しは、別のコンテンツの pull を受ける",
      (await send(noEvidence, { ...INPUT, findings: [{ ...FINDING, evidence: [{ type: "pull", reportCode: "NONE0000000000001", fightId: 1 }] }] })).r.status,
      201,
    );
    const guard = "src/lib/server/analysis-memo-auto-publish.ts";
    const unread = await build(join(outDir, "unread"), {
      [guard]: cut('if (!setting.ok) return hold("the publishing setting could not be read");\n  if (parseAnalysisMemoApproval(setting.value)', "if (parseAnalysisMemoApproval(setting.ok ? setting.value : null)"),
    });
    check("設定を読めないのを自動とみなす写しは、公開してしまう", (await publish(unread, INPUT, { setting: () => ({ ok: false }) })).seen[1], "approved");
    const noPast = await build(join(outDir, "no-past"), {
      [guard]: cut('if (rows.some((r) => r.archived_reason === "rejected" || r.archived_reason === "withdrawn")) {', "if (false) {"),
    });
    check("前の却下を見ない写しは、断った週のメモを公開してしまう", (await publish(noPast, INPUT, priorMemo({ status: "archived", archived_reason: "rejected" }))).seen[1], "approved");
    const allDrafts = await build(join(outDir, "all-drafts"), {
      [store]: cut('query = query.eq("owner_discord_id", owner.discordId).eq("author_label", owner.label);', ""),
    });
    check("持ち主で絞らない写しは、別の連携先の下書きも返す", (await listAt(allDrafts, "?status=draft")).data.total, 2);
    const openDrafts = await build(join(outDir, "open-drafts"), {
      [store]: cut('if (!row || (row.status !== "approved" && !viewer.isAdmin)) return null;', "if (!row) return null;"),
    });
    check("状態を見ない写しは、メンバーに下書きを見せる", (await act(openDrafts, "fetchAnalysisMemoDetailAction", MEMO.draft, NOT_ADMIN)).r.ok, true);
    const anyScope = await build(join(outDir, "any-scope"), {
      [store]: cut("return content ? { row, scope, slug: content.slug } : null;", 'return { row, scope, slug: content?.slug ?? "" };'),
    });
    check("コンテンツの範囲を見ない写しは、ロール限定のメモを見せる", (await act(anyScope, "fetchAnalysisMemoDetailAction", MEMO.hidden, NOT_ADMIN)).r.ok, true);
    const anyOlder = await build(join(outDir, "any-older"), {
      [store]: cut("if (!scope.visible.some((c) => c.id === input.categoryId)) return null;", ""),
    });
    check("続きでコンテンツの範囲を見ない写しは、ロール限定のメモを返す", (await older(anyOlder, { categoryId: CLOSED, group: "weekly", offset: 0 }, NOT_ADMIN)).r.total, 1);
    const byArrival = await build(join(outDir, "by-arrival"), {
      [store]: cut('.eq("status", "approved")\n        .order("subject_key", { ascending: false })', '.eq("status", "approved")'),
    });
    stage(backfill());
    check("対象の日で並べない写しは、届いた順になる", (await byArrival.memoStore.fetchAnalysisMemoOverview(OPEN, false)).approved.weekly.memos[0].subject, WEEKS[0]);
    const notice = "src/lib/server/analysis-memo-notify.ts";
    const loud = await build(join(outDir, "loud"), {
      [notice]: (s) => s.replace('if ((before.data ?? []).length > 0) return "republished";', "").replace('.length > 0) return "restricted";', '.length > 99) return "restricted";').replace("|| !isRecentPeriod(period, jstYmdString(new Date()))", ""),
    });
    check(
      "確かめを外した写しは、出し直し・ロール限定・昔の週も投稿する",
      [(await notify(loud, PRIOR("replaced"))).result, (await notify(loud, [memoRow(NOTICE_ID, { category_id: "c-hidden" })])).result, (await notify(loud, [memoRow(NOTICE_ID, { subject_key: "2026-12-08" })])).result],
      ["posted", "posted", "posted"],
    );
    const anyFind = await build(join(outDir, "any-find"), {
      [store]: (s) => s.replace("if (!scope.visible.some((c) => c.id === input.categoryId)) return null;\n  const supabase", "const supabase").replace('.eq("category_id", input.categoryId)\n      .eq("status", "approved")', '.eq("category_id", input.categoryId)'),
    });
    check(
      "範囲と状態を見ない写しは、ロール限定と下書きの分析も探せてしまう",
      [(await find(anyFind, "光の波動", { ...NOT_ADMIN, input: { categoryId: CLOSED } })).r.total, (await find(anyFind, "光の波動", NOT_ADMIN)).r.total],
      [1, 4],
    );
    const unsplit = await build(join(outDir, "unsplit"), { [store]: cut('query.neq("archived_reason", "replaced")', "query") });
    stage(memoTables({ analysis_memos: [...Array.from({ length: 35 }, (_, i) => memoRow(`r${i}`, { status: "archived", archived_reason: "replaced", updated_at: ago((i + 1) * HOUR) })), memoRow("no", { status: "archived", archived_reason: "rejected", updated_at: ago(99 * HOUR) })] }));
    check("分けない写しは、置き換わった版に却下が押し出される", (await unsplit.memoStore.fetchAnalysisMemoOverview("c-open", true)).archived.some((x) => x.id === "no"), false);
    const approvedOnly = await build(join(outDir, "approved-only"), { [store]: cut('.eq("kind", "session-review")\n        .order', '.eq("kind", "session-review")\n        .eq("status", "approved")\n        .order') });
    check("公開したものだけを数える写しは、承認待ちと却下の日も「届いていない」とする", (await missingOf(approvedOnly))[0], ["2026-12-22", "2026-12-21", "2026-12-20"]);
    const views = "src/lib/server/analysis-memo-views.ts";
    const backwards = await build(join(outDir, "backwards"), { [views]: cut('.lt("seen_at", input.upTo)', "") });
    check("前後を見ない写しは、古い画面から開くと見た時刻が戻る", (await mark(backwards, { categoryId: OPEN, upTo: ago(9 * HOUR) }))[1], [["自分", ago(9 * HOUR)]]);
    const everyone = await build(join(outDir, "everyone"), { [views]: cut('.eq("discord_user_id", viewerId)\n    .maybeSingle()', ".maybeSingle()") });
    check("見ている人で絞らない写しは、ほかの人が見た時刻で新着を決める", (await overviewOf(everyone, [VIEW({ discord_user_id: OTHER, seen_at: ago(0) })], ME))[0], []);
    const early = await build(join(outDir, "early"), { [store]: cut("isBeforeVideoStart(seconds) ? null : ", "") });
    check("録画の前かを見ない写しは、映っていない動画も出す", (await videosOf(early, videoTables())).videos[`${CODE}:1`].length, 2);
    const noHash = await build(join(outDir, "no-hash"), {
      "src/lib/server/analysis-memo-actions.ts": cut(' || memo.contentHash !== input.contentHash', ""),
    });
    check("照合しない写しは、見ていない内容を承認しに行く", (await act(noHash, "approveAnalysisMemoAction", { id: MEMO.draft, contentHash: "b".repeat(64), review: REVIEW })).rpc.length, 1);
  }

  // ---- 12. DB の定義 ----
  console.log("\n12. DB の定義");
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
    const LOCK = "PERFORM pg_advisory_xact_lock(hashtextextended('analysis_memos', 0));";
    for (const [name, args] of [
      ["save_analysis_memo_draft", "uuid, text, text, text, text, jsonb, text, text, timestamptz, integer, text, text, text, integer"],
      ["approve_analysis_memo", "uuid, text, text, text, jsonb, text, boolean, text"],
    ]) {
      const body = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\$fn\\$;`).exec(schema)?.[0] ?? "";
      check(`${name}: 同じ鍵で 1 件ずつ・行を押さえる・SECURITY DEFINER にしない`, [body.includes(LOCK), /FOR UPDATE;/.test(body), /SECURITY DEFINER/.test(body)], [true, true, false]);
      const sig = `public.${name}(${args})`;
      check(
        "  └ 呼べるのは service role だけ",
        [
          schema.includes(`REVOKE EXECUTE ON FUNCTION\n  ${sig}\n  FROM PUBLIC, anon, authenticated;`),
          schema.includes(`GRANT EXECUTE ON FUNCTION\n  ${sig}\n  TO service_role;`),
        ],
        [true, true],
      );
    }
    {
      // 2026-12-29: 却下した内容の再送が、承認待ちの別の版を上書きしていた。
      const save = /CREATE OR REPLACE FUNCTION public\.save_analysis_memo_draft\([\s\S]*?\$fn\$;/.exec(schema)?.[0] ?? "";
      const at = (text) => save.indexOf(text);
      check(
        "済んだ内容の再送かどうかを、承認待ちの書き換えと新しい下書きより先に見る",
        [
          at("m.content_hash = p_content_hash") > 0,
          at("m.content_hash = p_content_hash") < at("'status', past_row.status, 'result', 'unchanged'"),
          at("'status', past_row.status, 'result', 'unchanged'") < at("UPDATE public.analysis_memos m"),
          at("UPDATE public.analysis_memos m") < at("INSERT INTO public.analysis_memos"),
          save.split("UPDATE public.analysis_memos m").length - 1,
        ],
        [true, true, true, true, 1],
      );
    }
    check(
      "分析メモの表は service role だけ (権限を外し、RLS を有効にし、ポリシーを張らない)",
      [
        schema.includes("REVOKE ALL ON public.analysis_memos FROM anon, authenticated;\nGRANT ALL ON public.analysis_memos TO service_role;"),
        /ALTER TABLE public\.analysis_memos\s+ENABLE ROW LEVEL SECURITY;/.test(schema),
        /POLICY[^;]*\banalysis_memo(s|_views)\b/.test(schema),
      ],
      [true, true, false],
    );
  }

  // ---- 13. 1000 行を超える読み取り ----
  console.log("\n13. 1000 行を超える読み取り (偽の DB も 1 回 1000 行まで)");
  {
    const rows = (n, make) => Array.from({ length: n }, (_, i) => make(i, String(i).padStart(4, "0")));
    const TAGGED = 1300;
    /** どの表も、1 回では読み切れない量。 */
    const bulk = () => ({
      ...contentTables(),
      mitigation_phases: rows(250, (i, n) => ({ id: `p${n}`, category_id: "c-open", name: `P${n}`, sort_order: 1 })),
      mitigation_entries: rows(2500, (i, n) => ({ id: `e${n}`, phase_id: `p${String(i % 250).padStart(4, "0")}`, skill: "s", sort_order: 1 })),
      loot_items: rows(50, (i, n) => ({ id: `i${n}`, category_id: "c-open", name: "武器", sort_order: i })),
      loot_entries: rows(2200, (i, n) => ({ id: `le${n}`, loot_item_id: `i${String(i % 50).padStart(4, "0")}`, player_name: "a", status: i % 2 ? "未定" : "辞退", updated_at: ago(i) })),
      // 新しいものほど番号が大きい。投稿日の無い 1 本は、いちばん後ろ。
      category_links: rows(TAGGED, (i, n) => ({ id: `l${n}`, category_id: "c-open", kind: "video", title: `t${n}`, url: `https://youtu.be/${n}`, posted_at: i === TAGGED - 1 ? null : ago((TAGGED - i) * MIN), created_at: ago(1), is_favorite: i % 2 === 0 })),
      tags: rows(TAGGED, (i, n) => ["P4", "a", "b", "c", "d", "e", "f"].map((label, k) => ({ id: `${n}-${k}`, target_type: "category_link", target_id: `l${n}`, label, created_at: ago(1) }))).flat(),
      fflogs_report_videos: rows(1400, (i, n) => ({ id: `v${n}`, report_code: `R${n}`, video_url: `https://youtu.be/${String(TAGGED - 2 - 2 * (i % 200)).padStart(4, "0")}`, offset_seconds: 0, label: null, sort_order: 0 })),
    });
    const totals = async (mods) => {
      const longest = [];
      const load = async (name, query) => {
        const { db } = stage(bulk());
        const r = await get(mods, name, query);
        longest.push(...db.log.map((q) => q.inList));
        return r.data;
      };
      const mitigation = await load("mitigation");
      const loot = await load("loot", "?limit=200");
      const declined = await load("loot", "?limit=200&status=辞退");
      const newest = await load("videos", "?tag=P4&limit=1");
      const last = await load("videos", "?tag=P4&limit=200&offset=1200");
      const favorite = await load("videos", "?tag=P4&favorite=true&limit=1");
      const beyond = await load("videos", "?tag=P4&offset=5000");
      // タグで絞らない 200 本 (お気に入り = 番号が偶数のもの)。
      const plain = await load("videos", "?favorite=true&limit=200");
      const sum = (list, key) => list.reduce((n, x) => n + x[key].length, 0);
      return {
        軽減表: [mitigation.sheets.length, sum(mitigation.sheets, "entries")],
        ロット: [sum(loot.items, "entries"), sum(declined.items, "entries")],
        "タグで絞った動画の総数": [newest.total, favorite.total, beyond.total, beyond.videos.length],
        "いちばん新しい動画・いちばん後ろの動画": [newest.videos[0]?.title, last.videos.at(-1)?.title],
        "1 ページ 200 本に付くタグとログ": [sum(plain.videos, "tags"), sum(plain.videos, "reportVideos")],
        "1 回に渡す id は 200 まで": Math.max(...longest) <= 200,
      };
    };
    check("全部の行を返す", await totals(real), {
      軽減表: [250, 2500],
      ロット: [2200, 1100],
      タグで絞った動画の総数: [1300, 650, 1300, 0],
      "いちばん新しい動画・いちばん後ろの動画": ["t1298", "t1299"],
      "1 ページ 200 本に付くタグとログ": [1400, 1400],
      "1 回に渡す id は 200 まで": true,
    });
    // 長い URL (画像は 1 本 170 字ほど) を 200 本並べても、照会が長くなりすぎない (2026-12-29)。
    const longUrls = async (mods) => {
      const url = (n) => `https://example.supabase.co/storage/v1/object/public/strategy-images/${"0".repeat(36)}/${"1".repeat(36)}-${n}.webp`;
      const { db } = stage({
        ...contentTables(),
        category_links: rows(200, (i, n) => ({ id: `l${n}`, category_id: "c-open", kind: "image", title: `t${n}`, url: url(n), posted_at: ago(i * MIN), created_at: ago(1), is_favorite: false })),
        fflogs_report_videos: rows(200, (i, n) => ({ id: `v${n}`, report_code: `R${n}`, video_url: url(n), offset_seconds: 0, label: null, sort_order: 0 })),
      });
      const r = await get(mods, "videos", "?kind=image&limit=200");
      return [r.status, r.data?.videos.length ?? null, r.data?.videos.every((v, i) => v.reportVideos.length === 1 && v.reportVideos[0].reportCode === `R${String(i).padStart(4, "0")}`) ?? null, Math.max(...db.log.map((q) => q.inChars)) <= 9_000];
    };
    check("長い URL の 200 本も、ログとの対応つきで返す", await longUrls(real), [200, 200, true, true]);
    const wholeUrls = await build(join(outDir, "whole-urls"), { "src/lib/fetch-all-pages.ts": (s) => s.replace("maxChars = 6_000", "maxChars = 9e9") });
    check("対照: 割らない写しは 500", (await longUrls(wholeUrls)).slice(0, 2), [500, null]);
    const SEATS = 9;
    const busy = () => ({
      native_schedule_sessions: rows(250, (i, n) => ({ ...nativeRow(`s${n}`, "26(土)", "2026-12-26T12:00:00+00:00", "21:00") })),
      native_schedule_members: rows(SEATS, (i) => ({ discord_user_id: `m${i}`, display_name: `人${i}`, is_active: true, sort_order: i })),
      native_schedule_attendances: rows(250 * SEATS, (i) => ({ session_id: `s${String(Math.floor(i / SEATS)).padStart(4, "0")}`, discord_user_id: `m${i % SEATS}`, symbol: "◯", comment: null })),
    });
    const seats = async (mods) => {
      const r = await nativeOf(mods, busy());
      return [r.sessions.length, r.sessions.filter((s) => s.attendances.length === SEATS).length];
    };
    check("自前作成式の予定と出欠も、全部返す", await seats(real), [250, 250]);
    const onePage = await build(join(outDir, "one-page"), {
      "src/lib/fetch-all-pages.ts": (s) => s.replace("if (got.length < to - from + 1) {", "if (true) {"),
    });
    const cutOff = await totals(onePage);
    check("対照: 1 ページだけ読む写しは、どれも 1000 行で切れる", [cutOff.軽減表[1] < 2500, cutOff.ロット[0], cutOff.タグで絞った動画の総数[0], cutOff["1 ページ 200 本に付くタグとログ"].map((n) => n < 1400), (await seats(onePage))[1] < 250], [true, 1000, 1000, [true, true], true]);
    // 途中のページだけの失敗も、読めた分で返さない。
    const secondPage = (table) => ({ db: { fail: (q) => q.table === table && q.range?.[0] === 1000 } });
    const partial = {};
    for (const [name, query, table] of [["mitigation", "", "mitigation_entries"], ["loot", "?limit=200", "loot_entries"], ["videos", "?tag=P4", "tags"], ["videos", "?favorite=true&limit=200", "fflogs_report_videos"]]) {
      stage(bulk(), secondPage(table));
      partial[table] = (await get(real, name, query)).status;
    }
    partial.native_schedule_attendances = (await nativeOf(real, busy(), { ...NATIVE, ...secondPage("native_schedule_attendances") })).status;
    check("2 ページ目だけ読めないときは、失敗で返す", partial, Object.fromEntries(Object.keys(partial).map((k) => [k, 500])));

    // 並びの値が同じ 7 行を、2 行ずつ送る。r6 だけは、並びの値で先に来る。
    const tied = (make) => Array.from({ length: 7 }, (_, i) => ({ id: `r${i}`, category_id: "c-open", ...make(i === 6) }));
    const LISTS = {
      loot: ["loot_items", "items", tied((first) => ({ name: "武器", sort_order: 0, created_at: ago(first ? HOUR : 1) }))],
      docs: ["strategy_docs", "docs", tied((first) => ({ title: "t", body_md: "", updated_at: ago(first ? 1 : HOUR) }))],
      memos: ["schedule_session_memos", "memos", tied((first) => ({ raw_date: "2026/12/20(日)", body: "b", created_at: ago(first ? 1 : HOUR) }))],
      videos: ["category_links", "videos", tied((first) => ({ kind: "video", title: "t", url: "https://youtu.be/x", posted_at: null, created_at: ago(first ? 1 : HOUR) }))],
      analysis: ["analysis_memos", "memos", tied((first) => ({ ...memoRow("x"), subject_key: first ? "2026-12-22" : "2026-12-15" })).map((r, i) => ({ ...r, id: `r${i}` }))],
    };
    const paged = async (mods) => {
      const out = {};
      for (const [name, [table, key, list]] of Object.entries(LISTS)) {
        stage({ ...contentTables(), [table]: list }, { db: { looseTies: true } });
        const seen = [];
        for (let offset = 0; offset < list.length; offset += 2) {
          const r = await get(mods, name, `?limit=2&offset=${offset}`);
          seen.push(...r.data[key].map((x) => x.id));
        }
        out[name] = seen.join(" ");
      }
      return out;
    };
    const IN_ORDER = "r6 r0 r1 r2 r3 r4 r5";
    check("並びの値が同じ行も、ページを送って 1 回ずつ・決まった順で出る", await paged(real), Object.fromEntries(Object.keys(LISTS).map((k) => [k, IN_ORDER])));
    // 鍵の並びを外した写し (直す前の形) では、同じ行が 2 回出て、出ない行がある。
    const keyless = await paged(
      await build(join(outDir, "keyless"), {
        "src/lib/server/read-api.ts": (s) => s.replace(/\n\s*\.order\("id", \{ ascending: true \}\)(?=\n\s*\.range\(from, to\);)/g, ""),
      }),
    );
    check("対照: 鍵まで並べない写しは、行が重なって抜ける", ["loot", "docs", "memos", "videos"].map((k) => new Set(keyless[k].split(" ")).size < 7), [true, true, true, true]);
  }

  // ---- 14. MCP の受け口 ----
  console.log("\n14. MCP の受け口");
  {
    const post = async (body, { over = {}, token = PLAIN, tables = contentTables() } = {}) => {
      const { db, calls } = stage(tables, over);
      const res = await real.mcp.POST(request("/api/mcp", { method: "POST", body, token }));
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null, db, turns: calls.turns.filter(([scope]) => scope === "api-v1-key").length };
    };
    const rpc = (id, method, params) => ({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
    const call = (id, name, args = {}) => rpc(id, "tools/call", { name, arguments: args });
    const shapes = {};
    for (const body of ["null", "5", '"x"', "true", "{"]) {
      const r = await post(body);
      shapes[body] = [r.status, r.json.error.code, r.db.log.length];
    }
    check("形の違う本文は 400 で断る (落ちない・DB を読まない)", shapes, { null: [400, -32600, 0], 5: [400, -32600, 0], '"x"': [400, -32600, 0], true: [400, -32600, 0], "{": [400, -32700, 0] });

    const brief = (list) => list.map((m) => [m.id, m.error?.code ?? (m.result.isError === false ? "道具の答え" : Object.keys(m.result).join())]);
    const mixed = await post([rpc(1, "ping"), rpc("b", "tools/list"), { jsonrpc: "2.0", method: "notifications/initialized" }, call(3, "list_categories"), null, rpc(4, "initialize"), rpc(5, "nothing"), call(6, "list_pulls", { from: "2026/12/20" }), { jsonrpc: "2.0", method: "ping" }]);
    check("まとめ送りは、返事の要るものにだけ、送った順に答える", [mixed.status, brief(mixed.json)], [200, [[1, ""], ["b", "tools"], [3, "道具の答え"], [null, -32600], [4, -32600], [5, -32601], [6, -32602]]]);
    const alone = await post(call(3, "list_categories"));
    check("  └ 答えの中身は、1 つずつ送ったときと同じ", mixed.json.find((m) => m.id === 3), alone.json);
    const narrow = { ...contentTables(), api_keys: [keyRow({ scopes: ["read:practice"] })] };
    const scoped = await post([call(1, "get_loot_history"), call(2, "list_categories")], { tables: narrow });
    check("  └ 範囲の外の道具は、その 1 つだけの失敗 (ロットの表は読まない)", [scoped.status, brief(scoped.json), scoped.json[0].error.message, scoped.db.log.some((q) => q.table === "loot_items")], [200, [[1, -32000], [2, "道具の答え"]], "scope read:loot required", false]);
    check("  └ 回数の上限には、道具の呼び出しが 1 つずつ数えられる", (await post([call(1, "list_categories"), call(2, "list_categories"), call(3, "list_categories")])).turns, 4);

    const keys = {
      キーなし: await post([rpc(1, "ping"), call(2, "list_categories")], { token: null }),
      無いキー: await post([rpc(1, "ping")], { token: `rrk_${"b".repeat(43)}` }),
      抜けた人のキー: await post([call(1, "list_categories")], { tables: { ...contentTables(), api_keys: [keyRow({ owner_verified_at: ago(7 * HOUR) })] }, over: { member: GONE } }),
    };
    check("  └ キーそのものの失敗は、単体のときと同じ応答で、どれも動かさない", Object.fromEntries(Object.entries(keys).map(([k, r]) => [k, [r.status, r.json.error.code, r.db.log.some((q) => q.table === "categories")]])), {
      キーなし: [401, "unauthorized", false],
      無いキー: [401, "unauthorized", false],
      抜けた人のキー: [403, "owner_not_admin", false],
    });
    const sizes = [];
    for (const n of [0, 20, 21]) {
      const r = await post(Array.from({ length: n }, (_, i) => rpc(i, "ping")));
      sizes.push([n, r.status, r.json.error?.code ?? r.json.length]);
    }
    check("  └ 空の配列と、20 を超える配列は断る", sizes, [[0, 400, -32600], [20, 200, 20], [21, 400, -32600]]);

    const NOTE = { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } };
    const silent = [];
    for (const body of [NOTE, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 9, result: {} }, [NOTE, NOTE]]) {
      const r = await post(body);
      silent.push([r.status, r.json]);
    }
    check("返事の要らないメッセージだけなら、本文なしの 202", silent, Array(4).fill([202, null]));
  }
} finally {
  globalThis.Date = RealDate;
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
