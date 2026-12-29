/**
 * 管理者でない人に、押すと断られる操作を出していないかの検査 (2026-12-29)。
 * 実行: `node scripts/check-admin-only-ui.mjs [--list]`
 *
 * 書き込みは Server Action の `assertAdminResult()` が止めているので、権限の穴では
 * ない。ただ、動画・攻略・マクロの画面では追加や編集のボタンが全員に出ていて、
 * 押すと「not_admin」の失敗になっていた。設定のメンバー一覧では、ジョブだけを
 * 変えても「保存」が出なかった。どちらも型では見つからないので、ここで止める。
 *
 *   1. 管理者だけの Server Action (とそれを包む client の関数) を使う画面の部品は、
 *      自分で権限を見るか、使う側が全部その条件の中で出していること。
 *      部品と関数は毎回ソースから集める (新しい部品も自動で対象になる)
 *   2. 一覧の画面 (下の `LISTS`) では、編集の要素が全部 `canEdit` の条件の中に
 *      あること。並べ替えの受け口 (`onDragEnd`) も `canEdit` で分かれていること
 *   3. ページと親の部品が、権限を読んで渡していること
 *   4. 設定のメンバー一覧: 下書きの欄が全部、「保存」を出す条件と保存の中身の
 *      両方に出てくること
 *
 * 見張りの対照: 条件の判定を、出し分けてある見本と出し分けていない見本に毎回当てる
 * (0 件の結論を空振りにしない)。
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
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const parse = (file, text) =>
  ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
// autocrlf で CRLF になった作業ツリーでも同じ結果になるよう、読むときに揃える。
const sources = new Map(
  walk(join(root, "src")).map((p) => {
    const file = norm(relative(root, p));
    return [file, parse(file, readFileSync(p, "utf8").replace(/\r\n/g, "\n"))];
  }),
);
function visit(node, fn) {
  fn(node);
  node.forEachChild((c) => visit(c, fn));
}
/** 名前として書かれた識別子 (コメントと文字列の中は数えない)。 */
function identifiers(node) {
  const out = new Set();
  visit(node, (n) => {
    if (ts.isIdentifier(n)) out.add(n.text);
  });
  return out;
}
const lineOf = (node) => {
  const sf = node.getSourceFile();
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
};

// ---- 条件の判定 -----------------------------------------------------------

const GATES = ["canEdit", "isAdmin"];
const unwrap = (e) => (ts.isParenthesizedExpression(e) ? unwrap(e.expression) : e);
/** `canEdit`・`canEdit && x`・`x && canEdit` のように、真なら必ず管理者になる式か。 */
function requiresAdmin(expr) {
  const e = unwrap(expr);
  if (ts.isIdentifier(e)) return GATES.includes(e.text);
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return requiresAdmin(e.left) || requiresAdmin(e.right);
  }
  return false;
}
/** `if (!canEdit) return …;` か。 */
const isEarlyReturn = (st) =>
  ts.isIfStatement(st) &&
  ts.isPrefixUnaryExpression(st.expression) &&
  st.expression.operator === ts.SyntaxKind.ExclamationToken &&
  requiresAdmin(st.expression.operand) &&
  (ts.isReturnStatement(st.thenStatement) ||
    (ts.isBlock(st.thenStatement) && st.thenStatement.statements.some(ts.isReturnStatement)));
/** 管理者のときだけ描かれる場所にあるか。 */
function isGated(node) {
  let child = node;
  for (let p = node.parent; p; child = p, p = p.parent) {
    if (
      ts.isBinaryExpression(p) &&
      p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      p.right === child &&
      requiresAdmin(p.left)
    ) {
      return true;
    }
    if (ts.isConditionalExpression(p) && p.whenTrue === child && requiresAdmin(p.condition)) return true;
    if (ts.isIfStatement(p) && p.thenStatement === child && requiresAdmin(p.expression)) return true;
    if (ts.isBlock(p) && p.statements.slice(0, p.statements.indexOf(child)).some(isEarlyReturn)) return true;
  }
  return false;
}
const tagOf = (n) =>
  ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n) ? n.tagName.getText() : null;

console.log("0. 見張りの対照");
{
  const sample = (jsx, before = "") =>
    parse("sample.tsx", `function A({ canEdit, open }) { ${before} return <div>${jsx}</div>; }`);
  const gated = (sf) => {
    let r = null;
    visit(sf, (n) => {
      if (tagOf(n) === "Pencil") r = isGated(n);
    });
    return r;
  };
  check("条件なしは「出ている」", gated(sample("<Pencil />")), false);
  check("別の条件だけは「出ている」", gated(sample("{open && <Pencil />}")), false);
  check("否定の条件は「出ている」", gated(sample("{!canEdit && <Pencil />}")), false);
  check("「または」の条件は「出ている」", gated(sample("{(canEdit || open) && <Pencil />}")), false);
  check("条件の外れた側は「出ている」", gated(sample("{canEdit ? null : <Pencil />}")), false);
  check("canEdit && は「隠れている」", gated(sample("{canEdit && <button><Pencil /></button>}")), true);
  check("ほかの条件と重ねても「隠れている」", gated(sample("{open && canEdit && <Pencil />}")), true);
  check("? : の当たる側は「隠れている」", gated(sample("{canEdit ? <Pencil /> : null}")), true);
  check("先に戻る形は「隠れている」", gated(sample("<Pencil />", "if (!canEdit) return null;")), true);
}

