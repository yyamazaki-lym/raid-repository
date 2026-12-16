/**
 * 軽減表カードの抽出ロジック検証 (2026-08-30)。
 * 実行: `node scripts/check-mitigation-cards.mjs`
 *
 * チェックボックス列の抽出は「担当者の列を奪わない」ことが要点 (奪うと
 * 「MT: 堅陣」の表示が消える) なので、そこを重点的に検証する。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`); }
}
const outDir = mkdtempSync(join(tmpdir(), "mit-"));
try {
  // sheet-csv は mitigation-terms を import するので両方コンパイルする。
  // tsc は相対 import に拡張子を付けない (bundler 前提) が、Node の ESM は
  // 拡張子必須なので出力後に補う。
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/sheet-csv.ts",
      "src/lib/mitigation-terms.ts",
      "--outDir",
      outDir,
      "--target",
      "es2022",
      "--module",
      "es2022",
      "--moduleResolution",
      "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  for (const f of ["sheet-csv.js", "mitigation-terms.js"]) {
    const path = join(outDir, f);
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace(
        /from "(\.\/[^"]+?)"/g,
        (m, spec) => (spec.endsWith(".js") ? m : `from "${spec}.js"`),
      ),
    );
  }
  const mod = await import(pathToFileURL(join(outDir, "sheet-csv.js")).href);

  const table = {
    headers: ["Phase","Time","Action","Damage","軽減率","最終ダメージ","MT","H1","堅陣","士気","",""],
    rows: [
      ["", "00:16","アルカディアン・フレイム","370,000","8.41","149,960","堅陣","医術","TRUE","FALSE","TRUE","FALSE"],
      ["", "00:20","AA","105,000","0","105,000","","","FALSE","FALSE","FALSE","FALSE"],
      ["", "00:28","レプリケーション","0","0","0","","士気","FALSE","TRUE","FALSE","TRUE"],
      ["", "", "", "", "", "", "", "", "", "", "牽制", "ブレス"],
    ],
  };
  const cols = table.headers.map((_, i) => i).slice(1);
  const rows = mod.buildSheetCardRows(table, cols, { mitigation: true });

  console.log("\n[チェック列の抽出]");
  const flame = rows.find((r) => r.heading.includes("アルカディアン"));
  check("見出しに時刻+技名", flame.heading, "00:16 アルカディアン・フレイム");
  check("ON の列だけ拾う", flame.checks.map((c) => c.label), ["堅陣", "牽制"]);
  const rep = rows.find((r) => r.heading.includes("レプリケーション"));
  check("行ごとに ON が変わる", rep.checks.map((c) => c.label), ["士気", "ブレス"]);

  console.log("\n[担当列を奪わない]");
  check(
    "MT/H1 の担当セルは cells に残る",
    flame.cells.map((c) => `${c.label}:${c.value}`),
    ["MT:堅陣", "H1:医術"],
  );
  check(
    "チェック列は cells に出さない",
    flame.cells.some((c) => c.value === "TRUE"),
    false,
  );

  console.log("\n[見出しが空の列はラベル候補で補う]");
  check(
    "空見出しの列は列内の非 boolean 値をラベルに",
    flame.checks.map((c) => c.label).includes("牽制"),
    true,
  );

  console.log("\n[列名の手動登録]");
  // アイコン見出し = CSV に文字が無く、値も TRUE/FALSE だけの列。
  // 自動では名前が付かないので、手動登録があるときだけ拾う。
  const iconTable = {
    headers: ["Time", "Action", "Damage", "", ""],
    rows: [
      ["00:16", "フィクサー", "400,000", "TRUE", "FALSE"],
      ["00:41", "リーサル", "800,000", "FALSE", "TRUE"],
    ],
  };
  const iconCols = iconTable.headers.map((_, i) => i).slice(1);
  const noLabels = mod.buildSheetCardRows(iconTable, iconCols, { mitigation: true });
  check(
    "名前が無ければアイコン列は出さない",
    noLabels[0].checks ?? [],
    [],
  );
  const withLabels = mod.buildSheetCardRows(iconTable, iconCols, {
    mitigation: true,
    columnLabels: { 3: "堅陣", 4: "士気" },
  });
  check(
    "登録した名前で表示する",
    withLabels[0].checks.map((c) => c.label),
    ["堅陣"],
  );
  check(
    "行ごとに ON の列が変わる",
    withLabels[1].checks.map((c) => c.label),
    ["士気"],
  );

  console.log("\n[列の診断]");
  const diag = mod.diagnoseSheetColumns(iconTable);
  check("列記号", diag.map((d) => d.letter), ["A", "B", "C", "D", "E"]);
  check(
    "アイコン列はチェックと判定",
    diag.filter((d) => d.role === "check").map((d) => d.letter),
    ["D", "E"],
  );
  check("ダメージ列を判定", diag[2].role, "damage");
  check("ON 数を数える", diag[3].checkedCount, 1);
  check("27 列目は AB", mod.columnLetter(27), "AB");

  console.log("\n[列の正体を特定する手がかり]");
  // アイコン列は CSV に文字が無く自動では正体が分からない。代わりに
  // 「どの攻撃でチェックされているか」を出して人が特定できるようにする。
  const iconOnly = {
    headers: ["Time", "Action", "Type", "", ""],
    rows: [
      ["00:16", "キング・オブ・アルカディア", "Magic", "TRUE", "TRUE"],
      ["00:41", "ウェポンアサルト", "Physical", "TRUE", "FALSE"],
      ["01:01", "コメットレイン", "Magic", "FALSE", "TRUE"],
    ],
  };
  const iconDiag = mod.diagnoseSheetColumns(iconOnly);
  const colD = iconDiag.find((d) => d.letter === "D");
  check("チェック列と判定", colD.role, "check");
  check(
    "チェックされている攻撃名を添える",
    colD.checkedOn,
    ["キング・オブ・アルカディア", "ウェポンアサルト"],
  );
  const colE = iconDiag.find((d) => d.letter === "E");
  check(
    "列ごとに違う攻撃が並ぶ",
    colE.checkedOn,
    ["キング・オブ・アルカディア", "コメットレイン"],
  );
  check(
    "攻撃名の列自体はチェック扱いしない",
    iconDiag.find((d) => d.letter === "B").role,
    "text",
  );

  console.log("\n[数値サマリのラベル]");
  // 実機報告「軽減率が 2 つ存在して分かりにくい」: ラベルはシートの
  // 実際の列見出しを使う (種別名を出すと同名が並ぶ)。
  const twoRates = {
    headers: ["Time", "Damage", "軽減率", "被ダメージ", "最終ダメージ"],
    rows: [["00:16", "400,000", "0.62", "249,318", "249,318"]],
  };
  const rateRows = mod.buildSheetCardRows(
    twoRates,
    twoRates.headers.map((_, i) => i).slice(1),
    { mitigation: true },
  );
  check(
    // 定型語 (Damage) は日本語化されるが、区別できる名前であることが要点。
    "ラベルはシートの列見出し (定型語は日本語化)",
    rateRows[0].stats.map((s) => s.label),
    ["ダメージ", "被ダメージ", "軽減率", "最終ダメージ"],
  );
  check(
    "同じラベル+同じ値は畳む",
    rateRows[0].stats.filter((s) => s.value === "249,318").length,
    2,
  );

  console.log("\n[アビリティ名の行 (26 行目相当) を見出しに使う]");
  // 実シートは「見出し行 = アイコン (CSV では空)」「次の行 = アビリティ名」
  // という 2 段組み。名前の段を検出して見出しの代わりに使う。
  const twoTier = {
    headers: ["Time", "Action", "Type", "", "", ""],
    rows: [
      ["", "", "", "堅陣", "士気", "牽制"],
      ["00:16", "フィクサー", "Magic", "TRUE", "FALSE", "TRUE"],
      ["00:41", "リーサル", "Physical", "FALSE", "TRUE", "FALSE"],
    ],
  };
  const twoTierRows = mod.buildSheetCardRows(
    twoTier,
    twoTier.headers.map((_, i) => i).slice(1),
    { mitigation: true },
  );
  check("名前の行はカードにしない", twoTierRows.length, 2);
  check(
    "名前の行から見出しを取る",
    twoTierRows[0].checks.map((c) => c.label),
    ["堅陣", "牽制"],
  );
  check(
    "行ごとに ON が変わる",
    twoTierRows[1].checks.map((c) => c.label),
    ["士気"],
  );

  console.log("\n[真偽値をラベルにしない]");
  // 2026-08-31 実機: 「名前の行」に TRUE/FALSE が残っている列があり、
  // その値をそのままラベルにして `✓ FALSE` というチップが並んでいた。
  const boolLabel = {
    headers: ["Time", "Action", "Type", "", "", "", ""],
    rows: [
      // 名前の行。4 列目は名前が無く FALSE が残っている。
      ["", "", "", "堅陣", "FALSE", "牽制", "0.85"],
      ["00:16", "フィクサー", "Magic", "TRUE", "TRUE", "TRUE", "TRUE"],
    ],
  };
  const boolRows = mod.buildSheetCardRows(
    boolLabel,
    boolLabel.headers.map((_, i) => i).slice(1),
    { mitigation: true },
  );
  check(
    "FALSE や数値はラベルにしない",
    boolRows[0].checks.map((c) => c.label),
    ["堅陣", "牽制"],
  );

  // 手動登録に誤って FALSE が入っていても出さない
  // (誤った自動判定を保存してしまった層の救済)。
  const manualBad = mod.buildSheetCardRows(
    boolLabel,
    boolLabel.headers.map((_, i) => i).slice(1),
    { mitigation: true, columnLabels: { 4: "FALSE", 5: "アドル" } },
  );
  check(
    "手動登録の FALSE も弾く",
    manualBad[0].checks.map((c) => c.label),
    ["堅陣", "アドル"],
  );

  console.log("\n[英語の日本語化]");
  const en = {
    headers: ["Time", "Action", "Type", "Damage", "Calculate Mitigation"],
    rows: [["00:16", "Fixer", "Magic", "400,000", "0.62"]],
  };
  const enRows = mod.buildSheetCardRows(
    en,
    en.headers.map((_, i) => i).slice(1),
    { mitigation: true },
  );
  check(
    "定型語の見出しは日本語に",
    enRows[0].stats.map((s) => s.label),
    ["ダメージ", "軽減計算"],
  );
  check(
    "種別の値も日本語に (Type: Magic → 種別: 魔法)",
    enRows[0].cells.map((c) => `${c.label}:${c.value}`),
    ["種別:魔法"],
  );
  check(
    "技名は英語のままにする (勝手に訳さない)",
    enRows[0].heading.includes("Fixer"),
    true,
  );

  console.log("\n[AA と数値サマリ]");
  check("AA 行は出さない", rows.some((r) => r.heading.includes("AA")), false);
  check(
    "ダメージ→軽減率→最終の順",
    flame.stats.map((s) => s.kind),
    ["damage", "rate", "final"],
  );

  // UI-5 (2026-09-08): iframe 側にも層タブを効かせるための gid 差し替え。
  // 判定できない URL を組み替えると、いま動いている埋め込みを壊すので
  // 「素通し」の条件を重点的に見る。
  console.log("\n[iframe URL の gid 差し替え]");
  const PUB = "https://docs.google.com/spreadsheets/d/e/2PACX-abc/pubhtml?gid=0&single=true";
  const EDIT = "https://docs.google.com/spreadsheets/d/1a2b3c4d5e6f7g8h9i/edit#gid=0";
  check(
    "published 形は ?gid= を差し替える",
    mod.toSheetEmbedUrl(PUB, "123"),
    "https://docs.google.com/spreadsheets/d/e/2PACX-abc/pubhtml?gid=123&single=true",
  );
  check(
    "published 形は single=true を必ず付ける (Google 側のタブバーと二重にしない)",
    mod.toSheetEmbedUrl(
      "https://docs.google.com/spreadsheets/d/e/2PACX-abc/pubhtml",
      "7",
    ).includes("single=true"),
    true,
  );
  check(
    "共有形は #gid= を差し替える",
    mod.toSheetEmbedUrl(EDIT, "456"),
    "https://docs.google.com/spreadsheets/d/1a2b3c4d5e6f7g8h9i/edit#gid=456",
  );
  check("gid 未指定は素通し", mod.toSheetEmbedUrl(EDIT, null), EDIT);
  check("gid が空文字なら素通し", mod.toSheetEmbedUrl(EDIT, ""), EDIT);
  check("数字でない gid は素通し", mod.toSheetEmbedUrl(EDIT, "1; DROP"), EDIT);
  check(
    "docs.google.com 以外は素通し",
    mod.toSheetEmbedUrl("https://example.com/sheet?gid=0", "9"),
    "https://example.com/sheet?gid=0",
  );
  check(
    "URL として壊れていても素通し",
    mod.toSheetEmbedUrl("not a url", "9"),
    "not a url",
  );
  check("null は null", mod.toSheetEmbedUrl(null, "9"), null);
  check(
    "CSV 側の gid 上書きと同じワークシートを指す",
    mod.extractSheetGid(mod.toSheetEmbedUrl(PUB, "123")),
    "123",
  );

  // 2026-12-16 (予習モード): シートの時刻を秒に直す・カードの行の元の行番号。
  console.log("\n[時刻の読み方 (予習モード)]");
  check(
    "m:ss / mm:ss / h:mm:ss / 小数",
    ["0:16", "00:16", "12:34", "1:02:03", "0:16.5", "103:20"].map(mod.parseTimelineSeconds),
    [16, 16, 754, 3723, 16.5, 6200],
  );
  check(
    "全角の数字・コロン",
    mod.parseTimelineSeconds("１：２３"),
    83,
  );
  check(
    "後ろに続く文字は先頭の時刻だけ読む",
    ["0:16〜0:20", "0:16 (散開)", "0:16-0:20", "0:16（頭割り）"].map(mod.parseTimelineSeconds),
    [16, 16, 16, 16],
  );
  check(
    "時刻の形でないものは null (数値・1 桁の秒・60 秒以上・文字が続く)",
    ["16", "1:2", "0:60", "0:16abc", "", "P1", "1,000", "12:34:56:78"].map(mod.parseTimelineSeconds),
    [null, null, null, null, null, null, null, null],
  );
  check(
    "カードの行に元の行番号と秒 (時刻の列から。AA の行 1 と名前の行 3 はカードにならない)",
    rows.map((r) => [r.rowIndex, r.seconds]),
    [[0, 16], [2, 28]],
  );
  {
    // 時刻の列が無いシートは、見出しの先頭の時刻から読む。
    const t2 = {
      headers: ["見出し", "MT"],
      rows: [["0:45 頭割り", "リプライザル"], ["散開", "堅陣"]],
    };
    const r2 = mod.buildSheetCardRows(t2, [0, 1], { mitigation: true });
    check(
      "時刻の列が無ければ見出しの時刻から (無ければ null)",
      r2.map((r) => [r.rowIndex, r.seconds]),
      [[0, 45], [1, null]],
    );
  }
} finally { rmSync(outDir, { recursive: true, force: true }); }
console.log("");
if (failures) { console.error(`${failures} 件失敗`); process.exit(1); }
console.log("すべて成功");
