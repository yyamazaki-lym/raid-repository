/**
 * 取り込みの確認 (`compareImportRowsAction`、2026-12-14 監査 RG-9) を、偽の DB に
 * つないで実際に動かす検証。
 * 実行: `node scripts/check-data-import-compare.mjs`
 *
 * `scripts/check-data-import.mjs` は、比べ方の純関数 (`classifyImportRows`) と、
 * ページ送りの **書き方** (正規表現) を固定している。ここでは Server Action の
 * 実物を動かして、**数えた結果** を固定する。デモのデータには 1 回の照会が
 * 1000 行を超える形も数万行の明細も無く、画面からは確かめられなかった。
 *
 *   1. 主キーが複数の列の表: 先頭の列で絞ると 1000 行を超える照会を、ページを
 *      送って読み切る (ちょうど 1000 行・1001 行の境目も)
 *   2. ページの上限 (50 ページ) を超えたら、件数を返さず失敗で返す
 *   3. 途中の読み取りが失敗したら、途中までの件数を返さず失敗で返す
 *   4. 数万行の明細 (主キーが 1 列) を、取り込みと同じ塊で比べた件数と照会の数
 *   5. admin でない・行が多すぎる呼び出しは DB に触らない / 秘密になり得る設定
 *      キーは照会にも件数にも入らない
 *   6. 対照: ページ送りを止めた写しでは、1・2 ページ目より後の行を「追加」に
 *      数え違える (この検査が、ページ送りが壊れたら赤くなることの確かめ)
 *   8. 分析メモ: 書き出した後に新しい版が公開されていても、塊ごと失敗しない
 *   9. 練習ログの通知の「前回どこまで」: 今の記録を過去へ戻さない
 *
 * 偽の DB は PostgREST と同じく、`in()` で絞り、`order()` の列で並べ、`range()`
 * の範囲を **1 回 1000 行まで** 返す。
 *
 * .ts は typescript の transpileModule で一時ディレクトリへ JS にして import する
 * (依存追加なし)。`./auth` と `@/lib/supabase/server` だけを偽物に差し替える。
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
  if (a === e) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`);
  }
}
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/** PostgREST の既定の 1 回の行数 (Supabase の Max rows の既定)。 */
const DB_MAX_ROWS = 1000;

const ACTIONS = "src/lib/server/data-import-actions.ts";
/** Action が import してよいもの。増えたら、ここで差し替えるか実物を足す。 */
const EXPECTED_IMPORTS = [
  "./auth",
  "./db-error",
  "@/lib/supabase/server",
  "@/lib/data-export",
  "@/lib/fetch-all-pages",
  "@/lib/url-safe",
  "@/lib/data-import",
];