// ---- 1. 管理者だけの関数を使う部品 -----------------------------------------

/** export された関数と定数を [名前, 本体] で返す。 */
function exportsOf(sf) {
  const out = [];
  const exported = (n) => n.modifiers?.some((x) => x.kind === ts.SyntaxKind.ExportKeyword);
  sf.forEachChild((n) => {
    if (ts.isFunctionDeclaration(n) && n.name && exported(n)) out.push([n.name.text, n]);
    if (ts.isVariableStatement(n) && exported(n)) {
      for (const d of n.declarationList.declarations) {
        if (d.initializer && ts.isIdentifier(d.name)) out.push([d.name.text, d.initializer]);
      }
    }
  });
  return out;
}
const adminOnly = new Set();
for (const [file, sf] of sources) {
  if (!file.startsWith("src/lib/server/")) continue;
  for (const [name, body] of exportsOf(sf)) {
    if (name !== "assertAdminResult" && identifiers(body).has("assertAdminResult")) adminOnly.add(name);
  }
}
const direct = adminOnly.size;
// client の包み (管理者だけの関数を呼ぶ export)。包みの包みもあるので増えなくなるまで。
for (let grew = true; grew; ) {
  grew = false;
  for (const [file, sf] of sources) {
    if (!/^src\/lib\/[^/]*client[^/]*\.ts$/.test(file)) continue;
    for (const [name, body] of exportsOf(sf)) {
      if (adminOnly.has(name) || /^use[A-Z]/.test(name)) continue;
      if ([...identifiers(body)].some((id) => adminOnly.has(id))) {
        adminOnly.add(name);
        grew = true;
      }
    }
  }
}

/** 自分で権限を見ているとみなす名前。`selfOnly` はサーバーが返す「本人の分だけ」の印。 */
const LOOKS = [...GATES, "selfOnly"];
const blind = [];
for (const [file, sf] of sources) {
  if (!file.endsWith(".tsx")) continue;
  const ids = identifiers(sf);
  const uses = [...ids].filter((id) => adminOnly.has(id));
  if (uses.length === 0 || LOOKS.some((g) => ids.has(g))) continue;
  blind.push({ file, uses, components: exportsOf(sf).map(([n]) => n).filter((n) => /^[A-Z]/.test(n)) });
}

console.log("1. 管理者だけの関数を使う部品は、自分か使う側が権限を見る");
{
  /**
   * 使う側に条件の無い窓。中身は「開く相手」が入ったときだけ出るので、開く操作の側が
   * 全部条件の中にあることを確かめる ([窓, 使うファイル, [[開く操作のファイル, 関数]…]])。
   */
  const OPENED_BY = [
    [
      "ManualDayDialog",
      "src/app/(portal)/category/[slug]/logs/logs-view.tsx",
      [
        ["src/app/(portal)/category/[slug]/logs/logs-view.tsx", "openNewManual"],
        ["src/app/(portal)/category/[slug]/logs/logs-view.tsx", "draftFromManualDay"],
        ["src/components/portal/logs/day-row.tsx", "onEditManual"],
      ],
    ],
    [
      "OffsetDialog",
      "src/app/(portal)/category/[slug]/logs/logs-view.tsx",
      [["src/components/portal/logs/day-row.tsx", "onEditOffset"]],
    ],
  ];
  const usagesOf = (components) => {
    const out = [];
    for (const [file, sf] of sources) {
      visit(sf, (n) => {
        const tag = tagOf(n);
        if (tag && components.includes(tag)) out.push({ file, node: n, tag });
      });
    }
    return out;
  };
  /** 条件の外で使っている所。使う側も権限を見ない部品なら、その使われ方までたどる。 */
  const openUses = (entry, seen = []) => {
    const uses = usagesOf(entry.components);
    if (uses.length === 0) return [`${entry.file}: 使っている所が見つからない`];
    return uses.flatMap(({ file, node, tag }) => {
      if (isGated(node) || seen.includes(file)) return [];
      if (OPENED_BY.some(([c, f]) => c === tag && f === file)) return [];
      const parent = blind.find((b) => b.file === file);
      if (parent) return openUses(parent, [...seen, file]);
      return [`${file}:${lineOf(node)} <${tag}>`];
    });
  };
  check("管理者だけの関数を見つけている (100 を超える)", direct > 100, true);
  check("権限を見ない部品を見つけている (10 を超える)", blind.length > 10, true);
  for (const b of blind) check(`${b.file.split("/").pop()}: 使う側が条件の中で出す`, openUses(b), []);
  for (const [name, , openers] of OPENED_BY) {
    for (const [file, fn] of openers) {
      const calls = [];
      visit(sources.get(file), (n) => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === fn) {
          calls.push(isGated(n) ? "条件の中" : `条件なし ${lineOf(n)} 行`);
        }
      });
      check(`${name} を開く ${fn} は条件の中`, [...new Set(calls)], ["条件の中"]);
    }
  }
}

