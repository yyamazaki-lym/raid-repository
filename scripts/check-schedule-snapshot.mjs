/**
 * 同期式の過去の日程の保存 (`runScheduleSnapshot`、2026-12-23) を、偽の DB と偽の
 * シートにつないで実際に動かす検証。
 * 実行: `node scripts/check-schedule-snapshot.mjs`
 *
 * シートを切り替えて使うと、切り替えた先のシートの行で、前のシートで開催した日の
 * 出欠を消したり上書きしたりし得た。また確定の日をずらす・消すと、元の日が「開催
 * した日」として残った。ここでは
 *   1. 登録してあるシートを全部読み、行に「どのシートの行か」を付ける
 *   2. 切り替えた後の掃除で、別のシートの過ぎた行を消さない・書き換えない
 *   3. シートから無くなったこれからの日を片付ける (手入力の Logs・手で作った行・
 *      外した日・読めなかったシートの行は残す)
 *   4. 読み取りの失敗では、書かず・消さない。出欠の欄だけ読めないときは、保存してある
 *      出欠を空で上書きしない (2026-12-29)
 *   5. 対照: 決まりを 1 つずつ外した写しでは、2・3 の結果が変わる
 * を固定する。
 *
 * .ts は typescript の transpileModule で一時ディレクトリへ JS にして import する。
 * 差し替えるのは DB・設定の読み取り・シートの取得・並行の道具だけ。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) console.log(`  ok   ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`);
  }
}
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

const SNAPSHOT = "src/lib/server/schedule-snapshot.ts";
/** 実物が import してよいもの。増えたら、ここで差し替えるか実物を足す。 */
const EXPECTED_IMPORTS = [
  "@/lib/supabase/server",
  "@/lib/supabase/app-settings",
  "@/lib/server/db-error",
  "@/lib/schedule/next-session",
  "@/lib/schedule/parse",
  "@/lib/schedule/registered-schedules",
  "@/lib/schedule/settings-keys",
  "@/lib/schedule/jst-cutoff",
  "@/lib/schedule/snapshot-plan",
  "./schedule-sheet-key",
  "./youtube-duration",
];

const transpile = (source, fileName) =>
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName,
  }).outputText;

