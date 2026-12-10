/**
 * 並べ替えとコマンドパレットが、キーボードと読み上げで使える形のままか
 * (2026-12-10、監査 RI-2・RI-5)。
 * 実行: `node scripts/check-sortable-a11y.mjs [--list] [--root <dir>]`
 *
 * ## 並べ替え (dnd-kit)
 *
 * `useSortable()` の `attributes` (`role="button"`・`tabIndex=0`・
 * `aria-roledescription`・`aria-describedby`) は **つかむ所** に付けるもの。
 * 以前は行 (`<li>` / `<div>`) に付き、`listeners` だけがハンドルに付いていた:
 *
 *   - Tab が行に止まるが、そこで Space を押しても何も起きない (キーを聞いて
 *     いるのはハンドルで、ハンドルは `<span>` なのでフォーカスできない)
 *   - 読み上げは行全体を「ボタン」と読み、中のリンクやボタンが埋もれる
 *
 * 直した形: ハンドルを `<button>` にして `ref={setActivatorNodeRef}`・
 * `{...attributes}`・`{...listeners}` を 3 つとも同じ要素に付ける。
 * `<DndContext>` には `accessibility={useReorderAccessibility()}` を渡す
 * (操作の説明と、動かしたときの読み上げ。既定は英語で id を読む)。
 * `useSortable` には `attributes: useReorderHandleAttributes()` を渡す
 * (`aria-roledescription` の既定は英語の「sortable」)。
 *
 * ## コマンドパレット
 *
 * フォーカスは入力欄に置いたまま ↑↓ で選ぶ作りなので、入力欄を
 * `role="combobox"` にして `aria-controls` / `aria-activedescendant` で候補と
 * 結ぶ。候補 (`role="option"`) の中にボタンを入れない。
 *
 * tsc も eslint も、この 2 つの崩れを捕まえない。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const LIST = process.argv.includes("--list");
const rootAt = process.argv.indexOf("--root");
const ROOT = rootAt >= 0 ? process.argv[rootAt + 1] : ".";

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/[.]tsx$/.test(name)) files.push(p);
  }
};
walk(join(ROOT, "src"));

const rel = (p) => p.split("\\").join("/").replace(`${ROOT.split("\\").join("/")}/`, "");

/** `{...x}` の x が、並べ替えの attributes / listeners か。条件つきの形も見る。 */
const ATTRS = /\b(attributes|dragAttributes)\b/;
const LISTENERS = /\b(listeners|dragListeners)\b/;
const HANDLE_REF = /\b(setActivatorNodeRef|dragHandleRef)\b/;

const contexts = [];
const handles = [];
const sortableFiles = [];
const sortableCalls = [];

for (const file of files) {
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  if (!text.includes("@dnd-kit/")) continue;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const at = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  let usesSortable = false;
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText(sf) === "useSortable") {
      usesSortable = true;
      // 引数の `attributes` に何を渡しているか (役割の読み)。
      const arg = node.arguments[0];
      const prop =
        arg && ts.isObjectLiteralExpression(arg)
          ? arg.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === "attributes")
          : undefined;
      sortableCalls.push({
        file: rel(file),
        line: at(node),
        attributes: prop ? prop.initializer.getText(sf) : null,
      });
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      const props = node.attributes.properties;
      if (tag === "DndContext") {
        const acc = props.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === "accessibility");
        contexts.push({
          file: rel(file),
          line: at(node),
          accessibility: acc ? (acc.initializer?.getText(sf) ?? "") : null,
        });
      }
      const spreads = props.filter(ts.isJsxSpreadAttribute).map((p) => p.expression.getText(sf));
      const hasAttrs = spreads.some((s) => ATTRS.test(s));
      const hasListeners = spreads.some((s) => LISTENERS.test(s));
      if (hasAttrs || hasListeners) {
        const ref = props.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === "ref");
        handles.push({
          file: rel(file),
          line: at(node),
          tag,
          attrs: hasAttrs,
          listeners: hasListeners,
          ref: ref ? HANDLE_REF.test(ref.initializer?.getText(sf) ?? "") : false,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (usesSortable) sortableFiles.push(rel(file));
}

let failures = 0;
function check(name, ok, detail = "") {
  if (ok) console.log(`  ok   ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? `\n       ${detail}` : ""}`);
  }
}
const where = (list) => list.map((x) => `${x.file}:${x.line}${x.tag ? ` <${x.tag}>` : ""}`).join("\n       ");

