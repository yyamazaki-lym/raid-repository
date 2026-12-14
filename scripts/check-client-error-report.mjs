/**
 * 画面のエラーの記録 (2026-12-14) の検査。
 * 実行: `node scripts/check-client-error-report.mjs`
 *
 *   1. 純関数 (src/lib/client-error-report.ts): パスだけにする (クエリ・ハッシュ・
 *      オリジンを落とす)・投げられた値から送る形を作る・外から来た本文を
 *      型 / 長さ / 件数で決め直す・保存値の読み戻し・版の食い違い
 *   2. 残さないもの: 誰が送ったか (ID・IP・cookie) を受け口が読まない。残す形の
 *      欄は決まった 9 個だけ
 *   3. 配線: 受け口の守り (メンバーの確認・別サイトからの送信・本文の上限)、
 *      回数制限、保存先の件数と期限、エラー画面からの呼び出し、移動の記録、
 *      設定の節 (admin のみ)
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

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
// autocrlf・マージ結果で CRLF になることがあるので、読むときにそろえる。
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

const outDir = mkdtempSync(join(tmpdir(), "client-error-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/client-error-report.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  const ce = await import(pathToFileURL(join(outDir, "client-error-report.js")).href);

  console.log("1. 純関数");
  check("パス: そのまま", ce.pathOnly("/category/abc"), "/category/abc");
  check("パス: クエリを落とす", ce.pathOnly("/logs?q=secret&token=1"), "/logs");
  check("パス: ハッシュを落とす", ce.pathOnly("/logs#frag"), "/logs");
  check("パス: オリジンを落とす", ce.pathOnly("https://example.com/a/b?x=1#y"), "/a/b");
  check("パス: オリジンだけなら /", ce.pathOnly("https://example.com"), "/");
  check("パス: 先頭の / を補う", ce.pathOnly("a/b"), "/a/b");
  check("パス: 文字列でなければ空", ce.pathOnly(42), "");
  check("パス: 制御文字を落とす", ce.pathOnly("/a\u0000b\nc"), "/ab c");
  check("パス: 上限で切る", ce.pathOnly("/" + "a".repeat(1000)).length, ce.CLIENT_ERROR_LIMITS.path);
  check("移動: 種類 パス の形", ce.trailItem("/videos?x=1", "push"), "push /videos");
  check("移動: 知らない形の種類は nav", ce.trailItem("/a", "PUSH <b>"), "nav /a");
  check("移動: 種類が文字列でなければ nav", ce.trailItem("/a", null), "nav /a");

  const ctx = { path: "/videos?tab=1", trail: ["load /", "push /videos"], build: "abc123", userAgent: "UA/1.0" };
  const err = new Error("Maximum update depth exceeded");
  err.digest = "D-1";
  const built = ce.buildClientErrorReport(err, ctx);
  check("送る形: Error", [built.message, built.digest, built.path, built.trail, built.build, built.userAgent], [
    "Maximum update depth exceeded", "D-1", "/videos", ["load /", "push /videos"], "abc123", "UA/1.0",
  ]);
  check("送る形: スタックを持つ (改行を残す)", typeof built.stack === "string" && built.stack.includes("\n"), true);
  const typed = new TypeError("x is not a function");
  check("送る形: Error 以外の名前は頭に付ける", ce.buildClientErrorReport(typed, ctx).message, "TypeError: x is not a function");
  check("送る形: 文字列が投げられた", ce.buildClientErrorReport("boom", ctx).message, "boom");
  check("送る形: 数が投げられた", ce.buildClientErrorReport(42, ctx).message, "42");
  check("送る形: undefined が投げられた", ce.buildClientErrorReport(undefined, ctx).message, "undefined");
  check("送る形: メッセージの無いオブジェクト", ce.buildClientErrorReport({}, ctx).message, "(no message)");
  check("送る形: スタックが無ければ null", ce.buildClientErrorReport("boom", ctx).stack, null);
  check(
    "送る形: 移動は直近だけ",
    ce.buildClientErrorReport(err, { ...ctx, trail: Array.from({ length: 20 }, (_, i) => `push /p${i}`) }).trail.length,
    ce.CLIENT_ERROR_TRAIL_MAX,
  );
  check("送る形: 版が文字列でなければ null", ce.buildClientErrorReport(err, { ...ctx, build: false }).build, null);
  check(
    "送る形: メッセージは上限で切る",
    ce.buildClientErrorReport(new Error("m".repeat(5000)), ctx).message.length,
    ce.CLIENT_ERROR_LIMITS.message,
  );

  check("受け取り: オブジェクトでなければ null", [ce.sanitizeClientErrorReport(null), ce.sanitizeClientErrorReport("x"), ce.sanitizeClientErrorReport([1])], [null, null, null]);
  check("受け取り: メッセージが無ければ null", ce.sanitizeClientErrorReport({ path: "/a" }), null);
  check("受け取り: 空白だけのメッセージは null", ce.sanitizeClientErrorReport({ message: " \n " }), null);
  const dirty = ce.sanitizeClientErrorReport({
    message: "a\u0000b\n\nc",
    stack: "s".repeat(10_000),
    digest: 123,
    path: "https://evil.example/x?token=abc#h",
    trail: ["push /a?secret=1", 5, "weird", ...Array.from({ length: 20 }, (_, i) => `replace /p${i}?q=${i}`)],
    build: "b".repeat(500),
    userAgent: "UA\u0007",
    userId: "1234567890",
    ip: "203.0.113.1",
    cookie: "sb-access-token=…",
  });
  check("受け取り: 制御文字を落とし、改行は空白に", dirty.message, "ab c");
  check("受け取り: スタックは上限で切る", dirty.stack.length, ce.CLIENT_ERROR_LIMITS.stack);
  check("受け取り: 型の違う欄は null", dirty.digest, null);
  check("受け取り: パスだけにする", dirty.path, "/x");
  check("受け取り: 移動は直近だけ・クエリを落とす", [dirty.trail.length, dirty.trail.at(-1), dirty.trail.some((t) => t.includes("?"))], [ce.CLIENT_ERROR_TRAIL_MAX, "replace /p19", false]);
  check("受け取り: 版は上限で切る", dirty.build.length, ce.CLIENT_ERROR_LIMITS.build);
  check("受け取り: ブラウザの種類の制御文字を落とす", dirty.userAgent, "UA");
  check(
    "受け取り: 移動の形が違う行は nav で作り直す",
    ce.sanitizeClientErrorReport({ message: "m", trail: ["weird", "push /a?x=1"] }).trail,
    ["nav /weird", "push /a"],
  );

  console.log("2. 残さないもの");
  const KEYS = ["message", "stack", "digest", "path", "trail", "build", "userAgent"];
  check("受け取り: 決めた欄だけが残る (ID・IP・cookie は捨てる)", Object.keys(dirty).sort(), [...KEYS].sort());
  const at = "2026-12-14T00:00:00.000Z";
  const stored = [
    JSON.stringify({ ...dirty, at, serverBuild: "srv1", userId: "1234567890" }),
    "{broken",
    JSON.stringify({ ...dirty, serverBuild: "srv1" }), // at が無い
    JSON.stringify({ ...dirty, at: "not a date", serverBuild: "srv1" }),
    { message: "obj", path: "/o", at, serverBuild: null }, // 文字列でない値も読む
    JSON.stringify({ at, serverBuild: "srv1" }), // message が無い
  ];
  const entries = ce.parseClientErrorEntries(stored);
  check("読み戻し: 壊れた行・時刻の無い行・メッセージの無い行は飛ばす", entries.map((e) => e.message), ["ab c", "obj"]);
  check("読み戻し: 残る欄は 9 個だけ", Object.keys(entries[0]).sort(), [...KEYS, "at", "serverBuild"].sort());
  check("版の食い違い: 違えば true", ce.isBuildSkewed({ build: "a", serverBuild: "b" }), true);
  check("版の食い違い: 同じなら false", ce.isBuildSkewed({ build: "a", serverBuild: "a" }), false);
  check("版の食い違い: 片方が無ければ false", [ce.isBuildSkewed({ build: null, serverBuild: "b" }), ce.isBuildSkewed({ build: "a", serverBuild: null })], [false, false]);
  const text = ce.formatClientErrorEntries(entries);
  check("貼り付け用: 2 件を区切りで並べる", [text.split("\n\n----\n\n").length, text.includes("path: /x"), text.includes("trail: -")], [2, true, true]);
  check("上限の値", [ce.CLIENT_ERROR_LOG_MAX, ce.CLIENT_ERROR_TTL_SECONDS, ce.CLIENT_ERROR_BODY_MAX_BYTES], [30, 30 * 24 * 60 * 60, 16_384]);

  console.log("3. 配線");
  const route = read("src/app/api/client-error/route.ts");
  const post = route.slice(route.indexOf("export async function POST("));
  check("受け口: 最初にメンバーを確かめる", /^export async function POST\(req: NextRequest\) \{\n(?:\s*\/\/.*\n)*\s*await requireDiscordMember\(\);/.test(post), true);
  check("受け口: 別のサイトからの送信を断る", /if \(!isSameOrigin\(req\)\) return reply\(403\);/.test(post) && /new URL\(origin\)\.host === host/.test(route), true);
  check(
    "受け口: 本文の上限を 2 回見る (申告と実際)",
    (post.match(/> CLIENT_ERROR_BODY_MAX_BYTES\) return reply\(413\);/g) ?? []).length,
    2,
  );
  check("受け口: 形を決め直してから残す", /const report = sanitizeClientErrorReport\(body\);\n\s*if \(!report\) return reply\(400\);/.test(post), true);
  // コメントを除いたコードに、送った人を特定する読み取りが無いこと。
  const routeCode = route.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  check(
    "受け口: 誰が送ったかを読まない (IP・cookie・利用者)",
    /x-real-ip|x-forwarded-for|clientIpFromHeaders|cookies\(|getUser|discord_id|userId/.test(routeCode),
    false,
  );
  check("受け口: メンバーの確認の戻り値を使わない", /=\s*await requireDiscordMember\(\)/.test(routeCode), false);
  check("受け口: Node で動かし、キャッシュしない", /export const runtime = "nodejs";/.test(route) && /export const dynamic = "force-dynamic";/.test(route), true);

  const proxy = read("src/proxy.ts");
  check(
    "回数制限: /api/client-error は IP ごとに 10 回 / 60 秒",
    /scope: "api-client-error",\s*match: \(p\) => p === "\/api\/client-error",\s*limit: 10,\s*windowMs: 60_000,?\s*\}/.test(proxy),
    true,
  );
  const publicPaths = proxy.slice(proxy.indexOf("const PUBLIC_PATHS"), proxy.indexOf("function isPublicPath") > 0 ? proxy.indexOf("function isPublicPath") : proxy.indexOf("RATE_LIMIT_RULES"));
  check("受け口はログイン不要の道に入れない", /client-error/.test(publicPaths), false);

  const store = read("src/lib/server/client-error-log.ts");
  check("保存先: 新しい順に上限まで・期限つき", /\.lpush\(KEY, value\)\s*\.ltrim\(KEY, 0, CLIENT_ERROR_LOG_MAX - 1\)\s*\.expire\(KEY, CLIENT_ERROR_TTL_SECONDS\)\s*\.exec\(\)/.test(store), true);
  check("保存先: 再試行しない・打ち切る", /retry: false,/.test(store) && /signal: \(\) => AbortSignal\.timeout\(TIMEOUT_MS\)/.test(store), true);
  check("保存先: 本番とデモでキーを分ける", /const KEY = `clienterr:\$\{kvNamespace\(\)\}`;/.test(store), true);
  check("保存先: DB には書かない", /supabase|app_settings/.test(store.replace(/\/\*[\s\S]*?\*\//g, "")), false);
  check("保存先: server-only", /^import "server-only";/.test(store), true);

  const reporter = read("src/lib/client-error-reporter.ts");
  check("送信: 同じページの同じメッセージは 1 回・上限あり", /if \(sentKeys\.has\(key\) \|\| sentKeys\.size >= CLIENT_ERROR_SEND_MAX_PER_LOAD\) return;/.test(reporter), true);
  check("送信: ページを離れる途中でも送る", /keepalive: true,/.test(reporter), true);
  check("送信: パスだけを送る (URL 全体を送らない)", /path: window\.location\.pathname,/.test(reporter) && !/location\.href|location\.search/.test(reporter), true);
  check("送信: 失敗を外へ投げない", /\}\)\.catch\(\(\) => \{/.test(reporter) && /^export function reportClientError\(error: unknown\): void \{\n\s*try \{/m.test(reporter), true);

  const errorPage = read("src/app/(portal)/error.tsx");
  check("エラー画面から送る", /import \{ reportClientError \} from "@\/lib\/client-error-reporter";/.test(errorPage) && /reportClientError\(error\);/.test(errorPage), true);
  const inst = read("src/instrumentation-client.ts");
  check("移動を覚える (最初の読み込みと、その後の移動)", /noteNavigation\(window\.location\.pathname, "load"\);/.test(inst) && /export function onRouterTransitionStart\(/.test(inst) && /noteNavigation\(url, navigationType\);/.test(inst), true);

  const actions = read("src/lib/server/client-error-actions.ts");
  check("Server Action は admin のみ (2 本とも)", (actions.match(/const auth = await assertAdminResult\(\);\s*if \(!auth\.ok\) return/g) ?? []).length, 2);
  check("Server Action の export は 2 本", (actions.match(/^export async function /gm) ?? []).length, 2);
  const dialog = read("src/components/portal/settings-dialog.tsx");
  check("設定ダイアログに節がある", /<ClientErrorsSection open=\{open\} canEdit=\{canEdit\} \/>/.test(dialog), true);
  const section = read("src/components/portal/settings/client-errors-section.tsx");
  check("節は admin でなければ出さない・読まない", /if \(!open \|\| !canEdit \|\| loaded\) return;/.test(section) && /if \(!canEdit\) return null;/.test(section), true);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
