/**
 * 取り込み・同期・通知・ログインの「失敗したときの残り方」の検査
 * (2026-12-23、全体のスキャンの 14・17〜22 番)。
 * 実行: `node scripts/check-import-sync-login.mjs`
 *
 * 実物のファイルを、偽の DB・Discord・FFLogs につないで動かす。
 *
 *   1. Discord の取り込み: フィルタで外れた URL がたまっても、その後ろの投稿に届く。
 *      除外リストを読めない回は取り込まない
 *   2. 練習ログの通知: 送れてから「前回」を進める。「前回」を読めないときは送らない
 *   3. pull を保存できなかったレポートを「済み」にしない (次の同期で取り直す)
 *   3b. 敵の技でない死亡に「最後に受けた技」を添える (2026-12-24)。取れなくても、
 *      死亡の記録と台帳は変わらない。前に同期したレポートは 1 回だけ取り直して足し、
 *      分類・日付・通知・出席は変えない
 *   3c. URL から取り込んだだけのレポートも、保存の失敗と詳細の欠けを次の同期で取り直す
 *       (2026-12-29)。動画・日付ログに URL が 1 つも無いポータルでも、取り込みと取り直しは動く
 *   3b の終わり. 技名の辞書 (XIVAPI) を引けない回に、保存済みの日本語・英語の技名を
 *       消さない (2026-12-29)
 *   3d. 出欠の催促は、1 回の実行でシートを 1 度だけ取る。取れない・出欠の欄を読めない
 *       ときは送らず、送信済みの印も変えない (2026-12-29)
 *   4. FFLogs の連携の期限は service role で書く (夜の自動処理でも残る)
 *   5. 3 日ぶりに複数のタブを同時に開いても、確かめ直しの結果を待って入れる
 *   6. 使わなかった画像は、管理者の操作のときだけ、使われていないものだけ消す
 *   7. 対照: 直した所を元に戻した写しで、上の結果が変わる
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

// ---- 組み立て (check-api-access.mjs と同じやり方) ---------------------------
const g = (name) => `(...a) => globalThis.__t.${name}(...a)`;
const STUB_DB = [
  "export function createSupabaseServiceRoleClient() { return globalThis.__t.db; }",
  "export async function createClient() { return globalThis.__t.cookieDb; }",
  "",
].join("\n");
const COMMON = {
  "src/lib/supabase/server.ts": STUB_DB,
  "src/lib/supabase/app-settings.ts": [
    "export async function fetchAppSetting(k) { return globalThis.__t.setting(k); }",
    "export async function fetchAppSettings(ks) { return Object.fromEntries(ks.map((k) => [k, globalThis.__t.setting(k)])); }",
    "",
  ].join("\n"),
  "src/lib/rate-limit.ts": `export const checkRateLimit = ${g("rateLimit")};\n`,
  "src/lib/server/discord-api.ts": `export const discordFetch = ${g("discord")};\nexport const sleep = async () => {};\n`,
  "src/lib/server/secret-store.ts": [
    `export const getSecretValue = ${g("secretGet")};`,
    `export const setSecretValue = ${g("secretSet")};`,
    "export const deleteSecretValue = async () => ({ ok: true });",
    "",
  ].join("\n"),
};
const BUILDS = {
  discord: {
    entry: "src/lib/server/discord-import.ts",
    stubs: {
      "src/lib/server/page-title.ts": `export const fetchPageTitle = ${g("pageTitle")};\n`,
      "src/lib/server/youtube-duration.ts": [
        `export const fetchYouTubeMeta = ${g("youtubeMeta")};`,
        "export async function pmap(items, _n, fn) { return Promise.all(items.map(fn)); }",
        "",
      ].join("\n"),
    },
  },
  notify: { entry: "src/lib/server/logs-notify.ts", stubs: {} },
  reminder: {
    entry: "src/lib/server/attendance-reminder.ts",
    stubs: {
      "src/lib/schedule/source-mode.ts": 'export async function getScheduleSourceMode() { return "sync"; }\n',
      "src/lib/schedule/next-session.ts": `export const fetchScheduleFresh = ${g("sheet")};\nexport const fetchScheduleRaw = ${g("sheet")};\n`,
      "src/lib/server/native-schedule-discord.ts": "export async function fetchTimeDefaults() { return {}; }\n",
      "src/lib/schedule/native-fetch.ts": "export const parseChoiceValues = () => ({ values: [] });\n",
    },
  },
  oauth: { entry: "src/lib/server/fflogs-oauth.ts", stubs: {} },
  membership: {
    entry: "src/lib/server/membership-revalidation.ts",
    stubs: {
      "src/lib/server/discord-membership.ts": [
        `export const fetchGuildMember = ${g("member")};`,
        `export const readUserAppMetadata = ${g("readMeta")};`,
        `export const updateUserAppMetadata = ${g("writeMeta")};`,
        `export const markGuildMembershipRevoked = ${g("markRevoked")};`,
        "",
      ].join("\n"),
    },
    // 待つ間隔だけ縮める (回数は実物のまま)。
    patches: {
      "src/lib/server/membership-revalidation.ts": (s) =>
        s.replace("const WAIT_INTERVAL_MS = 400;", "const WAIT_INTERVAL_MS = 1;"),
    },
  },
  images: {
    entry: "src/lib/server/unused-image-actions.ts",
    stubs: { "src/lib/server/auth.ts": `export const assertAdminResult = async () => globalThis.__t.admin();\n` },
  },
  fights: {
    entry: "src/lib/server/fflogs-fights.ts",
    stubs: {
      "src/lib/server/fflogs-oauth.ts": 'export async function getValidFflogsOAuthToken() { return "token"; }\n',
      "src/lib/server/fflogs.ts": [
        'export async function fetchFflogsGuildReports() { throw new Error("使わない"); }',
        'export async function fetchFflogsRecentOwnReports() { throw new Error("使わない"); }',
        "",
      ].join("\n"),
      "src/lib/server/logs-notify.ts": `export const notifyLogsEvents = ${g("notified")};\n`,
      "src/lib/server/pull-note-category-sync.ts": "export async function realignPullNoteCategories() {}\n",
      "src/lib/server/xivapi-action-names.ts":
        "export async function attachBothAbilityNames(x) { return globalThis.__t.names?.(x); }\n",
      "src/lib/server/attendance-actuals.ts":
        "export async function recordAttendanceActuals(...a) { globalThis.__t.attendance?.(a); return { matched: 0, unresolved: 0, unresolvedNames: [] }; }\n",
      "src/lib/server/sync-lease-db.ts":
        'export const FFLOGS_FIGHTS_LEASE_KEY = "lease";\nexport async function withSyncLease(_c, _k, run) { return run(); }\n',
    },
  },
};

const HOUR_MS = 3_600_000;
/** 催促の印に入る今日の日付 (`jstDayKey` と同じ形)。 */
const reminderDayKey = (ms) => {
  const d = new Date(ms + 9 * HOUR_MS);
  return `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
};

const outRoot = mkdtempSync(join(tmpdir(), "import-sync-login-"));
let seq = 0;
/** 入口から import をたどって JS を出し、読み込む。`edit` は対照用の書き換え。 */
async function build(name, edit = null) {
  const { entry, stubs, patches = {} } = BUILDS[name];
  const root = join(outRoot, `${name}-${(seq += 1)}`);
  const allStubs = { ...COMMON, ...stubs };
  delete allStubs[entry];
  const outOf = (src) => join(root, src.replace(/\.ts$/, ".mjs"));
  const done = new Set();
  const visit = (src) => {
    if (done.has(src)) return;
    done.add(src);
    mkdirSync(dirname(outOf(src)), { recursive: true });
    if (allStubs[src]) return writeFileSync(outOf(src), allStubs[src]);
    let source = read(src);
    for (const fix of [patches[src], src === entry ? edit : null]) {
      if (!fix) continue;
      const next = fix(source);
      if (next === source) throw new Error(`書き換えが当たらない: ${src}`);
      source = next;
    }
    const js = ts
      .transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        fileName: posix.basename(src),
      })
      .outputText.replace(/^import\s+["']server-only["'];?[ \t]*$/gm, "")
      .replace(/^([ \t]*(?:import|export)\b[^;]*?\bfrom\s+)(["'])([^"']+)\2/gm, (all, lead, q, spec) => {
        if (spec.startsWith("node:")) return all;
        if (!spec.startsWith("@/") && !spec.startsWith(".")) {
          return `${lead}${q}${pathToFileURL(require.resolve(spec)).href}${q}`;
        }
        const target = spec.startsWith("@/")
          ? `src/${spec.slice(2)}.ts`
          : `${posix.join(posix.dirname(src), spec)}.ts`;
        visit(target);
        let rel = posix.relative(posix.dirname(src), target.replace(/\.ts$/, ".mjs"));
        if (!rel.startsWith(".")) rel = `./${rel}`;
        return `${lead}${q}${rel}${q}`;
      });
    writeFileSync(outOf(src), js);
  };
  visit(entry);
  return import(pathToFileURL(outOf(entry)).href);
}

// ---- 偽の DB ---------------------------------------------------------------
/** 表を配列で持つ小さな PostgREST。`fail(表, 操作)` が文を返したら、その失敗を返す。 */
function fakeDb(tables = {}, fail = () => null) {
  const db = { tables, writes: [], objects: new Set(), fail };
  db.rpc = async () => ({ data: 0, error: null });
  db.storage = {
    from: (bucket) => ({
      remove: async (paths) => {
        const gone = paths.filter((p) => db.objects.delete(`${bucket}/${p}`));
        return { data: gone.map((name) => ({ name })), error: null };
      },
    }),
  };
  db.from = (table) => {
    const q = { op: "select", where: [], order: [], from: 0, to: 999, head: false, count: false, returning: false };
    const rows = () => (tables[table] ??= []);
    const add = (test) => (q.where.push(test), api);
    const run = () => {
      const message = db.fail(table, q.op);
      if (message) return { data: null, error: { message }, count: null };
      const hit = rows().filter((r) => q.where.every((t) => t(r)));
      if (q.op === "select") {
        for (const [col, asc] of [...q.order].reverse()) {
          hit.sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
        }
        const data = hit.slice(q.from, q.to + 1).map((r) => ({ ...r }));
        return { data: q.head ? null : data, error: null, count: q.count ? hit.length : null };
      }
      const touched = [];
      if (q.op === "upsert" || q.op === "insert") {
        const key = (q.options?.onConflict ?? "id").split(",");
        for (const row of [q.payload].flat()) {
          const old = rows().find((r) => key.every((k) => r[k] === row[k] && row[k] !== undefined));
          if (old && q.options?.ignoreDuplicates) continue;
          if (old) Object.assign(old, row);
          else rows().push({ id: `${table}-${rows().length + 1}`, ...row });
          touched.push(old ?? rows().at(-1));
        }
      } else if (q.op === "update") {
        for (const r of hit) touched.push(Object.assign(r, q.payload));
      } else {
        tables[table] = rows().filter((r) => !hit.includes(r));
        touched.push(...hit);
      }
      db.writes.push({ table, op: q.op, n: touched.length });
      return { data: q.returning ? touched.map((r) => ({ ...r })) : null, error: null };
    };
    const get = (r, col) => r[col] ?? null;
    const like = (v) => new RegExp(`^${v.split("%").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
    const api = {
      select: (_c, o) => {
        if (q.op === "select") Object.assign(q, { head: o?.head === true, count: Boolean(o?.count) });
        else q.returning = true;
        return api;
      },
      upsert: (payload, options) => (Object.assign(q, { op: "upsert", payload, options }), api),
      insert: (payload) => (Object.assign(q, { op: "insert", payload }), api),
      update: (payload) => (Object.assign(q, { op: "update", payload }), api),
      delete: () => (Object.assign(q, { op: "delete" }), api),
      eq: (c, v) => add((r) => get(r, c) === v),
      neq: (c, v) => add((r) => get(r, c) !== v),
      is: (c, v) => add((r) => get(r, c) === v),
      in: (c, v) => add((r) => v.includes(r[c])),
      like: (c, v) => add((r) => typeof r[c] === "string" && like(v).test(r[c])),
      gte: (c, v) => add((r) => r[c] >= v),
      lte: (c, v) => add((r) => r[c] <= v),
      not: (c, op, v) => add((r) => (op === "is" ? get(r, c) !== v : true)),
      or: () => api,
      order: (c, o) => (q.order.push([c, o?.ascending !== false]), api),
      range: (a, b) => (Object.assign(q, { from: a, to: b }), api),
      limit: (n) => (Object.assign(q, { to: q.from + n - 1 }), api),
      maybeSingle: async () => {
        const r = run();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      then: (ok, ng) => Promise.resolve().then(run).then(ok, ng),
    };
    return api;
  };
  return db;
}

const quiet = { warn: console.warn, error: console.error };
console.warn = () => {};
console.error = () => {};
const realFetch = globalThis.fetch;
const t = (globalThis.__t = { cookieDb: fakeDb() });
const reset = (over) => Object.assign(t, { setting: () => null, rateLimit: async () => ({ allowed: true }) }, over);
process.env.DISCORD_BOT_TOKEN = "test";

try {
  // ==== 1. Discord の取り込み =================================================
  console.log("1. Discord の取り込み");
  const CAT = {
    id: "cat", slug: "c", name: "絶オメガ検証戦", status: "練習中", sort_order: 0,
    discord_import_enabled: true, discord_video_channel_id: "ch", discord_strategy_channel_id: null,
  };
  /** n 件の投稿 (0 が最古)。1 分おき。 */
  const posts = (n) =>
    Array.from({ length: n }, (_, i) => ({
      id: String(i),
      content: `https://example.com/${i}`,
      author: { id: "u", username: "u" },
      timestamp: new Date(Date.UTC(2026, 3, 1, 0, i)).toISOString(),
    }));
  const discordWorld = ({ cat = {}, n, title = () => null, links = [], blocked = [], fail }) => {
    const list = posts(n).reverse(); // Discord は新しい順
    const calls = { title: [], meta: [] };
    const db = fakeDb(
      { categories: [{ ...CAT, ...cat }], category_links: links, category_discord_blocklist: blocked },
      fail,
    );
    reset({
      db,
      discord: async (url) => {
        const before = new URL(url).searchParams.get("before");
        const from = before ? list.findIndex((m) => m.id === before) + 1 : 0;
        return new Response(JSON.stringify(list.slice(from, from + 100)));
      },
      pageTitle: async (u) => (calls.title.push(u), title(Number(u.split("/").at(-1)))),
      youtubeMeta: async (u) => (calls.meta.push(u), { durationSeconds: 60, uploadDate: null }),
    });
    return { db, calls };
  };
  const inserted = (db) => db.tables.category_links.filter((r) => r.source === "discord");
  const numbers = (db) => inserted(db).map((r) => Number(r.url.split("/").at(-1)));
  const runDiscord = async (mod) => (await mod.runDiscordImport()).results;
  const discord = await build("discord");
  const FILTER = { discord_video_filter_keywords: ["練習"] };
  // 新しい 60 件は題名で外れ、その前の 60 件が当たる。
  const buried = { cat: FILTER, n: 120, title: (i) => (i >= 60 ? "雑談" : `練習 ${i}`) };
  {
    const { db, calls } = discordWorld(buried);
    const [r] = await runDiscord(discord);
    check("外れる 60 件の後ろの 60 件に届く", [r.inserted, r.deferred, r.titleFetchedCount], [60, 0, 120]);
    check("古い投稿から順に並べて入れる", numbers(db), Array.from({ length: 60 }, (_, i) => i));
    check("並び順の番号も続き", [inserted(db)[0].sort_order, inserted(db).at(-1).sort_order], [0, 59]);
    check("外れた動画の長さは読みに行かない", calls.meta.length, 60);
  }
  {
    const { db } = discordWorld({ n: 120, title: (i) => `t${i}` });
    const [r] = await runDiscord(discord);
    check("フィルタが無ければ今までどおり新しい 50 件で止め、残りは次回", [r.inserted, r.deferred, numbers(db)[0]], [50, 70, 70]);
  }
  {
    const blocked = Array.from({ length: 60 }, (_, i) => ({ category_id: "cat", url: `https://example.com/${60 + i}` }));
    const { db, calls } = discordWorld({ n: 120, title: () => "t", blocked });
    const [r] = await runDiscord(discord);
    check("除外リストの URL は枠を使わず、題名も読まない", [r.inserted, r.deferred, calls.title.length, Math.max(...numbers(db))], [50, 10, 50, 59]);
  }
  {
    const { calls } = discordWorld({
      cat: { discord_video_channel_id: null, discord_strategy_channel_id: "ch", discord_strategy_filter_keywords: ["/7"] },
      n: 80,
    });
    const [r] = await runDiscord(discord);
    check("攻略リンクのフィルタは、題名を読む前に外す", [r.kind, r.inserted, calls.title.length], ["strategy", 11, 11]);
  }
  for (const [name, table, reason] of [
    ["除外リストを読めない回は取り込まない", "category_discord_blocklist", "取り込み除外の取得に失敗しました"],
    ["入っているものを読めない回も取り込まない", "category_links", "既存のリンクの取得に失敗しました"],
  ]) {
    const { db } = discordWorld({ n: 5, title: () => "t", fail: (tb, op) => (tb === table && op === "select" ? "boom" : null) });
    const [r] = await runDiscord(discord);
    check(name, [r.ok, r.reason, inserted(db).length], [false, reason, 0]);
  }
  {
    // 0 時を過ぎて貼ったクリア動画 (4/2 00:30 JST に投稿、題名は 4/1)。
    const { db } = discordWorld({ n: 931, title: (i) => (i === 930 ? "【2026 04 01】初クリア" : "練習") });
    await runDiscord(discord);
    check("初クリアの日は題名の日付 (投稿は次の日)", db.tables.categories[0].first_clear_at, "2026-04-01T13:00:00.000Z");
  }
  {
    // 見きれない数がたまったとき、日ごとに見る範囲がずれて一巡する。
    const budgetSrc = ts.transpileModule(read("src/lib/discord-import-budget.ts"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const file = join(outRoot, "budget.mjs");
    writeFileSync(file, budgetSrc);
    const { planImportBatches } = await import(pathToFileURL(file).href);
    const items = Array.from({ length: 430 }, (_, i) => i);
    const plan = (turn) => planImportBatches(items, { batch: 50, max: 150, turn });
    const days = [0, 1, 2, 3].map(plan);
    check("1 回に見るのは 150 件まで、いつも新しい 50 件から", days.map((d) => [d.batches.flat().length, d.batches[0][0], d.skipped]), [[150, 380, 280], [150, 380, 280], [150, 380, 280], [130, 380, 300]]);
    check("4 日で全部を見る", new Set(days.flatMap((d) => d.batches.flat())).size, 430);
    check("入りきるなら全部 (束は新しい方から・中は古い順)", planImportBatches(items.slice(0, 120), { batch: 50, max: 150, turn: 9 }).batches.map((b) => [b[0], b.at(-1)]), [[70, 119], [20, 69], [0, 19]]);
    check("空なら束も無い", planImportBatches([], { batch: 50, max: 150, turn: 1 }), { batches: [], skipped: 0 });
  }

  // ==== 2. 練習ログの通知 =====================================================
  console.log("2. 練習ログの通知");
  const notify = await build("notify");
  const KILL = { category_id: "cat", report_code: "A", fight_id: 1, last_phase: 5, fight_percentage: 0, kill: true };
  const notifyWorld = ({ state = [], on = true, channel = "ch", status = 200, fail } = {}) => {
    const sent = [];
    const db = fakeDb(
      { categories: [{ id: "cat", name: "絶", slug: "z" }], fflogs_fights: [{ ...KILL }], fflogs_notify_state: state },
      fail,
    );
    reset({
      db,
      setting: (k) => (k === "native_schedule_discord_notify_channel_id" ? channel : on ? "true" : "false"),
      discord: async (_u, init) => (sent.push(JSON.parse(init.body).content), new Response("{}", { status: t.status })),
      status,
    });
    return { db, sent };
  };
  const runNotify = (mod, n = 1) => mod.notifyLogsEvents({ newReportsByCategory: new Map([["cat", n]]) });
  const OLD = () => [{ category_id: "cat", best_phase: 5, best_percentage: 3, has_clear: false }];
  const cleared = (db) => db.tables.fflogs_notify_state[0]?.has_clear ?? null;
  {
    const { db, sent } = notifyWorld({ state: OLD() });
    const r = await runNotify(notify);
    check("送れたら「前回」を進める", [r.posted, sent[0].includes("初討伐"), cleared(db)], [1, true, true]);
  }
  {
    const { db, sent } = notifyWorld({ state: OLD(), status: 500 });
    const r = await runNotify(notify);
    check("送れなかったら進めない", [r.posted, r.skipped, cleared(db)], [0, 1, false]);
    t.status = 200;
    const again = await runNotify(notify, 0);
    check("次の同期で、同じ初討伐を送り直す", [again.posted, sent.at(-1).includes("初討伐"), cleared(db)], [1, true, true]);
    const third = await runNotify(notify, 0);
    check("送れた後は繰り返さない", [third.posted, sent.length], [0, 2]);
  }
  {
    const { db, sent } = notifyWorld({
      state: [{ category_id: "cat", best_phase: 5, best_percentage: 0, has_clear: true }],
      fail: (tb, op) => (tb === "fflogs_notify_state" && op === "select" ? "boom" : null),
    });
    const r = await runNotify(notify);
    check("「前回」を読めないときは、昔の討伐を初討伐として送らない", [r.posted, sent.length, r.reason, db.writes.length], [0, 0, "前回の通知の記録を読めませんでした", 0]);
  }
  {
    const { db, sent } = notifyWorld({ state: OLD(), channel: "" });
    const r = await runNotify(notify);
    check("送り先が無いときは、今までどおり進めるだけ", [r.posted, r.skipped, sent.length, cleared(db)], [0, 1, 0, true]);
  }

  // ==== 3. pull の保存の失敗 ==================================================
  console.log("3. pull を保存できなかったレポート");
  // ボスの残り HP だけを足す取り直し (3d) を止めた写し。3〜3c の見本は古い日付なので、
  // 止めないと、どの場面でもその取り直しが混ざる。
  const fights = await build("fights", (s) => s.replace(/const LIST_FILL_SINCE_MS = [^;]+;/, "const LIST_FILL_SINCE_MS = 0;"));
  const CODE = "AbCdEfGhIjKlMnOp";
  const START = Date.UTC(2026, 2, 1, 12); // 14 日より前の練習
  const fightsWorld = ({ ledger = [], pulls = [], saveFails = true } = {}) => {
    const notified = [];
    const db = fakeDb(
      {
        categories: [{ id: "cat", name: "絶オメガ検証戦", slug: "top", expected_fflogs_zone_ids: [], fflogs_match_keywords: [] }],
        category_links: [{ id: "v", kind: "video", category_id: "cat", title: "練習", posted_at: null, logs_url: `https://www.fflogs.com/reports/${CODE}` }],
        fflogs_report_syncs: ledger,
        fflogs_fights: pulls,
      },
      (tb, op) => (t.saveFails && tb === "fflogs_fights" && op === "upsert" ? "permission denied for table fflogs_fights" : null),
    );
    reset({
      db,
      saveFails,
      secretGet: async () => null,
      notified: async (x) => (notified.push([...x.newReportsByCategory]), { posted: 0, skipped: 0 }),
    });
    globalThis.fetch = async (_url, init) => {
      const { query } = JSON.parse(init.body);
      if (query.includes("rateLimitData")) return new Response("{}", { status: 500 });
      // 詳細は「保管扱い」で断る (詳細の取り直しを混ぜない)。
      if (!query.includes("fights {")) return new Response(JSON.stringify({ errors: [{ message: "This report has been archived." }] }));
      t.fetched += 1;
      return new Response(
        JSON.stringify({
          data: {
            reportData: {
              report: {
                title: "TOP", startTime: START, zone: { id: 53, name: "The Omega Protocol" },
                fights: [{ id: 1, name: "The Omega Protocol", kill: false, difficulty: 100, encounterID: 1077, fightPercentage: 50, lastPhase: 2, startTime: 0, endTime: 60000, phaseTransitions: [] }],
              },
            },
          },
        }),
      );
    };
    t.fetched = 0;
    return { db, notified };
  };
  const sync = (mod, opts = {}) => mod.syncFflogsFights({ useServiceRole: true, ...opts });
  const ledgerOf = (db) => {
    const r = db.tables.fflogs_report_syncs[0];
    return r ? [r.ok, r.reason ?? null, r.fight_count ?? null] : null;
  };
  const SAVE_FAILED = "pull の保存に失敗しました (次の同期で取り直します)";
  {
    const { db, notified } = fightsWorld();
    const r = await sync(fights);
    check("保存に失敗したら「済み」にしない (DB のエラー文は台帳に入れない)", [r.ok, r.saveFailed, ledgerOf(db)], [true, 1, [false, SAVE_FAILED, null]]);
    t.saveFails = false;
    const again = await sync(fights);
    check("14 日より前の練習でも、次の同期で取り直して入る", [t.fetched, again.saveFailed, db.tables.fflogs_fights.length, ledgerOf(db)[0]], [2, 0, 1, true]);
    check("「新しいレポート」に数えるのは、入った回の 1 度だけ", notified.flat().filter(([, n]) => n > 0), [["cat", 1]]);
    await sync(fights);
    check("入った後は、もう取りに行かない", t.fetched, 2);
  }
  {
    const { db } = fightsWorld({
      ledger: [{ report_code: CODE, ok: true, synced_at: "2026-12-01T00:00:00Z", session_date: "2026-03-01", category_id: "cat", zone_name: "z", reason: null, fight_count: 1 }],
      pulls: [{ report_code: CODE, fight_id: 1, category_id: "cat", encounter_id: 1077 }],
    });
    const r = await sync(fights, { onlyCodes: [CODE], preserveExisting: true });
    check("「既存を保つ」取り直しでは、済みの行を失敗で書き換えない", [r.saveFailed, ledgerOf(db)], [1, [true, null, 1]]);
  }
  const cron = read("src/app/api/cron/fflogs-sync/route.ts");
  check(
    "cron: 保存できなかったレポートがあれば「一部」と記録し、週のまとめも送らない",
    [
      /result\.truncated \|\| fights\.truncated \|\| saveFailed > 0\s*\?\s*"partial"/.test(cron),
      /saveFailed > 0 \? \[`\$\{saveFailed\} report\(s\) not saved`\] : \[\]/.test(cron),
      /!result\.truncated && saveFailed === 0;/.test(cron),
    ],
    [true, true, true],
  );

  // ==== 3b. 最後に受けた技 =====================================================
  console.log("3b. 敵の技でない死亡に、最後に受けた技を添える");
  {
    const S = 43_000;
    /** FFLogs の返事を差し替える。戻り値は Deaths の表の問い合わせ (pull の番号) の記録。 */
    const answer = (deathsTable, { environment = true, onSummary = () => {}, noDetail = false } = {}) => {
      const queries = [];
      globalThis.fetch = async (_url, init) => {
        const { query } = JSON.parse(init.body);
        const reply = (report) => new Response(JSON.stringify({ data: { reportData: { report } } }));
        if (query.includes("rateLimitData")) return new Response("{}", { status: 500 });
        if (query.includes("fights {")) {
          return reply({
            title: "TOP", startTime: START, zone: { id: 53, name: "The Omega Protocol" },
            fights: [1, 2].map((id) => ({ id, name: "The Omega Protocol", kill: false, difficulty: 100, encounterID: 1077, fightPercentage: 50, lastPhase: 2, startTime: id * S, endTime: id * S + 30_000, phaseTransitions: [] })),
          });
        }
        if (query.includes("dataType: Summary")) {
          onSummary();
          const summary = (ability) => ({ data: { totalTime: 30_000, damageDone: [{ name: "Alice", type: "Bard", total: 1 }], deathEvents: [{ name: "Alice", icon: "Bard", deathTime: 20_000, ability }] } });
          return reply({ f1: noDetail ? null : summary({ name: "アク・モーン", guid: 26814 }), f2: summary(environment ? undefined : { name: "アク・モーン", guid: 26814 }) });
        }
        queries.push(query.match(/dataType: Deaths, fightIDs: \[([^\]]*)\]/)?.[1] ?? "?");
        return deathsTable(reply);
      };
      return queries;
    };
    /** 表の返し方だけ替えて 1 回同期し、保存された死亡・台帳・問い合わせを返す。 */
    const runHits = async (deathsTable, opts) => {
      const { db } = fightsWorld({ saveFails: false });
      const queries = answer(deathsTable, opts);
      const r = await sync(fights);
      return {
        queries,
        ok: [r.ok, r.saveFailed, ledgerOf(db)],
        deaths: db.tables.fflogs_fights.sort((a, b) => a.fight_id - b.fight_id).map((f) => f.death_events),
      };
    };
    const BLOW = [{ t: 20_000, job: "Bard", ability: "アク・モーン", id: 26814 }];
    const PLAIN = [{ t: 20_000, job: "Bard", ability: null }];
    const DIED = 2 * S + 20_000;
    const TABLE = (reply) => reply({
      table: { data: { entries: [{ name: "Alice", icon: "Bard", type: "Bard", fight: 2, timestamp: DIED, events: [{ timestamp: DIED - 2_100, type: "damage", ability: { name: "光の津波", guid: 40187 } }] }] } },
    });
    const good = await runHits(TABLE);
    check("敵の技でない死亡のある pull だけを、1 回で問い合わせる", good.queries, ["2"]);
    check("その死亡にだけ付く (名前は保存しない)", good.deaths, [BLOW, [{ ...PLAIN[0], hit: { ability: "光の津波", id: 40187, gap: 2_100 } }]]);
    const none = await runHits(() => { throw new Error("呼ばれないはず"); }, { environment: false });
    check("敵の技の死亡だけなら問い合わせない", [none.queries, none.deaths], [[], [BLOW, BLOW]]);
    const bad = [
      await runHits(() => new Response("busy", { status: 429 })),
      await runHits(() => new Response(JSON.stringify({ errors: [{ message: "no" }] }))),
      await runHits(() => { throw new Error("切れた"); }),
      await runHits(() => new Response("<html>")),
      await runHits((reply) => reply(null)),
      await runHits((reply) => reply({ table: { data: { entries: [] } } })),
    ];
    check("取れなくても、死亡の記録はそのまま入る", bad.map((x) => x.deaths), bad.map(() => [BLOW, PLAIN]));
    check("取れなくても、台帳は「済み」のまま変わらない", bad.map((x) => x.ok), bad.map(() => good.ok));

    // 前に同期したレポート (14 日より前の練習) の、1 回だけの取り直し。
    const HIT = [{ ...PLAIN[0], hit: { ability: "光の津波", id: 40187, gap: 2_100 } }];
    const BEFORE = "2026-12-20T00:00:00.000Z";
    /** 「picked」は URL 取り込みで人が選んだコンテンツ (自動の判定では cat になる)。 */
    const oldWorld = ({ reason = null, synced_at = BEFORE, OTHER_REF = false, blocked = false, ok = true, saved = PLAIN } = {}) => {
      const w = fightsWorld({
        saveFails: false,
        ledger: [{ report_code: CODE, ok, synced_at, session_date: "2026-03-01", category_id: "picked", zone_name: "z", reason, fight_count: ok ? 2 : 0 }],
        pulls: (ok ? [1, 2] : []).map((id) => ({ report_code: CODE, fight_id: id, category_id: "picked", session_date: "2026-03-01", encounter_id: 1077, death_events: id === 1 ? BLOW : saved })),
      });
      w.db.tables.category_links = [];
      // 日付ログの日付は、後から直されて台帳と食い違うことがある (取り直しでは台帳の日付を保つ)。
      const log = { id: "l", raw_date: "2026/03/02(月) 21:30~0:00", url: `https://www.fflogs.com/reports/${OTHER_REF ? "ZzYyXxWwVvUuTtSs" : CODE}` };
      w.db.tables.schedule_past_session_logs = [log];
      w.db.tables.fflogs_report_blocklist = blocked ? [{ report_code: CODE }] : [];
      const attendance = [];
      // 関数は対象が 0 件でも呼ばれるので、渡されたレポートを数える。
      t.attendance = (a) => attendance.push(...a.flat().filter((x) => x?.participants));
      return {
        ...w,
        attendance,
        state: () => ({
          deaths: w.db.tables.fflogs_fights.find((f) => f.fight_id === 2)?.death_events,
          kept: [...w.db.tables.fflogs_fights.map((f) => [f.category_id, f.session_date]), [w.db.tables.fflogs_report_syncs[0].category_id, w.db.tables.fflogs_report_syncs[0].session_date]],
          done: w.db.tables.fflogs_report_syncs[0].synced_at !== synced_at,
          ledger: [w.db.tables.fflogs_report_syncs[0].ok, w.db.tables.fflogs_report_syncs[0].reason],
          side: [attendance.length, w.notified.flat().length],
        }),
      };
    };
    const KEPT = [["picked", "2026-03-01"], ["picked", "2026-03-01"], ["picked", "2026-03-01"]];
    {
      const w = oldWorld();
      const queries = answer(TABLE);
      await sync(fights);
      check("前に同期したレポートを取り直して足す。分類・日付・通知・出席は変えない", w.state(), { deaths: HIT, kept: KEPT, done: true, ledger: [true, null], side: [0, 0] });
      await sync(fights);
      check("取り直すのは 1 回だけ", queries, ["2"]);
    }
    {
      const w = oldWorld();
      const queries = answer(() => new Response(JSON.stringify({ errors: [{ message: "no" }] })));
      const marks = [];
      for (let i = 0; i < 4; i++) {
        await sync(fights);
        marks.push(w.state().ledger[1]);
      }
      check("読めなければ済みにせず次の同期で選び直し、3 回で外す", [marks, queries.length, w.state().done, w.state().deaths], [["refetch-failed:1", "refetch-failed:2", "refetch-failed:3", "refetch-failed:3"], 3, false, PLAIN]);
    }
    {
      const w = oldWorld({ reason: "refetch-failed:2" });
      answer(TABLE);
      await sync(fights);
      check("失敗の後でも、読めた回で済みになり印が消える", [w.state().done, w.state().ledger, w.state().deaths], [true, [true, null], HIT]);
    }
    {
      const w = oldWorld();
      const realNow = Date.now;
      const queries = answer(TABLE, { onSummary: () => { Date.now = () => realNow() + 600_000; } });
      try {
        await sync(fights);
      } finally {
        Date.now = realNow;
      }
      check("時間切れで読めなかった回は、失敗に数えず次へ回す", [queries.length, w.state().done, w.state().ledger], [0, false, [true, null]]);
    }
    {
      const w = oldWorld();
      answer(TABLE, { noDetail: true });
      await sync(fights);
      check("詳細が一部だけ欠けた回は、普通の取り直しの印 (details-missing) に回さない", [w.state().done, w.state().ledger, w.state().kept], [false, [true, "refetch-failed:1"], KEPT]);
    }
    {
      const w = oldWorld();
      globalThis.fetch = async () => new Response("down", { status: 503 });
      await sync(fights);
      check("レポートごと読めないときも、済みの行を失敗に書き換えない", [w.state().done, w.state().ledger, w.state().deaths], [false, [true, "refetch-failed:1"], PLAIN]);
    }
    {
      const picked = [];
      for (const seed of [{ reason: "details-archived:2" }, { reason: "via-fallback" }, { reason: "details-missing:1:3" }, { synced_at: "2026-12-24T07:20:00.000Z" }, {}]) {
        const w = oldWorld(seed);
        answer(TABLE);
        await sync(fights);
        picked.push(w.state().done);
      }
      check("保管扱い・代替経路・詳細が欠けたまま・#640 の後に同期した分は選ばない (最後は対照)", picked, [false, false, false, false, true]);
    }
    {
      // URL から取り込んだだけのレポート (動画・日付ログのどこにも無い)。ほかの候補は 1 件ある。
      const seen = [];
      for (const blocked of [false, true]) {
        const w = oldWorld({ OTHER_REF: true, blocked });
        w.db.tables.fflogs_report_syncs.push({ report_code: "ZzYyXxWwVvUuTtSs", ok: true, synced_at: "2026-12-24T08:00:00.000Z", session_date: "2026-03-02", category_id: "cat", zone_name: "z", reason: null, fight_count: 1 });
        answer(TABLE);
        await sync(fights);
        seen.push([w.state().done, w.state().kept[0], w.state().side]);
      }
      check("URL から取り込んだだけの分も台帳から拾い、除外したレポートは拾わない", seen, [[true, KEPT[0], [0, 0]], [false, KEPT[0], [0, 0]]]);
    }
    {
      const old = await build("fights", (s) => s.replace("targets.push({ ...withDate, priority: 1, lastHitsOnly: true });", "targets.push({ ...withDate, priority: 1 });"));
      const w = oldWorld();
      answer(TABLE);
      await sync(old);
      const s = w.state();
      check("対照: 前と同じ取り直し方だと、選んだ分類と日付が変わり、出席と通知の判定も動く", [s.kept[0], s.side.map((n) => n > 0)], [["cat", "2026-03-02"], [true, true]]);
    }
    {
      // Deaths の表だけ読めなかった回 (URL の取り込み直し。14 日より前なので、次に直る機会は無い)。
      const again = async (mod, deathsTable, saved = HIT) => {
        const w = oldWorld({ saved });
        answer(deathsTable);
        await sync(mod, { onlyCodes: [CODE] });
        return w.state().deaths;
      };
      const busy = () => new Response("busy", { status: 429 });
      check("Deaths の表だけ読めなかった回は、前に付いた分を残す", await again(fights, busy), HIT);
      check("  読めた回は、読めた分に替わる (前の分を残さない)", [await again(fights, TABLE, [{ ...PLAIN[0], hit: { ability: "前の技", gap: 1 } }]), await again(fights, (reply) => reply({ table: { data: { entries: [] } } }))], [HIT, PLAIN]);
      const old = await build("fights", (s) => s.replace("await keepSavedDeathInfo(db, ref.code, details, lastHitsDoneHere);", ""));
      check("  対照: 写さないと消える", await again(old, busy), PLAIN);

      // 技名の辞書を引けなかった回。死亡の記録はまるごと書き換わるので、前に付いた名前を写す。
      const EN_HIT = { ability: "光の津波", id: 40187, en: "Luminous Hammer", gap: 2_100 };
      const NAMED_BLOW = [{ ...BLOW[0], en: "Akh Morn" }];
      const NAMED_HIT = [{ ...PLAIN[0], hit: EN_HIT }];
      /** 死亡 1 件を [致命の一撃, その英語, [最後に受けた技, その英語, 間隔]] にする (欄の並びに左右されない)。 */
      const brief = (deaths) => deaths.map((d) => [d.ability, d.en ?? null, d.hit ? [d.hit.ability, d.hit.en ?? null, d.hit.gap] : null]);
      const BOTH = [[["アク・モーン", "Akh Morn", null]], [[null, null, ["光の津波", "Luminous Hammer", 2_100]]]];
      const NONE = [[["アク・モーン", null, null]], [[null, null, ["光の津波", null, 2_100]]]];
      /** 名前の付いた 2 つの pull を取り直す。`names` は辞書の返事 (無ければ引けない)。 */
      const rename = async (mod, { names, deathsTable = TABLE, fail = null } = {}) => {
        const w = oldWorld();
        w.db.tables.fflogs_fights[0].death_events = NAMED_BLOW;
        w.db.tables.fflogs_fights[1].death_events = NAMED_HIT;
        let read = 0;
        const base = w.db.fail;
        w.db.fail = (table, op) => {
          if (table === "fflogs_fights" && op === "select") {
            read += 1;
            if (fail) return fail;
          }
          return base(table, op);
        };
        answer(deathsTable);
        t.names = names;
        await sync(mod, { onlyCodes: [CODE] });
        t.names = undefined;
        w.db.fail = base;
        return { deaths: [1, 2].map((id) => brief(w.db.tables.fflogs_fights.find((f) => f.fight_id === id).death_events)), read };
      };
      const lost = await rename(fights);
      check("技名の辞書を引けない回は、保存してある名前を残す", lost.deaths, BOTH);
      check("  Deaths の表も読めない回は、最後に受けた技ごと残す", (await rename(fights, { deathsTable: busy })).deaths, BOTH);
      const all = (abilities) => { for (const a of abilities) if (a.ability) a.en = `新 ${a.id}`; };
      const got = await rename(fights, { names: all });
      check("  引けた回は、引けた名前に替わる", got.deaths, [[["アク・モーン", "新 26814", null]], [[null, null, ["光の津波", "新 40187", 2_100]]]]);
      check("  全部引けた回は、保存してある分を読みに行かない", [lost.read - got.read, got.read < lost.read], [1, true]);
      const some = (abilities) => { for (const a of abilities) if (a.id === 40187) a.en = "新"; };
      check("  片方だけ引けた回は、引けなかった技にだけ写す", (await rename(fights, { names: some })).deaths.map(([d]) => d[1] ?? d[2]?.[1]), ["Akh Morn", "新"]);
      check("  保存してある分を読めなくても、死亡の記録は入る", (await rename(fights, { fail: "boom" })).deaths, NONE);
      check("  対照: 写さないと名前が消える", (await rename(old)).deaths, NONE);
    }

    // ==== 3c. URL から取り込んだだけのレポート ================================
    console.log("3c. URL から取り込んだだけのレポートの取り直し");
    /** 動画にも日付ログにも無いレポート 1 件 (ほかの候補は、同期が済んでいる 1 件)。 */
    const pastedWorld = (over) => {
      const w = oldWorld({ synced_at: "2026-12-28T00:00:00.000Z", OTHER_REF: true, ...over });
      w.db.tables.fflogs_report_syncs.push({ report_code: "ZzYyXxWwVvUuTtSs", ok: true, synced_at: "2026-12-28T00:00:00.000Z", session_date: "2026-03-02", category_id: "cat", zone_name: "z", reason: null, fight_count: 1 });
      return w;
    };
    const FAILED = { ok: false, reason: SAVE_FAILED };
    const MISSING = { reason: "details-missing:1:1" };
    /** 分類器で決まらない戦闘 (名前も zone も知らない) にして返す。 */
    const unknownFight = () => {
      const known = globalThis.fetch;
      globalThis.fetch = async (url, init) => new Response((await (await known(url, init)).text()).replaceAll("The Omega Protocol", "謎の敵").replace('"title":"TOP"', '"title":"練習"').replaceAll('"encounterID":1077', '"encounterID":9999').replace('"id":53', '"id":999'));
    };
    const gone = () => {
      globalThis.fetch = async (_u, init) =>
        JSON.parse(init.body).query.includes("rateLimitData") ? new Response("{}", { status: 500 }) : (void (t.fetched += 1), new Response(JSON.stringify({ errors: [{ message: "This report does not exist." }] })));
    };
    {
      const w = pastedWorld(FAILED);
      answer(TABLE);
      unknownFight();
      await sync(fights);
      check("保存できなかったレポートを、選んだコンテンツのまま取り直す", [w.db.tables.fflogs_fights.map((f) => f.category_id), w.state().ledger, w.db.tables.fflogs_report_syncs[0].category_id], [["picked", "picked"], [true, null], "picked"]);
      check("  「新しいレポート」に 1 回数える", w.notified.flat(), [["picked", 1]]);
    }
    {
      const w = pastedWorld(MISSING);
      answer(TABLE);
      await sync(fights);
      check("詳細の欠けたレポートも取り直す。分類と日付は変えない", [w.state().deaths, w.state().ledger, w.state().kept], [HIT, [true, null], KEPT]);
    }
    {
      const w = pastedWorld(MISSING);
      gone();
      const marks = [];
      for (let i = 0; i < 4; i++) {
        await sync(fights);
        marks.push(w.state().ledger);
      }
      check("  読めない回も数え、3 回で外す (済みの行は失敗に書き換えない)", marks, [2, 3, 3, 3].map((n) => [true, `details-missing:1:${n}`]));
    }
    {
      const w = pastedWorld(FAILED);
      gone();
      await sync(fights);
      const first = [w.state().ledger[0], w.state().ledger[1] !== SAVE_FAILED, t.fetched > 0];
      t.fetched = 0;
      await sync(fights);
      check("保存できなかった後に消されたレポートは、理由を書き換えて選ばなくする", [first, t.fetched], [[false, true, true], 0]);
      const down = pastedWorld(FAILED);
      globalThis.fetch = async () => new Response("down", { status: 503 });
      await sync(fights);
      check("  FFLogs が落ちているだけなら、次の同期でも選ぶ", down.state().ledger, [false, SAVE_FAILED]);
    }
    {
      const picked = [];
      for (const over of [{ ...FAILED, blocked: true }, { ...MISSING, blocked: true }, { ok: false, reason: "HTTP 500" }, { reason: "details-missing:1:3" }, { reason: "details-archived:1" }, MISSING]) {
        const w = pastedWorld(over);
        answer(TABLE);
        await sync(fights);
        picked.push(w.state().done);
      }
      check("除外したもの・ほかの失敗・3 回試したもの・保管扱いは拾わない (最後は対照)", picked, [false, false, false, false, false, true]);
    }
    {
      // 動画・日付ログに URL が 1 つも無いポータル (立ち上げた直後・「全 logs URL クリア」の後)。
      /** 台帳は自分の 1 件だけ (null なら空)。同じ日・同じコンテンツに、URL の無い動画が 1 本ある。 */
      const bareWorld = (over) => {
        const w = oldWorld({ synced_at: "2026-12-28T00:00:00.000Z", ...over });
        w.db.tables.schedule_past_session_logs = [];
        w.db.tables.category_links = [{ id: "v", kind: "video", category_id: "cat", title: "2026/03/01 練習", posted_at: null, logs_url: null }];
        if (over === null) Object.assign(w.db.tables, { fflogs_report_syncs: [], fflogs_fights: [] });
        answer(TABLE);
        return w;
      };
      const bare = async (mod) => {
        const first = bareWorld(null);
        const got = await sync(mod, { onlyCodes: [CODE], importCategoryId: "cat" });
        const missing = bareWorld(MISSING);
        await sync(mod);
        const failed = bareWorld(FAILED);
        await sync(mod);
        const row = { category_id: null };
        const unsorted = bareWorld();
        Object.assign(unsorted.db.tables.fflogs_report_syncs[0], { ...row, title: "TOP", zone_name: "The Omega Protocol" });
        for (const f of unsorted.db.tables.fflogs_fights) Object.assign(f, { ...row, name: "The Omega Protocol" });
        await sync(mod);
        return {
          貼った取り込み: [got.reportsFetched, first.db.tables.fflogs_fights.map((f) => f.category_id)],
          詳細の欠け: [missing.state().done, missing.state().deaths],
          保存の失敗: failed.state().ledger,
          未分類: unsorted.db.tables.fflogs_fights.map((f) => f.category_id),
        };
      };
      check("候補が 1 件も無くても、取り込み・取り直し・分類し直しは動く", await bare(fights), {
        貼った取り込み: [1, ["cat", "cat"]],
        詳細の欠け: [true, HIT],
        保存の失敗: [true, null],
        未分類: ["cat", "cat"],
      });
      const idle = bareWorld();
      Object.assign(idle.db.tables.fflogs_report_syncs[0], { category_id: "cat", report_start_ms: START });
      const writes = idle.db.writes.length;
      const r = await sync(fights);
      check(
        "  取りに行くものも分類し直すものも無ければ、何も書かない (消した動画の URL を台帳から戻さない)",
        [r.ok, r.reportsFetched, idle.db.writes.length - writes, idle.db.tables.category_links[0].logs_url],
        [true, 0, 0, null],
      );
      const old = await build("fights", (s) => s.replace("if (refs.size === 0 && targets.length === 0 && !hasUnsorted) {", "if (refs.size === 0) {"));
      check("  対照: 候補の数だけで戻ると、どれも動かない", await bare(old), {
        貼った取り込み: [0, []],
        詳細の欠け: [false, PLAIN],
        保存の失敗: [false, SAVE_FAILED],
        未分類: [null, null],
      });
    }

    // ==== 3d. pull の一覧の欄 (ボスの残り HP・幕間の印。2026-12-29) =============
    console.log("3d. pull の一覧の欄 (ボスの残り HP・幕間の印) だけを足す取り直し");
    {
      const real = await build("fights");
      let asked = [];
      /**
       * 戦闘の一覧だけを返す。`reply(query)` が Response を返したらそれを使う。
       * 2 本目は、4 つ目のフェーズの後の幕間 (通し番号 5) で終わった pull。
       */
      const list = (reply = () => null, { flags = true } = {}) => {
        asked = [];
        globalThis.fetch = async (_u, init) => {
          const { query, variables } = JSON.parse(init.body);
          if (query.includes("rateLimitData")) return new Response("{}", { status: 500 });
          asked.push([variables.code, query.includes("fights {") ? "一覧" : "詳細"]);
          const own = reply(query);
          if (own) return own;
          if (!query.includes("fights {")) return new Response(JSON.stringify({ errors: [{ message: "This report has been archived." }] }));
          const boss = query.includes("bossPercentage");
          const inter = flags && query.includes("lastPhaseIsIntermission") && query.includes("lastPhaseAsAbsoluteIndex");
          return new Response(JSON.stringify({ data: { reportData: { report: {
            title: "TOP", startTime: START, zone: { id: 53, name: "The Omega Protocol" },
            ...(query.includes("phases { encounterID phases { id isIntermission } }")
              ? { phases: [{ encounterID: 1, phases: [{ id: 2, isIntermission: true }] }, { encounterID: 1077, phases: [1, 2, 3, 4, 5, 6].map((id) => ({ id, isIntermission: id === 5 })) }] }
              : {}),
            // 3 本目は、保存していない pull (難易度の下限で外したなど)。
            fights: [[1, 1.71, 2, false, 1], [2, 68.23, 1, true, 4], [3, 5, 5, false, 5]].map(([id, bossPercentage, lastPhase, lastPhaseIsIntermission, lastPhaseAsAbsoluteIndex]) => ({ id, name: "The Omega Protocol", kill: false, difficulty: 100, encounterID: 1077, fightPercentage: 10, ...(boss ? { bossPercentage } : {}), lastPhase, ...(inter ? { lastPhaseIsIntermission, lastPhaseAsAbsoluteIndex } : {}), startTime: 0, endTime: 60000, phaseTransitions: [] })),
          } } } }));
        };
      };
      const kinds = () => asked.map(([, k]) => k);
      /** 12-24 より後、12-29 より前に同期したレポート (14 日より前の練習)。 */
      const bossWorld = (over) => {
        const w = oldWorld({ synced_at: "2026-12-25T00:00:00.000Z", ...over });
        // 2 本目は、幕間だけの通し番号の 1 がそのまま入っている (前の版の入れ方)。
        for (const f of w.db.tables.fflogs_fights) Object.assign(f, { fight_percentage: 50 + f.fight_id, last_phase: f.fight_id === 2 ? 1 : 2 });
        return w;
      };
      const phaseCols = (f) => [f.last_phase, f.last_phase_intermission ?? null, f.phase_intermissions ?? null];
      const rowsOf = (w) => w.db.tables.fflogs_fights.map((f) => [f.fight_id, f.boss_percentage ?? null, f.fight_percentage, ...phaseCols(f)]);
      const FILLED = [[1, 1.71, 51, 2, false, [5]], [2, 68.23, 52, 4, true, [5]]];
      const EMPTY = [[1, null, 51, 2, null, null], [2, null, 52, 1, null, null]];
      const reasons = [null, "details-archived:2", "via-fallback", "details-missing:1:3", "refetch-failed:2"];
      for (const [name, over] of [["動画・日付ログにあるレポート", {}], ["URL から取り込んだだけのレポート", { OTHER_REF: true }]]) {
        const seen = [];
        for (const reason of reasons) {
          const w = bossWorld({ reason, ...over });
          if (over.OTHER_REF) w.db.tables.fflogs_report_syncs.push({ report_code: "ZzYyXxWwVvUuTtSs", ok: true, synced_at: "2099-01-01T00:00:00.000Z", session_date: "2026-03-02", category_id: "cat", zone_name: "z", reason: null, fight_count: 1 });
          list();
          await sync(real);
          const s = w.state();
          seen.push([rowsOf(w), s.kept, s.deaths, s.ledger, s.done, s.side, kinds()]);
        }
        check(`${name}: 保管扱いなどの印があっても、一覧の欄だけを足す (ほかの列・分類・日付・印・通知・出席は同じ)`, seen, reasons.map((reason) => [FILLED, KEPT, PLAIN, [true, reason], true, [0, 0], ["一覧"]]));
      }
      {
        const w = bossWorld();
        list();
        await sync(real);
        const first = asked.length;
        await sync(real);
        check("取り直すのは 1 回だけ。保存していない pull の行は作らない", [first, asked.length, w.db.tables.fflogs_fights.length], [1, 1, 2]);
      }
      {
        const seen = [];
        for (const over of [{ blocked: true }, { ok: false, reason: "HTTP 500 非公開" }, { reason: "refetch-failed:3" }, { synced_at: "2026-12-29T08:25:01.000Z" }, { synced_at: "2026-12-29T08:24:59.000Z" }, {}]) {
          const w = bossWorld({ OTHER_REF: true, ...over });
          w.db.tables.fflogs_report_syncs.push({ report_code: "ZzYyXxWwVvUuTtSs", ok: true, synced_at: "2099-01-01T00:00:00.000Z", session_date: "2026-03-02", category_id: "cat", zone_name: "z", reason: null, fight_count: 1 });
          list();
          await sync(real);
          seen.push(asked.length);
        }
        check("除外したもの・取り込めていないもの・3 回失敗したもの・この変更の後に同期したものは選ばない (後ろの 2 つは対照)", seen, [0, 0, 0, 0, 1, 1]);
      }
      {
        const down = () => new Response("down", { status: 503 });
        const tries = async (reason, reply, opts) => {
          const w = bossWorld({ reason });
          list(reply, opts);
          const marks = [];
          for (let i = 0; i < 4; i++) {
            await sync(real);
            marks.push(w.state().ledger);
          }
          return [marks, w.state().done, rowsOf(w)];
        };
        check("FFLogs が落ちている間は済みにせず、3 回で外す", await tries(null, down), [[1, 2, 3, 3].map((n) => [true, `refetch-failed:${n}`]), false, EMPTY]);
        check("  保管扱いの印は、失敗の印で上書きしない", await tries("details-archived:2", down), [Array(4).fill([true, "details-archived:2"]), false, EMPTY]);
        const goneReply = () => new Response(JSON.stringify({ errors: [{ message: "This report does not exist." }] }));
        const w = bossWorld();
        list(goneReply);
        await sync(real);
        const n = asked.length;
        await sync(real);
        check("消されたレポートは、済みの行のまま次から選ばない", [w.state().ledger, w.state().done, asked.length - n, rowsOf(w)], [[true, null], true, 0, EMPTY]);
        const refuse = (q) => (q.includes("bossPercentage") ? goneReply() : null);
        const kept = await tries(null, refuse);
        check("FFLogs がこの欄を返さなくなったら、済みにしない (一覧は読めても足せない)", [kept[0][0], kept[1], kept[2]], [[true, "refetch-failed:1"], false, EMPTY]);
        const noFlags = await tries(null, undefined, { flags: false });
        check("  幕間の印だけが無いときも、済みにしない", [noFlags[0][0], noFlags[1], noFlags[2]], [[true, "refetch-failed:1"], false, EMPTY]);
      }
      {
        const w = bossWorld();
        w.db.fail = (tb, op) => (tb === "fflogs_fights" && op === "update" ? "boom" : null);
        list();
        const r = await sync(real);
        check("保存に失敗したら、理由を返して次の同期で選び直す", [r.failures.map((f) => f.reason), w.state().done], [["一覧の欄の保存に失敗: boom"], false]);
      }
      {
        // 枠: 普通の取り込みとは別に数え、普通の取り込みが先。
        const w = bossWorld();
        const code = (i) => `Old${String(i).padStart(13, "0")}`;
        w.db.tables.fflogs_report_syncs = Array.from({ length: 130 }, (_, i) => ({ report_code: code(i), ok: true, synced_at: "2026-12-25T00:00:00.000Z", session_date: "2026-03-01", category_id: "cat", zone_name: "z", reason: null, fight_count: 1 }));
        w.db.tables.fflogs_fights = [];
        list();
        const r = await sync(real);
        const lists = asked.filter(([, k]) => k === "一覧").map(([c]) => c);
        check("1 回に 120 レポートまで。新しいレポートの取り込みを先にし、残りは次回", [lists[0], lists.length, r.reportsFetched, r.remaining, r.truncated], [CODE, 121, 121, 10, true]);
      }
      {
        // 普通の取り込み。
        const w = fightsWorld({ saveFails: false });
        list();
        await sync(real);
        check("新しいレポートは、取り込むときに一緒に入る", w.db.tables.fflogs_fights.map((f) => [f.fight_id, f.boss_percentage, f.fight_percentage, ...phaseCols(f)]), [[1, 1.71, 10, 2, false, [5]], [2, 68.23, 10, 4, true, [5]], [3, 5, 10, 5, false, [5]]]);
        list((q) => (q.includes("bossPercentage") ? new Response(JSON.stringify({ errors: [{ message: "Cannot query field" }] })) : null));
        await sync(real, { onlyCodes: [CODE] });
        check("この欄を断られても取り込みは続き、保存してある値を消さない", [asked.filter(([, k]) => k === "一覧").length, w.db.tables.fflogs_fights.map((f) => f.boss_percentage)], [2, [1.71, 68.23, 5]]);
        check("  到達フェーズの番号と幕間の印は、必ず組で書く (前の印だけを残さない)", w.db.tables.fflogs_fights.map(phaseCols), [[2, null, [5]], [1, null, [5]], [5, null, [5]]]);
      }
      const v1 = (f, top) => real.parseFightsPayload(JSON.stringify({ start: START, title: "t", zone: 1, ...top, fights: [{ id: 1, boss: 1079, start_time: 0, end_time: 1000, kill: false, ...f }] })).fights[0];
      check(
        "代替経路の応答は 100 倍の整数なので、100 で割る。無ければ欄を付けない",
        [v1({ bossPercentage: 6823, fightPercentage: 2729 }), v1({ fightPercentage: 2729 })].map((f) => [f.bossPercentage, f.fightPercentage, "bossPercentage" in f]),
        [[68.23, 27.29, true], [undefined, 27.29, false]],
      );
      const PHASES = { phases: [{ boss: 1065, phases: ["P1"], intermissions: [5] }, { boss: 1076, phases: ["P1"] }] };
      check(
        "  幕間の番号の一覧と印も読む。無ければ「分からない」のまま",
        [
          v1({ boss: 1065, lastPhase: 1, lastPhaseIsIntermission: true, lastPhaseAsAbsoluteIndex: 4 }, PHASES),
          v1({ boss: 1076, lastPhase: 2, lastPhaseIsIntermission: false }, PHASES),
          v1({ boss: 1065, lastPhase: 1 }),
        ].map((f) => [f.lastPhase, f.lastPhaseIsIntermission ?? null, f.lastPhaseAsAbsoluteIndex, f.intermissions]),
        [[1, true, 4, [5]], [2, false, null, []], [1, null, null, null]],
      );
    }
    t.attendance = undefined;
  }
  globalThis.fetch = realFetch;

  // ==== 3d. 出欠の催促 ========================================================
  console.log("3d. 出欠の催促 (同期式)");
  {
    const reminder = await build("reminder");
    const DAY = 24 * HOUR_MS;
    const now = Date.now();
    const jst = (ms) => new Date(ms + 9 * HOUR_MS).toISOString().slice(0, 10).replaceAll("-", "/");
    const at = (days, attendances, status = "DECISION") => ({
      rawDate: `${jst(now + days * DAY)}(月) 21:30~0:00`, date: new Date(now + days * DAY), dayOfWeek: "月", startTime: "21:30", endTime: "0:00", status, attendances,
    });
    const users = [{ userId: "u1", name: "アゼム" }, { userId: "u2", name: "エメト" }];
    const ID = "123456789012345678";
    const key = (s) => `${s.rawDate}#${reminderDayKey(now)}`;
    const HELD = at(-1, { u1: "◯", u2: "－" });
    const TODAY = at(0, { u1: "◯", u2: "－" });
    const TOMORROW = at(1, { u1: "◯", u2: "－" });
    /** `sheets` は、シートを取りに行くたびに順に返す表 (最後のものを繰り返す)。 */
    const remind = async (mod, sheets, lastSent = "") => {
      const posts = [];
      let fetched = 0;
      const settings = { attendance_reminder_enabled: "true", attendance_reminder_hour: "0", attendance_reminder_lead_days: "1", attendance_reminder_cadence: "once_plus_day_of", attendance_reminder_member_map: JSON.stringify({ エメト: ID }), attendance_reminder_channel_id: "ch" };
      const db = fakeDb({ app_settings: [{ key: "attendance_reminder_last_sent_date", value: lastSent }] });
      reset({
        db,
        setting: (k) => settings[k] ?? db.tables.app_settings.find((r) => r.key === k)?.value ?? null,
        sheet: async () => sheets[Math.min(fetched++, sheets.length - 1)],
        discord: async (_u, init) => (posts.push(JSON.parse(init.body).content), new Response("{}")),
      });
      const r = await mod.dispatchAttendanceReminder({ respectToggle: true, respectDedup: true, respectHour: true });
      return { r: [r.ok, r.posted ?? null], fetched, posts, mark: db.tables.app_settings[0].value };
    };
    const ok = (...sessions) => ({ ok: true, data: { users, sessions } });
    const DOWN = { ok: false, reason: "fetch-failed" };
    const FULL = ok(HELD, TODAY, TOMORROW);
    const first = await remind(reminder, [FULL]);
    check("明日の分を送り、シートは 1 度だけ取る", [first.r, first.fetched, first.posts.length, first.mark], [[true, 1], 1, 1, key(TOMORROW)]);
    const second = await remind(reminder, [FULL], first.mark);
    check("次の回は今日の分を送り、明日の分の印も残す", [second.r, second.mark.split("\n").sort()], [[true, 1], [key(TODAY), key(TOMORROW)].sort()]);
    const down = await remind(reminder, [DOWN, FULL], first.mark);
    check("シートを取れなければ何も送らず、印も変えない", [down.r, down.posts.length, down.mark], [[true, 0], 0, first.mark]);
    const blank = await remind(reminder, [ok(at(-1, {}), at(0, {}), at(1, {}))]);
    check("出欠の欄を読めていなければ、全員にメンションしない", [blank.r, blank.posts.length, blank.mark], [[true, 0], 0, ""]);
    const fresh = await remind(reminder, [ok(at(-1, {}, "CANDIDATE"), at(1, {}))]);
    check("  作ったばかりで誰も入れていないシートなら送る", fresh.r, [true, 1]);
    const oneBlank = await remind(reminder, [ok(at(-2, {}), HELD, TOMORROW)]);
    check("  過ぎた確定の日のうち 1 日だけ誰も入れていないときも送る", oneBlank.r, [true, 1]);
    const old = await build("reminder", (s) => s.replace("sheet ??= fetchScheduleFresh()", "fetchScheduleFresh()"));
    const partial = await remind(old, [DOWN, FULL], first.mark);
    check("  対照: 日ごとに取りに行くと、明日の分の印が落ちる", [partial.fetched, partial.mark.includes(key(TOMORROW))], [2, false]);
  }

  // ==== 4. FFLogs の連携の期限 ================================================
  console.log("4. FFLogs の連携の期限");
  process.env.FFLOGS_OAUTH_CLIENT_ID = "id";
  process.env.FFLOGS_OAUTH_CLIENT_SECRET = "secret";
  const oauthWorld = (fail) => {
    const secrets = { fflogs_oauth_access_token: "old", fflogs_oauth_refresh_token: "r1" };
    const db = fakeDb({ app_settings: [{ key: "fflogs_oauth_expires_at", value: "2026-01-01T00:00:00.000Z" }] }, fail);
    // ログインしていない cookie の client は、書いても 0 行 (RLS)。
    const cookieDb = fakeDb({}, () => "row-level security");
    let refreshes = 0;
    reset({
      db,
      cookieDb,
      setting: (k) => db.tables.app_settings.find((r) => r.key === k)?.value ?? null,
      secretGet: async (k) => secrets[k] ?? null,
      secretSet: async (k, v) => ((secrets[k] = v), { ok: true }),
    });
    globalThis.fetch = async () => {
      refreshes += 1;
      return new Response(JSON.stringify({ access_token: `new${refreshes}`, refresh_token: "r2", expires_in: 3600 }));
    };
    return { count: () => refreshes };
  };
  const oauth = await build("oauth");
  const twice = async (mod) => [await mod.getValidFflogsOAuthToken(), await mod.getValidFflogsOAuthToken()];
  {
    const w = oauthWorld();
    check("取り直した期限が残り、次は取り直さない", [await twice(oauth), w.count()], [["new1", "new1"], 1]);
  }
  {
    const w = oauthWorld((tb, op) => (tb === "app_settings" && op === "upsert" ? "boom" : null));
    check("期限を書けなくても、取り直した分は使える", [await twice(oauth), w.count()], [["new1", "new2"], 2]);
  }
  globalThis.fetch = realFetch;
  t.cookieDb = fakeDb();

  // ==== 5. ログインの確かめ直し ===============================================
  console.log("5. 3 日ぶりに複数のタブを開いたとき");
  const membership = await build("membership");
  const NOW = Date.now();
  const hoursAgo = (h) => new Date(NOW - h * 3_600_000).toISOString();
  const claims = (h) => ({ discord_id: "1", discord_guild_member: true, discord_roles: ["old"], discord_member_verified_at: hoursAgo(h) });
  const memberWorld = ({ allowed = {}, metas = [] } = {}) => {
    const seen = { reads: 0, discord: 0, revoked: 0, limits: [] };
    reset({
      rateLimit: async (scope, _id, n) => (seen.limits.push([scope, n]), { allowed: allowed[scope] ?? true }),
      member: async () => ((seen.discord += 1), { ok: true, roles: ["r"], name: null }),
      readMeta: async () => metas[Math.min(seen.reads++, metas.length - 1)] ?? null,
      writeMeta: async () => {},
      markRevoked: async () => void (seen.revoked += 1),
    });
    return seen;
  };
  const FRESH = { ...claims(0), discord_roles: ["new"], is_admin: true };
  const second = { "membership-reval": false };
  const reval = (mod, h) => mod.revalidateMembership("u", claims(h), NOW);
  {
    const seen = memberWorld({ allowed: second, metas: [claims(80), claims(80), FRESH] });
    const r = await reval(membership, 80);
    check("先の 1 本の結果を待って、入れる", [r, seen.reads, seen.discord], [{ status: "refreshed", roles: ["new"], isAdmin: true }, 3, 0]);
  }
  {
    const seen = memberWorld({ allowed: second, metas: [claims(80)] });
    const r = await reval(membership, 80);
    check("結果が出なければ、今までどおり (待つのは 8 回まで)", [r, seen.reads], [{ status: "deferred", reason: "throttled" }, 8]);
  }
  {
    const seen = memberWorld({ allowed: second, metas: [{ ...claims(0), discord_guild_member: false }] });
    const r = await reval(membership, 80);
    check("メンバーでない印を見ても、サインアウトはさせない", [r.status, seen.revoked], ["deferred", 0]);
  }
  {
    const seen = memberWorld({ allowed: second });
    const r = await reval(membership, 10);
    check("72 時間までは待たずに通す", [r, seen.reads], [{ status: "deferred", reason: "throttled" }, 0]);
  }
  {
    const seen = memberWorld({ allowed: { ...second, "membership-wait": false }, metas: [FRESH] });
    const r = await reval(membership, 80);
    check("待つ回数にも上限がある (1 分に 20 回)", [r.status, seen.reads, seen.limits.at(-1)], ["deferred", 0, ["membership-wait", 20]]);
  }

  // ==== 6. 使わなかった画像 ===================================================
  console.log("6. 使わなかった画像");
  const images = await build("images");
  const PATH = "7e5dd5b0-6099-4678-9374-2d975149d975/1766470000000-ab12cd.png";
  const imageWorld = ({ ok = true, links = [], fail } = {}) => {
    const db = fakeDb({ category_links: links }, fail);
    db.objects.add(`category-strategy-images/${PATH}`);
    reset({ db, admin: () => (ok ? { ok: true } : { ok: false, reason: "ADMIN ロールが必要です" }) });
    return db;
  };
  const left = (db) => db.objects.size;
  {
    const db = imageWorld();
    check("どこからも使われていなければ消す", [await images.removeUnusedStrategyImageAction(PATH), left(db)], [{ ok: true, removed: true }, 0]);
  }
  for (const column of ["url", "thumbnail_url"]) {
    const db = imageWorld({ links: [{ id: "l", [column]: `https://x.supabase.co/storage/v1/object/public/category-strategy-images/${PATH}` }] });
    check(`使われている画像 (${column}) は消さない`, [await images.removeUnusedStrategyImageAction(PATH), left(db)], [{ ok: true, removed: false }, 1]);
  }
  {
    const db = imageWorld({ ok: false });
    check("管理者でなければ断る", [(await images.removeUnusedStrategyImageAction(PATH)).ok, left(db)], [false, 1]);
  }
  {
    const db = imageWorld({ fail: () => "boom" });
    check("使われているか読めないときは消さない", [(await images.removeUnusedStrategyImageAction(PATH)).ok, left(db)], [false, 1]);
  }
  {
    const db = imageWorld();
    const bad = ["", "../x.png", `${PATH}/../a.png`, PATH.replace(".png", ""), `a/${PATH}`, null, ["x"]];
    const oks = [];
    for (const p of bad) oks.push((await images.removeUnusedStrategyImageAction(p)).ok);
    check("形の違う場所は断る", [oks.every((x) => x === false), left(db)], [true, 1]);
  }
  const dialog = read("src/components/portal/image-form-dialog.tsx");
  check(
    "ダイアログはサーバーで消し、ブラウザから remove を呼ばない",
    [/safeAction\(removeUnusedStrategyImageAction\(path\)\)/.test(dialog), /\.remove\(/.test(dialog)],
    [true, false],
  );

  // ==== 7. 対照 ===============================================================
  console.log("7. 対照 (直した所を元に戻す)");
  {
    const old = await build("discord", (s) => s.replace("for (const batch of batches) {", "for (const batch of batches.slice(0, 1)) {"));
    discordWorld(buried);
    check("新しい 50 件だけだと、後ろに届かない", (await runDiscord(old))[0].inserted, 0);
  }
  {
    const old = await build("notify", (s) =>
      s.replace("if (events.length === 0 || !canPost) {", "if (true) {"));
    const { db } = notifyWorld({ state: OLD(), status: 500 });
    await runNotify(old);
    check("送る前に進めると、送れなかった回でも進む", cleared(db), true);
  }
  {
    const old = await build("fights", (s) => s.replace("if (saveFailedHere) {", "if (false) {"));
    const { db } = fightsWorld();
    await sync(old);
    check("失敗を見ないと「済み」になる", ledgerOf(db)[0], true);
    globalThis.fetch = realFetch;
  }
  {
    const old = await build("oauth", (s) =>
      s.replace("const supabase = createSupabaseServiceRoleClient();", "const supabase = await createClient();"));
    const w = oauthWorld();
    await twice(old);
    check("cookie の client で書くと、毎回取り直す", w.count(), 2);
    globalThis.fetch = realFetch;
  }
} finally {
  Object.assign(console, quiet);
  globalThis.fetch = realFetch;
  rmSync(outRoot, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n[check-import-sync-login] ${failures} 件の失敗`);
  process.exit(1);
}
console.log("\n[check-import-sync-login] すべて合格");
