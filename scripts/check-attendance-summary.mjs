/**
 * セッションの出欠サマリー (src/lib/schedule/attendance-summary.ts) の
 * 検証 (2026-09-07、UI-9)。
 * 実行: `node scripts/check-attendance-summary.mjs`
 *
 * 予定表の各行に「○5 ⏰1 △1 未回答1」を出すための集計。記号は
 * character-sheets 側の凡例で自由に編集できるので、**知らない記号を
 * 勝手に「参加可」へ寄せない**ことと、未回答判定のゆらぎ (全角ハイフン /
 * 半角 / 空白) の吸収を固定する。人数を偽ると成立判断が狂う。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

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

const outDir = mkdtempSync(join(tmpdir(), "att-summary-check-"));
try {
  execFileSync(
    process.execPath,
    ["node_modules/typescript/bin/tsc", "src/lib/schedule/attendance-summary.ts", "--outDir", outDir,
     "--rootDir", "src/lib",
     "--target", "es2022", "--module", "es2022", "--moduleResolution", "bundler", "--strict"],
    { stdio: "inherit" },
  );
  // 2026-10-01 (監査 U-9): schedule/ の純モジュールが ../app-timezone を
  // 読むようになったので、出力は src/lib を根に schedule/ 以下へ出る
  // (--rootDir で固定)。相対 import の .js 付与も再帰で行う。
  for (const f of readdirSync(outDir, { recursive: true })) {
    if (!f.endsWith(".js")) continue;
    const fp = join(outDir, f);
    writeFileSync(fp, readFileSync(fp, "utf8").replace(
      /(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3"));
  }
  const { summarizeAttendance, availableCount, attendanceStage, countForAutoConfirm, isAvailableKind, classifyAttendanceSymbol } = await import(
    pathToFileURL(join(outDir, "schedule", "attendance-summary.js")).href
  );

  const members = Array.from({ length: 8 }, (_, i) => ({
    userId: `u${i + 1}`,
    name: `メンバー${i + 1}`,
  }));
  const answers = (list) =>
    Object.fromEntries(list.map((s, i) => [`u${i + 1}`, s]));

  console.log("記号の分類");
  const full = summarizeAttendance(members, answers(["◯","◯","◯","◯","◯","◯","◯","◯"]));
  check("全員参加可", [full.ok, full.answered, full.unanswered, full.total], [8, 8, 0, 8]);
  const mixed = summarizeAttendance(members, answers(["◯","○","⏰","△","×","－","",undefined]));
  check("参加可は半角/全角の両方", mixed.ok, 2);
  check("遅刻は別に数える", mixed.late, 1);
  check("未定", mixed.undecided, 1);
  check("不可", mixed.no, 1);
  check("未回答 (－ / 空文字 / 未設定)", mixed.unanswered, 3);
  check("回答済みは 5", mixed.answered, 5);

  console.log("\n辞書が参加可と言う記号は数える / 辞書外は other");
  // 2026-09-07 マージ前レビューで検出: 全/昼/夜/早 を other に落としていたため、
  // その凡例を使う固定では全員回答済みでも 0/8 と表示していた。
  const custom = summarizeAttendance(members, answers(["全","昼","夜","早","?","◯","◯","◯"]));
  check("全 は参加可 (◯ 相当) に数える", custom.ok, 4);
  check("昼/夜/早 は時間帯つき参加可", custom.partial, 3);
  check("辞書外の記号だけが other", custom.other, 1);
  check("other も回答済みには数える", custom.answered, 8);
  check("参加見込みは 全 + 昼夜早 + ◯", availableCount(custom), 7);
  const allCustom = summarizeAttendance(members, answers(["全","全","昼","夜","早","全","昼","夜"]));
  check(
    "カスタム凡例だけの固定でも 8/8 になる (0/8 と出ない)",
    [availableCount(allCustom), attendanceStage(allCustom, 8)],
    [8, "full"],
  );

  console.log("\n未回答判定のゆらぎ");
  for (const [label, sym] of [
    ["全角ハイフン －", "－"],
    ["半角ハイフン -", "-"],
    ["長音 ー", "ー"],
    ["空白のみ", "  "],
    ["空文字", ""],
  ]) {
    const s = summarizeAttendance([{ userId: "u1", name: "A" }], { u1: sym });
    check(label, [s.unanswered, s.answered], [1, 0]);
  }

  console.log("\n未回答者の名前");
  const named = summarizeAttendance(members, answers(["◯","－","◯","","◯","◯","◯","◯"]));
  check("未回答の人だけ並ぶ", named.unansweredNames, ["メンバー2", "メンバー4"]);
  check("表の順を保つ", named.unansweredNames[0], "メンバー2");

  console.log("\n表に無い人は数えない");
  const extra = summarizeAttendance(
    [{ userId: "u1", name: "A" }],
    { u1: "◯", zzz: "◯" },
  );
  check("分母は表の人数", [extra.total, extra.ok], [1, 1]);

  console.log("\n参加見込みと段階");
  check(
    "参加可 + 遅刻",
    availableCount(summarizeAttendance(members, answers(["◯","◯","⏰","△","×","－","－","－"]))),
    3,
  );
  check(
    "8 人揃えば full",
    attendanceStage(summarizeAttendance(members, answers(["◯","◯","◯","◯","◯","◯","◯","⏰"])), 8),
    "full",
  );
  check(
    "未回答が残っていれば waiting (人数不足より優先)",
    attendanceStage(summarizeAttendance(members, answers(["◯","◯","◯","×","－","－","－","－"])), 8),
    "waiting",
  );
  check(
    "全員回答済みで足りなければ short",
    attendanceStage(summarizeAttendance(members, answers(["◯","◯","◯","×","×","×","×","×"])), 8),
    "short",
  );
  check(
    "未定だけ残っていても short (未定は頭数に入れない)",
    attendanceStage(summarizeAttendance(members, answers(["◯","◯","◯","◯","◯","◯","◯","△"])), 8),
    "short",
  );
  check("メンバー 0 人なら short", attendanceStage(summarizeAttendance([], {}), 8), "short");

  // 2026-12-15 (監査 RF-1 の決定): 全員入力での自動確定は、行の人数と同じ 3 種
  // (参加可・遅刻・時間帯つき参加可) だけを数える。以前は「× 以外」を数えていて、
  // △ が多い日は行の人数が足りないのに確定していた。
  console.log("\n自動確定の数え方 (行の人数と同じ)");
  check("△ は数えない (7 人 + △ 1 人 = 7)", countForAutoConfirm(["◯","◯","◯","◯","◯","◯","◯","△"]), { unanswered: 0, available: 7 });
  check("× は数えない", countForAutoConfirm(["◯","×","×"]), { unanswered: 0, available: 1 });
  check("遅刻と時間帯つきの参加は数える", countForAutoConfirm(["◯","⏰","昼","夜","早","全","○"]), { unanswered: 0, available: 7 });
  check("辞書に無い記号は数えない (以前は × 以外なので数えていた)", countForAutoConfirm(["◯","?","行けたら","x","✕"]), { unanswered: 0, available: 1 });
  check("未回答 (－ / 空 / 回答なし) は未回答に数え、参加可能には入れない", countForAutoConfirm(["◯","－","",null,undefined,"  "]), { unanswered: 5, available: 1 });
  check("0 人", countForAutoConfirm([]), { unanswered: 0, available: 0 });
  // 行の人数 (availableCount) と、同じ回答で必ず同じ数になる (定義が 2 つに割れない)。
  const ALL_SYMBOLS = ["◯","○","全","⏰","昼","夜","早","△","×","x","?","－","-","ー",""," ","行けたら"];
  const mismatches = [];
  for (let seed = 0; seed < 300; seed += 1) {
    const picks = members.map((_, i) => ALL_SYMBOLS[(seed * 7 + i * 13 + ((seed >> 3) * (i + 1))) % ALL_SYMBOLS.length]);
    const row = availableCount(summarizeAttendance(members, answers(picks)));
    const auto = countForAutoConfirm(picks).available;
    if (row !== auto) mismatches.push([picks, row, auto]);
  }
  check("300 通りの回答で、行の人数と自動確定の数が一致する", mismatches, []);
  check("数える分類は 3 つだけ", ["unanswered","ok","late","partial","undecided","no","other"].filter(isAvailableKind), ["ok","late","partial"]);
  check("(対照) 以前の数え方 (× 以外) なら △ と辞書外も入る", ["◯","△","?","×"].filter((s) => !["×","x","X","✕","✖"].includes(s)).length, 3);
  check("(対照) △ の分類は undecided", classifyAttendanceSymbol("△"), "undecided");
  // Server 側の実物が、この関数を通して数えている (別の集合を持ち直していない)。
  const autoSrc = readFileSync("src/lib/server/native-schedule-auto-confirm.ts", "utf8").replace(/\r\n/g, "\n");
  check("自動確定は countForAutoConfirm で数える", /const \{ unanswered, available \} = countForAutoConfirm\(\s*members\.map\(\(m\) => symbolBy\.get\(m\.discord_user_id\)\),\s*\);/.test(autoSrc), true);
  check("自動確定に「× 以外」の集合が残っていない", /UNAVAILABLE_SYMBOLS/.test(autoSrc), false);
  check("未回答が 1 人でもいれば確定しない", /if \(unanswered > 0\) \{\s*return \{ confirmed: false, reason: "未入力のメンバーがいる" \};/.test(autoSrc), true);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