// ---- 2. 一覧の画面の編集の要素 ----------------------------------------------

const TABS = "src/app/(portal)/category/[slug]";
const LISTS = [
  "src/app/(portal)/category/category-list.tsx",
  `${TABS}/videos/videos-list.tsx`,
  `${TABS}/strategy/strategy-list.tsx`,
  `${TABS}/strategy/strategy-images-list.tsx`,
  `${TABS}/macros/macros-list.tsx`,
  `${TABS}/macros/waymarks-section.tsx`,
  "src/components/portal/recruitment-templates-popover-body.tsx",
];
/** 編集の印と、編集の窓。 */
const EDIT_TAGS = [
  "GripVertical",
  "Pencil",
  "Trash2",
  "Plus",
  "RefreshCw",
  "LinkCardMenu",
  "LinkFormDialog",
  "ImageFormDialog",
  "CategoryFormDialog",
  "EditDialog",
];
/** 管理者だけの関数は呼ばないが、編集の入口になる名前 (選択してまとめて消すモード)。 */
const EDIT_ENTRANCES = ["setSelectMode"];
const isFunctionLike = (e) =>
  ts.isArrowFunction(e) ||
  ts.isFunctionExpression(e) ||
  (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "useCallback");
const handlerAttrs = (n) =>
  n.attributes.properties.filter(
    (a) => ts.isJsxAttribute(a) && /^on[A-Z]/.test(a.name.getText()) && a.initializer,
  );
/**
 * 押すと管理者だけの関数に届く名前を、ファイルの中でたどって集める
 * (関数 → それを呼ぶ関数 → 同じファイルの部品に渡した `on…`)。
 */
function reachingNames(sf) {
  const names = new Set(
    [...identifiers(sf)].filter((id) => adminOnly.has(id) || EDIT_ENTRANCES.includes(id)),
  );
  const reaches = (node) => [...identifiers(node)].some((id) => names.has(id));
  const local = new Set();
  sf.forEachChild((n) => {
    if (ts.isFunctionDeclaration(n) && n.name) local.add(n.name.text);
    if (ts.isVariableStatement(n)) for (const d of n.declarationList.declarations) local.add(d.name.getText());
  });
  for (let size = -1; size !== names.size; ) {
    size = names.size;
    visit(sf, (n) => {
      if (ts.isFunctionDeclaration(n) && n.name && /^[a-z]/.test(n.name.text) && reaches(n)) names.add(n.name.text);
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        /^[a-z]/.test(n.name.text) &&
        n.initializer &&
        isFunctionLike(n.initializer) &&
        reaches(n.initializer)
      ) {
        names.add(n.name.text);
      }
      if (local.has(tagOf(n))) {
        for (const a of handlerAttrs(n)) if (reaches(a.initializer)) names.add(a.name.getText());
      }
    });
  }
  return { reaches, local };
}
/** `onX={canEdit ? … : undefined}` のように、受け口そのものが管理者のときだけか。 */
function isAdminHandler(attr) {
  const e = ts.isJsxExpression(attr.initializer) && attr.initializer.expression;
  return (
    !!e &&
    ts.isConditionalExpression(unwrap(e)) &&
    requiresAdmin(unwrap(e).condition) &&
    unwrap(e).whenFalse.getText() === "undefined"
  );
}
/** 条件の中にあるか。同じファイルの部品の中なら、その部品を使う所が全部条件の中かを見る。 */
function isHidden(node, sf, local, seen = []) {
  if (isGated(node)) return true;
  let owner = node;
  while (owner.parent && !ts.isSourceFile(owner.parent)) owner = owner.parent;
  const name = ts.isFunctionDeclaration(owner)
    ? owner.name?.text
    : ts.isVariableStatement(owner)
      ? owner.declarationList.declarations[0].name.getText()
      : null;
  if (!name || !local.has(name) || seen.includes(name)) return false;
  const uses = [];
  visit(sf, (n) => {
    if (tagOf(n) === name) uses.push(n);
  });
  return uses.length > 0 && uses.every((u) => isHidden(u, sf, local, [...seen, name]));
}
function editElements(sf) {
  const { reaches, local } = reachingNames(sf);
  const out = [];
  visit(sf, (n) => {
    const tag = tagOf(n);
    if (!tag) return;
    if (EDIT_TAGS.includes(tag)) out.push({ what: `<${tag}>`, node: n });
    // 並べ替えのつかむ所 (dnd-kit の受け口と、読み上げ用の属性を付けた要素)
    for (const a of n.attributes.properties) {
      if (ts.isJsxSpreadAttribute(a) && /listeners|attributes/i.test(a.expression.getText())) {
        out.push({ what: `<${tag} {...${a.expression.getText()}}>`, node: n });
      }
    }
    if (local.has(tag)) return; // 同じファイルの部品は、中で使う所を見る
    for (const a of handlerAttrs(n)) {
      if (a.name.getText() !== "onDragEnd" && reaches(a.initializer) && !isAdminHandler(a)) {
        out.push({ what: `<${tag} ${a.name.getText()}>`, node: n });
      }
    }
  });
  return out.map((x) => ({ ...x, hidden: isHidden(x.node, sf, local) }));
}

