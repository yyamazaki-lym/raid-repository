/**
 * 技ごとのワイプの推移 (src/lib/wipe-cause-weeks.ts、2026-12-24) の検証。
 * 実行: `node scripts/check-wipe-cause-weeks.mjs`
 *
 * 重点:
 *   - 週の区切りが週のまとめ (練習日の火〜月) と同じ
 *   - 列の合計がその週の wipe 数と必ず合う (載せない技は「その他」、技名の無い wipe は「不明」)
 *   - 始まったばかりの新しい壁が、合計の多い古い技に押し出されない
 *   - 行は戦闘の早い順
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

  /** wipe 1 回。技名 null = 技名の分からない wipe。 */
  const wipe = (date, ability, { t = 60_000, segment = 1, en = null } = {}) => ({
    date,
    segment,
    wipe: { t, job: null, ability, ja: ability, ...(en ? { en } : {}), cluster: 1, total: 8, phase: segment },
  });
  const times = (n, make) => Array.from({ length: n }, make);
  const names = (r) => r.rows.map((x) => x.ability);
  /** 列ごとに、行・その他・不明を足すと wipe 数になるか。 */
  const sumsMatch = (r) =>
    r.weeks.every(
      (w, i) => r.rows.reduce((acc, x) => acc + x.counts[i], 0) + (r.others?.[i] ?? 0) + (r.unknown?.[i] ?? 0) === w.wipes,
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
  check("1 週だけ (推移にならない)", wipeCauseWeeks([wipe("2026-09-29", "A"), wipe("2026-10-05", "A")]), null);
  check("討伐だけの週は数えない", wipeCauseWeeks([wipe("2026-09-29", "A"), { date: "2026-10-06", wipe: null, segment: 1 }]), null);
  check("技名が 1 つも分からない", wipeCauseWeeks([wipe("2026-09-29", null), wipe("2026-10-06", null)]), null);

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
  check("行と回数", base.rows.map((r) => [r.ability, r.segment, r.counts, r.total]), [
    ["前半の技", 1, [4, 0], 4],
    ["後半の技", 2, [1, 3], 4],
  ]);
  check("技名の無い wipe は「不明」に分ける", [base.unknown, base.others], [[0, 1], null]);
  check("最後の週で最も多い技", [base.latest.row.ability, base.latest.count, base.latest.share], ["後半の技", 3, 0.75]);
  check("列の合計が wipe 数と合う", sumsMatch(base), true);
  {
    const r = wipeCauseWeeks([wipe("2026-09-29", "A"), wipe("2026-10-06", "A")]);
    check("その他・不明が無ければ出さない", [r.others, r.unknown], [null, null]);
  }

  console.log("\n行の並び (戦闘の早い順)");
  const order = wipeCauseWeeks([
    wipe("2026-09-29", "区間なし", { segment: null, t: 1_000 }),
    wipe("2026-09-29", "二の遅い", { segment: 2, t: 90_000 }),
    wipe("2026-10-06", "二の早い", { segment: 2, t: 30_000 }),
    ...times(3, () => wipe("2026-10-06", "一", { segment: 1, t: 500_000 })),
    // 1 回だけ別の区間・外れた時刻で起きても、いちばん多い区間とその中央値で並ぶ。
    wipe("2026-10-06", "一", { segment: 3, t: 1_000 }),
  ]);
  check("区間 → 時刻の中央値、区間なしは最後", names(order), ["一", "二の早い", "二の遅い", "区間なし"]);

  console.log("\n載せる技");
  // 古い週に合計の多い技が 9 つ、最後の週に始まったばかりの技が 1 つ。
  const many = wipeCauseWeeks([
    ...times(9, (_, k) => k).flatMap((k) =>
      ["2026-09-29", "2026-10-06"].flatMap((d) =>
        times(5 + k, () => wipe(d, `古い技${k}`, { t: 10_000 * (k + 1) })),
      ),
    ),
    ...times(2, () => wipe("2026-10-13", "新しい壁", { segment: 5 })),
    wipe("2026-10-13", "一度だけ", { segment: 4 }),
  ]);
  check("上限の数", many.rows.length, WIPE_WEEK_ROWS);
  check("始まったばかりの壁も載る", names(many).includes("新しい壁"), true);
  check("残りは週ごとの最多が大きい順", names(many).slice(0, 6), [
    "古い技3", "古い技4", "古い技5", "古い技6", "古い技7", "古い技8",
  ]);
  check("載らない技は「その他」", many.others, [5 + 6 + 7, 5 + 6 + 7, 0]);
  check("列の合計が wipe 数と合う (その他あり)", sumsMatch(many), true);

  console.log("\n直近 2 週で 0 回");
  const quiet = wipeCauseWeeks([
    wipe("2026-09-29", "越えた"),
    wipe("2026-10-06", "先週まで"),
    wipe("2026-10-13", "今の壁"),
    wipe("2026-10-06", "今の壁"),
    wipe("2026-09-29", "今の壁"),
  ]);
  check(
    "2 週続けて 0 回だけ印を付ける",
    Object.fromEntries(quiet.rows.map((r) => [r.ability, r.quiet])),
    { "越えた": true, "今の壁": false, "先週まで": false },
  );
  check(
    "2 週しか無ければ印は付かない",
    wipeCauseWeeks([wipe("2026-09-29", "A"), wipe("2026-10-06", "B")]).rows.map((r) => r.quiet),
    [false, false],
  );

  console.log("\n表示言語");
  const en = wipeCauseWeeks(
    [wipe("2026-09-29", "技", { en: "Ability" }), wipe("2026-10-06", "技", { en: "Ability" })],
    "en",
  );
  check("英語の技名でまとめる", names(en), ["Ability"]);

  console.log("\nマスの濃さ");
  check(
    "境目 (0 回 / 10% 未満 / 10% / 20% / 35%)",
    [wipeShareLevel(0, 50), wipeShareLevel(4, 50), wipeShareLevel(5, 50), wipeShareLevel(10, 50), wipeShareLevel(35, 100), wipeShareLevel(1, 0)],
    [0, 1, 2, 3, 4, 0],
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
