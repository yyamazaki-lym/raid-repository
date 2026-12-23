/**
 * psql で SQL を流し、デッドロックで落ちたときだけ、間を空けてやり直す (2026-12-23)。
 *
 *   node scripts/apply-sql.mjs "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 --single-transaction -f supabase/schema.sql
 *
 * 引数は psql へそのまま渡す。DB の自動適用 (`.github/workflows/deploy-database*.yml`) が使う。
 *
 * ## なぜ要るか
 *
 * schema.sql は 1 つの取引の中で、表を順に強く (ACCESS EXCLUSIVE) つかんでいく。ページの
 * 読み取りが別の順で同じ表をつかむと、互いに待ち合って Postgres がどちらかを止める。
 * 止められたのが適用の側だと、適用が丸ごと失敗で終わる (2026-12-23 にデモで 1 回。
 * 同じものを流し直すだけで通った)。
 *
 * ## やり直してよい理由と、やり直さないもの
 *
 * `--single-transaction` なので、落ちた回の変更は全部取り消されている。この指定が無い
 * 呼び出しは、途中まで入ったまま流し直すことになるので受け付けない。
 * やり直すのはデッドロックだけ。SQL の誤り・接続の失敗は、何度流しても同じか、
 * 気付くのが遅れるだけなので、1 回で終わる。
 */
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

/** やり直すまでの秒数。全部だめでも、適用 4 回 + 待ち 60 秒で workflow の時間切れ (10 分) に収まる。 */
export const RETRY_WAITS_SEC = [10, 20, 30];

export const isDeadlock = (stderr) => /\bERROR:\s+deadlock detected\b/.test(stderr);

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

/** 終了コードを返す。`run` は `{ code, stderr }` を返す関数。 */
export async function applyWithRetry({ run, sleep, log, waits = RETRY_WAITS_SEC }) {
  for (let attempt = 0; ; attempt += 1) {
    const { code, stderr } = await run();
    if (code === 0 || !isDeadlock(stderr)) return code;
    if (attempt >= waits.length) {
      log(`::error::デッドロックが ${attempt + 1} 回続いたので、やめます。変更は入っていません。時間を置いて、同じ実行をやり直してください。`);
      return code;
    }
    log(`::warning::ページの読み取りとデッドロックになりました。変更は取り消されているので、${waits[attempt]} 秒待ってやり直します (${attempt + 1}/${waits.length})。`);
    await sleep(waits[attempt] * 1000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (!args.includes("--single-transaction")) {
    console.error("--single-transaction が要ります (途中まで入ったまま流し直さないため)。");
    process.exitCode = 2;
  } else {
    process.exitCode = await applyWithRetry({
      run: () => runPsql(args),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: (line) => console.log(line),
    });
  }
}