console.log("2. 一覧の画面の編集の要素は canEdit の条件の中");
for (const file of LISTS) {
  const sf = sources.get(file);
  const short = file.split("/").pop();
  const found = editElements(sf);
  if (list) for (const f of found) console.log(`    ${f.hidden ? "中" : "外"} ${short}:${lineOf(f.node)} ${f.what}`);
  check(`${short}: 編集の要素を見つけている`, found.length >= 3, true);
  check(
    `${short}: 条件の外に出ていない`,
    found.filter((f) => !f.hidden).map((f) => `${lineOf(f.node)} 行 ${f.what}`),
    [],
  );
  const drags = [];
  visit(sf, (n) => {
    if (tagOf(n) !== "DndContext") return;
    const attr = handlerAttrs(n).find((a) => a.name.getText() === "onDragEnd");
    drags.push(!!attr && isAdminHandler(attr));
  });
  check(`${short}: 並べ替えの受け口は canEdit のときだけ`, [...new Set(drags)], [true]);
}

console.log("3. ページと親が、読んだ権限を渡す");
{
  /** 部品に渡している属性の式。 */
  const passed = (file, tag, attr) => {
    const out = [];
    visit(sources.get(file), (n) => {
      if (tagOf(n) !== tag) return;
      const a = n.attributes.properties.find((x) => ts.isJsxAttribute(x) && x.name.getText() === attr);
      out.push(a?.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression.getText() : null);
    });
    return out;
  };
  for (const [file, tags] of [
    [`${TABS}/videos/page.tsx`, ["VideosList"]],
    [`${TABS}/strategy/page.tsx`, ["StrategyList", "StrategyImagesList"]],
    [`${TABS}/macros/page.tsx`, ["MacrosList"]],
  ]) {
    check(`${file.split("/").slice(-2).join("/")}: 権限を読む`, identifiers(sources.get(file)).has("getCurrentUserCanEdit"), true);
    for (const tag of tags) check(`<${tag}> に渡す`, passed(file, tag, "canEdit"), ["canEdit"]);
  }
  check(
    "予定のページの「募集」に渡す",
    passed("src/components/portal/schedule-page-body.tsx", "RecruitmentTemplatesButton", "canEdit"),
    ["isAdmin"],
  );
}

console.log("4. 設定のメンバー一覧は、どの欄だけを変えても保存できる");
{
  const sf = sources.get("src/components/portal/settings/native-members-section.tsx");
  let fields = [];
  let dirty = null;
  let save = null;
  visit(sf, (n) => {
    if (ts.isTypeAliasDeclaration(n) && n.name.text === "DraftMap") {
      visit(n.type, (x) => {
        if (ts.isPropertySignature(x)) fields.push(x.name.getText());
      });
    }
    if (ts.isVariableDeclaration(n) && n.name.getText() === "dirty") dirty = n.initializer;
    if (ts.isVariableDeclaration(n) && n.name.getText() === "onSaveRow") save = n.initializer;
  });
  /** `draft.<欄>` として読んでいる欄。 */
  const readsDraft = (node) => {
    const out = new Set();
    visit(node, (n) => {
      if (ts.isPropertyAccessExpression(n) && n.expression.getText() === "draft") out.add(n.name.text);
    });
    return out;
  };
  check("下書きの欄を見つけている", fields.length >= 7 && fields.includes("job"), true);
  check("「保存」を出す条件に全部の欄がある", fields.filter((f) => !readsDraft(dirty).has(f)), []);
  check("保存の中身に全部の欄がある", fields.filter((f) => !readsDraft(save).has(f)), []);
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
