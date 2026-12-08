/**
 * ダイアログ / popover の中の入力欄の Escape (2026-12-08 監査 Esc) の検査。
 * 実行: `node scripts/check-dialog-escape.mjs`
 *
 * 設定のダイアログの中の名前の変更欄で Escape を押すと、名前の変更だけでなく
 * ダイアログごと閉じていた (実ブラウザで `[role=dialog]` が 0 になるのを確認)。
 * base-ui の Dialog は Escape を document の keydown (bubble 段) で聞く。React の
 * listener も同じ document に付くので、入力欄の `onKeyDown` で stopPropagation
 * しても同じ要素の別 listener は止まらない。React の capture 段で止める
 * (`cancelOnEscapeCapture` を `onKeyDownCapture` に渡す)。
 *
 *   1. `cancelOnEscapeCapture`: Escape で伝播を止めて取り消す / 変換中の Escape
 *      と Escape 以外のキーには何もしない
 *   2. 設定のダイアログの名前の変更欄 2 か所が `onKeyDownCapture` で使っている
 *   3. ダイアログ / popover の中に描かれるファイル (設定のセクションと、
 *      ui/dialog・ui/popover を import するファイル) で、Escape を `onKeyDown`
 *      (bubble 段) で聞いていない
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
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
// CRLF (autocrlf・マージ結果) でも同じに読めるよう改行を揃える。
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

// ---- 1. cancelOnEscapeCapture ----------------------------------------------
console.log("1. cancelOnEscapeCapture");
const outDir = mkdtempSync(join(tmpdir(), "dialog-escape-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc", "src/lib/enter-key.ts",
      "--outDir", outDir,
      "--target", "es2022", "--module", "es2022", "--moduleResolution", "bundler",
      "--strict", "--skipLibCheck",
    ],
    { stdio: "inherit" },
  );
  const mod = await import(pathToFileURL(join(outDir, "enter-key.js")).href);
  check("cancelOnEscapeCapture がある", typeof mod.cancelOnEscapeCapture, "function");
  if (typeof mod.cancelOnEscapeCapture === "function") {
    const run = (key, { isComposing = false, keyCode = 0 } = {}) => {
      let stopped = 0;
      let cancelled = 0;
      const handler = mod.cancelOnEscapeCapture(() => {
        cancelled += 1;
      });
      handler({
        key,
        keyCode,
        nativeEvent: { isComposing },
        stopPropagation: () => {
          stopped += 1;
        },
      });
      return { stopped, cancelled };
    };
    check("Escape: 伝播を止めて取り消す", run("Escape"), { stopped: 1, cancelled: 1 });
    check("変換中の Escape: 何もしない (変換の取り消し)", run("Escape", { isComposing: true }), { stopped: 0, cancelled: 0 });
    check("Safari の変換中 (keyCode 229): 何もしない", run("Escape", { keyCode: 229 }), { stopped: 0, cancelled: 0 });
    check("Enter: 何もしない", run("Enter"), { stopped: 0, cancelled: 0 });
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

// ---- 2. 設定のダイアログの名前の変更欄 ----------------------------------------
console.log("\n2. 設定のダイアログの名前の変更欄");
for (const file of [
  "src/components/portal/settings/native-schedules-section.tsx",
  "src/components/portal/settings/schedule-source-section.tsx",
]) {
  const src = read(file);
  check(
    `${file}: Escape は onKeyDownCapture で取り消す`,
    /onKeyDownCapture=\{cancelOnEscapeCapture\(\(\) =>\s*setEditingId\(null\),?\s*\)\}/.test(src),
    true,
  );
}

// ---- 3. ダイアログ / popover の中で Escape を bubble 段で聞かない -------------
console.log("\n3. ダイアログ / popover の中で Escape を onKeyDown で聞かない");
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".tsx")) out.push(p);
  }
  return out;
}
const inDialog = (rel, src) =>
  rel.startsWith("src/components/portal/settings/") ||
  /from "@\/components\/ui\/(dialog|popover)"/.test(src) ||
  /from "@base-ui\/react\/(dialog|popover)"/.test(src);
const offenders = [];
let scanned = 0;
for (const p of walk("src")) {
  const rel = relative(".", p).split("\\").join("/");
  if (rel.startsWith("src/components/ui/")) continue;
  const src = read(p);
  if (!inDialog(rel, src)) continue;
  scanned += 1;
  let i = src.indexOf('"Escape"');
  while (i >= 0) {
    // 直前のいちばん近い keydown の聞き方を見る。
    const before = src.slice(0, i);
    const candidates = [
      ["onKeyDown", before.lastIndexOf("onKeyDown={")],
      ["onKeyDownCapture", before.lastIndexOf("onKeyDownCapture={")],
      ["addEventListener", before.lastIndexOf("addEventListener(")],
      ["useEffect", before.lastIndexOf("useEffect(")],
    ].sort((a, b) => b[1] - a[1]);
    const [kind, at] = candidates[0];
    if (at >= 0 && kind === "onKeyDown") {
      const line = src.slice(0, i).split("\n").length;
      offenders.push(`${rel}:${line}`);
    }
    i = src.indexOf('"Escape"', i + 1);
  }
}
check("検査したファイルがある (設定のセクションを含む)", scanned > 10, true);
check("ダイアログ / popover の中の onKeyDown で Escape を聞いていない", offenders, []);

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