function transpile(source, fileName) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
    fileName,
  }).outputText;
}
function emit(outDir, rel, js) {
  const fp = join(outDir, rel);
  mkdirSync(dirname(fp), { recursive: true });
  writeFileSync(fp, js);
  return fp;
}
/** `@/lib/x` → `../x.js`、`./x` → `./x.js` (server/ の下から見た相対)。 */
const rewriteActionImports = (js) =>
  js
    .replace(/(from\s+["'])@\/lib\/([^"']+)(["'])/g, "$1../$2.js$3")
    .replace(/(from\s+["'])(\.\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3");
const rewriteLibImports = (js) => js.replace(/(from\s+["'])(\.\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3");

/** 偽の DB。`state.tables[表]` の行を PostgREST と同じ形で返し、照会を記録する。 */
function makeDb(tables) {
  const state = { tables, requests: [], rowsRead: 0, failAt: 0, cache: new Map(), writes: [], failWrite: false };
  const client = () => ({
    from(table) {
      const q = { column: null, values: [], orders: [], not: [] };
      const api = {
        select: () => api,
        // 取り込み (2026-12-15): 書いた行を記録し、主キーの列だけを返す。DB の行は
        // 書き換えない (この検査は「何を書きに行ったか」を見る)。
        upsert(rows, opts) {
          return {
            async select(columns) {
              state.writes.push({ table, rows: [...rows], onConflict: opts?.onConflict, ignoreDuplicates: opts?.ignoreDuplicates });
              if (state.failWrite) return { data: null, error: { message: "boom (偽の DB の書き込みの失敗)" } };
              const cols = String(columns).split(",");
              return { data: rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))), error: null };
            },
          };
        },
        in(column, values) {
          q.column = column;
          q.values = [...values];
          return api;
        },
        neq(column, value) {
          q.not.push([column, value]);
          return api;
        },
        order(column, opts) {
          q.orders.push(opts?.ascending === false ? `${column} desc` : column);
          return api;
        },
        async range(from, to) {
          state.requests.push({ table, column: q.column, values: q.values, orders: [...q.orders], from, to });
          if (state.failAt && state.requests.length === state.failAt) {
            return { data: null, error: { message: "boom (偽の DB の失敗)" } };
          }
          const cacheKey = JSON.stringify([table, q.column, q.values, q.orders, q.not]);
          let sorted = state.cache.get(cacheKey);
          if (!sorted) {
            const wanted = new Set(q.values);
            sorted = (state.tables[table] ?? []).filter((r) => wanted.has(r[q.column]) && q.not.every(([c, v]) => r[c] !== v));
            sorted.sort((a, b) => {
              for (const c of q.orders) {
                if (a[c] < b[c]) return -1;
                if (a[c] > b[c]) return 1;
              }
              return 0;
            });
            state.cache.set(cacheKey, sorted);
          }
          const data = sorted.slice(from, Math.min(to + 1, from + DB_MAX_ROWS));
          state.rowsRead += data.length;
          return { data, error: null };
        },
      };
      return api;
    },
  });
  return { state, client };
}

const pad = (n, w = 4) => String(n).padStart(w, "0");
const range = (n, from = 0) => Array.from({ length: n }, (_, i) => from + i);

const outDir = mkdtempSync(join(tmpdir(), "data-import-compare-check-"));
try {
  // --- 組み立て ---
  for (const name of ["data-import", "data-export", "fetch-all-pages", "text-limits", "url-safe"]) {
    emit(outDir, `lib/${name}.js`, rewriteLibImports(transpile(read(`src/lib/${name}.ts`), `${name}.ts`)));
  }
  emit(outDir, "lib/server/db-error.js", transpile(read("src/lib/server/db-error.ts"), "db-error.ts"));
  emit(outDir, "lib/server/auth.js", "export async function assertAdminResult() { return { ok: globalThis.__importCompareCheck.admin === true }; }\n");
  emit(outDir, "lib/supabase/server.js", "export function createSupabaseServiceRoleClient() { return globalThis.__importCompareCheck.client(); }\n");

  const actionsSource = read(ACTIONS);
  console.log("0. 組み立て (Action の実物を、偽の admin の確かめと偽の DB につなぐ)");
  check(
    "Action の import は、差し替えるものと実物を用意したものだけ",
    [...actionsSource.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]),
    EXPECTED_IMPORTS,
  );
  const real = emit(outDir, "lib/server/data-import-actions.js", rewriteActionImports(transpile(actionsSource, "data-import-actions.ts")));
  // 対照: ページを送らない写し (1 ページ目だけ読んで抜ける)。
  const PAGING_LINE = "if (got.length < DIFF_PAGE) break;";
  check("対照を作る行が、Action に 1 か所だけある", actionsSource.split(PAGING_LINE).length - 1, 1);
  const broken = emit(
    outDir,
    "lib/server/data-import-actions.nopaging.js",
    rewriteActionImports(transpile(actionsSource.replace(PAGING_LINE, "break;"), "data-import-actions.ts")),
  );

  const { compareImportRowsAction, applyImportBatchAction } = await import(pathToFileURL(real).href);
  const { compareImportRowsAction: compareWithoutPaging } = await import(pathToFileURL(broken).href);
  // 対照 (2026-12-15): 同じ行を外さずに全部を書く写し (2026-12-14 までの動き)。
  const SKIP_SAME = "? rowsToWrite(settled.rows, read.rows, v.keyColumns)";
  check("同じ行を外す式が、Action に 1 か所だけある", actionsSource.split(SKIP_SAME).length - 1, 1);
  const writeAll = emit(
    outDir,
    "lib/server/data-import-actions.writeall.js",
    rewriteActionImports(transpile(actionsSource.replace(SKIP_SAME, "? rows"), "data-import-actions.ts")),
  );
  const { applyImportBatchAction: applyWritingAll } = await import(pathToFileURL(writeAll).href);
  const { chunkRowsBySize, importKeyColumns, IMPORT_BATCH_MAX_ROWS } = await import(pathToFileURL(join(outDir, "lib/data-import.js")).href);

  /** 偽の DB を付け替えて 1 回呼ぶ。返り値と、その呼び出しの照会の記録を返す。 */
  async function run(db, input, { admin = true, action = compareImportRowsAction } = {}) {
    const before = db.state.requests.length;
    globalThis.__importCompareCheck = { admin, client: db.client };
    const result = await action(input);
    return { result, requests: db.state.requests.slice(before) };
  }

  // --- 1. 主キーが複数の列の表 ---
  console.log("\n1. 主キーが複数の列の表: 1000 行を超える照会を読み切る");
  const READ_AT = "2026-12-01T00:00:00+00:00";
  const readRow = (link, n) => ({ link_id: link, discord_user_id: `u${pad(n)}`, read_at: READ_AT });
  const reads = makeDb({
    category_link_reads: [
      ...range(2500).map((n) => readRow("L1", n)),
      ...range(1000).map((n) => readRow("L2", n)),
      ...range(1001).map((n) => readRow("L3", n)),
    ],
  });
  check("この表の主キーは 2 列 (この検査が効く前提)", importKeyColumns("content", "category_link_reads"), ["link_id", "discord_user_id"]);

  // L1: DB に 2,500 行。ファイルは 1・2・3 ページ目に 100 行ずつ + DB に無い 10 行。
  const fileL1 = [
    ...[...range(100), ...range(100, 1200), ...range(100, 2400)].map((n, i) =>
      i % 15 === 0 ? { ...readRow("L1", n), read_at: "2026-12-14T09:00:00+00:00" } : readRow("L1", n),
    ),
    ...range(10, 9000).map((n) => readRow("L1", n)),
  ];
  {
    const { result, requests } = await run(reads, { part: "content", table: "category_link_reads", rows: fileL1 });
    check("2,500 行の照会: 追加 10・中身が変わる 20・今と同じ 280", result, { ok: true, added: 10, changed: 20, same: 280 });
    check("  3 ページ読む (1000・1000・500)", requests.map((r) => [r.from, r.to]), [[0, 999], [1000, 1999], [2000, 2999]]);
    check("  先頭の列だけで絞る", [...new Set(requests.map((r) => `${r.column}=${r.values.join(",")}`))], ["link_id=L1"]);
    check("  主キーの全部の列で並べる (ページの境目がずれない)", [...new Set(requests.map((r) => r.orders.join(",")))], ["link_id,discord_user_id"]);
  }
  {
    const all = range(1000).map((n) => readRow("L2", n));
    const { result, requests } = await run(reads, { part: "content", table: "category_link_reads", rows: all });
    check("ちょうど 1,000 行: 全部「今と同じ」", result, { ok: true, added: 0, changed: 0, same: 1000 });
    check("  次のページを読んで 0 行で抜ける (2 回)", requests.length, 2);
  }
  {
    const { result, requests } = await run(reads, { part: "content", table: "category_link_reads", rows: [readRow("L3", 1000)] });
    check("1,001 行: 1,001 行目だけのファイルは「今と同じ 1」", result, { ok: true, added: 0, changed: 0, same: 1 });
    check("  2 ページ読む", requests.length, 2);
  }
  {
    // 先頭の列の値が 3 つ混ざった塊 (1 回の in() に 3 つ)。DB の該当は 4,501 行。
    const mixed = [...fileL1, readRow("L2", 999), readRow("L3", 1000), { ...readRow("L3", 500), read_at: null }];
    const { result, requests } = await run(reads, { part: "content", table: "category_link_reads", rows: mixed });
    check("3 つの値が混ざった塊 (該当 4,501 行): 追加 10・変わる 21・同じ 282", result, { ok: true, added: 10, changed: 21, same: 282 });
    check("  5 ページ読む", requests.length, 5);
  }
  {
    // 主キーが 3 列の表。先頭の列 (コンテンツ) で絞ると 1,200 行。
    const stepRow = (u, step) => ({ category_id: "C1", discord_user_id: `u${pad(u)}`, step, done_at: READ_AT });
    const steps = makeDb({ category_onboarding_steps: range(400).flatMap((u) => ["a", "b", "c"].map((s) => stepRow(u, s))) });
    const { result, requests } = await run(steps, {
      part: "content",
      table: "category_onboarding_steps",
      rows: [stepRow(399, "a"), stepRow(399, "b"), { ...stepRow(399, "c"), done_at: null }, stepRow(400, "a")],
    });
    check("主キーが 3 列の表 (該当 1,200 行): 追加 1・変わる 1・同じ 2", result, { ok: true, added: 1, changed: 1, same: 2 });
    check("  3 列とも並べる", [...new Set(requests.map((r) => r.orders.join(",")))], ["category_id,discord_user_id,step"]);
  }

  // --- 2. ページの上限 ---
  console.log("\n2. ページの上限 (50 ページ = 50,000 行) を超えたら、件数を返さず失敗で返す");
  {
    const actual = (code, n) => ({ report_code: code, discord_user_id: `u${pad(n, 6)}`, present: true });
    const big = makeDb({
      fflogs_attendance_actuals: [...range(49_999).map((n) => actual("R1", n)), ...range(50_001).map((n) => actual("R2", n))],
    });
    const under = await run(big, { part: "logs", table: "fflogs_attendance_actuals", rows: [actual("R1", 49_998)] });
    check("49,999 行: 最後の 1 行まで読める", under.result, { ok: true, added: 0, changed: 0, same: 1 });
    check("  50 ページ読む", under.requests.length, 50);
    const over = await run(big, { part: "logs", table: "fflogs_attendance_actuals", rows: [actual("R2", 0)] });
    check("50,001 行: 失敗で返す (1 ページ目にある行でも「同じ」と言わない)", over.result, { ok: false, reason: "取り込みの確認で読む行が多すぎます" });
    check("  50 ページで止まる", over.requests.length, 50);
  }

  // --- 3. 途中の失敗 ---
  console.log("\n3. 途中の読み取りが失敗したら、途中までの件数を返さない");
  {
    const failing = makeDb({ category_link_reads: range(2500).map((n) => readRow("L1", n)) });
    failing.state.failAt = 2;
    const warn = console.warn;
    console.warn = () => {};
    let r;
    try {
      r = await run(failing, { part: "content", table: "category_link_reads", rows: fileL1 });
    } finally {
      console.warn = warn;
    }
    check("2 ページ目で失敗: 失敗で返す", r.result, { ok: false, reason: "取り込みの確認に失敗しました" });
    check("  そこで止まる (3 ページ目を読まない)", r.requests.length, 2);
  }

  // --- 4. 数万行の明細 ---
  console.log("\n4. 数万行の明細 (主キーが 1 列) を、取り込みと同じ塊で比べる");
  {
    const fight = (n) => ({
      id: `00000000-0000-4000-8000-${pad(n, 12)}`,
      report_code: `rep${pad(Math.floor(n / 40), 5)}`,
      fight_id: (n % 40) + 1,
      category_id: "11111111-1111-4111-8111-111111111111",
      encounter_name: "検証用のボス",
      kill: n % 37 === 0,
      boss_percentage: (n * 7) % 100,
      duration_ms: 300_000 + n,
      start_time: "2026-11-01T12:00:00+00:00",
      composition: { tank: 2, healer: 2, dps: 4 },
      updated_at: "2026-11-01T13:00:00+00:00",
    });
    const TOTAL = 40_000;
    const fights = makeDb({ fflogs_fights: range(TOTAL).map(fight) });
    // ファイル: DB の 40,000 行のうち 300 行は中身が違い、DB に無い 40 行を足す。
    // jsonb の列はキーの並びを変え、updated_at は全部違う値にする (どちらも「同じ」のまま)。
    const file = [
      ...range(TOTAL).map((n) => {
        const r = { ...fight(n), composition: { dps: 4, healer: 2, tank: 2 }, updated_at: "2026-12-14T00:00:00+00:00" };
        return n % 133 === 7 && n < 133 * 300 ? { ...r, boss_percentage: 100 } : r;
      }),
      ...range(40, TOTAL).map(fight),
    ];
    const batches = chunkRowsBySize(file);
    const t0 = performance.now();
    const sum = { added: 0, changed: 0, same: 0 };
    let ok = true;
    for (const rows of batches) {
      const { result } = await run(fights, { part: "fights", table: "fflogs_fights", rows });
      if (!result.ok) {
        ok = false;
        break;
      }
      sum.added += result.added;
      sum.changed += result.changed;
      sum.same += result.same;
    }
    const ms = Math.round(performance.now() - t0);
    check("40,040 行: 全部の塊が通る", ok, true);
    check("  追加 40・中身が変わる 300・今と同じ 39,700", sum, { added: 40, changed: 300, same: 39_700 });
    check("  塊は行の数の上限を超えない", batches.every((b) => b.length <= IMPORT_BATCH_MAX_ROWS), true);
    check("  照会は 100 行ごとに 1 回 (ページは送らない)", fights.state.requests.length, batches.reduce((n, b) => n + Math.ceil(b.length / 100), 0));
    check("  DB から読んだ行は、該当の 40,000 行ちょうど", fights.state.rowsRead, TOTAL);
    console.log(`       (参考) 塊 ${batches.length} 個・照会 ${fights.state.requests.length} 回・偽の DB で ${ms} ms`);
  }

  // --- 5. DB に触らない呼び出し・秘密になり得る設定キー ---
  console.log("\n5. 断る呼び出しは DB に触らない / 秘密になり得る設定キーは照会にも件数にも入らない");
  {
    const guarded = makeDb({ category_link_reads: [readRow("L1", 0)] });
    const notAdmin = await run(guarded, { part: "content", table: "category_link_reads", rows: [readRow("L1", 0)] }, { admin: false });
    check("admin でない: 断る", notAdmin.result, { ok: false, reason: "ADMIN ロールが必要です" });
    const tooMany = await run(guarded, { part: "content", table: "category_link_reads", rows: range(IMPORT_BATCH_MAX_ROWS + 1).map((n) => readRow("L1", n)) });
    check("行が上限を 1 つ超える: 断る", tooMany.result, { ok: false, reason: "取り込みの指定が不正です" });
    const wrongTable = await run(guarded, { part: "content", table: "secrets", rows: [{ key: "k" }] });
    check("その種類に無い表: 断る", wrongTable.result, { ok: false, reason: "取り込めない表です" });
    check("  3 つとも、DB を 1 回も読まない", guarded.state.requests.length, 0);

    const settings = makeDb({
      app_settings: [
        { key: "schedule_source_mode", value: "native" },
        { key: "fflogs_oauth_token", value: "今の値" },
        { key: "cron_status:fflogs-sync", value: "今の値" },
      ],
    });
    const { result, requests } = await run(settings, {
      part: "settings",
      table: "app_settings",
      rows: [
        { key: "schedule_source_mode", value: "sheet" },
        { key: "fflogs_oauth_token", value: "今の値" },
        { key: "cron_status:fflogs-sync", value: "別の値" },
      ],
    });
    check("設定: 数えるのは人が決めた設定の 1 行だけ", result, { ok: true, added: 0, changed: 1, same: 0 });
    check("  照会に、秘密になり得るキーと仕組みの印を載せない", requests.map((r) => r.values), [["schedule_source_mode"]]);
  }

  // --- 6. 対照 ---
  console.log("\n6. 対照: ページ送りを止めた写しでは数え違える (この検査が赤くなることの確かめ)");
  {
    const a = await run(reads, { part: "content", table: "category_link_reads", rows: fileL1 }, { action: compareWithoutPaging });
    check("2,500 行の照会: 2・3 ページ目の 200 行を「追加」に数える (追加 210)", a.result, { ok: true, added: 210, changed: 7, same: 93 });
    const b = await run(reads, { part: "content", table: "category_link_reads", rows: [readRow("L3", 1000)] }, { action: compareWithoutPaging });
    check("1,001 行目だけのファイル: 「追加 1」と数える", b.result, { ok: true, added: 1, changed: 0, same: 0 });
  }

  // --- 7. 取り込み: 今と同じ行は書かない (2026-12-15) ---
  console.log("\n7. 取り込み: 今と同じ行は書かない (書くのは、追加と中身が変わる行だけ)");
  {
    // レポートに紐づく動画。`updated_at` が並びの決め手 (同じ sort_order のとき) なので、
    // 同じ行を書き直すと、1 回の upsert の行が全部同じ時刻になって決め手が消える。
    const video = (n, over = {}) => ({
      id: `00000000-0000-4000-8000-${pad(n, 12)}`,
      report_code: `rep${pad(Math.floor(n / 2), 5)}`,
      video_url: `https://www.youtube.com/watch?v=v${pad(n)}`,
      offset_seconds: n * 10,
      label: null,
      sort_order: 0,
      updated_at: `2026-11-01T12:00:${pad(n % 60, 2)}+00:00`,
      ...over,
    });
    const videos = makeDb({ fflogs_report_videos: range(300).map((n) => video(n)) });
    check("この表の主キーは id (この検査が効く前提)", importKeyColumns("logs", "fflogs_report_videos"), ["id"]);
    const apply = (db, rows, opts = {}) => run(db, { part: "logs", table: "fflogs_report_videos", rows }, { action: applyImportBatchAction, ...opts });

    // 書き出した直後のファイル (全部が今と同じ。updated_at だけは違う値にしておく)。
    const sameFile = range(300).map((n) => video(n, { updated_at: "2026-12-15T00:00:00+00:00" }));
    const same = await apply(videos, sameFile);
    check("全部が今と同じファイル: 1 行も書かない", [same.result, videos.state.writes.length], [{ ok: true, written: 0, unchanged: 300 }, 0]);
    check("  今の行は読む (100 行ごとに 1 回)", same.requests.length, 3);

    // 5 行だけ中身が違い、DB に無い 2 行を足したファイル。
    const mixedFile = [
      ...range(300).map((n) => (n % 60 === 7 ? video(n, { offset_seconds: 9999 }) : video(n))),
      video(900),
      video(901),
    ];
    const mixed = await apply(videos, mixedFile);
    check("5 行が変わり 2 行が追加のファイル: 7 行だけ書く", mixed.result, { ok: true, written: 7, unchanged: 295 });
    check("  upsert は 1 回", videos.state.writes.length, 1);
    check("  書きに行った行は、変わる 5 行と追加の 2 行 (ファイルの並び)", videos.state.writes[0].rows.map((r) => r.id), [7, 67, 127, 187, 247, 900, 901].map((n) => video(n).id));
    check("  主キーで照合して上書きする", [videos.state.writes[0].onConflict, videos.state.writes[0].ignoreDuplicates], ["id", false]);
    // 確認の件数と、取り込みで書く数が一致する (確認で見せた数のとおりに書く)。
    const counted = await run(videos, { part: "logs", table: "fflogs_report_videos", rows: mixedFile });
    check("  確認の「追加 + 変わる」= 書いた数、「今と同じ」= 書かなかった数", [counted.result.added + counted.result.changed, counted.result.same], [mixed.result.written, mixed.result.unchanged]);

    // DB が空 (初めての取り込み): 全部を書く。
    const fresh = makeDb({ fflogs_report_videos: [] });
    const first = await apply(fresh, sameFile);
    check("DB が空: 全部を書く", [first.result, fresh.state.writes[0].rows.length], [{ ok: true, written: 300, unchanged: 0 }, 300]);

    // 今の行の読み取りが失敗: 書かずに、その塊の失敗で返す。
    const failing = makeDb({ fflogs_report_videos: range(300).map((n) => video(n)) });
    failing.state.failAt = 1;
    const warn = console.warn;
    console.warn = () => {};
    let failed;
    let writeFailed;
    try {
      failed = await apply(failing, mixedFile);
      // 書き込みの失敗: 理由を返す (書かなかった数を成功のように返さない)。
      const wf = makeDb({ fflogs_report_videos: range(300).map((n) => video(n)) });
      wf.state.failWrite = true;
      writeFailed = await apply(wf, mixedFile);
    } finally {
      console.warn = warn;
    }
    check("今の行を読めなかった: 書かずに失敗で返す", [failed.result, failing.state.writes.length], [{ ok: false, reason: "取り込みの確認に失敗しました" }, 0]);
    check("書き込みが失敗した: 失敗で返す", writeFailed.result, { ok: false, reason: "取り込みに失敗しました" });

    // 読み切れない (主キーの先頭の列で絞ると 5 万行を超える): 比べずに全部を書く (以前の動き)。
    const actual = (code, n) => ({ report_code: code, discord_user_id: `u${pad(n, 6)}`, present: true });
    const huge = makeDb({ fflogs_attendance_actuals: range(50_001).map((n) => actual("R2", n)) });
    const tooMany = await run(huge, { part: "logs", table: "fflogs_attendance_actuals", rows: [actual("R2", 0), actual("R2", 1)] }, { action: applyImportBatchAction });
    check("読み切れない表: 比べずに全部を書く (取り込みを止めない)", [tooMany.result, huge.state.writes[0]?.rows.length], [{ ok: true, written: 2, unchanged: 0 }, 2]);
    check("  主キーが 2 列の表は、2 列で照合する", huge.state.writes[0]?.onConflict, "report_code,discord_user_id");

    // 断る呼び出しは、読みも書きもしない。
    const guarded = makeDb({ fflogs_report_videos: [video(0)] });
    const notAdmin = await apply(guarded, [video(0)], { admin: false });
    check("admin でない: 断り、読みも書きもしない", [notAdmin.result, guarded.state.requests.length, guarded.state.writes.length], [{ ok: false, reason: "ADMIN ロールが必要です" }, 0, 0]);
    // FFLogs の URL の確かめは、今と同じ行にも先に効く (同じ行だからと素通りさせない)。
    const logsRow = { id: "11111111-1111-4111-8111-111111111111", session_id: "s1", url: "javascript:alert(1)" };
    const urls = makeDb({ native_schedule_session_logs: [logsRow] });
    const badUrl = await run(urls, { part: "schedule", table: "native_schedule_session_logs", rows: [logsRow] }, { action: applyImportBatchAction });
    check("http(s) でない URL の行は、今と同じでも塊ごと断る (読みも書きもしない)", [badUrl.result.ok, urls.state.requests.length, urls.state.writes.length], [false, 0, 0]);

    // 対照: 同じ行を外さない写し (2026-12-14 までの動き) は、同じ行も全部書く。
    const control = makeDb({ fflogs_report_videos: range(300).map((n) => video(n)) });
    const all = await apply(control, sameFile, { action: applyWritingAll });
    check("(対照) 外さない写しは、今と同じ 300 行を全部書く", [all.result.written, control.state.writes[0]?.rows.length], [300, 300]);
  }

  // --- 8. 分析メモ: 1 つの対象に、公開中 1 件・承認待ち 1 件 (2026-12-29) ---
  console.log("\n8. 分析メモ: 書き出した後に新しい版が公開されていても、塊ごと失敗しない");
  {
    const memo = (id, subject, status, over = {}) => ({
      id, category_id: "C1", kind: "session-review", subject_key: subject, status,
      archived_reason: status === "archived" ? "replaced" : null, title: `題名 ${id}`, ...over,
    });
    const now = [
      memo("a-old", "2026-12-01", "archived"), memo("a-new", "2026-12-01", "approved"),
      memo("b-new", "2026-12-02", "approved"),
      memo("c", "2026-12-03", "approved", { title: "管理者が直した題名" }),
      memo("d-new", "2026-12-04", "draft"),
      memo("e", "2026-12-05", "archived", { archived_reason: "withdrawn" }),
      memo("f", "2026-12-06", "approved"),
      memo("g-other", "2026-12-08", "approved", { category_id: "C2" }),
      memo("h-week", "2026-12-08", "approved", { kind: "weekly" }),
      memo("i-pub", "2026-12-10", "approved"),
    ];
    const file = [
      memo("a-old", "2026-12-01", "approved"), // 書き出しの後に、新しい版に替わった
      memo("b-old", "2026-12-02", "approved"), // 同じで、前の版は DB から消えている
      memo("c", "2026-12-03", "draft"), // 書き出しの後に承認した
      memo("d-old", "2026-12-04", "draft"), // 別の承認待ちがある
      memo("e", "2026-12-05", "approved"), // 取り下げた (同じ対象に、ほかの公開中は無い)
      memo("f", "2026-12-06", "approved", { title: "前の題名" }), // 自分が公開中
      memo("g", "2026-12-08", "approved"), // 別のコンテンツ・別の種別の公開中とは、ぶつからない
      memo("z", "2026-12-09", "archived", { archived_reason: "rejected" }),
      memo("i", "2026-12-10", "draft"), // 公開中とは別に、承認待ちは 1 件持てる
      memo("g-other", "2026-12-08", "approved", { category_id: "C2" }), // 別のコンテンツの、今と同じ行
    ];
    /** 本物の DB と同じく、書いた後に 1 つの対象へ 2 件並ぶか (部分 unique 索引に当たるか)。 */
    const clashes = (writes) => {
      const after = new Map(now.map((r) => [r.id, r]));
      for (const r of writes) after.set(r.id, r);
      const slots = [...after.values()].filter((r) => r.status !== "archived").map((r) => [r.category_id, r.kind, r.subject_key, r.status].join("|"));
      return slots.filter((s, i) => slots.indexOf(s) !== i);
    };
    const memos = makeDb({ analysis_memos: now });
    const input = { part: "logs", table: "analysis_memos", rows: file };
    check("この表の主キーは id (この検査が効く前提)", importKeyColumns("logs", "analysis_memos"), ["id"]);
    const counted = await run(memos, input);
    check("確認: 追加 5・中身が変わる 2・今と同じ 3", counted.result, { ok: true, added: 5, changed: 2, same: 3 });
    const applied = await run(memos, input, { action: applyImportBatchAction });
    check("取り込み: 確認で見せた数のとおりに書く", applied.result, { ok: true, written: 7, unchanged: 3 });
    const written = memos.state.writes[0]?.rows ?? [];
    check("  前の版は「置き換わったもの」で足し、公開・取り下げが済んだ分析は承認待ちに戻さない", written.map((r) => [r.id, r.status, r.archived_reason]), [
      ["b-old", "archived", "replaced"],
      ["d-old", "archived", "replaced"],
      ["e", "approved", null],
      ["f", "approved", null],
      ["g", "approved", null],
      ["z", "archived", "rejected"],
      ["i", "draft", null],
    ]);
    check("  書いた後に、1 つの対象に公開中・承認待ちが 2 件並ばない", clashes(written), []);
    check("  (対照) ファイルのまま書くと 2 件並ぶ (本物の DB は塊ごと断る)", clashes(file), ["C1|session-review|2026-12-01|approved", "C1|session-review|2026-12-02|approved", "C1|session-review|2026-12-04|draft"]);
    const failing = makeDb({ analysis_memos: now });
    failing.state.failAt = 2;
    const warn = console.warn;
    console.warn = () => {};
    let failed;
    try {
      failed = await run(failing, input, { action: applyImportBatchAction });
    } finally {
      console.warn = warn;
    }
    check("今の公開中を読めなければ、書かずに失敗で返す", [failed.result, failing.state.writes.length], [{ ok: false, reason: "取り込みの確認に失敗しました" }, 0]);
  }

  // --- 9. 練習ログの通知の「前回どこまで」(2026-12-29) ---
  console.log("\n9. 練習ログの通知の「前回どこまで」: 今の記録を過去へ戻さない (初討伐をもう一度投稿しない)");
  {
    const notify = (id, over = {}) => ({ category_id: id, best_phase: 1, best_percentage: 50, has_clear: false, ...over });
    const db = makeDb({ fflogs_notify_state: [notify("C1", { best_phase: 4, best_percentage: 0, has_clear: true }), notify("C2")] });
    const input = { part: "logs", table: "fflogs_notify_state", rows: [notify("C1"), notify("C2"), notify("C3", { has_clear: true })] };
    check("この表の主キーは category_id (この検査が効く前提)", importKeyColumns("logs", "fflogs_notify_state"), ["category_id"]);
    const counted = await run(db, input);
    check("確認: 中身が違う行も「今と同じ」に数える", counted.result, { ok: true, added: 1, changed: 0, same: 2 });
    const applied = await run(db, input, { action: applyImportBatchAction });
    check("取り込み: 今の記録は残し、無い行だけを足す", [applied.result, db.state.writes.flatMap((w) => w.rows)], [{ ok: true, written: 1, unchanged: 2 }, [notify("C3", { has_clear: true })]]);
  }
} finally {
  delete globalThis.__importCompareCheck;
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
