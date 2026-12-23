/**
 * DB の自動適用の検査 (2026-12-23)。
 * 実行: `node scripts/check-db-apply-retry.mjs`
 *
 *   1. `scripts/apply-sql.mjs` は、デッドロックなら間を空けてやり直し、ほかの SQL の失敗なら
 *      1 文ずつ流し直す。接続の失敗は 1 回で終わり、終了コードもそのまま返す
 *   2. まとめて送る形への包み方と、実物を偽の psql につないだ動き
 *   3. 本番・デモの workflow が、SQL を流す所の全部でそれを使う
 *   4. 背景画像の位置の 0・0 を戻す書き換えは、1 回だけ流れる書き方になっている
 *      (動きは PGlite で実際に流して確かめた。結果は PR に残した)
 *   5. 本物の psql と Postgres で流す (`CHECK_PG_URL` があるときだけ。CI では必ずある):
 *      1 回で送れている・途中で落ちたら何も残らない・流し直しで通る・本物のデッドロックから戻る
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RETRY_WAITS_SEC, applySql, applyWithRetry, atOnceArgs, isDeadlock, runPsql, wrapAtOnce } from "./apply-sql.mjs";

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
    const { code } = await applyWithRetry({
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
  check("SQL の誤りは、間を空けたやり直しをしない", await trial([{ code: 3, stderr: SYNTAX }, ok]), { calls: 1, waited: [], code: 3, logs: [] });
  check("接続の失敗は、やり直さない", await trial([{ code: 2, stderr: "psql: error: connection to server failed" }, ok]), { calls: 1, waited: [], code: 2, logs: [] });
  check("やり直した後の別の誤りは、そこで終わる", await trial([dead, { code: 3, stderr: SYNTAX }, ok]),
    { calls: 2, waited: RETRY_WAITS_SEC.slice(0, 1), code: 3, logs: ["warning"] });
  check("エラーの行だけを見る (知らせの中の語では当たらない)", [isDeadlock(DEADLOCK), isDeadlock(NOTICE_ONLY), isDeadlock("")], [true, false, false]);

  /** まとめて送る側と 1 文ずつの側に、決まった結果を返させる。 */
  const both = async (atOnce, oneByOne) => {
    const order = [];
    const logs = [];
    const from = (name, list) => async () => (order.push(name), list[Math.min(order.filter((o) => o === name).length, list.length) - 1]);
    const code = await applySql({
      runAtOnce: from("まとめて", atOnce),
      runOneByOne: from("1 文ずつ", oneByOne),
      sleep: async () => {},
      log: (line) => logs.push(/^::(\w+)::/.exec(line)?.[1] ?? "?"),
    });
    return [code, order.join(" "), logs.join(" ")];
  };
  const bad = { code: 3, stderr: SYNTAX };
  check("まとめて通れば、1 文ずつは流さない", await both([ok], [ok]), [0, "まとめて", ""]);
  check("まとめて送る形だけで落ちるなら、1 文ずつで通す", await both([bad], [ok]), [0, "まとめて 1 文ずつ", "warning"]);
  check("SQL の誤りなら、1 文ずつでも落ちて失敗のまま返す", await both([bad], [bad]), [3, "まとめて 1 文ずつ", "warning"]);
  check("流し直しでデッドロックになっても、やり直す", await both([bad], [dead, ok]), [0, "まとめて 1 文ずつ 1 文ずつ", "warning warning"]);
  check("接続の失敗・psql が無いときは、流し直さない",
    [await both([{ code: 2, stderr: "" }], [ok]), await both([{ code: 127, stderr: "" }], [ok])], [[2, "まとめて", ""], [127, "まとめて", ""]]);
  check("デッドロックが続いてやめるときは、時間のかかる 1 文ずつへ進まない", (await both([dead], [ok])).slice(0, 2), [3, Array(4).fill("まとめて").join(" ")]);

  const minutes = Number(/timeout-minutes: (\d+)/.exec(read(".github/workflows/deploy-database.yml"))?.[1]);
  // 1 文ずつだと 1 回 50〜75 秒 (2026-12-23 の本番・デモ)。後ろの確かめに 30 秒を見る。
  check("全部やり直しても、workflow の時間切れに収まる",
    (RETRY_WAITS_SEC.length + 1) * 75 + RETRY_WAITS_SEC.reduce((a, b) => a + b, 0) + 30 < minutes * 60, true);
}

