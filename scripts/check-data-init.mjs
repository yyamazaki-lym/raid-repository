/**
 * 全データ初期化 (`initializeAllDataAction`、`src/lib/server/admin-actions.ts`) を、
 * 偽の DB につないで実際に動かす検証 (2026-12-15、監査 RG-4 + RH-3 の決定)。
 * 実行: `node scripts/check-data-init.mjs`
 *
 * 消す範囲を 2 つ選べるようにした (アプリ設定 / 除外したレポートと出席の突合)。
 * 取り消せない操作なので、本物の DB では押して確かめられない。Server Action の
 * 実物を動かして、**どの表を・どのクライアントで消すか** を固定する。
 *
 *   1. 何も指定しない呼び出しは、今までと同じ (設定は消す・3 表は消さない)
 *   2. 設定を残す / 3 表も消す / 両方 — の 4 通りで、消す表がその分だけ変わる
 *   3. 権限を外した表 (ポリシー 0 本) は service role で、ほかは admin の cookie で消す
 *   4. 読めない指定・admin でない呼び出しは、DB に 1 回も触らない
 *   5. 途中の表で失敗したら、そこで止めて、それまでの件数を返す
 *   6. 対照: 「飛ばす」の 1 行を外した写しでは、残すと選んだ表まで消す
 *      (この検査が、選択が効かなくなったら赤くなることの確かめ)
 *
 * .ts は typescript の transpileModule で一時ディレクトリへ JS にして import する
 * (依存追加なし)。`./auth`・`@/lib/supabase/server`・`next/cache` を偽物に差し替える。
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

const ACTIONS = "src/lib/server/admin-actions.ts";
/** Action が import してよいもの。増えたら、ここで差し替えるか実物を足す。 */
const EXPECTED_IMPORTS = ["next/cache", "./auth", "./db-error", "@/lib/supabase/server"];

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
/** `next/cache` → `../next-cache.js`、`@/lib/x` → `../x.js`、`./x` → `./x.js`。 */
const rewriteActionImports = (js) =>
  js
    .replace(/(from\s+["'])next\/cache(["'])/g, "$1../next-cache.js$2")
    .replace(/(from\s+["'])@\/lib\/([^"']+)(["'])/g, "$1../$2.js$3")
    .replace(/(from\s+["'])(\.\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3");

/**
 * 偽の DB。`rows[表]` の行数ぶんの行を「消した」として返し、どのクライアントで
 * どの表をどの列で消したかを記録する。`failTable` の表ではエラーを返す。
 */
function makeDb(rows, { failTable = null } = {}) {
  const calls = [];
  const client = (kind) => ({
    from(table) {
      const q = { column: null };
      const api = {
        delete: () => api,
        not(column, op, value) {
          q.column = `${column} ${op} ${value}`;
          return api;
        },
        async select(column) {
          calls.push({ kind, table, where: q.column, returning: column });
          if (table === failTable) return { data: null, error: { message: "boom (偽の DB の失敗)" } };
          return { data: Array.from({ length: rows[table] ?? 0 }, () => ({})), error: null };
        },
      };
      return api;
    },
  });
  return { calls, client };
}

const outDir = mkdtempSync(join(tmpdir(), "data-init-check-"));
try {
  const source = read(ACTIONS);
  console.log("0. 組み立て (Action の実物を、偽の admin の確かめと偽の DB につなぐ)");
  check(
    "Action の import は、差し替えるものと実物を用意したものだけ",
    [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]),
    EXPECTED_IMPORTS,
  );
  emit(outDir, "lib/server/db-error.js", transpile(read("src/lib/server/db-error.ts"), "db-error.ts"));
  emit(outDir, "lib/server/auth.js", "export async function assertAdminResult() { return { ok: globalThis.__dataInitCheck.admin === true }; }\n");
  emit(
    outDir,
    "lib/supabase/server.js",
    [
      "export async function createClient() { return globalThis.__dataInitCheck.client('cookie'); }",
      "export function createSupabaseServiceRoleClient() { return globalThis.__dataInitCheck.client('service'); }",
      "",
    ].join("\n"),
  );
  emit(outDir, "lib/next-cache.js", "export function revalidatePath(...args) { globalThis.__dataInitCheck.revalidated.push(args); }\n");
  const real = emit(outDir, "lib/server/admin-actions.js", rewriteActionImports(transpile(source, "admin-actions.ts")));
  // 対照: 選んだ範囲を飛ばす 1 行を外した写し。
  const SKIP_LINE = "if (OPTIONAL_STEPS.get(step.table) === false) continue;";
  check("対照を作る行が、Action に 1 か所だけある", source.split(SKIP_LINE).length - 1, 1);
  const broken = emit(
    outDir,
    "lib/server/admin-actions.noskip.js",
    rewriteActionImports(transpile(source.replace(SKIP_LINE, ""), "admin-actions.ts")),
  );
  const { initializeAllDataAction } = await import(pathToFileURL(real).href);
  const { initializeAllDataAction: initWithoutSkip } = await import(pathToFileURL(broken).href);

  async function run(db, args, { admin = true, action = initializeAllDataAction } = {}) {
    const revalidated = [];
    globalThis.__dataInitCheck = { admin, client: db.client, revalidated };
    const warn = console.warn;
    console.warn = () => {};
    try {
      const result = await action(...args);
      return { result, calls: db.calls, revalidated };
    } finally {
      console.warn = warn;
    }
  }

  // 表ごとに違う行数を置く (件数を取り違えたら分かるように)。
  const ROWS = {
    tags: 3, categories: 2, category_links: 40, fflogs_fights: 900, app_settings: 20,
    fflogs_report_blocklist: 4, fflogs_attendance_actuals: 300, fflogs_attendance_unresolved: 5,
    fflogs_notify_state: 2, category_link_reads: 70,
  };
  const OPTIONAL = ["fflogs_report_blocklist", "fflogs_attendance_actuals", "fflogs_attendance_unresolved", "app_settings"];
  const EXTRAS = OPTIONAL.slice(0, 3);
  const tablesOf = (calls) => calls.map((c) => c.table);

  // --- 1. 既定 ---
  console.log("\n1. 何も指定しない呼び出しは、今までと同じ (設定は消す・3 表は消さない)");
  const base = await run(makeDb(ROWS), []);
  const baseTables = tablesOf(base.calls);
  check("成功で返る", base.result.ok, true);
  check("アプリ設定は消す (最後に消す)", baseTables.at(-1), "app_settings");
  check("除外したレポート・出席の突合の 3 表には触らない", baseTables.filter((t) => EXTRAS.includes(t)), []);
  check("消す表は 23 個 (2026-12-14 までの並びと同じ数)", baseTables.length, 23);
  check("同じ表を 2 回消さない", new Set(baseTables).size, baseTables.length);
  check("件数は表ごとに返る (消さなかった 3 表は 0)", [base.result.counts.fflogs_fights, base.result.counts.app_settings, ...EXTRAS.map((t) => base.result.counts[t])], [900, 20, 0, 0, 0]);
  check("画面の作り直しを 1 回頼む", base.revalidated, [["/", "layout"]]);
  check("どの表も「主キーが空でない行」= 全行を指す", [...new Set(base.calls.map((c) => c.where.replace(/^\w+ /, "")))], ["is null"]);
  {
    const empty = await run(makeDb(ROWS), [{}]);
    check("空の指定 ({}) も既定と同じ表を消す", tablesOf(empty.calls), baseTables);
    const explicit = await run(makeDb(ROWS), [{ deleteSettings: true, deleteLogExtras: false }]);
    check("既定を明示した指定も同じ表を消す", tablesOf(explicit.calls), baseTables);
  }

  // --- 2. 4 通り ---
  console.log("\n2. 選んだ範囲の分だけ、消す表が変わる");
  {
    const keep = await run(makeDb(ROWS), [{ deleteSettings: false }]);
    check("設定を残す: アプリ設定に触らない", tablesOf(keep.calls).includes("app_settings"), false);
    check("  ほかの表は既定と同じ", tablesOf(keep.calls), baseTables.filter((t) => t !== "app_settings"));
    check("  アプリ設定の件数は 0 で返る", keep.result.counts.app_settings, 0);

    const extras = await run(makeDb(ROWS), [{ deleteLogExtras: true }]);
    check("3 表も消す: 3 表が増える", tablesOf(extras.calls).filter((t) => EXTRAS.includes(t)), EXTRAS);
    check("  件数が返る", EXTRAS.map((t) => extras.result.counts[t]), [4, 300, 5]);
    check("  増えるのは 3 表だけ", tablesOf(extras.calls).filter((t) => !EXTRAS.includes(t)), baseTables);
    check("  アプリ設定は消す (既定のまま)", tablesOf(extras.calls).at(-1), "app_settings");

    const both = await run(makeDb(ROWS), [{ deleteSettings: false, deleteLogExtras: true }]);
    check("設定を残して 3 表を消す", tablesOf(both.calls).filter((t) => OPTIONAL.includes(t)), EXTRAS);
    const neither = await run(makeDb(ROWS), [{ deleteSettings: false, deleteLogExtras: false }]);
    check("どちらも残す: 選べる 4 表のどれにも触らない", tablesOf(neither.calls).filter((t) => OPTIONAL.includes(t)), []);
  }

  // --- 3. クライアント ---
  console.log("\n3. 権限を外した表は service role で、ほかは admin の cookie で消す");
  {
    const all = await run(makeDb(ROWS), [{ deleteLogExtras: true }]);
    const viaService = all.calls.filter((c) => c.kind === "service").map((c) => c.table).sort();
    // schema.sql で anon / authenticated の権限を外した表 (ポリシー 0 本) と突き合わせる。
    const schema = read("supabase/schema.sql");
    const revokeAt = schema.indexOf("REVOKE ALL ON TABLE\n  public.category_link_reads,");
    const revoked = new Set(
      [...schema.slice(revokeAt, schema.indexOf("FROM anon, authenticated;", revokeAt)).matchAll(/public\.(\w+)/g)].map((x) => x[1]),
    );
    check("schema の権限を外した表を拾えている (7 表)", revoked.size, 7);
    check(
      "service role で消すのは、権限を外した表のうち消す対象の 4 表",
      viaService,
      tablesOf(all.calls).filter((t) => revoked.has(t)).sort(),
    );
    check("  その 4 表", viaService, ["category_link_reads", "fflogs_attendance_actuals", "fflogs_attendance_unresolved", "fflogs_notify_state"]);
    check("除外したレポートは admin の cookie で消す (書き込みの規則が admin にある)", all.calls.find((c) => c.table === "fflogs_report_blocklist")?.kind, "cookie");
    // 主キーの列が schema と合っている (違う列名だと PostgREST が 400 を返して止まる)。
    const columnOf = { fflogs_report_blocklist: "report_code", fflogs_attendance_actuals: "report_code", fflogs_attendance_unresolved: "character_name" };
    for (const [table, column] of Object.entries(columnOf)) {
      const def = schema.slice(schema.indexOf(`CREATE TABLE IF NOT EXISTS public.${table} (`)).split("\n);")[0];
      check(`  ${table}: 全行を指す列 ${column} は NOT NULL か主キー`, new RegExp(`\\n\\s+${column}\\s+text (NOT NULL|PRIMARY KEY)`).test(def), true);
      check(`  ${table}: その列で消す`, all.calls.find((c) => c.table === table)?.returning, column);
    }
  }

  // --- 4. 断る呼び出し ---
  console.log("\n4. 読めない指定・admin でない呼び出しは、DB に触らない");
  for (const [label, arg] of [
    ["文字列の true", { deleteSettings: "true" }],
    ["数の 0", { deleteLogExtras: 0 }],
    ["null", null],
    ["配列", [true, false]],
    ["文字列", "all"],
  ]) {
    const db = makeDb(ROWS);
    const r = await run(db, [arg]);
    check(`読めない指定 (${label}): 断り、何も消さない`, [r.result, db.calls.length], [{ ok: false, reason: "初期化の指定が不正です" }, 0]);
  }
  {
    const db = makeDb(ROWS);
    const r = await run(db, [{ deleteLogExtras: true }], { admin: false });
    check("admin でない: 断り、何も消さない", [r.result, db.calls.length, r.revalidated.length], [{ ok: false, reason: "ADMIN ロールが必要です" }, 0, 0]);
  }

  // --- 5. 途中の失敗 ---
  console.log("\n5. 途中の表で失敗したら、そこで止める");
  {
    const db = makeDb(ROWS, { failTable: "fflogs_attendance_actuals" });
    const r = await run(db, [{ deleteLogExtras: true }]);
    check("失敗で返る (表の名前は出すが、DB の生のエラーは出さない)", [r.result.ok, r.result.reason], [false, "fflogs_attendance_actuals 削除に失敗しました"]);
    check("  その表で止まる (後ろの表を消さない)", tablesOf(db.calls).at(-1), "fflogs_attendance_actuals");
    check("  それまでの件数を返す", [r.result.partial.fflogs_fights, r.result.partial.fflogs_report_blocklist, r.result.partial.app_settings], [900, 4, 0]);
    check("  画面の作り直しは頼まない", r.revalidated.length, 0);
  }

  // --- 6. 対照 ---
  console.log("\n6. 対照: 「飛ばす」の 1 行を外した写しでは、残すと選んだ表まで消す");
  {
    const db = makeDb(ROWS);
    const r = await run(db, [{ deleteSettings: false, deleteLogExtras: false }], { action: initWithoutSkip });
    check("残すと選んだ 4 表を全部消してしまう", tablesOf(db.calls).filter((t) => OPTIONAL.includes(t)), OPTIONAL);
    check("  件数にも出る", r.result.counts.app_settings, 20);
  }

  // --- 7. 画面 ---
  console.log("\n7. 画面: 選んだ範囲を渡し、閉じたら既定に戻す");
  {
    const dialog = read("src/components/portal/data-init-confirm-dialog.tsx");
    check("既定は、設定を消す・3 表は消さない", [/useState\(true\);\s*const \[deleteLogExtras, setDeleteLogExtras\] = useState\(false\);/.test(dialog), /const \[deleteSettings, setDeleteSettings\] = useState\(true\);/.test(dialog)], [true, true]);
    check("選んだ範囲を Action に渡す", /await safeAction\(initializeAllDataAction\(\{\s*deleteSettings,\s*deleteLogExtras,\s*\}\)\);/.test(dialog), true);
    check("閉じたら既定に戻す (前に選んだ範囲が次に開いたときに残らない)", /const reset = \(\) => \{[\s\S]{0,120}setDeleteSettings\(true\);\s*setDeleteLogExtras\(false\);\s*\};/.test(dialog), true);
    check("実行の直前の画面に、選んだ範囲をもう一度出す", ["summarySettingsDelete", "summarySettingsKeep", "summaryLogExtrasDelete", "summaryLogExtrasKeep"].filter((k) => !dialog.includes(`m.dataInit.${k}`)), []);
  }
} finally {
  delete globalThis.__dataInitCheck;
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
