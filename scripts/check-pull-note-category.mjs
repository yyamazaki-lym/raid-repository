/**
 * ミス注釈のコンテンツを pull の付け替えに追従させる (2026-12-14、監査 RH-1) の検査。
 * 実行: `node scripts/check-pull-note-category.mjs`
 *
 *   1. 純関数 (src/lib/logs/pull-note-category.ts): ずれた注釈だけを、行き先の
 *      コンテンツごとにまとめる。pull が無い・pull が未分類・同じ値は動かさない
 *   2. 配線: pull のコンテンツを書き換える所 (割り当て・再分類・同期の後処理) が
 *      追従を呼ぶ。読み書きは service role。失敗しても投げない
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

/** `name(` で始まる関数の本体 (次の `export ` か末尾まで) を切り出す。 */
function bodyOf(src, name) {
  const start = src.indexOf(`export async function ${name}(`);
  if (start < 0) return "";
  const next = src.indexOf("\nexport ", start + 1);
  return src.slice(start, next < 0 ? src.length : next);
}

const outDir = mkdtempSync(join(tmpdir(), "pull-note-category-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/logs/pull-note-category.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  const pc = await import(pathToFileURL(join(outDir, "pull-note-category.js")).href);
  const plan = (notes, fights) =>
    [...pc.planPullNoteCategoryMoves(notes, fights).entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    );

  console.log("1. 純関数");
  const A = "cat-a";
  const B = "cat-b";
  const C = "cat-c";
  check(
    "ずれた注釈を行き先へ",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: A }],
      [{ report_code: "R1", fight_id: 3, category_id: B }],
    ),
    [[B, ["n1"]]],
  );
  check(
    "同じ値は動かさない",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: A }],
      [{ report_code: "R1", fight_id: 3, category_id: A }],
    ),
    [],
  );
  check(
    "pull が無い注釈は動かさない",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: A }],
      [{ report_code: "R1", fight_id: 4, category_id: B }],
    ),
    [],
  );
  check(
    "pull が未分類なら動かさない (帰属を失わせない)",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: A }],
      [{ report_code: "R1", fight_id: 3, category_id: null }],
    ),
    [],
  );
  check(
    "注釈が未分類で pull に分類があれば付ける",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: null }],
      [{ report_code: "R1", fight_id: 3, category_id: B }],
    ),
    [[B, ["n1"]]],
  );
  check(
    "同じ fight_id でもレポートが違えば別の pull",
    plan(
      [
        { id: "n1", report_code: "R1", fight_id: 3, category_id: A },
        { id: "n2", report_code: "R2", fight_id: 3, category_id: A },
      ],
      [
        { report_code: "R1", fight_id: 3, category_id: A },
        { report_code: "R2", fight_id: 3, category_id: B },
      ],
    ),
    [[B, ["n2"]]],
  );
  check(
    "混ざったレポート: 行き先ごとにまとめる",
    plan(
      [
        { id: "n1", report_code: "R1", fight_id: 1, category_id: A },
        { id: "n2", report_code: "R1", fight_id: 2, category_id: A },
        { id: "n3", report_code: "R1", fight_id: 2, category_id: A },
        { id: "n4", report_code: "R1", fight_id: 5, category_id: A },
      ],
      [
        { report_code: "R1", fight_id: 1, category_id: B },
        { report_code: "R1", fight_id: 2, category_id: C },
        { report_code: "R1", fight_id: 5, category_id: A },
      ],
    ),
    [
      [B, ["n1"]],
      [C, ["n2", "n3"]],
    ],
  );
  check(
    "fight_id が文字列で来ても突き合う",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: "7", category_id: A }],
      [{ report_code: "R1", fight_id: 7, category_id: B }],
    ),
    [[B, ["n1"]]],
  );
  check("注釈が無ければ空", plan([], [{ report_code: "R1", fight_id: 1, category_id: B }]), []);
  check(
    "数える",
    pc.countPullNoteMoves(
      new Map([
        [B, ["n1"]],
        [C, ["n2", "n3"]],
      ]),
    ),
    3,
  );
  check("分ける: 端数", pc.chunkOf([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  check("分ける: 空", pc.chunkOf([], 3), []);
  check("分ける: 0 以下の大きさでも止まらない", pc.chunkOf([1, 2], 0), [[1], [2]]);

  console.log("2. 配線");
  const sync = read("src/lib/server/pull-note-category-sync.ts");
  check("追従: server だけ", sync.startsWith('import "server-only";'), true);
  check(
    "追従: service role で読み書きする",
    sync.includes("createSupabaseServiceRoleClient()") && !sync.includes("createClient("),
    true,
  );
  check(
    "追従: 純関数で決める",
    sync.includes("planPullNoteCategoryMoves(notes, fights)"),
    true,
  );
  check(
    "追従: 書くのは category_id の 1 列だけ",
    (sync.match(/\.update\(/g) ?? []).length === 1 &&
      sync.includes(".update({ category_id: categoryId })"),
    true,
  );
  check("追従: 消さない・足さない", /\.(delete|insert|upsert)\(/.test(sync), false);
  check(
    "追従: 失敗しても投げない",
    sync.includes("} catch (e) {") && !/\bthrow\b/.test(sync),
    true,
  );

  const actions = read("src/lib/server/fflogs-fights-actions.ts");
  check(
    "割り当て: 貼ったレポートの注釈を追従させる",
    bodyOf(actions, "assignFflogsReportsToCategoryAction").includes(
      "await realignPullNoteCategories(codes)",
    ),
    true,
  );
  check(
    "再分類: 貼ったレポートの注釈を追従させる",
    bodyOf(actions, "recategorizeFflogsReportsAction").includes(
      "await realignPullNoteCategories(codes)",
    ),
    true,
  );
  for (const name of ["assignFflogsReportsToCategoryAction", "recategorizeFflogsReportsAction"]) {
    const body = bodyOf(actions, name);
    check(
      `${name}: 追従は admin の確認と pull の更新の後`,
      body.indexOf("assertAdminResult()") >= 0 &&
        body.indexOf("assertAdminResult()") < body.indexOf(".update({ category_id") &&
        body.indexOf(".update({ category_id") < body.indexOf("realignPullNoteCategories("),
      true,
    );
  }
  const fights = read("src/lib/server/fflogs-fights.ts");
  check(
    "同期: 後処理で追従させる (レポートを指定しない)",
    fights.includes("await realignPullNoteCategories()"),
    true,
  );
  check(
    "同期: 追従は、未分類の決め直しの後",
    fights.indexOf("re-attribution failed") >= 0 &&
      fights.indexOf("re-attribution failed") < fights.indexOf("await realignPullNoteCategories()"),
    true,
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
