/**
 * 動画のタイトルから練習日を読む (src/lib/title-date.ts) の検証
 * (2026-12-08、全体精査 RD-1)。実行: `node scripts/check-title-date.mjs`
 *
 * ## なぜ要るのか
 *
 * 年の書かれていない日付 (「【12/31】」「12月30日」「【1230】」) は投稿日の年で
 * 補っていた。12/31 夜の練習を 1/1 に投稿すると **翌年の 12/31** になり、
 * TOP に付かず、初クリア日に 1 年先の日付が入って固定されていた。
 * 年なしの日付は前年・同年・翌年のうち投稿日に最も近い年にする、を契約として
 * 固定する。年が書かれた形は今までどおり。
 *
 * ⚠ tsc は `npx` 経由にしない (Windows で ENOENT / EINVAL になる)。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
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

const outDir = mkdtempSync(join(tmpdir(), "title-date-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc", "src/lib/title-date.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  const { extractDateFromTitle, titleDateToIso, suspectedLastYearTypo } = await import(
    pathToFileURL(join(outDir, "title-date.js")).href
  );
  const ymd = (y, m, d) => ({ y, m, d });

  console.log("年末・年始をまたぐ年なしの日付");
  check(
    "12/31 の練習を 1/1 に投稿 → 前年の 12/31",
    extractDateFromTitle("【12/31】零式4層 練習", ymd(2027, 1, 1)),
    ymd(2026, 12, 31),
  );
  check(
    "12月30日 を 1/2 に投稿 → 前年",
    extractDateFromTitle("12月30日 絶 P5", ymd(2027, 1, 2)),
    ymd(2026, 12, 30),
  );
  check(
    "【1230】 を 1/1 に投稿 → 前年",
    extractDateFromTitle("【1230】 練習", ymd(2027, 1, 1)),
    ymd(2026, 12, 30),
  );
  check(
    "1/2 の予定を 12/30 に投稿 → 翌年",
    extractDateFromTitle("1/2 練習", ymd(2026, 12, 30)),
    ymd(2027, 1, 2),
  );
  check(
    "titleDateToIso も前年 (22:00 JST)",
    titleDateToIso("【12/31】零式4層", ymd(2027, 1, 1)),
    "2026-12-31T13:00:00.000Z",
  );

  console.log("\n今までと同じ読み方");
  check("同じ年の普通の日付", extractDateFromTitle("4/1 練習", ymd(2026, 4, 2)), ymd(2026, 4, 1));
  check("数日後の投稿", extractDateFromTitle("4月1日 練習", ymd(2026, 4, 9)), ymd(2026, 4, 1));
  check(
    "年が書かれた形はヒントに関係なくそのまま",
    extractDateFromTitle("2026/12/31 練習", ymd(2027, 1, 1)),
    ymd(2026, 12, 31),
  );
  check("8 桁の形もそのまま", extractDateFromTitle("20261231", ymd(2027, 6, 1)), ymd(2026, 12, 31));
  check("ヒントが無ければ年なしは読まない", extractDateFromTitle("12/31 練習"), null);
  check("存在しない日は読まない", extractDateFromTitle("2/31 練習", ymd(2026, 3, 1)), null);
  check("うるう年の 2/29", extractDateFromTitle("2/29 練習", ymd(2028, 3, 1)), ymd(2028, 2, 29));
  check(
    "前後の年に無い 2/29 は 1 年先に飛ばさない",
    extractDateFromTitle("2/29 練習", ymd(2027, 3, 1)),
    null,
  );
  console.log("題名の年が 1 年前になっていそうな動画 (2026-12-23)");
  const typo = (title, ...days) => suspectedLastYearTypo(title, days);
  check("年明けに前の年を書いた (当日に投稿)", typo("【2026 01 05】零式4層", ymd(2027, 1, 5)), ymd(2026, 1, 5));
  check("7 日後の投稿まで", typo("2026/01/05 練習", ymd(2027, 1, 12)), ymd(2026, 1, 5));
  check("8 日後は当てない", typo("2026/01/05 練習", ymd(2027, 1, 13)), null);
  check("年を直した日付が投稿日より後なら当てない", typo("2026/01/05 練習", ymd(2027, 1, 4)), null);
  check("8 桁の形も", typo("20260105 練習", ymd(2027, 1, 6)), ymd(2026, 1, 5));
  check("投稿日が無くても、行を作った日で分かる", typo("2026/01/05 練習", ymd(2026, 1, 5), ymd(2027, 1, 6)), ymd(2026, 1, 5));
  check("正しい年には出さない", typo("2027/01/05 練習", ymd(2027, 1, 6)), null);
  check("年末の練習を年明けに投稿しても出さない", typo("2026/12/31 練習", ymd(2027, 1, 1)), null);
  check("年なしの題名には出さない", typo("1/5 練習", ymd(2027, 1, 6)), null);
  check("2 年前の動画には出さない", typo("2025/01/05 練習", ymd(2027, 1, 6)), null);
  check("2/29 は次の年に無いので出さない", typo("2028/02/29 練習", ymd(2029, 3, 1)), null);
  check("日付が無い題名・投稿日なし", [typo("練習", ymd(2027, 1, 6)), typo("2026/01/05 練習")], [null, null]);
  check("読み方そのものは変えない (書かれた年のまま)", extractDateFromTitle("2026/01/05 練習", ymd(2027, 1, 6)), ymd(2026, 1, 5));

  check("解像度の 1080/120 は日付にしない", extractDateFromTitle("1080/120 fps", ymd(2026, 4, 1)), null);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
