/**
 * スマホ表示の修正 (2026-10-01 監査 U-2 / U-3 / U-8 / U-10) の検査。
 * 実行: `node scripts/check-tap-targets.mjs`
 *
 *   1. U-8: 16〜28px (`h-4 w-4` 〜 `h-7 w-7`。2026-12-08 RC-3 で 16 / 20px と
 *      テンプレート文字列で大きさを差し込む形を追加) のクリック要素は `tap-target`
 *      (タッチ端末でだけ当たり判定を 40px 四方に広げる) と position を持つ。
 *      新しく小さなボタンを足したときの付け忘れをここで止める
 *   2. U-8: globals.css の `.tap-target::after` が `(pointer: coarse)` の中だけ
 *      にあり、40px 四方の式であること (PC の見た目と当たり判定は変えない)
 *   3. U-2: ヘッダーの版数の日付は sm 以上だけ・折り返さない
 *   4. U-3: 練習ログのツールバーは折り返す
 *   5. U-10: 過去詳細表は md 未満で横スクロールの一言を出し、表そのものは残す
 *   6. 2026-12-21: 狭いスマホ (幅 360 以下) でページが横にはみ出さない。はみ出すと
 *      Android の Chrome は画面の基準の幅ごと広げ、幅を画面に合わせている設定の
 *      ダイアログも右へはみ出す。ヘッダーの列 (ロゴは縮められる・右の塊は縮めない・
 *      360 未満でアプリ名を隠す) と、列を指定しない grid に sm: などで列を足さない
 *   7. 2026-12-21: 表を包む横に送れる枠 (overflow-x-auto) は relative を持つ。表の中の
 *      読み上げ用の文字 (sr-only = absolute) は、基準が枠の外にあると枠で切られずに
 *      ページを横に広げる (TOP の過去日程の表で幅 360 → 627px)。TOP の過去日程の
 *      切り替えの「載せたら開く」はマウスのときだけ (指では閉じても出たまま残った)
 *   8. 2026-12-21 (L-26): タブの列が貼り付く・外れる瞬間に中身を跳ねさせない。ボタンを
 *      列へ移している間は元の場所の親の高さを保ち (動画のページで 79px 跳ねていた)、
 *      貼り付いてもタブの縦の余白を変えない (列が 38 → 34px に縮み 4px 跳ねていた)
 *   9. 2026-12-21: タッチ端末 (pointer: coarse) では背景の常時アニメ (drift・雪) を止める。
 *      background-position を動かすアニメで、何もしない 30 秒に主スレッドが約 6.4 秒
 *      動いていた (幅 360・CPU 4 倍遅くの模擬)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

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

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".tsx")) out.push(p);
  }
  return out;
}

const INTERACTIVE = new Set([
  "button",
  "a",
  "Link",
  "Button",
  "DropdownMenuTrigger",
  "PopoverTrigger",
  "DialogTrigger",
]);

// 小さな正方形の大きさ。2026-12-08 監査 RC-3: 16 / 20px (`h-4 w-4` / `h-5 w-5`)
// も対象にした (以前は 24 / 28px だけで、もっと小さいボタンが素通りしていた)。
const SMALL_SIZE = /\bh-([4-7]) w-\1\b/;
// クラスを変数に入れて差し込む形も拾うため、小さな大きさを含む変数の定義を
// 集める。2 つの形がある:
//   - `const triggerSizeClass = compact ? "h-4 w-4" : "h-5 w-5";` を
//     className={`... ${triggerSizeClass} ...`} とテンプレート文字列で使う
//   - `const triggerClass = updated\n ? "relative ... h-5 w-5 ..."\n : "...";` を
//     className={triggerClass} とそのまま渡す (定義が複数行にまたがる)
// 初期化式に JSX (`<`) や関数 (`=>`) を含むものは部品の定義なので除く。
const VAR_DEF = /\b(?:const|let)\s+(\w+)\s*=([^;]*?);/g;
// 例外の印。開きタグから大きさの行までのどこかに理由つきで書く
// (例: 密に並ぶ小箱で、広げると隣の箱の当たり判定を奪うもの)。
const EXEMPT = /tap-target 対象外: \S/;

console.log("1. 小さなクリック要素に tap-target");
{
  const missing = [];
  const unpositioned = [];
  const unknown = [];
  const exempted = [];
  let tagged = 0;
  for (const file of walk("src")) {
    const rel = relative(".", file).replace(/\\/g, "/");
    // CRLF でも行末の \r が判定に混ざらないように正規化する。
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const lines = text.split("\n");
    const sizeVars = new Map(); // 変数名 → 初期化式
    const defLines = new Set(); // 変数の定義が占める行 (使う側ではない)
    for (const m of text.matchAll(VAR_DEF)) {
      const init = m[2];
      if (!SMALL_SIZE.test(init) || init.includes("<") || init.includes("=>")) continue;
      sizeVars.set(m[1], init);
      const start = text.slice(0, m.index).split("\n").length - 1;
      const end = start + m[0].split("\n").length - 1;
      for (let k = start; k <= end; k++) defLines.add(k);
    }
    // 行が使っている小さな大きさの変数の初期化式 (無ければ空)
    const varInits = (line) =>
      [...sizeVars]
        .filter(([v]) => line.includes("${" + v + "}") || line.includes(`className={${v}}`))
        .map(([, init]) => init)
        .join(" ");
    lines.forEach((line, i) => {
      if (defLines.has(i)) return; // 変数の定義そのもの
      const inits = varInits(line);
      if (!SMALL_SIZE.test(line) && inits === "") return;
      // 要素の開きタグを 40 行まで遡って探す (className は属性の最後の方にあり、
      // 間に onClick の本体が挟まることがある)。開きタグは行頭の `<名前` に限る
      // (名前は数字を含みうる: `<Loader2` `<Trash2` などのアイコン)。
      let tag = null;
      let tagLine = i;
      let dragHandle = false;
      for (let j = i; j >= Math.max(0, i - 40); j--) {
        if (/\{\.\.\.listeners\}/.test(lines[j])) dragHandle = true;
        const m = /^<([A-Za-z][A-Za-z0-9.]*)(?=[\s>/]|$)/.exec(lines[j].trim());
        if (m) {
          tag = m[1];
          tagLine = j;
          break;
        }
      }
      // tap-target と position は、その行か、差し込んだ変数の初期化式にあればよい
      const classText = `${line} ${inits}`;
      const interactive = INTERACTIVE.has(tag) || dragHandle;
      if (!interactive) {
        // 付いているのに対話要素と判定できない = この検査の取りこぼし
        if (/\btap-target\b/.test(classText)) unknown.push(`${rel}:${i + 1} <${tag}>`);
        return;
      }
      if (lines.slice(tagLine, i + 1).some((l) => EXEMPT.test(l))) {
        exempted.push(`${rel}:${i + 1}`);
        return;
      }
      if (!/\btap-target\b/.test(classText)) {
        missing.push(`${rel}:${i + 1} <${tag}>`);
        return;
      }
      tagged += 1;
      if (!/\b(relative|absolute|fixed|sticky)\b/.test(classText)) {
        unpositioned.push(`${rel}:${i + 1}`);
      }
    });
  }
  console.log(`  (例外の印つき ${exempted.length} 件: ${exempted.join(", ") || "なし"})`);
  check("付け忘れ 0 件", missing, []);
  check("tap-target の要素は position を持つ", unpositioned, []);
  check("tap-target の要素はすべて対話要素と判定できる", unknown, []);
  check("付けた数 (2026-10-01 時点 46 箇所以上)", tagged >= 46, true);
}

console.log("2. globals.css の .tap-target");
{
  const css = readFileSync("src/app/globals.css", "utf8");
  const at = css.indexOf(".tap-target::after");
  const before = css.slice(0, at);
  const mediaOpen = before.lastIndexOf("@media (pointer: coarse)");
  const between = css.slice(mediaOpen, at);
  check("規則がある", at > 0, true);
  check("(pointer: coarse) の中にだけある", mediaOpen > 0 && !between.includes("}") , true);
  check(".tap-target の規則は 1 つだけ", (css.match(/\.tap-target/g) ?? []).length, 1);
  const rule = css.slice(at, css.indexOf("}", at));
  check("中心から 40px 四方", /inset:\s*min\(0px,\s*calc\(\(100% - 40px\) \/ 2\)\);/.test(rule), true);
  check("中身は空で絶対配置", /content:\s*"";/.test(rule) && /position:\s*absolute;/.test(rule), true);
}

console.log("3. U-2 ヘッダーの版数");
{
  const src = readFileSync("src/components/portal/site-header.tsx", "utf8");
  check("日付は sm 以上だけ", /<span className="hidden sm:inline">\{` \(\$\{APP_DATE\}\)`\}<\/span>/.test(src), true);
  check("版数は折り返さない", /<span className="whitespace-nowrap">\s*v\{APP_VERSION\}/.test(src), true);
}

console.log("4. U-3 練習ログのツールバー");
{
  const src = readFileSync("src/app/(portal)/category/[slug]/logs/logs-view.tsx", "utf8");
  // 2026-11-08: 「手動で記録」(manualButton) が並びに入った形も許す。
  check("3 つの並びは折り返す", /<span className="flex flex-wrap items-center justify-end gap-2">\s*\{difficultyButton\}\s*(?:\{manualButton\}\s*)?\{importButton\}\s*\{syncButton\}/.test(src), true);
  check("レポート 0 件の並びも折り返す", /<div className="flex flex-wrap justify-end gap-2">\s*(?:\{manualButton\}\s*)?\{importButton\}\s*\{syncButton\}/.test(src), true);
}

console.log("5. U-10 過去詳細表");
{
  const src = readFileSync("src/components/portal/schedule-list.tsx", "utf8");
  const at = src.indexOf("m.schedule.pastTableScrollHint");
  check("md 未満でだけ一言", at > 0 && /className="[^"]*\bmd:hidden"[^>]*>\s*\{$/.test(src.slice(0, at)), true);
  const after = src.slice(at, at + 1200);
  // 2026-10-05: 入れ物にメンバー列を詰めるフックの ref が付いた (`useFitMemberColumns`)。
  // 2026-12-21: 枠に relative を足した (7 番)。
  check("表は全幅で残す (md:block に限定しない)", /<div (?:ref=\{\w+\} )?className="(?:relative )?overflow-x-auto">\s*<table className="w-full min-w-\[640px\]/.test(after), true);
  const core = readFileSync("src/lib/i18n/dict/core.ts", "utf8");
  check("ja / en の文言", (core.match(/pastTableScrollHint:/g) ?? []).length, 2);
}

console.log("6. 狭いスマホの幅で横にはみ出さない (2026-12-21)");
{
  // 実測 (直す前): ヘッダーの列が 363px より縮まず、幅 360 で 3px・320 で 43px はみ出し、
  // 幅 344 で設定のダイアログの右端が 351 になった。動画の一覧は列の幅がカードの最小の幅
  // (URL の行を折り返さない幅、359px) に合わさり、幅 360 でページが 376px になった。
  const header = readFileSync("src/components/portal/site-header.tsx", "utf8").replace(/\r\n/g, "\n");
  check("ロゴのリンクは縮められる (min-w-0)", /<Link\s+href="\/"\s+className="[^"]*\bmin-w-0\b/.test(header), true);
  check("右のボタンの塊は縮めない (shrink-0)", /<div className="ml-auto flex shrink-0\b/.test(header), true);
  check("幅 360 未満ではアプリ名と版の札を隠す", /<div className="[^"]*\bmin-w-0\b[^"]*\bmax-\[359px\]:hidden">/.test(header), true);

  // 列を指定しない grid (= 列の幅が中身の最小の幅) に、sm: などで列を足すと、スマホの 1 列が
  // 中身の最小の幅より縮まない。grid-cols-1 (列の最小 0) を付ける。
  const bad = [];
  let gridStrings = 0;
  for (const file of walk("src")) {
    const rel = relative(".", file).replace(/\\/g, "/");
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/"([^"\n]*)"/g)) {
      const tokens = m[1].split(/\s+/);
      if (!tokens.includes("grid")) continue;
      gridStrings += 1;
      const responsive = tokens.some((t) => /^(sm|md|lg|xl|2xl):grid-cols-/.test(t));
      const base = tokens.some((t) => /^grid-cols-/.test(t));
      if (responsive && !base) bad.push(`${rel}:${text.slice(0, m.index).split("\n").length}`);
    }
  }
  check("grid の文字列を読めている (20 個以上)", gridStrings >= 20, true);
  check("列を指定しない grid に sm: などで列を足していない (grid-cols-1 を付ける)", bad, []);
  const videos = readFileSync("src/app/(portal)/category/[slug]/videos/videos-list.tsx", "utf8");
  check("動画の一覧は 2 つとも grid-cols-1", (videos.match(/<ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">/g) ?? []).length, 2);
}

console.log("7. 表を包む横に送れる枠と、過去日程の切り替え (2026-12-21)");
{
  // overflow-x-auto の className の後、5 行以内に <table が来るものを「表を包む枠」と見なす。
  const wrappers = [];
  const missing = [];
  for (const file of walk("src")) {
    const rel = relative(".", file).replace(/\\/g, "/");
    const lines = readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n");
    lines.forEach((line, i) => {
      const m = /className="([^"]*\boverflow-x-auto\b[^"]*)"/.exec(line);
      if (!m) return;
      if (!lines.slice(i + 1, i + 6).some((l) => /<table\b/.test(l))) return;
      wrappers.push(`${rel}:${i + 1}`);
      if (!m[1].split(/\s+/).includes("relative")) missing.push(`${rel}:${i + 1}`);
    });
  }
  check("表を包む横に送れる枠を読めている (5 つ以上)", wrappers.length >= 5, true);
  check("表を包む横に送れる枠は relative を持つ", missing, []);

  const body = readFileSync("src/components/portal/schedule-page-body.tsx", "utf8");
  const toggle = body.slice(body.indexOf("function ToggleButton("));
  check("切り替えは onMouseEnter / onMouseLeave を使わない", /onMouse(Enter|Leave)=/.test(toggle), false);
  check("載せたら開くはマウスのときだけ (2 か所)", (toggle.match(/e\.pointerType === "mouse"/g) ?? []).length, 2);
}

console.log("8. タブの列が貼り付く瞬間に中身を跳ねさせない (2026-12-21、L-26)");
{
  const slot = readFileSync("src/components/portal/action-slot.tsx", "utf8").replace(/\r\n/g, "\n");
  const hold = slot.slice(slot.indexOf("function useHoldParentHeight"), slot.indexOf("export function ActionSlot("));
  check("親の高さは移す前の描く前 (layout effect) に min-height へ入れる", /useLayoutEffect\(\(\) => \{[\s\S]*setProperty\("min-height"/.test(hold), true);
  check("移していない間の親の高さを ResizeObserver で覚える", /new ResizeObserver\(read\)/.test(hold), true);
  check("戻したら min-height を外す", /removeProperty\("min-height"\)/.test(hold), true);
  const action = slot.slice(slot.indexOf("export function ActionSlot("), slot.indexOf("export function MirrorActionSlot"));
  check("ActionSlot は移すときに親の高さを保つ", /useHoldParentHeight<HTMLSpanElement>\(target !== null\)/.test(action) && /<span ref=\{markerRef\} hidden aria-hidden \/>/.test(action), true);
  const main = slot.slice(slot.indexOf("export function MainActionSlot("));
  check("MainActionSlot も移すときに親の高さを保つ (印は sentinel)", /const sentinelRef = useHoldParentHeight<HTMLDivElement>\(moved\)/.test(main), true);
  const tabs = readFileSync("src/components/portal/sub-tabs.tsx", "utf8").replace(/\r\n/g, "\n");
  const cls = /stuck\s*\?\s*"([^"]*)"\s*:\s*"([^"]*)",\s*\n\s*active/.exec(tabs);
  const py = (s) => (s.match(/\bpy-[\w.]+/) ?? [null])[0];
  check("貼り付いてもタブの縦の余白は同じ (列の高さを変えない)", cls ? py(cls[1]) === py(cls[2]) && py(cls[1]) !== null : false, true);
}

console.log("9. タッチ端末では背景の常時アニメを止める (2026-12-21)");
{
  const css = readFileSync("src/app/globals.css", "utf8").replace(/\r\n/g, "\n");
  const at = css.indexOf("@media (pointer: coarse) {\n  .bg-grid-animate,");
  const block = at >= 0 ? css.slice(at, css.indexOf("\n}\n", at)) : "";
  check("pointer: coarse の節がある", at >= 0, true);
  check("背景の 2 つの層 (.bg-grid-animate・.bg-scanlines) を止める", /\.bg-grid-animate,\s*\.bg-scanlines\s*\{\s*animation: none !important;/.test(block), true);
  // テーマ別の常時アニメはどちらかの層に乗っている (乗っていないと止まらない)
  const themed = [...css.matchAll(/\n(\.dark\.theme-[\w-]+ [^{]+)\{[^}]*\banimation:\s*(?!none)[\w-]+[^;]*infinite/g)].map((m) => m[1].trim());
  const off = themed.filter((sel) => !/\.bg-grid-animate|\.bg-scanlines|\.bg-orbs|\.login-glow/.test(sel));
  check("テーマ別の常時アニメを読めている (1 つ以上)", themed.length >= 1, true);
  check("テーマ別の常時アニメは止める層に乗っている", off, []);
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
