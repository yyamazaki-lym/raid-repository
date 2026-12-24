/**
 * 技ごとのワイプの推移 (src/lib/wipe-cause-weeks.ts、2026-12-24) の検証。
 * 実行: `node scripts/check-wipe-cause-weeks.mjs`
 *
 * 重点:
 *   - 週の区切りが週のまとめ (練習日の火〜月) と同じ
 *   - 列の合計がその週の wipe 数と必ず合う (区間の合計でも、技・環境 +「その他」でも)
 *   - 最近の短い週の技が、練習量の多かった昔の週の技に押し出されない
 *   - 行は戦闘の早い順。区間が違う同じ技は別の行
 *   - 環境の死亡 (落下など) は技の数の上限に入れず、区間ごとに最後の 1 行
 *   - 画面は「数えない」の印と別のログの重複を外した明細を渡す
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

const outDir = mkdtempSync(join(tmpdir(), "wipe-cause-weeks-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc", "src/lib/wipe-cause-weeks.ts",
      "--outDir", outDir, "--rootDir", "src/lib",
      "--target", "es2022", "--module", "es2022", "--moduleResolution", "bundler", "--strict",
    ],
    { stdio: "inherit" },
  );
  for (const f of readdirSync(outDir)) {
    if (!f.endsWith(".js")) continue;
    const fp = join(outDir, f);
    writeFileSync(fp, readFileSync(fp, "utf8").replace(/(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3"));
  }
  const { wipeCauseWeeks, wipeShareLevel, WIPE_WEEK_ROWS } = await import(
    pathToFileURL(join(outDir, "wipe-cause-weeks.js")).href
  );
  const { raidWeekOf, latestCompletedRaidWeek } = await import(
    pathToFileURL(join(outDir, "logs-weekly-summary.js")).href
  );

  /** wipe 1 回。技名 null = 環境の死亡 (敵の技でない)。 */
  const wipe = (date, ability, { t = 60_000, segment = 1, en = null } = {}) => ({
    date,
    segment,
    wipe: { t, job: null, ability, ja: ability, ...(en ? { en } : {}), cluster: 1, total: 8, phase: segment },
  });
  const times = (n, make) => Array.from({ length: n }, make);
  const rowsOf = (r) => r.groups.flatMap((g) => g.rows);
  const names = (r) => rowsOf(r).map((x) => x.ability);
  const add = (list, i) => list.reduce((acc, x) => acc + x.counts[i], 0);
  /** 列ごとに、区間の合計 = wipe 数、行とその他の和 = wipe 数、行の和 ≤ 区間の合計。 */
  const sumsMatch = (r) =>
    r.weeks.every(
      (w, i) =>
        add(r.groups, i) === w.wipes &&
        add(rowsOf(r), i) + (r.others?.[i] ?? 0) === w.wipes &&
        r.groups.every((g) => add(g.rows, i) <= g.counts[i]),
    );

  console.log("週の区切り");
  check("火曜はその日から始まる", raidWeekOf("2026-09-29"), { start: "2026-09-29", end: "2026-10-05" });
  check("月曜は前の火曜から", raidWeekOf("2026-10-05"), { start: "2026-09-29", end: "2026-10-05" });
  check("年をまたぐ", raidWeekOf("2027-01-01"), { start: "2026-12-29", end: "2027-01-04" });
  check(
    "週のまとめと同じ区切り",
    times(14, (_, i) => `2026-10-${String(i + 6).padStart(2, "0")}`).every((d) => {
      const before = new Date(Date.parse(`${d}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
      return JSON.stringify(latestCompletedRaidWeek(d)) === JSON.stringify(raidWeekOf(before));
    }),
    true,
  );

  console.log("\n出さない条件");
  check("空", wipeCauseWeeks([]), null);
  const twice = (date, ability, o) => [wipe(date, ability, o), wipe(date, ability, o)];
  check("1 週だけ (推移にならない)", wipeCauseWeeks([wipe("2026-09-29", "A"), wipe("2026-10-05", "A")]), null);
  check("討伐だけの週は数えない", wipeCauseWeeks([...twice("2026-09-29", "A"), { date: "2026-10-06", wipe: null, segment: 1 }]), null);
  check("環境の死亡だけでも出す", names(wipeCauseWeeks([...twice("2026-09-29", null), wipe("2026-10-06", null)])), ["環境 (落下など)"]);
  check("1 週に 2 回以上の技が無い", wipeCauseWeeks([wipe("2026-09-29", "A"), wipe("2026-10-20", "A"), wipe("2026-10-27", "B")]), null);

  console.log("\n週ごとの数");
  const base = wipeCauseWeeks([
    ...times(3, () => wipe("2026-10-13", "後半の技", { segment: 2, t: 200_000 })),
    ...times(4, () => wipe("2026-09-30", "前半の技", { segment: 1, t: 50_000 })),
    wipe("2026-10-05", "後半の技", { segment: 2, t: 210_000 }),
    wipe("2026-10-14", null),
    { date: "2026-10-14", wipe: null, segment: 2 },
  ]);
  check("練習の無い週は飛ばし、古い順", base.weeks, [
    { start: "2026-09-29", end: "2026-10-05", wipes: 5 },
    { start: "2026-10-13", end: "2026-10-19", wipes: 4 },
  ]);
  check("行と回数", rowsOf(base).map((r) => [r.ability, r.segment, r.counts, r.total]), [
    ["前半の技", 1, [4, 0], 4],
    ["後半の技", 2, [1, 3], 4],
  ]);
  // 1 週に 1 回だけの環境の死亡は行にしないが、起きた区間 (ここでは 1) の合計には入る。
  check("区間の合計", base.groups.map((g) => [g.segment, g.counts, g.total]), [
    [1, [4, 1], 5],
    [2, [1, 3], 4],
  ]);
  check("行にしない分は「その他」", base.others, [0, 1]);
  check("列の合計が wipe 数と合う", sumsMatch(base), true);
  {
    const r = wipeCauseWeeks([...twice("2026-09-29", "A"), wipe("2026-10-06", "A")]);
    check("その他が無ければ出さない", r.others, null);
  }

  console.log("\n行の並び (戦闘の早い順)");
  const order = wipeCauseWeeks([
    ...twice("2026-09-29", "区間なし", { segment: null, t: 1_000 }),
    // 1 回だけ外れた時刻で起きても、中央値で並ぶ。
    ...twice("2026-09-29", "二の遅い", { segment: 2, t: 90_000 }),
    wipe("2026-09-29", "二の遅い", { segment: 2, t: 100 }),
    ...twice("2026-10-06", "二の早い", { segment: 2, t: 30_000 }),
    ...twice("2026-10-06", "一", { segment: 1, t: 500_000 }),
    ...twice("2026-10-06", "一", { segment: 3, t: 1_000 }),
  ]);
  check("区間 → 時刻の中央値、区間なしは最後", rowsOf(order).map((r) => [r.segment, r.ability]), [
    [1, "一"], [2, "二の早い"], [2, "二の遅い"], [3, "一"], [null, "区間なし"],
  ]);
  check("区間が違う同じ技は別の行", rowsOf(order).filter((r) => r.ability === "一").map((r) => r.total), [2, 2]);

  console.log("\n載せる技");
  // 練習量の多い古い週に技が 9 つ (1 週 81 回)、短い週に 3 回だけの技、直近に始まった技。
  const many = wipeCauseWeeks([
    ...times(9, (_, k) => k).flatMap((k) =>
      ["2026-09-29", "2026-10-06"].flatMap((d) =>
        times(5 + k, () => wipe(d, `古い技${k}`, { t: 10_000 * (k + 1) })),
      ),
    ),
    ...times(3, () => wipe("2026-10-13", "短い週の壁", { segment: 4 })),
    ...times(7, (_, k) => wipe("2026-10-13", `一度だけ${k}`, { segment: 4 })),
    ...times(30, (_, k) => wipe("2026-10-20", `一度だけ${k}`, { segment: 4 })),
    // 割合では 1/16 で古い技 (5/81〜) に負けるが、直近の 2 週に多いので載る。
    wipe("2026-10-20", "新しい壁", { segment: 5 }),
    wipe("2026-10-27", "新しい壁", { segment: 5 }),
    ...times(20, (_, k) => wipe("2026-10-27", `一度だけ${k + 40}`, { segment: 5 })),
  ]);
  check("上限の数", rowsOf(many).length, WIPE_WEEK_ROWS);
  check("短い週の技が、割合で載る", names(many).includes("短い週の壁"), true);
  check("直近 2 週に 2 回以上の技は必ず載る", names(many).includes("新しい壁"), true);
  check("1 週に 1 回だけの技は載らない", names(many).some((n) => /一度だけ[6-9]$/.test(n)), false);
  check("残りは割合の高い順", names(many).filter((n) => n.startsWith("古い")), [
    "古い技3", "古い技4", "古い技5", "古い技6", "古い技7", "古い技8",
  ]);
  check("列の合計が wipe 数と合う (その他あり)", [sumsMatch(many), many.others !== null], [true, true]);

  console.log("\n環境の死亡");
  const env = wipeCauseWeeks([
    ...times(9, (_, k) => k).flatMap((k) => times(9 - k, () => wipe("2026-09-29", `技${k}`, { segment: 1, t: 50_000 + k }))),
    ...twice("2026-09-29", null, { segment: 1, t: 1 }),
    ...times(3, () => wipe("2026-10-06", null, { segment: 2 })),
    wipe("2026-10-06", "技0", { segment: 2, t: 90_000 }),
  ]);
  check(
    "技 8 つとは別に、区間ごとに最後の 1 行",
    env.groups.map((g) => [g.segment, g.rows.length, g.rows.at(-1).ability, g.rows.at(-1).environment]),
    [[1, 9, "環境 (落下など)", true], [2, 1, "環境 (落下など)", true]],
  );
  check("技の行には印が付かない", rowsOf(env).filter((r) => r.environment).length, 2);
  check("直近に多ければ文にも出る", env.recent.top.map((x) => [x.row.segment, x.row.ability, x.count]).slice(0, 1), [[1, "技0", 9]]);
  check("列の合計が wipe 数と合う (環境あり)", sumsMatch(env), true);

  console.log("\n直近 2 週に多い技");
  const recent = wipeCauseWeeks([
    ...times(9, () => wipe("2026-09-29", "昔の技", { segment: 1 })),
    ...times(2, () => wipe("2026-10-06", "早い技", { segment: 1 })),
    wipe("2026-10-06", "遅い技", { segment: 4 }),
    wipe("2026-10-13", "遅い技", { segment: 4 }),
    ...times(3, () => wipe("2026-10-13", "多い技", { segment: 2 })),
    wipe("2026-10-13", "一度だけ", { segment: 4 }),
  ]);
  check(
    "2 回以上を多い順、同数なら戦闘の遅いほうが先",
    recent.recent.top.map((x) => [x.row.ability, x.count]),
    [["多い技", 3], ["遅い技", 2], ["早い技", 2]],
  );
  check("始まりの日と wipe の数", [recent.recent.start, recent.recent.wipes], ["2026-10-06", 8]);

  console.log("\n直近 2 週で 0 回");
  const quiet = wipeCauseWeeks([
    ...twice("2026-09-29", "越えた"),
    ...twice("2026-10-06", "先週まで"),
    ...twice("2026-10-13", "今の壁"),
    wipe("2026-10-06", "今の壁"),
    wipe("2026-09-29", "今の壁"),
  ]);
  check(
    "2 週続けて 0 回だけ印を付ける",
    [rowsOf(quiet).length, rowsOf(quiet).filter((r) => r.quiet).map((r) => r.ability)],
    [3, ["越えた"]],
  );
  check(
    "2 週しか無ければ印は付かない",
    rowsOf(wipeCauseWeeks([...twice("2026-09-29", "A"), ...twice("2026-10-06", "B")])).map((r) => r.quiet),
    [false, false],
  );

  console.log("\n表示言語");
  const en = wipeCauseWeeks(
    [...twice("2026-09-29", "技", { en: "Ability" }), wipe("2026-10-06", "技", { en: "Ability" })],
    "en",
  );
  check("英語の技名でまとめる", names(en), ["Ability"]);

  console.log("\nマスの濃さ");
  check(
    "境目 (0 回 / 5% 未満 / 5 / 10 / 20 / 35 / 60 / 100% / wipe なし)",
    [0, 4, 5, 10, 20, 35, 60, 100].map((n) => wipeShareLevel(n, 100)).concat(wipeShareLevel(1, 0)),
    [0, 1, 2, 3, 4, 5, 6, 6, 0],
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log("\n配線");
const view = read("src/app/(portal)/category/[slug]/logs/logs-view.tsx");
check(
  "「数えない」の印と重複を外した明細を、練習日で渡す",
  /wipeCauseWeeks\(\s*wipeCountedFights\.map\(\(f\) => \(\{\s*date: fightDate\(f\),\s*wipe: f\.wipe,/.test(view),
  true,
);
check("カードを出す", /<WipeWeeksCard data=\{wipeWeeks\}/.test(view), true);
const card = read("src/components/portal/logs/wipe-weeks-card.tsx");
// 誰が落ちたかは出さない (ワイプ原因のカードと同じ決まり)。
check("カードはジョブを読まない", /\.job\b|jobAbbr/.test(card), false);

if (failures > 0) {
  console.error(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて通過");
