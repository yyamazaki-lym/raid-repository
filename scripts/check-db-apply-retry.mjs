/**
 * DB の自動適用の検査 (2026-12-23)。
 * 実行: `node scripts/check-db-apply-retry.mjs`
 *
 *   1. デッドロックで落ちたときだけ、間を空けてやり直す (`scripts/apply-sql.mjs`)。
 *      SQL の誤り・接続の失敗は 1 回で終わり、終了コードもそのまま返す
 *   2. 実物を偽の psql につないで動かす (引数がそのまま渡る・出力が見える)
 *   3. 本番・デモの workflow が、SQL を流す所の全部でそれを使う
 *   4. 背景画像の位置の 0・0 を戻す書き換えは、1 回だけ流れる書き方になっている
 *      (動きは PGlite で実際に流して確かめた。結果は PR に残した)
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RETRY_WAITS_SEC, applyWithRetry, isDeadlock, runPsql } from "./apply-sql.mjs";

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

// 2026-12-23 のデモの適用で実際に出た文。
const DEADLOCK = [
  'psql:supabase/schema.sql:373: NOTICE:  relation "category_links" already exists, skipping',
  "psql:supabase/schema.sql:378: ERROR:  deadlock detected",
  "DETAIL:  Process 2570283 waits for AccessExclusiveLock on relation 17637 of database 5; blocked by process 2570235.",
  "HINT:  See server log for query details.",
].join("\n");
const SYNTAX = 'psql:supabase/schema.sql:12: ERROR:  syntax error at or near "TABEL"';
const NOTICE_ONLY = "psql:supabase/schema.sql:9: NOTICE:  deadlock detected という語を含む知らせ";

console.log("1. デッドロックのときだけやり直す");
{
  /** `results` を順に返す偽の psql で流し、回数・待った秒数・終了コード・知らせの種類を返す。 */
  const trial = async (results) => {
    const waited = [];
    const logs = [];
    let calls = 0;
    const code = await applyWithRetry({
      run: async () => results[Math.min(calls++, results.length - 1)],
      sleep: async (ms) => waited.push(ms / 1000),
      log: (line) => logs.push(/^::(\w+)::/.exec(line)?.[1] ?? "?"),
    });
    return { calls, waited, code, logs };
  };
  const ok = { code: 0, stderr: "" };
  const dead = { code: 3, stderr: DEADLOCK };
  check("通れば 1 回で終わる", await trial([ok]), { calls: 1, waited: [], code: 0, logs: [] });
  check("2 回続けて当たっても、3 回目で通る", await trial([dead, dead, ok]),
    { calls: 3, waited: RETRY_WAITS_SEC.slice(0, 2), code: 0, logs: ["warning", "warning"] });
  check("続くときは上限でやめて、失敗のまま返す", await trial([dead]),
    { calls: RETRY_WAITS_SEC.length + 1, waited: RETRY_WAITS_SEC, code: 3, logs: ["warning", "warning", "warning", "error"] });
  check("SQL の誤りは、やり直さない", await trial([{ code: 3, stderr: SYNTAX }, ok]), { calls: 1, waited: [], code: 3, logs: [] });
  check("接続の失敗は、やり直さない", await trial([{ code: 2, stderr: "psql: error: connection to server failed" }, ok]), { calls: 1, waited: [], code: 2, logs: [] });
  check("やり直した後の別の誤りは、そこで終わる", await trial([dead, { code: 3, stderr: SYNTAX }, ok]),
    { calls: 2, waited: RETRY_WAITS_SEC.slice(0, 1), code: 3, logs: ["warning"] });
  check("エラーの行だけを見る (知らせの中の語では当たらない)", [isDeadlock(DEADLOCK), isDeadlock(NOTICE_ONLY), isDeadlock("")], [true, false, false]);
  const minutes = Number(/timeout-minutes: (\d+)/.exec(read(".github/workflows/deploy-database.yml"))?.[1]);
  // 1 回の適用は 65〜75 秒 (2026-12-23 の本番・デモ)。後ろの確かめに 30 秒を見る。
  check("全部やり直しても、workflow の時間切れに収まる",
    (RETRY_WAITS_SEC.length + 1) * 75 + RETRY_WAITS_SEC.reduce((a, b) => a + b, 0) + 30 < minutes * 60, true);
}

