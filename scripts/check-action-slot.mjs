/**
 * ページのアクションを sticky の nav へ移す仕組み (`src/components/portal/action-slot.tsx`)
 * の作りを固定する検証 (2026-12-15)。
 * 実行: `node scripts/check-action-slot.mjs`
 *
 * 本番で 2026-12-15 に、ページを開いた直後のエラー画面 (Minified React error #185
 * = Maximum update depth exceeded) が出た。スタックは「Suspense の境界を隠す処理 →
 * ref を外す → setState」で、アプリの中で ref に state の setter を渡していたのは
 * この仕組みの 2 か所 (`ref={ctx.setTarget}`) だけだった。React は境界を隠すたび・
 * 見せ直すたびに ref を呼ぶので、そこで state を書くと同期の更新が積み重なる。
 *
 * 直し方は「portal の先を state に持たない」。ここでは、その作りに戻らないことを見る。
 * 画面での動き (スクロールでボタンが nav へ移る) は、手元の画面で確かめた。
 */
import { readdirSync, readFileSync } from "node:fs";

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
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
/** コメントを落とす (説明の文に昔の書き方が出てくるので、コードだけを見る)。 */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const src = code(read("src/components/portal/action-slot.tsx"));

console.log("1. portal の先を state に持たない");
check("target の state が無い", /useState<HTMLElement \| null>/.test(src), false);
check("context に setTarget / target を出していない", /\bsetTarget\b|\btarget: HTMLElement/.test(src), false);
check("ref に context の関数を渡していない", /ref=\{ctx\./.test(src), false);
check("context の値が変わるのは stuck が変わったときだけ", /\(\) => \(\{ stuck, setStuck, getTarget, registerTarget \}\),\s*\[stuck, getTarget, registerTarget\],/.test(src), true);
check("getTarget / registerTarget は作り直さない (依存なしの useCallback)", (src.match(/useCallback\([\s\S]*?, \[\]\)/g) ?? []).length, 2);
check("target は ref に置く", /const targetRef = useRef<HTMLElement \| null>\(null\);[\s\S]{0,80}const getTarget = useCallback\(\(\) => targetRef\.current, \[\]\);/.test(src), true);

console.log("\n2. target の登録は passive effect (Suspense が隠しても消えない)");
{
  const at = src.indexOf("function SlotTarget(");
  const body = src.slice(at, src.indexOf("\n}\n", at));
  check("SlotTarget がある", at > 0, true);
  check("付いたら登録し、片付けで消す", /useEffect\(\(\) => \{\s*registerTarget\(elRef\.current\);\s*return \(\) => registerTarget\(null\);\s*\}, \[registerTarget\]\);/.test(body), true);
  check("div の ref は自分の useRef (関数を渡さない)", /return <div ref=\{elRef\} className=\{className\} \/>;/.test(body), true);
  check("SlotTarget は layout effect を使わない (隠すたびに片付けが走る)", /useLayoutEffect|useInsertionEffect/.test(body), false);
  // 2026-12-21 (L-26): 親の高さを保つ useHoldParentHeight だけは layout effect を使う
  // (描く前に min-height を入れないと中身が跳ねる)。中で触るのは親の style だけで、
  // target の登録・stuck・state は書かない (隠すたび・見せるたびに走っても更新は積み重ならない)。
  const layoutBlocks = [...src.matchAll(/useLayoutEffect\(\(\) => \{([\s\S]*?)\n  \}, \[/g)].map((m) => m[1]);
  check("layout effect は useHoldParentHeight の 1 つだけ", layoutBlocks.length === 1 && src.indexOf("useLayoutEffect(") > src.indexOf("function useHoldParentHeight") && src.indexOf("useLayoutEffect(") < src.indexOf("export function ActionSlot("), true);
  // `el.style.setProperty(` のようなメソッドの呼び出しは除く (直前が `.` のもの)
  check("layout effect で target の登録・stuck・state を書かない", layoutBlocks.some((b) => /registerTarget|setStuck|(?<!\.)\bset[A-Z]\w*\(/.test(b)), false);
  check("useInsertionEffect は使わない", /useInsertionEffect/.test(src), false);
  check("2 つの target がどちらも SlotTarget を使う", (src.match(/<SlotTarget registerTarget=\{ctx\.registerTarget\} className=\{className\} \/>/g) ?? []).length, 2);
}

console.log("\n3. 使う側は stuck のときだけ target を読む");
// 2026-12-21 (L-26): 元の場所の親の高さを保つため、印の span を常に置き、hooks を先に呼ぶ形にした。
check("ActionSlot", /const target = ctx\?\.stuck \? ctx\.getTarget\(\) : null;[\s\S]{0,200}<span ref=\{markerRef\} hidden aria-hidden \/>\s*\{target \? createPortal\(<>\{children\}<\/>, target\) : children\}/.test(src), true);
check("MirrorActionSlot", /const target = ctx\?\.stuck \? ctx\.getTarget\(\) : null;\s*if \(!target\) return null;\s*return createPortal\(<>\{children\}<\/>, target\);/.test(src), true);
check("MainActionSlot", /const target = ctx\.stuck \? ctx\.getTarget\(\) : null;\s*return \(\s*<>\s*<div ref=\{sentinelRef\} aria-hidden className="h-px" \/>\s*\{target \? createPortal\(<>\{children\}<\/>, target\) : children\}/.test(src), true);
check("createPortal は 3 か所", (src.match(/createPortal\(/g) ?? []).length, 3);

console.log("\n4. 隠れている間は、位置から stuck を判定しない");
{
  const guard = /if \(sentinel\.getClientRects\(\)\.length === 0\) return;\s*const top = sentinel\.getBoundingClientRect\(\)\.top;/;
  check("MainActionSlot の判定", guard.test(src), true);
  check("SubTabs の判定", guard.test(code(read("src/components/portal/sub-tabs.tsx"))), true);
}

console.log("\n5. アプリのどこにも、ref に state の setter を渡す書き方が無い");
{
  // `const [x, setX] = useState(...)` の setX を、そのまま `ref={setX}` / `ref={obj.setX}` に渡す形。
  const hits = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (/\.tsx$/.test(e.name)) {
        const s = code(read(p));
        const setters = new Set([...s.matchAll(/const \[\w+, (set[A-Z]\w*)\] = useState/g)].map((m) => m[1]));
        for (const m of s.matchAll(/ref=\{(?:\w+\.)?(set[A-Z]\w*)\}/g)) {
          if (setters.has(m[1]) || m[0].includes(".")) hits.push(`${p}: ${m[0]}`);
        }
      }
    }
  };
  walk("src");
  check("ref={setXxx} / ref={ctx.setXxx} が 0 件", hits, []);
  // 対照: この数え方が、以前の書き方を拾えること。
  const old = 'const [target, setTarget] = useState(null);\nreturn <div ref={ctx.setTarget} />;\nreturn <div ref={setTarget} />;';
  const oldSetters = new Set([...old.matchAll(/const \[\w+, (set[A-Z]\w*)\] = useState/g)].map((m) => m[1]));
  check("(対照) 以前の書き方 2 つを拾える", [...old.matchAll(/ref=\{(?:\w+\.)?(set[A-Z]\w*)\}/g)].filter((m) => oldSetters.has(m[1]) || m[0].includes(".")).length, 2);
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
