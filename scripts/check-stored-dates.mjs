/**
 * 日付の扱いの検証 (2026-12-23、全体のスキャンの 9・16 番)。
 * 実行: `node scripts/check-stored-dates.mjs`
 *
 * 1. 自前作成式の開始の瞬間は、作った時の時刻 (`parsed_date`) ではなく、いまの
 *    開始時刻から組み立てる。以前は時刻を変えても、残り時間・「挑戦中」・
 *    カレンダーへの登録だけが古い時刻のままだった
 * 2. コンテンツの編集は、初クリアの日を変えたときだけ送る。以前は、別の項目を
 *    直して保存するたびに、時刻まで入っていた値が JST 0:00 に書き換わっていた
 * 3. 一覧のトロフィーは JST の暦日を渡す。UTC の日付だと、2 で 0:00 になった値が
 *    前の日になり「クリア動画が見つかりません」になっていた
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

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
/** 1 つの関数の宣言を、実物のファイルから切り出す。 */
function functionSource(file, name) {
  const src = read(file);
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const node = sf.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
  if (!node) throw new Error(`${file} に ${name} がありません`);
  return node.getText(sf).replace(/^export /, "");
}

const outDir = mkdtempSync(join(tmpdir(), "stored-dates-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/schedule/attendance-times.ts",
      "src/lib/jst-date.ts",
      "--outDir", outDir,
      "--rootDir", "src/lib",
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  // 拡張子なしの相対 import を Node で読める形にする。
  const jst = join(outDir, "jst-date.js");
  writeFileSync(jst, readFileSync(jst, "utf8").replace('"./app-timezone"', '"./app-timezone.js"'));

  const piece = (names, body) => {
    const file = join(outDir, `${names}.ts`);
    const js = ts.transpileModule(body, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    }).outputText;
    writeFileSync(file.replace(/\.ts$/, ".js"), js);
    return import(pathToFileURL(file.replace(/\.ts$/, ".js")).href);
  };

  console.log("1. 自前作成式の開始の瞬間");
  const { nativeSessionStart } = await piece(
    "native-start",
    `import { sessionStartUnixSeconds } from "./schedule/attendance-times.js";
${functionSource("src/lib/schedule/native-fetch.ts", "nativeSessionStart")}
export { nativeSessionStart };`,
  );
  const row = (over) => ({
    raw_date: "2026/12/10(木) 21:00~23:00",
    parsed_date: "2026-12-10T12:00:00+00:00",
    start_time: null,
    ...over,
  });
  const start = (over, def = "21:00") => nativeSessionStart(row(over), def).toISOString();
  check("変えていなければ今までと同じ", start({}), "2026-12-10T12:00:00.000Z");
  check("日ごとに 22:30 へ変えた", start({ start_time: "22:30" }), "2026-12-10T13:30:00.000Z");
  check("既定の時刻を 20:00 へ変えた (個別の時刻なし)", start({}, "20:00"), "2026-12-10T11:00:00.000Z");
  check("個別の時刻が既定より優先", start({ start_time: "22:30" }, "20:00"), "2026-12-10T13:30:00.000Z");
  check("日付をまたぐ時刻でも、予定の日は動かない", start({ start_time: "00:30" }), "2026-12-09T15:30:00.000Z");
  check("日付を読めない形は保存した値のまま", start({ raw_date: "未定", start_time: "22:30" }), "2026-12-10T12:00:00.000Z");
  check(
    "一覧の組み立てがこの関数を使う",
    /date: nativeSessionStart\(s, defaultStartTime\),/.test(read("src/lib/schedule/native-fetch.ts")),
    true,
  );

  console.log("2. コンテンツの編集の初クリアの日");
  const form = read("src/components/portal/category-form-dialog.tsx");
  const { isoToDateInput, dateInputToIso } = await piece(
    "first-clear",
    `import { jstMidnightIso, jstYmdString } from "./jst-date.js";
${functionSource("src/components/portal/category-form-dialog.tsx", "isoToDateInput")}
${functionSource("src/components/portal/category-form-dialog.tsx", "dateInputToIso")}
export { isoToDateInput, dateInputToIso };`,
  );
  // 実物の判定と patch の式をそのまま動かす。
  const cond = /const firstClearChanged =\s*([\s\S]*?);\n/.exec(form)?.[1] ?? "";
  const spread = /\.\.\.\((firstClearChanged[\s\S]*?: \{\})\),\n/.exec(form)?.[1] ?? "";
  check("判定と patch の式が見つかる", [cond.length > 0, spread.length > 0], [true, true]);
  const patchOf = (firstClearDate, firstClearAt) =>
    new Function(
      "firstClearDate", "category", "isoToDateInput", "dateInputToIso",
      `const firstClearChanged = ${cond}; return ${spread};`,
    )(firstClearDate, firstClearAt === undefined ? undefined : { firstClearAt }, isoToDateInput, dateInputToIso);
  const CLEAR = "2026-04-01T13:00:00+00:00"; // JST 22:00
  check("変えていなければ送らない (時刻が残る)", patchOf(isoToDateInput(CLEAR), CLEAR), {});
  check("空のままなら送らない (取り込みが入れた値を消さない)", patchOf("", null), {});
  check("別の日へ変えたら JST 0:00 で送る", patchOf("2026-04-02", CLEAR), { first_clear_at: "2026-04-01T15:00:00.000Z" });
  check("消したら null を送る", patchOf("", CLEAR), { first_clear_at: null });
  check("新規作成で入れたら送る", patchOf("2026-04-02", undefined), { first_clear_at: "2026-04-01T15:00:00.000Z" });
  check("新規作成で空なら送らない", patchOf("", undefined), {});

  console.log("3. 一覧のトロフィー");
  const list = read("src/app/(portal)/category/category-list.tsx");
  check(
    "JST の暦日で渡す",
    /const iso = jstYmdString\(new Date\(category\.firstClearAt!\)\);\s*router\.push\(\s*`\/category\/\$\{category\.slug\}\/videos\?focusDate=\$\{iso\}`/.test(list),
    true,
  );
  check("UTC の日付を切り出さない", /firstClearAt!?\.slice\(/.test(list), false);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n[check-stored-dates] ${failures} 件の失敗`);
  process.exit(1);
}
console.log("\n[check-stored-dates] すべて合格");
