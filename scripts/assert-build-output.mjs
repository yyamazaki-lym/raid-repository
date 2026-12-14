/**
 * `next build` の出力の確かめ (2026-12-14、監査 RJ-2)。CI の build ジョブが
 * `next build` の後に流す。
 * 実行: `npx next build && node scripts/assert-build-output.mjs`
 *
 * ⚠ 名前を `check-*.mjs` にしないこと。lint ジョブの「scripts/check-*.mjs を
 *   全部回す」はビルド無しで走るので、そこに入るとビルド出力が無くて落ちる。
 *
 * ビルドが通ることに加えて、**ビルドは通るのに出力の形が変わっている**と
 * 気づけないものを見る:
 *
 *   1. proxy (`src/proxy.ts`) が出力に入っている。入っていないと、ログインの
 *      gate・CSP・回数制限がまとめて無言で外れる (ページ自体は表示される)
 *   2. `/api/fflogs/scrape-proxy` が Edge の関数のまま出ている。FFLogs の
 *      画面の読み取りは Node の関数からだと相手に断られる (2026-06 に実測)。
 *      next を上げたときに Node に変わっても、ビルドは通ってしまう
 *   3. cron の 5 本と、この検査を足した回に増やした受け口が route として
 *      出ている
 *
 * 値は出さない (manifest にはビルド時の env が入ることがある)。名前だけを見る。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? ".";
const dist = join(root, ".next");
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
const readJson = (rel) => {
  const p = join(dist, rel);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
};

check("ビルドの出力がある (BUILD_ID)", existsSync(join(dist, "BUILD_ID")), true);

const functionsConfig = readJson("server/functions-config-manifest.json");
const configured = Object.keys(functionsConfig?.functions ?? {});
check(
  "proxy が出力に入っている",
  [existsSync(join(dist, "server/middleware.js")), configured.includes("/_middleware")],
  [true, true],
);

const edge = Object.keys(readJson("server/middleware-manifest.json")?.functions ?? {});
check("Edge の関数は scrape-proxy だけ", edge, ["/api/fflogs/scrape-proxy/route"]);

const appPaths = Object.keys(readJson("server/app-paths-manifest.json") ?? {});
const expectedRoutes = [
  "/api/client-error/route",
  "/api/cron/attendance-reminder/route",
  "/api/cron/fflogs-sync/route",
  "/api/cron/import-discord/route",
  "/api/cron/notify-native-schedule/route",
  "/api/cron/snapshot-schedule/route",
];
check("受け口が route として出ている", expectedRoutes.filter((r) => !appPaths.includes(r)), []);
check("抽出が空でない (確かめが壊れていない)", appPaths.length > 10, true);

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
