/**
 * コンテンツ分類器 (src/lib/content-groups.ts) の検証 (2026-09-06)。
 * 実行: `node scripts/check-content-groups.mjs`
 *
 * 絶竜詩戦争のカテゴリ名が分類できず FFLogs の英語 zone 名と突き合わせられ
 * なかった件の再発防止。カテゴリ名 (日本語) と FFLogs zone 名 (英語) が
 * 同じグループに落ちることを、絶 / 零式の代表例で確認する。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SRC = "src/lib/content-groups.ts";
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

const outDir = mkdtempSync(join(tmpdir(), "content-groups-check-"));
try {
  execFileSync(
    process.execPath,
    ["node_modules/typescript/bin/tsc", SRC, "--outDir", outDir, "--target", "es2022", "--module", "es2022", "--moduleResolution", "bundler", "--strict"],
    { stdio: "inherit" },
  );
  const m = await import(pathToFileURL(join(outDir, "content-groups.js")).href);
  const g = (t) => [...m.findContentGroups(t)].sort();

  console.log("\n[カテゴリ名 (日本語) と FFLogs zone 名 (英語) が同じグループ]");
  const pairs = [
    ["絶竜詩戦争", "Dragonsong's Reprise (Ultimate)"],
    ["絶竜詩", "Dragonsong's Reprise"],
    ["絶アレキサンダー討滅戦", "The Epic of Alexander (Ultimate)"],
    ["絶バハムート討滅戦", "The Unending Coil of Bahamut (Ultimate)"],
    ["絶アルテマウェポン破壊作戦", "The Weapon's Refrain (Ultimate)"],
    ["絶オメガ検証戦", "The Omega Protocol (Ultimate)"],
    ["絶もうひとつの未来", "Futures Rewritten (Ultimate)"],
    ["至天の座アルカディア零式：ヘビー級", "AAC Heavyweight M9-M12 (Savage)"],
    ["至天の座アルカディア零式：ライトヘビー級", "AAC Light-heavyweight M1-M4 (Savage)"],
    ["至天の座アルカディア零式：クルーザー級", "AAC Cruiserweight M5-M8 (Savage)"],
    ["万魔殿パンデモニウム零式:辺獄編", "Asphodelos"],
    ["万魔殿パンデモニウム零式:煉獄編", "Abyssos"],
    ["万魔殿パンデモニウム零式:天獄編", "Anabaseios"],
  ];
  for (const [ja, en] of pairs) {
    const a = g(ja), b = g(en);
    check(`${ja} ⇔ ${en}`, a.length === 1 && a[0] === b[0], true);
  }

  console.log("\n[絶判定]");
  check("絶竜詩戦争 は絶", m.isUltimateContent("絶竜詩戦争"), true);
  check("Dragonsong's Reprise は絶", m.isUltimateContent("Dragonsong's Reprise (Ultimate)"), true);
  check("ヘビー級は絶ではない", m.isUltimateContent("至天の座アルカディア零式：ヘビー級"), false);

  console.log("\n[混同しない]");
  check("ライトヘビー級 は LH のみ", g("至天の座アルカディア：ライトヘビー級"), [10]);
  check("分類不能は空", g("Day 5 練習"), []);

  // 2026-12-25: 2 つのコンテンツを書いた題名 (本番の実例)。「煉獄零式」を知らないと
  // 「絶竜詩だけの動画」になり、煉獄編の「クリアまで」から外れていた。
  console.log("\n[題名の略し方・2 つ書いた題名]");
  check("辺獄零式 / 煉獄零式 / 天獄零式", ["【辺獄零式】4層クリア回", "【煉獄零式】1層れんしゅう", "天獄零式 消化"].map(g), [[7], [8], [9]]);
  // 2026-12-29: ほかの 2 つの階級は略称で分かるのに、ヘビー級だけ M9S〜M12S を知らなかった。
  check("M1S〜M12S", ["M1S", "M4S", "M5S 練習", "M8S", "M9S", "2026 12 20 M10S", "m11s", "M12S クリア"].map(g), [[10], [10], [11], [11], [12], [12], [12], [12]]);
  const MIXED = "煉獄零式2層＋絶竜詩42日目　2022 09 12";
  check(
    "2 つ書いた題名は、どちらのコンテンツの動画でもある (ほかのコンテンツではない)",
    ["万魔殿パンデモニウム零式:煉獄編", "絶竜詩戦争", "万魔殿パンデモニウム零式:辺獄編"].map((c) => m.videoBelongsToCategory(MIXED, c)),
    [true, true, false],
  );

  // 2026-12-29: 2 つ書いた題名のうち、そのコンテンツのことを書いた所だけを取り出す
  // (「クリア」が、書いてある両方のコンテンツのものになっていた)。
  console.log("\n[2 つ書いた題名の、このコンテンツのことを書いた所]");
  const [ANA, DSR, ABY, TEA] = ["万魔殿パンデモニウム零式:天獄編", "絶竜詩戦争", "万魔殿パンデモニウム零式:煉獄編", "絶アレキサンダー討滅戦"];
  // 切った所の記号は前の側に残る (判定には効かない)。記号と空白は 1 つの空白にそろえて比べる。
  const parts = (title, ...names) => names.map((n) => m.titlePartForCategory(title, n).replace(/[＋+、\s]+/g, " ").trim());
  check("「＋」で切る (全角・半角)", [parts("天獄零式4層クリア＋絶竜詩42日目", ANA, DSR), parts("絶竜詩42日目+天獄零式4層クリア", ANA, DSR)], [["天獄零式4層クリア", "絶竜詩42日目"], ["天獄零式4層クリア", "絶竜詩42日目"]]);
  check("  └ 名前の前に語があっても、「＋」の向こうの分は混ざらない", parts("天獄零式4層消化＋初クリア絶竜詩", ANA, DSR), ["天獄零式4層消化", "初クリア絶竜詩"]);
  check("  └ 「＋」がいくつもあれば、次の名前にいちばん近い所で切る", parts("天獄零式3層＋4層クリア＋絶竜詩", ANA, DSR), ["天獄零式3層 4層クリア", "絶竜詩"]);
  check("「＋」が無ければ、ほかの区切りか、次の名前の手前で切る", [parts("天獄零式4層消化、初クリア絶竜詩", ANA, DSR), parts("天獄零式4層クリア 絶竜詩42日目", ANA, DSR)], [["天獄零式4層消化", "初クリア絶竜詩"], ["天獄零式4層クリア", "絶竜詩42日目"]]);
  check("最初の名前より前は、最初のコンテンツに入れる", parts("【2023 08 31】初クリア 天獄零式＋絶竜詩", ANA, DSR), ["【2023 08 31】初クリア 天獄零式", "絶竜詩"]);
  check("同じコンテンツが 2 回出てきたら、両方を合わせる", parts("天獄零式3層＋絶竜詩練習＋天獄零式4層クリア", ANA, DSR), ["天獄零式3層 天獄零式4層クリア", "絶竜詩練習"]);
  const WHOLE = ["天獄零式4層クリア", "【極暗闇】クリア", "4層クリア", "天獄零式 4層クリア team A", "天獄零式4層クリア 3m10s"];
  check("コンテンツが 1 つだけ・無い題名は全体 (`team` や `3m10s` を、別のコンテンツと読まない)", WHOLE.map((t) => m.titlePartForCategory(t, ANA)), WHOLE);
  const BOTH = "天獄零式4層クリア＋絶竜詩42日目";
  check("このコンテンツの名前が無い・コンテンツの名前が分からないときも全体", [ABY, TEA, "極暗闇の雲", null].map((n) => m.titlePartForCategory(BOTH, n)), [BOTH, BOTH, BOTH, BOTH]);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
