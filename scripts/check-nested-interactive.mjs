/**
 * 押せる要素の入れ子が無いことの検査 (2026-12-10)。
 * 実行: `node scripts/check-nested-interactive.mjs`
 *
 * ## 直した問題
 *
 * 動画のカードで、再生の `<button>` の中に「YouTube で開く」の `<a>` が入って
 * いた。HTML は押せる要素 (button / a) の中に押せる要素を入れることを認めて
 * いない。ブラウザは描くが、読み上げは中のリンクを 1 つの項目として読まず、
 * キーボードでも届きにくい。React も開発時に警告を出す。
 *
 * ## 見るもの
 *
 * `src` の .tsx を全部読み、JSX のタグの開きと閉じを数えて、押せる要素
 * (`<button>` `<a>` と、それを描く `<Button>` `<Link>`) の中に押せる要素が
 * **同じファイルの中で字面として**入っていないかを見る。
 *
 * ⚠ 見ないもの: 別の部品の中で入れ子になる形 (`<Button><Foo /></Button>` の
 *   `Foo` が `<a>` を描く)、属性に渡した JSX (`render={<a … />}`。Base UI は
 *   属性の要素を外側と 1 つに合わせるので入れ子にならない)。
 *
 * 数え方が壊れていないこと (入れ子を足すと落ちる・属性の中は見ない) は、
 * 下の「数え方の確かめ」で毎回確かめる。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** 押せる要素として数えるタグ名。 */
const INTERACTIVE = new Set(["button", "a", "Button", "Link"]);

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

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".tsx")) out.push(p.split("\\").join("/"));
  }
  return out;
}

/**
 * コメントを同じ長さの空白に置き換える (行番号と位置を保つ)。コメントの中の
 * 「<button> の中に <a>」のような説明をタグとして数えないため。
 * 行コメントは、行頭か空白の後の `//` だけ (文字列の中の `https://` を消さない)。
 */
function blankComments(src) {
  const blank = (m) => m.replace(/[^\n]/g, " ");
  return src
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[ \t])\/\/[^\n]*/gm, blank);
}

/**
 * 開きタグの終わり (`>`) の位置を返す。属性の中の `{…}` と文字列は読み飛ばす
 * (アロー関数の `=>` や、属性に渡した JSX の `>` で終わりと間違えない)。
 * 自分で閉じるタグ (`/>`) かどうかも返す。
 */
function tagEnd(src, from) {
  let depth = 0;
  let quote = null;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) {
      return { end: i, selfClosing: src[i - 1] === "/" };
    }
  }
  return null;
}

/** 1 ファイルぶんの入れ子を返す (`{ line, outer, inner }` の並び)。 */
function findNested(source) {
  const src = blankComments(source.replace(/\r\n/g, "\n"));
  const lineOf = (at) => src.slice(0, at).split("\n").length;
  const found = [];
  const stack = [];
  const tag = /<(\/?)(button|a|Button|Link)(?=[\s>/])/g;
  let m;
  while ((m = tag.exec(src)) !== null) {
    const [, closing, name] = m;
    if (!INTERACTIVE.has(name)) continue;
    if (closing) {
      // 対応する開きまで戻す (途中の閉じ忘れに引きずられない)。
      const at = stack.map((s) => s.name).lastIndexOf(name);
      if (at >= 0) stack.length = at;
      continue;
    }
    const end = tagEnd(src, m.index + m[0].length);
    if (!end) break;
    const line = lineOf(m.index);
    if (stack.length > 0) {
      const outer = stack[stack.length - 1];
      found.push({ line, outer: `<${outer.name}> (${outer.line} 行目)`, inner: `<${name}>` });
    }
    if (!end.selfClosing) stack.push({ name, line });
    // 属性の中 (render={<a … />} など) は数えない。
    tag.lastIndex = end.end + 1;
  }
  return found;
}

console.log("数え方の確かめ");
check(
  "button の中の a を見つける",
  findNested('<button type="button" onClick={() => go(1 > 0)}>\n  <a href="/x">x</a>\n</button>').map((f) => f.inner),
  ["<a>"],
);
check(
  "Button の中の Link を見つける",
  findNested("<Button>\n<Link href=\"/x\">x</Link>\n</Button>").map((f) => f.inner),
  ["<Link>"],
);
check(
  "兄弟に並べたものは数えない",
  findNested('<div>\n<button type="button">a</button>\n<a href="/x">x</a>\n</div>'),
  [],
);
check(
  "属性に渡した要素は数えない",
  findNested('<Button render={<a href="/x" />}>x</Button>\n<button type="button">y</button>'),
  [],
);
check(
  "自分で閉じるタグの後は外に戻る",
  findNested('<Button onClick={f} />\n<a href="/x">x</a>'),
  [],
);
check(
  "コメントの中の説明は数えない",
  findNested("// <button> の中に <a> を入れない\n{/* <button> <a> */}\n<a href=\"/x\">x</a>"),
  [],
);
check(
  "文字列の中の // は消さない (その後ろのタグを数える)",
  findNested('<button data-x="https://example.com">\n<a href="/x">x</a></button>').length,
  1,
);

console.log("\nsrc の .tsx");
const files = walk("src");
const nested = [];
for (const file of files) {
  for (const f of findNested(readFileSync(file, "utf8"))) {
    nested.push(`${file}:${f.line} ${f.outer} の中に ${f.inner}`);
  }
}
check("読んだファイルがある", files.length > 100, true);
check("押せる要素の入れ子が無い", nested, []);

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