if (LIST) {
  console.log(`useSortable を使うファイル ${sortableFiles.length} 件:`);
  for (const f of sortableFiles) console.log(`  ${f}`);
  console.log(`DndContext ${contexts.length} か所 / つかむ所 ${handles.length} か所:`);
  for (const h of handles) console.log(`  ${h.file}:${h.line} <${h.tag}> attrs=${h.attrs} listeners=${h.listeners} ref=${h.ref}`);
  console.log("");
}

console.log("1. 並べ替え (dnd-kit)");
check(
  "走査が空振りしていない",
  sortableFiles.length >= 8 && contexts.length >= 10 && handles.length >= 10,
  `useSortable ${sortableFiles.length} ファイル・DndContext ${contexts.length}・つかむ所 ${handles.length}`,
);
{
  const bad = handles.filter((h) => h.tag !== "button");
  check(
    "attributes / listeners を付けるのは <button> だけ (行に付けない)",
    bad.length === 0,
    where(bad) +
      (bad.length > 0
        ? "\n       → 行に付けると Tab が行に止まるのに Space が効かない。" +
          "\n         ハンドルを <button> にして、そこへ 3 つとも付ける。"
        : ""),
  );
}
{
  const bad = handles.filter((h) => !(h.attrs && h.listeners && h.ref));
  check(
    "つかむ所には ref (setActivatorNodeRef)・attributes・listeners が 3 つとも付く",
    bad.length === 0,
    bad.map((h) => `${h.file}:${h.line} attrs=${h.attrs} listeners=${h.listeners} ref=${h.ref}`).join("\n       "),
  );
}
{
  const bad = contexts.filter((c) => c.accessibility === null || !/dndAccessibility/.test(c.accessibility));
  check(
    "<DndContext> には accessibility={dndAccessibility} を渡す (説明と読み上げ)",
    bad.length === 0,
    where(bad),
  );
}
{
  // 何も渡さないと `aria-roledescription` が dnd-kit の既定の英語「sortable」に
  // なり、日本語表示でも「〇〇 を並べ替え、sortable」と読まれる。
  const bad = sortableCalls.filter((c) => c.attributes !== "useReorderHandleAttributes()");
  check(
    `useSortable には attributes: useReorderHandleAttributes() を渡す (役割の読みの訳。${sortableCalls.length} か所)`,
    sortableCalls.length >= 10 && bad.length === 0,
    where(bad),
  );
}
{
  const hook = readFileSync(join(ROOT, "src/lib/use-sortable-reorder.ts"), "utf8");
  check(
    "useReorderHandleAttributes は、役割の読みを辞書から作る",
    /export function useReorderHandleAttributes\b/.test(hook) &&
      hook.replace(/\s+/g, " ").includes("({ roleDescription: m.common.reorderHandleRole })"),
  );
  check(
    "useReorderAccessibility は、説明と 4 つの読み上げを辞書から作る",
    /export function useReorderAccessibility\b/.test(hook) &&
      ["screenReaderInstructions", "onDragStart", "onDragOver", "onDragEnd", "onDragCancel"].every((k) => hook.includes(k)) &&
      ["reorderInstructions", "reorderPickedUp", "reorderMoved", "reorderDropped", "reorderCancelled"].every((k) => hook.includes(k)),
  );
  const squashedHook = hook.replace(/\s+/g, " ");
  // つかんだ直後に届く「自分の位置の上」は読まない (「つかみました」を
  // 「1 番目へ動かしました」で上書きしない)。
  check(
    "つかんだ直後は、動かすまで位置を読み直さない",
    squashedHook.includes("if (over && over.id !== active.id) moved.current = true; if (!moved.current) return undefined;") &&
      squashedHook.includes("onDragStart({ active }: { active: Active }) { moved.current = false;"),
  );
  // 保存の通信そのものが失敗する (action が投げる) と、以前は楽観の並び順が
  // 画面に残り、通知も出なかった (2026-12-10 に実測)。
  check(
    "保存の action が投げても、失敗として元の順へ戻す",
    /try \{ result = await persist\(persistIds\); \} catch \{[^}]*result = \{ ok: false \}; \}/.test(
      squashedHook.replace(/\/\/[^\n]*/g, ""),
    ) || /try \{ result = await persist\(persistIds\); \} catch \{.*?result = \{ ok: false \}; \} if \(!result[.]ok\) \{.*?setOptimisticOrder\(null\);/.test(squashedHook),
  );
  const dict = readFileSync(join(ROOT, "src/lib/i18n/dict/core.ts"), "utf8");
  for (const key of ["reorderInstructions", "reorderPickedUp", "reorderMoved", "reorderDropped", "reorderCancelled", "reorderHandleRole"]) {
    const n = dict.split(`${key}:`).length - 1;
    check(`辞書に ${key} が日本語と英語の 2 つある`, n === 2, `${n} 件`);
  }
}