console.log("2. 実物を偽の psql につなぐ");
{
  const dir = mkdtempSync(join(tmpdir(), "db-apply-check-"));
  try {
    const fake = join(dir, "psql.mjs");
    writeFileSync(fake, 'console.error("ERROR:  deadlock detected " + JSON.stringify(process.argv.slice(2)));\nprocess.exit(3);\n');
    const keep = process.stderr.write;
    let shown = "";
    process.stderr.write = (text) => ((shown += text), true);
    let got;
    try {
      got = await runPsql([fake, "postgres://x", "-c", "SET a = 'b c';"], process.execPath);
    } finally {
      process.stderr.write = keep;
    }
    check("引数がそのまま渡り、終了コードとエラーの文を受け取る",
      [got.code, got.stderr.trim()], [3, `ERROR:  deadlock detected ${JSON.stringify(["postgres://x", "-c", "SET a = 'b c';"])}`]);
    check("エラーの文は、実行のログにも出す", shown === got.stderr, true);
    const cli = spawnSync(process.execPath, ["scripts/apply-sql.mjs", "postgres://x", "-f", "x.sql"], { encoding: "utf8" });
    check("--single-transaction の無い呼び出しは、流す前に断る", [cli.status, cli.stdout, /single-transaction/.test(cli.stderr)], [2, "", true]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log("3. workflow が、SQL を流す所の全部で使う");
{
  const code = (p) => read(p).split("\n").filter((l) => !/^\s*#/.test(l)).join("\n").replace(/\\\n\s*/g, " ");
  const prod = code(".github/workflows/deploy-database.yml");
  const demo = code(".github/workflows/deploy-database-demo.yml");
  const applies = (yml) => yml.split("\n").filter((l) => /-f supabase\//.test(l)).map((l) => l.trim().replace(/ +/g, " "));
  check("流す所の数 (本番 1・デモ 2)", [applies(prod).length, applies(demo).length], [1, 2]);
  check("どれも apply-sql.mjs で流す", [...applies(prod), ...applies(demo)].filter((l) => !l.startsWith('node scripts/apply-sql.mjs "$SUPABASE_DB_URL')), []);
  check("デモの 2 つは、誤りで止まり、1 つの取引で流す", applies(demo).filter((l) => !(l.includes("-v ON_ERROR_STOP=1") && l.includes("--single-transaction"))), []);
  check("本番も同じ (引数は前の行で組む)", prod.includes("set -- -v ON_ERROR_STOP=1 --single-transaction") && applies(prod)[0]?.includes('"$@"'), true);
  check("デモは、やり直しでも公開デモの印から流す", applies(demo)[0]?.includes("-c \"SET app.public_demo = 'true';\" -f supabase/schema.sql"), true);
  check("台本を変えたときも流れる", [prod, demo].map((y) => y.includes("- 'scripts/apply-sql.mjs'")), [true, true]);
}

console.log("4. 背景画像の位置の 0・0 を戻すのは 1 回だけ");
{
  const schema = read("supabase/schema.sql");
  const block = (schema.match(/DO \$\$[\s\S]*?END \$\$;/g) ?? []).filter((b) => b.includes("background_pos_x = NULL"));
  check("書き換えは 1 か所", block.length, 1);
  const at = (s) => (block[0] ?? "").indexOf(s);
  const order = [at("col_description(a.attrelid, a.attnum)"), at("RETURN;"), at("UPDATE public.categories"), at("COMMENT ON COLUMN public.categories.background_pos_x IS %L")];
  check("印を読む → あれば抜ける → 書き換える → 印を付ける、の順", order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), true);
  check("両方がちょうど 0 の行だけ", /WHERE background_pos_x = 0 AND background_pos_y = 0;/.test(block[0] ?? ""), true);
  check("ほかに、この列のコメントを書き換える所が無い (印が消えない)", (schema.match(/COMMENT ON COLUMN public\.categories\.background_pos_x/g) ?? []).length, 1);
  check("列を足した後に置く", schema.indexOf("background_pos_x = NULL") > schema.indexOf("ADD COLUMN IF NOT EXISTS background_pos_x"), true);
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
