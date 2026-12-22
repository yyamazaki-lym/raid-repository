/**
 * Server Action の「通信の失敗」を受け止めているかの検査 (2026-12-22)。
 * 実行: `node scripts/check-action-failures.mjs [--list]`
 *
 * Server Action は、通信が切れると結果を返さずに投げる。受け止めていないと、
 * `startTransition(async …)` の中ではページごとエラー画面に替わり、ふつうの
 * async の処理の中では通知が出ず「処理中」が残る (`src/lib/safe-action.ts`)。
 * 2026-12-22 の時点で 173 か所あったのを包みに通した。ここで逆戻りを止める。
 *
 *   1. `"use client"` のファイルが `"use server"` のモジュールから import した
 *      関数の呼び出しは、次のどれかの中にあること
 *        - `safeAction( … )` / `safeActionOr( … )` / `safeRead( … )` の 1 つ目の引数
 *        - 同じ関数の中の、`catch` のある `try`
 *        - `.catch( … )` / `.then(a, b)` の付いた式
 *   2. 包みそのもの: 3 つとも `unstable_rethrow` を呼ぶ (redirect / notFound を
 *      握りつぶさない)・理由の文が英語の辞書にある
 *   3. ルートのエラー画面 (`src/app/global-error.tsx`): 自前の `<html>` `<body>`・
 *      記録の送信・日本語と英語の文言
 *
 * 見張りの対照: 検査の関数を、わざと受け止めていない見本と受け止めてある見本に
 * 当て、前者だけが引っかかることを毎回確かめる (0 件の結論を空振りにしない)。
 */
import ts from "typescript";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const list = process.argv.includes("--list");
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
const norm = (p) => p.replace(/\\/g, "/");
// autocrlf で CRLF になった作業ツリーでも同じ結果になるよう、読むときに揃える。
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const WRAPPERS = ["safeAction", "safeActionOr", "safeRead"];
const hasDirective = (sf, name) =>
  sf.statements.some(
    (st) =>
      ts.isExpressionStatement(st) &&
      ts.isStringLiteral(st.expression) &&
      st.expression.text === name,
  );

/** 呼び出しが受け止められているか。関数の境目より外の try は数えない。 */
function isGuarded(node) {
  let child = node;
  for (let p = node.parent; p; child = p, p = p.parent) {
    if (
      ts.isCallExpression(p) &&
      ts.isIdentifier(p.expression) &&
      WRAPPERS.includes(p.expression.text) &&
      p.arguments[0] === child
    ) {
      return true;
    }
    if (ts.isPropertyAccessExpression(p) && p.expression === child && p.name.text === "catch") {
      return true;
    }
    // `action().then(a, b)`: ここでの child は `action().then` の部分
    if (
      ts.isCallExpression(p) &&
      p.expression === child &&
      ts.isPropertyAccessExpression(child) &&
      child.name.text === "then" &&
      p.arguments.length >= 2
    ) {
      return true;
    }
    if (ts.isTryStatement(p) && p.tryBlock === child && p.catchClause) return true;
    if (ts.isFunctionLike(p)) return false;
  }
  return false;
}

/**
 * 1 ファイルの中の、Server Action の呼び出しを数える。
 * `actionNames` はそのファイルが `"use server"` のモジュールから import した名前。
 */
