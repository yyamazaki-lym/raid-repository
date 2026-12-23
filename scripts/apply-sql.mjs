/**
 * psql で SQL のファイルを、まとめて 1 回で送って流す (2026-12-23)。
 *
 *   node scripts/apply-sql.mjs "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 --single-transaction -f supabase/schema.sql
 *
 * 引数は psql のもの。DB の自動適用 (`.github/workflows/deploy-database*.yml`) が使う。
 *
 * ## まとめて送る理由
 *
 * `psql -f` は 1 文ずつ送って返事を待つ。GitHub の実行機と DB の往復は 0.10〜0.15 秒なので、
 * schema.sql の 480 文で 50〜75 秒かかる。1 つの取引なので、最初の `ALTER TABLE` でつかんだ表は
 * 最後まで放さず、その間はページの読み取りが待たされて時間切れになっていた (実測: デモの一覧の
 * 応答が 0.2 秒 → 8 秒)。文の実行そのものは合わせて 1 秒もかからないので、往復を無くせば
 * つかんでいる時間もほぼ無くなる。
 *
 * 送り方: ファイルの全文を 1 つの文字列として返す SELECT を書き、`\gexec` で「返ってきた文字列を
 * SQL として実行」させる。中身を ; で切り分けないので、切り間違いが起きない。文の順番・取引・
 * できあがる DB は `-f` と同じ (2 通りで流して、定義が全部一致するのを確かめた)。
 *
 * ## うまくいかなかったとき
 *
 * - デッドロック: ページの読み取りと互いに待ち合って止められたもの。間を空けてやり直す
 * - それ以外の SQL の失敗: 今までどおり 1 文ずつ流し直す。まとめて送る形にだけ起きる失敗なら
 *   これで通り、SQL の誤りなら、何行目で落ちたかがログに出る (まとめて送ると行が分からない
 *   失敗がある)
 * - 接続の失敗: 何度流しても同じなので、そこで終わる
 *
 * どれも `--single-transaction` が前提。落ちた回の変更は全部取り消されるので、流し直してよい。
 * この指定が無い呼び出しは、途中まで入ったまま流し直すことになるので受け付けない。
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** やり直すまでの秒数。 */
export const RETRY_WAITS_SEC = [10, 20, 30];

/** psql の終了コード: ON_ERROR_STOP で SQL の失敗を見て止まった (接続の失敗は 2)。 */
const SCRIPT_ERROR = 3;

export const isDeadlock = (stderr) => /\bERROR:\s+deadlock detected\b/.test(stderr);

/** `sql` の全文を、psql が 1 回で送る形に包む。エラーの「LINE n」は元のファイルの行のまま。 */
export function wrapAtOnce(sql) {
  let tag = "$apply_sql$";
  for (let n = 1; sql.includes(tag); n += 1) tag = `$apply_sql_${n}$`;
  return `SELECT ${tag}${sql}\n${tag} \\gexec\n`;
}

/** `-f <ファイル>` を、包んだ写しに差し替えた引数を返す。写しは `dir` に置く。 */
export function atOnceArgs(args, dir) {
  return args.map((arg, i) => {
    if (args[i - 1] !== "-f") return arg;
    const copy = join(dir, `${i}.sql`);
    writeFileSync(copy, wrapAtOnce(readFileSync(arg, "utf8")));
    return copy;
  });
}

/** psql を 1 回流す。出力はそのまま見せ、エラーの側だけ写しを取る。 */
export function runPsql(args, command = "psql") {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "inherit", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text) => {
      process.stderr.write(text);
      // 見たいのは最後に出るエラーなので、後ろだけ持てばよい。
      stderr = (stderr + text).slice(-20_000);
    });
    child.on("error", (err) => {
      console.error(`${command} を起動できません: ${err.message}`);
      resolve({ code: 127, stderr });
    });
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

/** デッドロックのときだけやり直す。`run` は `{ code, stderr }` を返す関数。 */
export async function applyWithRetry({ run, sleep, log, waits = RETRY_WAITS_SEC }) {
  for (let attempt = 0; ; attempt += 1) {
    const { code, stderr } = await run();
    if (code === 0 || !isDeadlock(stderr)) return { code, deadlock: false };
    if (attempt >= waits.length) {
      log(`::error::デッドロックが ${attempt + 1} 回続いたので、やめます。変更は入っていません。時間を置いて、同じ実行をやり直してください。`);
      return { code, deadlock: true };
    }
    log(`::warning::ページの読み取りとデッドロックになりました。変更は取り消されているので、${waits[attempt]} 秒待ってやり直します (${attempt + 1}/${waits.length})。`);
    await sleep(waits[attempt] * 1000);
  }
}

/** まとめて送り、SQL の失敗なら 1 文ずつ流し直す。終了コードを返す。 */
export async function applySql({ runAtOnce, runOneByOne, ...rest }) {
  const first = await applyWithRetry({ run: runAtOnce, ...rest });
  if (first.code !== SCRIPT_ERROR || first.deadlock) return first.code;
  rest.log("::warning::まとめて送る形では通りませんでした。変更は取り消されているので、1 文ずつ流し直します (通ればそのまま入り、SQL の誤りなら、何行目かが下に出ます)。");
  return (await applyWithRetry({ run: runOneByOne, ...rest })).code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (!args.includes("--single-transaction")) {
    console.error("--single-transaction が要ります (途中まで入ったまま流し直さないため)。");
    process.exitCode = 2;
  } else {
    const dir = mkdtempSync(join(tmpdir(), "apply-sql-"));
    try {
      const wrapped = atOnceArgs(args, dir);
      const timed = (label, list) => async () => {
        const from = Date.now();
        const result = await runPsql(list);
        console.log(`${label}: ${((Date.now() - from) / 1000).toFixed(1)} 秒 (終了コード ${result.code})`);
        return result;
      };
      process.exitCode = await applySql({
        runAtOnce: timed("まとめて送る", wrapped),
        runOneByOne: timed("1 文ずつ", args),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        log: (line) => console.log(line),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
