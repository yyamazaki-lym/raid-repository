/**
 * フェーズの間の幕間の扱い (src/lib/fflogs-phase.ts、2026-12-29) の検証。
 * 実行: `node scripts/check-fflogs-phase.mjs`
 *
 * FFLogs は 1 本の pull に 2 通りのフェーズの番号を付ける。幕間のある戦闘 (絶竜詩・絶
 * アレキサンダー) で 2 つを同じものとして読むと、幕間の全滅が「P1」に、滞在時間の P5 が
 * 「P6」になる。どちらもエラーは出ず、数字だけが静かにずれるので、ここで固定する。
 *
 *   - 番号の直し方 (FFLogs の画面から写した本物の値)
 *   - 滞在時間・初到達・突破の表・内訳・縦線が、同じ番号で並ぶこと
 *   - 画面と文面に「P4.5」が出ないこと (「P◯」を直に書いている所が無い)
 *   - 読み取りで、番号と幕間の印を必ず組で選んでいること
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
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

const outDir = mkdtempSync(join(tmpdir(), "fflogs-phase-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/fflogs-phase-totals.ts", "src/lib/practice-log-manual-merge.ts", "src/lib/video-chapters.ts", "src/lib/logs-filter-url.ts",
      "--outDir", outDir, "--rootDir", "src/lib",
      "--target", "es2022", "--module", "es2022", "--moduleResolution", "bundler", "--strict",
    ],
    { stdio: "inherit" },
  );
  for (const f of readdirSync(outDir)) {
    if (!f.endsWith(".js")) continue;
    const p = join(outDir, f);
    writeFileSync(p, readFileSync(p, "utf8").replace(/(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3"));
  }
  const load = (name) => import(pathToFileURL(join(outDir, `${name}.js`)).href);
  const ph = await load("fflogs-phase");
  const detail = await load("fflogs-fight-detail");
  const totals = await load("fflogs-phase-totals");
  const prog = await load("fflogs-progress");
  const merge = await load("practice-log-manual-merge");
  const chapters = await load("video-chapters");
  const url = await load("logs-filter-url");

  console.log("番号の直し方");
  const DSR = [5];
  const TEA = [2, 4];
  check("絶竜詩: 通し番号 1〜8 → P1〜P4・幕間・P5〜P7", [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ph.phaseOfId(i, DSR)), [1, 2, 3, 4, 4.5, 5, 6, 7]);
  check("絶アレキサンダー: 幕間が 2 つ", [1, 2, 3, 4, 5, 6].map((i) => ph.phaseOfId(i, TEA)), [1, 1.5, 2, 2.5, 3, 4]);
  check("幕間が無い / 取れていない戦闘は、そのまま", [ph.phaseOfId(5, []), ph.phaseOfId(5, null)], [5, 5]);
  // FFLogs のレポートの画面から写した値 [lastPhase, 幕間か, 通し番号 (0 始まり)]。
  const stored = (p, i, a, list) => Object.values(ph.storedLastPhase({ lastPhase: p, lastPhaseIsIntermission: i, lastPhaseAsAbsoluteIndex: a }, list));
  check("絶竜詩の幕間の全滅 (I1) は、P4 の後の幕間として入れる", stored(1, true, 4, DSR), [4, true]);
  check("  幕間の一覧が無くても、通し番号から出す", stored(1, true, 4, null), [4, true]);
  check("  どちらも無ければ、印を付けずにそのまま", stored(1, true, null, null), [1, null]);
  check("絶竜詩の P1 と P5 の全滅は変わらない", [stored(1, false, 0, DSR), stored(5, false, 5, DSR)], [[1, false], [5, false]]);
  check("絶アレキサンダーの 2 つ目の幕間", [stored(2, true, 3, TEA), stored(2, true, 3, null)], [[2, true], [2, true]]);
  check("幕間かを FFLogs が返さなければ、印は「取れていない」", [stored(3, undefined, undefined, null), stored(3, null, null, []), stored(null, false, null, [])], [[3, null], [3, null], [null, null]]);
  const row = (last_phase, last_phase_intermission) => ph.phaseOfRow({ last_phase, last_phase_intermission });
  check("行の読み方", [row(4, true), row(4, false), row(4, null), row("4", true), row(null, true), row(undefined, undefined)], [4.5, 4, 4, 4.5, null, null]);
  check("幕間の一覧の読み方 (壊れた値)", [ph.asIntermissions([4, 2]), ph.asIntermissions([]), ph.asIntermissions(null), ph.asIntermissions(["5", 0, 2.5, 5])], [[2, 4], [], null, [5]]);

  console.log("\n書き方");
  check("短い表示", [4, 4.5].flatMap((p) => [ph.phaseLabel(p, "ja"), ph.phaseLabel(p, "en")]), ["P4", "P4", "幕間", "Interm."]);
  check("狭い列と箱", [ph.phaseShortLabel(4.5, "ja"), ph.phaseShortLabel(4.5, "en"), ph.phaseMark(4, "ja"), ph.phaseMark(4.5, "ja"), ph.phaseMark(4.5, "en")], ["幕間", "I", "4", "幕", "I"]);
  check("省略しない表示", [ph.phaseName(5), ph.phaseName(4.5), ph.phaseName(4.5, "en"), ph.phaseName(0.5)], ["P5", "P4 の後の幕間", "Intermission after P4", "幕間"]);
  check("範囲", [[2, 4], [2, 4.5], [4.5, 6], [4.5, 4.5], [3, 3]].map(([a, b]) => ph.phaseRangeLabel(a, b, "ja")), ["P2-4", "P2-幕間", "幕間-P6", "幕間", "P3"]);
  check("範囲 (英語)", ph.phaseRangeLabel(2, 4.5, "en"), "P2-I");
  check("URL の ?phase=", ["4.5", "p4.5", "P5", "4.7", "4.5.5", "6"].map((v) => url.parsePhaseParam(v, [4, 4.5, 5])), [4.5, 4.5, 5, null, null, null]);

  console.log("\n滞在時間・死亡のフェーズ");
  // 本番の絶竜詩の 1 本 (幕間で全滅) の、切り替わりの本物の時刻。
  const T = [{ id: 1, t: 0 }, { id: 2, t: 90 }, { id: 3, t: 201204 }, { id: 4, t: 335578 }, { id: 5, t: 413638 }];
  const dsr = detail.asPhaseTransitions(T, DSR);
  check("切り替わりを、画面と同じ番号で読む", dsr.map((x) => x.id), [1, 2, 3, 4, 4.5]);
  check("P5 まで行った pull の最後の区間は P5 (前は P6)", detail.asPhaseTransitions([...T, { id: 6, t: 440000 }], DSR).at(-1).id, 5);
  check("  幕間の番号が取れていない行は、前と同じ", detail.asPhaseTransitions(T, null).at(-1).id, 5);
  check("死亡のフェーズ", [detail.phaseAt(dsr, 400000), detail.phaseAt(dsr, 420000)], [4, 4.5]);
  const pull = (day, phase, inter, transitions, over = {}) => ({
    start_ms: Date.UTC(2022, 6, day, 12), end_ms: Date.UTC(2022, 6, day, 12) + 600000, session_date: `2022-07-${String(day).padStart(2, "0")}`,
    last_phase: phase, last_phase_intermission: inter, phase_transitions: transitions, phase_intermissions: DSR, kill: false, ...over,
  });
  const r = totals.phaseTotalsFromRows([
    pull(1, 4, false, null),
    pull(2, 4, true, T),
    pull(3, 5, false, [...T, { id: 6, t: 440000 }]),
    pull(4, 5, false, null),
  ]);
  check("滞在時間の行は P1〜P4・幕間・P5", r.totals.map((t) => t.id), [1, 2, 3, 4, 4.5, 5]);
  check("初到達は、幕間と P5 を取り違えない", r.firstReach.map((x) => [x.id, x.pulls]), [[2, 1], [3, 1], [4, 1], [4.5, 2], [5, 3]]);
  check("突破の表: [フェーズ, 到達, ここで全滅]", r.funnel.rows.map((x) => [x.id, x.reached, x.endedHere]), [[1, 4, 0], [2, 4, 0], [3, 4, 0], [4, 4, 1], [4.5, 3, 1], [5, 2, 2]]);
  const passed = totals.phaseTotalsFromRows([pull(3, 5, false, [...T, { id: 6, t: 440000 }])]);
  check("幕間で終わった pull が無くても、通っていれば行を出す", [passed.firstReach.map((x) => x.id), passed.funnel.rows.map((x) => x.id)], [[2, 3, 4, 4.5, 5], [1, 2, 3, 4, 4.5, 5]]);
  const none = totals.phaseTotalsFromRows([pull(3, 5, false, [{ id: 1, t: 0 }, { id: 2, t: 9000 }], { phase_intermissions: [] })]);
  check("幕間の無い絶には、幕間の行を出さない", [none.totals.map((t) => t.id), none.funnel.rows.map((x) => x.id)], [[1, 2], [1, 2, 3, 4, 5]]);
  const man = (date, phase) => ({ id: "m", date, logMinutes: null, note: null, segments: [{ encounterId: null, phase, pulls: 2, kills: 0, bestPercentage: null }] });
  const merged = (phase) => merge.phaseFirstReachesWithManual(r.firstReach, [], [man("2022-06-01", phase)]).filter((x) => x.manual === "first").map((x) => x.id);
  check("手動の記録で P5 に着いた日は、幕間も越えている。P4 までなら越えていない", [merged(5), merged(4)], [[2, 3, 4, 4.5, 5], [2, 3, 4]]);

  console.log("\n内訳・縦線・色");
  let n = 0;
  const fight = (phase, boss, pct) => ({
    reportCode: "R", fightId: ++n, sessionDate: "2022-07-01", name: null, kill: false, fightPercentage: pct, bossPercentage: boss, lastPhase: phase, encounterId: 1065,
    difficulty: 100, partyDps: null, deaths: null, wipe: null, phases: null, startMs: Date.UTC(2022, 6, 1, 12) + n * 600000, endMs: Date.UTC(2022, 6, 1, 12) + n * 600000 + 300000, reportStartMs: null,
  });
  // 本物の配分: P4 = 40〜30 / 幕間 = 30〜25 / P5 = 25〜20。
  const list = [fight(1, 60.84, 97.06), fight(1, 52.83, 96.46), fight(2, 98.38, 89.59), fight(2, 48.36, 77.09), fight(3, 50, 52.5), fight(3, 10, 42.5), fight(4, 50, 35), fight(4, 10, 31), fight(4.5, 100, 29.9), fight(4.5, 1.34, 25.06), fight(5, 50, 22.5), fight(5, 90, 24.5)];
  const s = prog.summarize(list, null, true);
  check("最深到達と、そのボスの残り", [s.bestPhase, s.bestPercentage, s.bestBossPercentage], [5, 22.5, 50]);
  check("内訳は P4 と P5 の間に「幕間」", prog.pullBreakdown(list, null, true, "ja").map((b) => `${b.label} ${b.count}`), ["P1 2", "P2 2", "P3 2", "P4 2", "幕間 2", "P5 2"]);
  check("縦線は幕間の始まりにも引く", prog.phaseBoundaries(s.phaseScale, prog.observedPhaseCount(list)).map((v) => Math.round(v)), [10, 35, 60, 70, 75]);
  const deep = prog.summarize(list.filter((f) => f.lastPhase <= 4.5), null, true);
  check("幕間が最深の日: P4 より先、P5 より手前", [deep.bestPhase, deep.bestPercentage, prog.progressTimeline(deep.days, null, 4.5)[0].isRecord], [4.5, 25.06, true]);
  check("色: 幕間はどのフェーズの色でもなく、範囲の色とも違う", [prog.phaseToneClass, prog.phaseTextToneClass, prog.phaseBarToneClass].map((f) => /slate/.test(f(4.5)) && !/slate/.test(f(4)) && !/slate/.test(f(null))), [true, true, true]);
  check("動画の目次", [chapters.chapterPullLabel(list[8], 25, null, true, "ja"), chapters.chapterPullLabel(list[8], 25, null, true, "en")], ["#25 P4 の後の幕間 残100.0%", "#25 Intermission after P4 100.0% left"]);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log("\n配線");
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = `${dir}/${name}`;
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(name) && !/^changelog/.test(name)) files.push(p);
  }
};
walk("src");
/** 「P◯」を直に書いてよい所 (番号が必ず整数)。 */
const DIRECT = [
  ["src/lib/fflogs-phase.ts", 6],
  // 攻略リンクと募集文のタグ・手動の記録のフェーズ・外の AI の分析の横に出す到達数。
  ["src/lib/link-tags.ts", 1],
  ["src/lib/recruitment-placeholders.ts", 1],
  ["src/app/(portal)/category/[slug]/logs/logs-view.tsx", 1],
  ["src/components/portal/logs/day-row.tsx", 1],
  ["src/lib/i18n/dict/logs.ts", 2],
];
const direct = files
  .map((p) => [p, (readFileSync(p, "utf8").match(/\bP\$?\{/g) ?? []).length])
  .filter(([, c]) => c > 0)
  .sort(([a], [b]) => (a < b ? -1 : 1));
check("「P◯」は fflogs-phase.ts を通して書く (直に書くと、幕間が「P4.5」になる)", direct, [...DIRECT].sort(([a], [b]) => (a < b ? -1 : 1)));
const selects = files.flatMap((p) => [...readFileSync(p, "utf8").matchAll(/"([a-z_]+(?:, [a-z_]+)+)"/g)].map((m) => [p, m[1].split(", ")]));
check(
  "切り替わりを選ぶ所は、幕間の番号も選ぶ",
  selects.filter(([, c]) => c.includes("phase_transitions")).map(([p, c]) => [p, c.includes("phase_intermissions")]),
  [["src/lib/server/pull-detail-actions.ts", true], ["src/lib/server/read-api.ts", true], ["src/lib/supabase/fflogs-fights.ts", true]],
);
check(
  "到達フェーズを選ぶ所は、幕間の印も選ぶ (番号の有無だけを見る診断は除く)",
  selects.filter(([p, c]) => c.includes("last_phase") && !p.endsWith("fflogs-fights-actions.ts") && !c.includes("last_phase_intermission")).map(([p]) => p),
  [],
);
const sql = readFileSync("supabase/schema.sql", "utf8").replace(/\r\n/g, "\n");
const fn = sql.slice(sql.indexOf("FUNCTION public.category_progress_by_day("), sql.indexOf("REVOKE EXECUTE ON FUNCTION public.category_progress_by_day"));
check(
  "一覧の SQL: 到達フェーズは、いつも幕間の 0.5 を足して使う",
  [fn.split("f.last_phase").length - 1, fn.split("f.last_phase + CASE WHEN f.last_phase_intermission THEN 0.5 ELSE 0 END").length - 1, fn.split("f.last_phase IS NOT NULL").length - 1],
  // 足して使う 4 か所 (1 か所に f.last_phase が 2 回) + 「IS NOT NULL」2 か所。
  [10, 4, 2],
);

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