console.log("2. コマンドパレット");
{
  const file = join(ROOT, "src/components/portal/command-palette.tsx");
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const elements = [];
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const props = {};
      for (const p of node.attributes.properties) {
        if (ts.isJsxAttribute(p)) props[p.name.getText(sf)] = p.initializer?.getText(sf) ?? "true";
      }
      elements.push({ node, tag: node.tagName.getText(sf), props });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const input = elements.find((e) => e.tag === "input");
  const list = elements.find((e) => e.props.role === '"listbox"');
  const option = elements.find((e) => e.props.role === '"option"');
  check("入力欄は role=combobox", input?.props.role === '"combobox"');
  check(
    "入力欄は候補の一覧と結ばれている (aria-controls・aria-activedescendant・aria-expanded)",
    Boolean(input?.props["aria-controls"] && input?.props["aria-activedescendant"] && input?.props["aria-expanded"]),
  );
  check(
    "一覧は role=listbox で、入力欄の aria-controls と同じ id を持つ",
    Boolean(list && list.props.id && list.props.id === input?.props["aria-controls"]),
  );
  check("一覧に名前がある (aria-label)", Boolean(list?.props["aria-label"]));
  check(
    "候補は role=option で、id と aria-selected を持ち、そのまま押せる",
    Boolean(option && option.props.id && option.props["aria-selected"] && option.props.onClick),
  );
  // option の中にボタンやリンクがあると、読み上げでは中身が文字だけになり、
  // Tab は 1 件ずつ止まる。
  let nested = 0;
  if (option && ts.isJsxOpeningElement(option.node)) {
    const inner = (node) => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && /^(button|a|Link)$/.test(node.tagName.getText(sf))) nested += 1;
      ts.forEachChild(node, inner);
    };
    option.node.parent.children.forEach(inner);
  }
  check("候補の中にボタンやリンクを入れていない", option !== undefined && nested === 0, `${nested} 個`);
  const squashed = text.replace(/\s+/g, " ");
  check("変換中のキーは拾わない (isComposing)", squashed.includes("if (e.nativeEvent.isComposing) return;"));
  check("Tab で背面へ出さない", /if \(e[.]key === "Tab"\) \{[^}]*e[.]preventDefault\(\);/.test(squashed));
  check(
    "選ばずに閉じたら、開く前の所へフォーカスを戻す",
    squashed.includes("if (restoreFocus && back?.isConnected) back.focus();") &&
      squashed.includes("closePalette(false); item.run();"),
  );
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