/** `@/lib/x` と相対の import を、出力の置き場の `.js` に直す。`server-only` は外す。 */
function rewrite(js, rel) {
  const depth = dirname(rel).split("/").filter((x) => x && x !== ".").length;
  const up = depth === 0 ? "./" : "../".repeat(depth);
  return js
    .replace(/^import "server-only";$/gm, "")
    .replace(/(from\s+["'])@\/lib\/([^"']+)(["'])/g, `$1${up}$2.js$3`)
    .replace(/(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3");
}

/** 1 式ぶんを一時フォルダへ出し、`runScheduleSnapshot` を返す。 */
async function build(root, name, { plan = (s) => s, snapshot = (s) => s } = {}) {
  const dir = join(root, name);
  const emit = (rel, js) => {
    const fp = join(dir, rel);
    mkdirSync(dirname(fp), { recursive: true });
    writeFileSync(fp, js);
  };
  emit("package.json", '{"type":"module"}');
  const real = (rel, edit = (s) => s) => emit(rel.replace(/\.ts$/, ".js"), rewrite(transpile(edit(read(`src/lib/${rel}`)), rel), rel));
  real("schedule/registered-schedules.ts");
  real("schedule/settings-keys.ts");
  real("schedule/jst-cutoff.ts");
  real("app-timezone.ts");
  real("schedule/snapshot-plan.ts", plan);
  real("server/schedule-sheet-key.ts");
  real("server/db-error.ts");
  real("server/schedule-snapshot.ts", snapshot);
  emit("schedule/parse.js", "export {};\n");
  emit("supabase/server.js", "export function createSupabaseServiceRoleClient() { return globalThis.__snap.db; }\n");
  emit("supabase/app-settings.js", "export async function readAppSettingStrict(key) { return globalThis.__snap.setting(key); }\n");
  emit("schedule/next-session.js", "export async function fetchScheduleSheetFresh(url) { return globalThis.__snap.sheet(url); }\n");
  emit("server/youtube-duration.js", "export async function pmap(list, _n, fn) { const out = []; for (const x of list) out.push(await fn(x)); return out; }\n");
  return (await import(pathToFileURL(join(dir, "server/schedule-snapshot.js")).href)).runScheduleSnapshot;
}

// ---- 偽の DB ---------------------------------------------------------------
/** 使う動きだけを持つ偽の PostgREST。`fail` に `表:操作` を入れるとその操作が失敗する。 */
function makeDb(tables, fail = new Set()) {
  const log = [];
  return {
    tables,
    log,
    from(table) {
      const q = { op: "select", filters: [], payload: null, columns: null };
      const run = () => {
        if (fail.has(`${table}:${q.op}`)) return { data: null, error: { message: "boom" }, count: null };
        const rows = tables[table];
        const hit = (r) => q.filters.every((f) => f(r));
        if (q.op === "select") return { data: rows.filter(hit).map((r) => ({ ...r })), error: null };
        if (q.op === "delete") {
          const gone = rows.filter(hit);
          log.push(["delete", table, gone.map((r) => r.raw_date)]);
          tables[table] = rows.filter((r) => !hit(r));
          return { data: null, error: null, count: gone.length };
        }
        log.push(["upsert", table, q.payload.map((r) => r.raw_date)]);
        for (const r of q.payload) {
          const i = tables[table].findIndex((x) => x.raw_date === r.raw_date);
          if (i >= 0) tables[table][i] = { ...tables[table][i], ...r };
          else tables[table].push({ excluded_at: null, ...r });
        }
        return { data: null, error: null };
      };
      const api = {
        select(columns) { q.columns = columns; return api; },
        delete() { q.op = "delete"; return api; },
        upsert(rows) { q.op = "upsert"; q.payload = rows; return api; },
        eq(c, v) { q.filters.push((r) => r[c] === v); return api; },
        in(c, list) { q.filters.push((r) => list.includes(r[c])); return api; },
        gte(c, v) { q.filters.push((r) => Date.parse(r[c]) >= Date.parse(v)); return api; },
        then(ok, ng) { return Promise.resolve(run()).then(ok, ng); },
      };
      return api;
    },
  };
}

// ---- 偽のシート ------------------------------------------------------------
const A = "https://character-sheets.appspot.com/schedule/list?key=AAAA";
const B = "https://character-sheets.appspot.com/schedule/list?key=BBBB";

/** 日時の文字列 (`2026/12/30(水) 21:30~0:00`)。 */
const raw = (ymd, start = "21:30", end = "0:00") => {
  const dow = "日月火水木金土"[new Date(`${ymd}T00:00:00Z`).getUTCDay()];
  return `${ymd.replaceAll("-", "/")}(${dow}) ${start}~${end}`;
};
const startOf = (ymd, start = "21:30") => new Date(`${ymd}T${start}:00+09:00`);
const session = (ymd, status, att, start = "21:30", end = "0:00") => ({
  rawDate: raw(ymd, start, end),
  date: startOf(ymd, start),
  dayOfWeek: "日月火水木金土"[new Date(`${ymd}T00:00:00Z`).getUTCDay()],
  startTime: start,
  endTime: end,
  status,
  attendances: att,
  rowIndex: 0,
});
const sheet = (...sessions) => ({
  ok: true,
  data: { users: [{ userId: "u1", name: "アゼム" }, { userId: "u2", name: "エメト" }], sessions, comments: [], topText: null },
});
const D = "DECISION";
const K = "CANDIDATE";
/** 2026-12-30 21:50 JST (cron の時刻)。 */
const NOW = Date.parse("2026-12-30T21:50:00+09:00");

const root = mkdtempSync(join(tmpdir(), "schedule-snapshot-check-"));
try {
  const source = read(SNAPSHOT);
  check(
    "実物の import は、差し替えるものと実物を用意したものだけ",
    [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]),
    EXPECTED_IMPORTS,
  );
  const real = await build(root, "real");
  const { scheduleSheetKey } = await import(pathToFileURL(join(root, "real/server/schedule-sheet-key.js")).href);
  const keyA = scheduleSheetKey(A);
  const keyB = scheduleSheetKey(B);

  /** 保存済みの行。 */
  const row = (ymd, o = {}) => ({
    raw_date: raw(ymd, o.start, o.end),
    parsed_date: startOf(ymd, o.start).toISOString(),
    source: "snapshot",
    sheet_key: null,
    excluded_at: null,
    attendances: { 前のシート: "◯" },
    ...o.set,
  });

  async function run({ sheets, active = A, registered = [A], stored = [], logs = [], fail, settingFail, impl = real, nowMs = NOW }) {
    const db = makeDb({ schedule_past_sessions: stored.map((r) => ({ ...r })), schedule_past_session_logs: logs }, new Set(fail ?? []));
    const fetched = [];
    globalThis.__snap = {
      db,
      setting: (key) => {
        if (settingFail === key) return { ok: false };
        if (key === "schedule_url") return { ok: true, value: active };
        if (key === "schedule_urls") return { ok: true, value: JSON.stringify(registered.map((url, i) => ({ id: `s${i}`, url, name: null }))) };
        throw new Error(`知らない設定: ${key}`);
      },
      sheet: (url) => {
        fetched.push(url);
        return sheets[url] ?? { ok: false, reason: "fetch-failed" };
      },
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      const result = await impl({ attempts: 1, nowMs });
      const rows = Object.fromEntries(db.tables.schedule_past_sessions.map((r) => [r.raw_date, r]));
      return { result, rows, dates: Object.keys(rows).sort(), log: db.log, fetched };
    } finally {
      console.warn = warn;
    }
  }

  console.log("1. 保存する範囲と印");
  {
    const r = await run({
      registered: [A, B],
      sheets: { [A]: sheet(session("2026-12-30", D, { u1: "◯", u2: "×" }), session("2027-01-02", K, {})), [B]: sheet(session("2027-01-03", D, { u2: "△" })) },
    });
    check("登録してあるシートを全部読む", r.fetched, [A, B]);
    check("確定の日だけを保存する", r.dates, [raw("2026-12-30"), raw("2027-01-03")]);
    check("行に、どのシートの行かを付ける", r.dates.map((d) => r.rows[d].sheet_key), [keyA, keyB]);
    check("出欠は名前で持つ", r.rows[raw("2026-12-30")].attendances, { アゼム: "◯", エメト: "×" });
    check("件数", r.result, { ok: true, scanned: 2, inserted: 2, updated: 0, keptAttendances: 0, cleanedCandidates: 0, failedSheets: 0 });
    check("印は URL の key をそのまま含まない", /AAAA/.test(keyA) || keyA.length !== 16, false);
    check(
      "同じシートの URL の書き方の違いでは、印が変わらない",
      [
        "http://character-sheets.appspot.com/schedule/list?key=AAAA",
        "https://character-sheets.appspot.com/schedule/edit?key=AAAA",
        " https://character-sheets.appspot.com/schedule/list?x=1&key=AAAA#row_3 ",
      ].map(scheduleSheetKey),
      [keyA, keyA, keyA],
    );
  }

  console.log("2. シートを切り替えた後 (A で 12/20 に開催 → B を表示)");
  const heldOnA = row("2026-12-20", { set: { sheet_key: keyA } });
  const switched = {
    active: B,
    registered: [A, B],
    stored: [heldOnA],
    sheets: {
      [A]: sheet(session("2027-01-05", D, {})),
      [B]: sheet(session("2026-12-20", K, { u1: "×" }), session("2027-01-06", D, {})),
    },
  };
  {
    const r = await run(switched);
    check("B で候補のままの同じ日時があっても、A の行を消さない", r.dates.includes(raw("2026-12-20")), true);
    check("  └ 出欠もそのまま", r.rows[raw("2026-12-20")].attendances, { 前のシート: "◯" });
    check("裏に回った A の、これからの日も保存する", r.rows[raw("2027-01-05")]?.sheet_key, keyA);
    const both = await run({ ...switched, sheets: { ...switched.sheets, [B]: sheet(session("2026-12-20", D, { u1: "×" })) } });
    check("B で確定の同じ日時があっても、A の出欠を上書きしない", both.rows[raw("2026-12-20")].attendances, { 前のシート: "◯" });
    const future = await run({
      ...switched,
      stored: [row("2027-01-05", { set: { sheet_key: keyA } })],
      sheets: { [A]: sheet(session("2027-01-05", D, { u1: "◯" })), [B]: sheet(session("2027-01-05", D, { u1: "×" })) },
    });
    check("これからの日が両方で確定なら、表示中のシートを使う", [future.rows[raw("2027-01-05")].sheet_key, future.rows[raw("2027-01-05")].attendances], [keyB, { アゼム: "×" }]);
    const removed = await run({
      active: B,
      registered: [B],
      stored: [heldOnA, row("2027-01-05", { set: { sheet_key: keyA } })],
      sheets: { [B]: sheet(session("2027-01-06", D, {})) },
    });
    check("登録を外したシートは、これからの行だけ片付ける (過ぎた行は残す)", removed.dates, [raw("2026-12-20"), raw("2027-01-06")]);
  }

  console.log("3. 日をずらす・消す");
  {
    // 12/30 を 1/3 に動かした。前の夜に保存した 12/30 の行が残っている。
    const moved = { stored: [row("2026-12-30"), row("2026-12-20", { set: { sheet_key: keyA } })], sheets: { [A]: sheet(session("2027-01-03", D, {})) } };
    const r = await run(moved);
    check("シートから無くなったこれからの日を片付ける (印の無い行も)", r.dates, [raw("2026-12-20"), raw("2027-01-03")]);
    check("  └ 片付けた数", r.result.cleanedCandidates, 1);
    check("  └ 新しい日を書いてから消す", r.log.map((x) => x[0]), ["upsert", "delete"]);
    const late = await run({ ...moved, stored: [row("2026-12-28"), row("2026-12-29", { set: { sheet_key: keyA } })] });
    check("過ぎた日がシートから消えても、記録は残す", late.dates, [raw("2026-12-28"), raw("2026-12-29"), raw("2027-01-03")]);
    const reverted = await run({
      stored: [row("2026-12-28", { set: { sheet_key: keyA } }), row("2026-12-27")],
      sheets: { [A]: sheet(session("2026-12-28", K, {}), session("2026-12-27", K, {}), session("2027-01-03", D, {})) },
    });
    check("過ぎた日を同じシートで候補に戻したら片付ける (印の無い行は残す)", reverted.dates, [raw("2026-12-27"), raw("2027-01-03")]);
    const kept = await run({
      stored: [
        row("2026-12-30", { set: { source: "manual" } }),
        row("2026-12-31", { set: { source: "discord" } }),
        row("2027-01-01", { set: { excluded_at: "2026-12-29T00:00:00Z" } }),
        row("2027-01-02"),
        row("2027-01-04"),
      ],
      logs: [{ raw_date: raw("2027-01-02"), source: "manual" }, { raw_date: raw("2027-01-04"), source: "auto" }],
      sheets: { [A]: sheet(session("2027-01-03", D, {})) },
    });
    check(
      "手で作った行・Discord の行・外した日・手入力の Logs の付いた日は残す",
      kept.dates,
      [raw("2026-12-30"), raw("2026-12-31"), raw("2027-01-01"), raw("2027-01-02"), raw("2027-01-03")],
    );
    const manual = await run({ stored: [row("2027-01-03", { set: { source: "manual" } })], sheets: moved.sheets });
    check("手で作った日が確定の行と重なっても、手で作った印を保つ", manual.rows[raw("2027-01-03")].source, "manual");
  }

  console.log("4. 読めないとき");
  {
    const stored = [row("2026-12-30", { set: { sheet_key: keyB } }), row("2026-12-31")];
    const bDown = await run({ registered: [A, B], stored, sheets: { [A]: sheet(session("2027-01-03", D, {})) } });
    check("裏のシートが読めなければ、その行に触らない", bDown.dates, [raw("2026-12-30"), raw("2027-01-03")]);
    check("  └ 成功だが、読めなかった数を返す", [bDown.result.ok, bDown.result.failedSheets], [true, 1]);
    const aDown = await run({ registered: [A, B], stored, sheets: { [B]: sheet(session("2027-01-03", D, {})) } });
    check("表示中のシートが読めなければ失敗", [aDown.result.ok, aDown.result.reason, aDown.log.length], [false, "fetch-failed", 0]);
    const empty = await run({ stored, sheets: { [A]: sheet() } });
    check("行が 1 つも読めないシートでは片付けない", empty.dates, [raw("2026-12-31")]);
    check("  └ 登録に無いシートの行だけは片付く", empty.result.cleanedCandidates, 1);
    for (const [name, o] of [
      ["設定 (表示中)", { settingFail: "schedule_url" }],
      ["設定 (登録の一覧)", { settingFail: "schedule_urls" }],
      ["保存済みの行", { fail: ["schedule_past_sessions:select"] }],
      ["手入力の Logs", { fail: ["schedule_past_session_logs:select"] }],
    ]) {
      const r = await run({ stored, registered: [A, B], sheets: { [A]: sheet(session("2027-01-03", D, {})), [B]: sheet(session("2027-01-04", K, {})) }, ...o });
      check(`${name}を読めなければ、書かず・消さない`, [r.result.ok, r.log.length], [false, 0]);
    }
    check("URL が無ければ失敗", (await run({ active: "", registered: [], sheets: {} })).result.reason, "no-url");
    // 名前の列か出欠の欄だけ読めない (日付は読める)。
    const SAVED = { attendances: { アゼム: "◯", エメト: "×" }, user_names: ["アゼム", "エメト"], sheet_key: keyA };
    const held = [row("2026-12-27", { set: SAVED }), row("2026-12-28", { set: { ...SAVED, sheet_key: null } }), row("2026-12-29", { set: { attendances: {}, user_names: [] } })];
    const days = (att) => [session("2026-12-27", D, att), session("2026-12-28", D, att), session("2026-12-29", D, att), session("2026-12-30", D, att)];
    const names = (r) => ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30"].map((d) => [r.rows[raw(d)].attendances, r.rows[raw(d)].user_names]);
    const KEPT = [[SAVED.attendances, SAVED.user_names], [SAVED.attendances, SAVED.user_names]];
    const noNames = await run({ stored: held, sheets: { [A]: { ok: true, data: { ...sheet(...days({ u1: "◯" })).data, users: [] } } } });
    check("名前の列を読めないとき、保存してある出欠と名前を残す", names(noNames), [...KEPT, [{}, []], [{}, []]]);
    check("  └ 残した日の数を返す", [noNames.result.ok, noNames.result.keptAttendances], [true, 2]);
    const noCells = await run({ stored: held, sheets: { [A]: sheet(...days({})) } });
    check("出欠の欄を読めないときも同じ", [names(noCells).slice(0, 2), noCells.result.keptAttendances], [KEPT, 2]);
    const answered = await run({ stored: held, sheets: { [A]: sheet(...days({ u1: "△" })) } });
    check("  └ 読めた日は、今の出欠に替わる", [names(answered)[0], answered.result.keptAttendances], [[{ アゼム: "△" }, ["アゼム", "エメト"]], 0]);
    const other = await run({
      active: B,
      registered: [A, B],
      stored: [row("2027-01-05", { set: SAVED })],
      sheets: { [A]: sheet(), [B]: sheet(session("2027-01-05", D, {})) },
    });
    check("  └ 別のシートの出欠は引き継がない", [other.rows[raw("2027-01-05")].sheet_key, other.rows[raw("2027-01-05")].attendances, other.result.keptAttendances], [keyB, {}, 0]);
    const route = read("src/app/api/cron/snapshot-schedule/route.ts");
    check("  └ 自動処理の記録は「一部」", /result\.keptAttendances > 0 \? \[[^\]]*\] : \[\]\),\s*\];\s*await recordCronRun\(\s*"snapshot-schedule",\s*partly\.length > 0 \? "partial" : "ok",/.test(route), true);
  }

  console.log("5. 対照 (決まりを外した写し)");
  {
    const noOwner = await build(root, "no-owner", {
      plan: (s) => {
        const a = s.replace("if (isPast(existing)) return false;\n", "");
        const b = a.replace(/\? isPast\(row\)\s*\? undefined\s*: displayedSheet\s*: readByKey\.get\(row\.sheetKey\);/, "? displayedSheet : displayedSheet;");
        if (a === s || b === a) throw new Error("対照を作れない (snapshot-plan.ts の形が変わった)");
        return b;
      },
    });
    const r = await run({ ...switched, impl: noOwner });
    check("シートを見分けない写しでは、A で開催した日が消える", r.dates.includes(raw("2026-12-20")), false);
    const noVanish = await build(root, "no-vanish", {
      plan: (s) => {
        const t = s.replace("|| (hasRows(owner) && !owner.decisions.includes(row.rawDate))", "");
        if (t === s) throw new Error("対照を作れない (snapshot-plan.ts の形が変わった)");
        return t;
      },
    });
    const v = await run({ stored: [row("2026-12-30")], sheets: { [A]: sheet(session("2027-01-03", D, {})) }, impl: noVanish });
    check("無くなった日を見ない写しでは、動かした元の日が残る", v.dates.includes(raw("2026-12-30")), true);
  }

  console.log("6. 配線");
  {
    const next = read("src/lib/schedule/next-session.ts");
    const fresh = next.slice(next.indexOf("export async function fetchScheduleSheetFresh("), next.indexOf("export async function fetchScheduleFresh("));
    check("保存と催促の取得は、保存済みの HTML を使わない", /await loadScheduleHtml\(url\)/.test(fresh) && !/scheduleHtmlSwr|fetchHtmlOrNull/.test(fresh), true);
    check("  └ 無効な key のページ (HTTP 200) は失敗にする", /return r\.ok \? parseSheetHtml\(r\.value\) :/.test(fresh) && /function parseSheetHtml\([^)]*\)[^{]*\{\s*if \(isMissingSchedulePage\(html\)\) return \{ ok: false,/.test(next), true);
    const reminder = read("src/lib/server/attendance-reminder.ts");
    check("催促の対象は、その場で取った表から決める", /collectFromSync\(targetDayKey, opts\?\.readSheet \?\? fetchScheduleFresh\)/.test(reminder) && /async function collectFromSync\([\s\S]{0,160}?\{\s*const result = await readSheet\(\);/.test(reminder) && !/fetchScheduleRaw\(\)[\s\S]{0,200}?collectFromSync/.test(reminder), true);
    check("表示: 別のシートの行を、表示中のシートの行の証拠にしない", /fromOtherSheet: s\.sheetKey !== null && sheetKey !== null && s\.sheetKey !== sheetKey,/.test(next), true);
    const stored = read("src/lib/server/discord-schedule.ts");
    check("表示: 列が無い DB では、列なしで読み直す", /if \(res\.error\?\.code === "42703"\) res = await read\(BASE_COLUMNS\);/.test(stored), true);
    check("schema: 列を足す", /ALTER TABLE public\.schedule_past_sessions\s+ADD COLUMN IF NOT EXISTS sheet_key text;/.test(read("supabase/schema.sql")), true);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