console.log("2. 包み方と、偽の psql につないだ動き");
{
  const sql = "SELECT 1;\nDO $$ BEGIN PERFORM 'a;b'; END $$;\n-- 最後は注釈で終わる";
  const wrapped = wrapAtOnce(sql);
  check("全文が 1 つの文字列に入り、\\gexec で流す", wrapped, `SELECT $apply_sql$${sql}\n$apply_sql$ \\gexec\n`);
  check("元の 1 行目は 1 行目のまま (エラーの行番号がずれない)", wrapped.split("\n")[1], sql.split("\n")[1]);
  const clash = wrapAtOnce("SELECT '$apply_sql$ $apply_sql_1$';");
  check("中身に同じ印があれば、別の印を使う", [clash.startsWith("SELECT $apply_sql_2$"), clash.split("$apply_sql_2$").length], [true, 3]);
  const dir = mkdtempSync(join(tmpdir(), "db-apply-check-"));
  try {
    const file = join(dir, "x.sql");
    writeFileSync(file, sql);
    const given = ["postgres://x", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-c", "SET a = '1';", "-f", file];
    const swapped = atOnceArgs(given, dir);
    check("差し替えるのは -f のファイルだけ (元のファイルは変えない)",
      [swapped.map((a, i) => (a === given[i] ? "同じ" : read(a) === wrapped ? "包んだ写し" : "違う")), read(file) === sql],
      [[...Array(7).fill("同じ"), "包んだ写し"], true]);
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

console.log("5. 本物の psql と Postgres");
const PG = process.env.CHECK_PG_URL;
if (!PG) {
  // 手元には Postgres が無いことが多いので飛ばす。CI で飛ばしたら、見ていないのと同じなので赤にする。
  check("CI では CHECK_PG_URL がある (手元では飛ばす)", process.env.CI === "true", false);
} else {
  const dir = mkdtempSync(join(tmpdir(), "db-apply-pg-"));
  const psql = (sql) => {
    const r = spawnSync("psql", [PG, "-X", "-v", "ON_ERROR_STOP=1", "-tA", "-c", sql], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`psql: ${r.stderr}`);
    return r.stdout.trim();
  };
  const save = (name, sql) => (writeFileSync(join(dir, name), sql), join(dir, name));
  /** 実物の台本を、workflow と同じ引数で起動する。 */
  const apply = (file) => {
    const r = spawnSync(process.execPath, ["scripts/apply-sql.mjs", PG, "-v", "ON_ERROR_STOP=1", "--single-transaction", "-c", "SET app.apply_note = '印';", "-f", file], { encoding: "utf8" });
    return { code: r.status, ways: [...r.stdout.matchAll(/^(まとめて送る|1 文ずつ): [\d.]+ 秒/gm)].map((m) => m[1]), stderr: r.stderr };
  };
  try {
    psql("DROP SCHEMA IF EXISTS apply_check CASCADE; CREATE SCHEMA apply_check");
    const good = save("good.sql", [
      "-- 注釈の中の ; と '引用",
      "CREATE TABLE apply_check.t (n int, at timestamptz DEFAULT statement_timestamp(), note text);",
      "INSERT INTO apply_check.t (n, note) VALUES (1, '日本語; ''引用'' と \\ と $x$');",
      "CREATE FUNCTION apply_check.f() RETURNS text LANGUAGE plpgsql AS $fn$ BEGIN RETURN 'a;b'; END $fn$;",
      "ALTER TABLE apply_check.t ADD COLUMN extra text;",
      "DO $$ BEGIN INSERT INTO apply_check.t (n, note, extra) VALUES (2, current_setting('app.apply_note'), apply_check.f()); END $$;",
      "INSERT INTO apply_check.t (n) VALUES (3)",
    ].join("\n"));
    const done = apply(good);
    // 落ちたときに理由が分かるよう、エラーの文も一緒に比べる。
    const reason = (r) => (r.code === 0 ? "" : r.stderr.slice(-600));
    check("まとめて送る形で通る", [done.code, done.ways, reason(done)], [0, ["まとめて送る"], ""]);
    check("文字・関数・前の -c の設定が、そのまま入る",
      psql("SELECT string_agg(n || '|' || coalesce(note, '-') || '|' || coalesce(extra, '-'), ' / ' ORDER BY n) FROM apply_check.t"),
      "1|日本語; '引用' と \\ と $x$|- / 2|印|a;b / 3|-|-");
    // 文の時刻は「送った 1 回ごと」に決まるので、全部同じなら 1 回で送れている。
    const sends = "SELECT count(DISTINCT at) FROM apply_check.t";
    const atOnce = psql(sends);
    psql("DROP TABLE apply_check.t; DROP FUNCTION apply_check.f()");
    const plain = spawnSync("psql", [PG, "-X", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-c", "SET app.apply_note = '印';", "-f", good], { encoding: "utf8" });
    check("1 回で送れている (対照: ふつうの -f は文ごとに送る)", [atOnce, plain.status, psql(sends)], ["1", 0, "3"]);

    const wrong = apply(save("wrong.sql", "CREATE TABLE apply_check.left_over (n int);\n\nINSERT INTO apply_check.left_over VALUES ('x');\n"));
    check("SQL の誤りは失敗で終わり、何行目かが出る", [wrong.code, wrong.ways, /wrong\.sql:3: ERROR:/.test(wrong.stderr)], [3, ["まとめて送る", "1 文ずつ"], true]);
    check("  └ 途中までの変更は残らない", psql("SELECT to_regclass('apply_check.left_over') IS NULL"), "t");
    const meta = apply(save("meta.sql", "\\set n 5\nCREATE TABLE apply_check.meta AS SELECT :n AS n;\n"));
    check("まとめて送る形だけで落ちるもの (psql の命令) は、1 文ずつで通る", [meta.code, meta.ways, reason(meta), psql("SELECT n FROM apply_check.meta")], [0, ["まとめて送る", "1 文ずつ"], "", "5"]);

    // 本物のデッドロック: 読む側が b → a、適用が a → b の順でつかむ。止められるのは適用の側にする
    // (気付くまでの時間を、適用は 0.1 秒・読む側は 10 秒にする)。
    psql("CREATE TABLE apply_check.a (n int); CREATE TABLE apply_check.b (n int)");
    const reader = runPsql([PG, "-X", "-q", "-c", "SET deadlock_timeout = '10s'", "-c",
      "BEGIN; LOCK TABLE apply_check.b IN ACCESS SHARE MODE; DO $$ BEGIN PERFORM pg_sleep(1); END $$; LOCK TABLE apply_check.a IN ACCESS SHARE MODE; COMMIT;"]);
    while (psql("SELECT count(*) FROM pg_locks WHERE relation = 'apply_check.b'::regclass AND granted") === "0") await new Promise((r) => setTimeout(r, 50));
    const file = save("dead.sql", [
      "ALTER TABLE apply_check.a ADD COLUMN IF NOT EXISTS added int;",
      "DO $$ BEGIN PERFORM pg_sleep(1.5); END $$;",
      "ALTER TABLE apply_check.b ADD COLUMN IF NOT EXISTS added int;",
    ].join("\n"));
    const args = [PG, "-X", "-q", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-c", "SET deadlock_timeout = '100ms';", "-f", file];
    const seen = [];
    const keep = process.stderr.write;
    process.stderr.write = () => true;
    let code;
    try {
      code = await applySql({
        runAtOnce: async () => {
          const r = await runPsql(atOnceArgs(args, dir));
          seen.push(r.code === 0 ? "通った" : isDeadlock(r.stderr) ? "デッドロック" : r.stderr);
          return r;
        },
        runOneByOne: async () => (seen.push("1 文ずつ"), { code: 1, stderr: "" }),
        sleep: async () => {},
        log: () => {},
      });
    } finally {
      process.stderr.write = keep;
    }
    check("本物のデッドロックで止められても、やり直して通る", [code, seen, (await reader).code], [0, ["デッドロック", "通った"], 0]);
    check("  └ 両方の表に入っている", psql("SELECT count(*) FROM information_schema.columns WHERE table_schema = 'apply_check' AND column_name = 'added'"), "2");
  } finally {
    psql("DROP SCHEMA IF EXISTS apply_check CASCADE");
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