function scanCalls(fileName, text, actionNames) {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = { guarded: 0, unguarded: [] };
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      actionNames.has(node.expression.text)
    ) {
      if (isGuarded(node)) out.guarded += 1;
      else {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        out.unguarded.push(`${node.expression.text}@${line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

// ---- 0. 見張りの対照 ---------------------------------------------------------
console.log("0. 検査の関数が、受け止めていない呼び出しだけを拾う");
{
  const names = new Set(["saveAction", "loadAction"]);
  const bad = `
    function A() {
      const [, start] = useTransition();
      const onClick = () => start(async () => { const r = await saveAction(1); if (!r.ok) toast(r.reason); });
      useEffect(() => { loadAction().then(setX); }, []);
      const outer = async () => { try { [1].map(async () => { await saveAction(2); }); } catch {} };
    }`;
  const good = `
    function B() {
      const onClick = () => start(async () => { const r = await safeAction(saveAction(1)); });
      const onLoad = async () => { const v = await safeRead(Promise.all([loadAction(), loadAction()]), null); };
      const onTry = async () => { try { await saveAction(2); } catch (e) { toast(String(e)); } };
      const onChain = () => { loadAction().catch(() => null); loadAction().then(setX, setErr); };
      const onOr = async () => { await safeActionOr(saveAction(3), (reason) => ({ ok: false, reason })); };
    }`;
  check("受け止めていない 3 つを拾う (transition の中・then だけ・関数の外の try)",
    scanCalls("bad.tsx", bad, names).unguarded.map((x) => x.split("@")[0]),
    ["saveAction", "loadAction", "saveAction"]);
  const g = scanCalls("good.tsx", good, names);
  check("受け止めてある 7 つは拾わない", [g.guarded, g.unguarded], [7, []]);
  // try に catch が無い (finally だけ) のは受け止めていない
  check("finally だけの try は受け止めに数えない",
    scanCalls("f.tsx", "async function f() { try { await saveAction(1); } finally { done(); } }", names).unguarded.length, 1);
}

// ---- 1. 画面の側の呼び出し -----------------------------------------------------
console.log("1. 画面から呼ぶ Server Action は、失敗を受け止めている");
const files = walk(join(root, "src"));
const serverModules = new Set();
for (const f of files) {
  const sf = ts.createSourceFile(f, read(f), ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  if (hasDirective(sf, "use server")) serverModules.add(norm(f).replace(/\.tsx?$/, ""));
}
const resolveImport = (from, spec) => {
  if (spec.startsWith("@/")) return norm(join(root, "src", spec.slice(2)));
  if (spec.startsWith(".")) return norm(resolve(dirname(from), spec));
  return null;
};
let guardedTotal = 0;
let clientFilesWithActions = 0;
const unguardedAll = [];
for (const f of files) {
  const text = read(f);
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  if (!hasDirective(sf, "use client")) continue;
  const names = new Set();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || st.importClause?.isTypeOnly) continue;
    const bindings = st.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const target = resolveImport(f, st.moduleSpecifier.text);
    if (!target || !serverModules.has(target)) continue;
    for (const el of bindings.elements) if (!el.isTypeOnly) names.add(el.name.text);
  }
  if (names.size === 0) continue;
  clientFilesWithActions += 1;
  const r = scanCalls(f, text, names);
  guardedTotal += r.guarded;
  for (const u of r.unguarded) unguardedAll.push(`${norm(relative(root, f))}: ${u}`);
}
if (list) for (const u of unguardedAll) console.log(`       ${u}`);
check("受け止めていない呼び出しが 0 件", unguardedAll.slice(0, 20), []);
// 0 件が「探せていないだけ」でないこと (import の解決が壊れると 0 になる)。
check('"use server" のモジュールを 30 個以上見つけている', serverModules.size >= 30, true);
check("Server Action を呼ぶ画面のファイルを 50 個以上見ている", clientFilesWithActions >= 50, true);
check("受け止めてある呼び出しを 170 か所以上数えている", guardedTotal >= 170, true);

// ---- 2. 包みそのもの -----------------------------------------------------------
console.log("2. 包み (src/lib/safe-action.ts)");
{
  const src = read(join(root, "src/lib/safe-action.ts"));
  const sf = ts.createSourceFile("safe-action.ts", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const fns = {};
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) fns[st.name.text] = st.getText(sf);
  }
  check("3 つの包みがある", WRAPPERS.every((n) => typeof fns[n] === "string"), true);
  for (const n of WRAPPERS) {
    const body = fns[n] ?? "";
    // catch の中の最初の文が unstable_rethrow (握りつぶす前に Next の制御用の例外を通す)
    check(`${n}: catch の先頭で unstable_rethrow を呼ぶ`,
      /catch \(e\) \{\s*(?:\/\/[^\n]*\n\s*)*unstable_rethrow\(e\);/.test(body), true);
  }
  check("unstable_rethrow は next/navigation から読む",
    /import \{ unstable_rethrow \} from "next\/navigation";/.test(src), true);
  const reason = /export const ACTION_NETWORK_FAILURE_REASON =\s*"([^"]+)";/.exec(src)?.[1] ?? null;
  check("理由の文を 1 つの定数で持つ", typeof reason === "string" && reason.length > 0, true);
  check("safeAction は理由の定数を返す",
    /return \{ ok: false, reason: ACTION_NETWORK_FAILURE_REASON \};/.test(fns.safeAction ?? ""), true);
  check("safeActionOr は理由の定数を呼ぶ側へ渡す",
    /return onFailure\(ACTION_NETWORK_FAILURE_REASON\);/.test(fns.safeActionOr ?? ""), true);
  const dict = read(join(root, "src/lib/i18n/server-text-en.ts"));
  check("理由の文が英語の辞書 (完全一致) にある",
    reason !== null && dict.includes(`"${reason}":`), true);
}

// ---- 3. ルートのエラー画面 -----------------------------------------------------
console.log("3. ルートのエラー画面 (src/app/global-error.tsx)");
{
  const src = read(join(root, "src/app/global-error.tsx"));
  check('"use client" で始まる', src.startsWith('"use client";'), true);
  check("自前の <html> と <body> を持つ", /<html lang=\{locale\}>/.test(src) && /<body\b/.test(src), true);
  check("記録を送る", /useEffect\(\(\) => \{[^}]*reportClientError\(error\);/.test(src), true);
  check("日本語と英語の文言の組を持つ",
    /const GLOBAL_ERROR_JA = \{/.test(src) && /const GLOBAL_ERROR_EN: typeof GLOBAL_ERROR_JA = \{/.test(src), true);
  check("表示言語を cookie から読む", /pair === `\$\{LOCALE_COOKIE\}=en`/.test(src), true);
  check("読み直すボタンはページごと読み直す", /onClick=\{\(\) => window\.location\.reload\(\)\}/.test(src), true);
  // 全体の CSS は届かないので、class に頼らない
  check("class を使わない (全体の CSS が届かない)", /className=/.test(src), false);
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
