/**
 * 到達度の計算 (src/lib/fflogs-progress.ts) の検証 (2026-09-08、UI-1)。
 * 実行: `node scripts/check-fflogs-progress.mjs`
 *
 * `progressValue` は 2026-09-08 に `progressTimeline` の中から切り出した
 * 計算式で、日ごとのバー / 進行トレンド / プル・ボックス列 / コンテンツ
 * カードのスパークラインが**すべてこれ 1 つ**を通る。式が変わると 4 箇所の
 * 見え方が同時にずれるので、境界を固定しておく。
 *
 * 重点:
 *   - 層のあるコンテンツで「突破済みの層数 + いまの層の削り」になること
 *   - 絶は戦闘全体の残りだけで決まり、フェーズの数で割らないこと (2026-12-29)
 *   - 区間が取れない pull を **最も浅い区間**に倒すこと (過大にしない)
 *   - 層モデルで **最終層以外の討伐は 100 にしない** こと
 *     (消化で 1 層を倒した pull が 100 になると箱列が緑に埋まる)
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SRCS = [
  "src/lib/fflogs-progress.ts",
  "src/lib/jst-date.ts",
  "src/lib/fflogs-fight-detail.ts",
  "src/lib/perf-tone.ts",
];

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

const outDir = mkdtempSync(join(tmpdir(), "fflogs-progress-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc", ...SRCS,
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  // tsc は相対 import に拡張子を付けない (bundler 前提) が Node の ESM は必須。
  for (const f of [
    "fflogs-progress.js",
    "jst-date.js",
    "fflogs-fight-detail.js",
    "perf-tone.js",
    // 2026-11-08: 手動の記録のモジュールが ./jst-date を読むようになった。
    "practice-log-manual.js",
  ]) {
    const path = join(outDir, f);
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace(
        /from "(\.\/[^"]+?)"/g,
        (m, spec) => (spec.endsWith(".js") ? m : `from "${spec}.js"`),
      ),
    );
  }
  const mod = await import(
    pathToFileURL(join(outDir, "fflogs-progress.js")).href
  );
  const {
    progressValue,
    pullProgress,
    buildFloorMap,
    isClearFight,
    filterToFloorCluster,
    pullSpanByReport,
    totalLogMs,
    phaseScale,
    wholeRemaining,
    phaseBoundaries,
    bestReachOf,
    shownRemaining,
    summarize,
    progressTimeline,
    observedPhaseCount,
  } = mod;

  console.log("到達度の計算式 (progressValue)");
  check(
    "クリアは無条件で 100",
    progressValue({
      hasClear: true,
      segment: 1,
      segmentCount: 4,
      remainingPercent: 90,
    }),
    100,
  );
  // 4 区間の 3 区間目で残 50% → (3-1 + 0.5) / 4 = 62.5%
  check(
    "突破済み区間 + 現在区間の削り",
    progressValue({
      hasClear: false,
      segment: 3,
      segmentCount: 4,
      remainingPercent: 50,
    }),
    62.5,
  );
  check(
    "1 区間目の手つかずは 0",
    progressValue({
      hasClear: false,
      segment: 1,
      segmentCount: 4,
      remainingPercent: 100,
    }),
    0,
  );
  check(
    "最終区間を削り切る手前は 100 未満",
    progressValue({
      hasClear: false,
      segment: 4,
      segmentCount: 4,
      remainingPercent: 0.5,
    }) < 100,
    true,
  );
  // ここが肝: 区間が取れない pull を全体の 100 − 残% で描くと、P1 で
  // 死んだ pull が「ほぼ討伐」に見える。最も浅い区間に倒す。
  check(
    "区間が取れないときは最も浅い区間に倒す",
    progressValue({
      hasClear: false,
      segment: null,
      segmentCount: 4,
      remainingPercent: 5,
    }),
    progressValue({
      hasClear: false,
      segment: 1,
      segmentCount: 4,
      remainingPercent: 5,
    }),
  );
  check(
    "その値は 1 区間ぶん (25%) を超えない",
    progressValue({
      hasClear: false,
      segment: null,
      segmentCount: 4,
      remainingPercent: 0,
    }),
    25,
  );
  check(
    "区間モデルが無ければ 100 − 残%",
    progressValue({
      hasClear: false,
      segment: null,
      segmentCount: null,
      remainingPercent: 30,
    }),
    70,
  );
  check(
    "残% も取れなければ 0",
    progressValue({
      hasClear: false,
      segment: null,
      segmentCount: null,
      remainingPercent: null,
    }),
    0,
  );
  check(
    "残% が範囲外でも 0-100 に収める",
    [
      progressValue({
        hasClear: false,
        segment: null,
        segmentCount: null,
        remainingPercent: 150,
      }),
      progressValue({
        hasClear: false,
        segment: null,
        segmentCount: null,
        remainingPercent: -10,
      }),
    ],
    [0, 100],
  );

  console.log("\npull 単位の到達度 (pullProgress)");
  // 4 層構成のティア (encounter 100..103)。
  const fight = (o) => ({
    reportCode: "abc",
    fightId: o.fightId ?? 1,
    sessionDate: "2026-09-01",
    name: null,
    kill: o.kill ?? false,
    fightPercentage: o.pct ?? null,
    bossPercentage: o.boss ?? null,
    lastPhase: o.phase ?? null,
    encounterId: o.enc ?? null,
    difficulty: null,
    partyDps: null,
    deaths: null,
    wipe: null,
    phases: null,
    startMs: o.startMs ?? 0,
    endMs: (o.startMs ?? 0) + 300000,
    reportStartMs: null,
  });
  const tierFights = [
    fight({ enc: 100, kill: true, fightId: 1 }),
    fight({ enc: 101, kill: true, fightId: 2 }),
    fight({ enc: 102, kill: true, fightId: 3 }),
    fight({ enc: 103, pct: 40, fightId: 4 }),
  ];
  const floors = buildFloorMap(tierFights, 4);
  check("4 層のマップができる", floors?.floorCount, 4);
  check("最終層は最大 encounter", floors?.finalEncounterId, 103);
  check(
    "下層の討伐 (消化) はクリアに数えない",
    tierFights.map((f) => isClearFight(f, floors)),
    [false, false, false, false],
  );
  check(
    "最終層の討伐だけがクリア",
    isClearFight(fight({ enc: 103, kill: true }), floors),
    true,
  );
  // 消化で 1 層を倒した pull。区間 1 を突破した扱い = 1/4 = 25%。
  check(
    "1 層の討伐は 100 ではなく 1 区間ぶん",
    pullProgress(fight({ enc: 100, kill: true }), floors, 4),
    25,
  );
  check(
    "3 層の討伐は 3 区間ぶん",
    pullProgress(fight({ enc: 102, kill: true }), floors, 4),
    75,
  );
  check(
    "最終層の討伐は 100",
    pullProgress(fight({ enc: 103, kill: true }), floors, 4),
    100,
  );
  // 4 層で残 40% → (4-1 + 0.6) / 4 = 90%
  check(
    "最終層のワイプは残% ぶんだけ進む",
    pullProgress(fight({ enc: 103, pct: 40 }), floors, 4),
    90,
  );
  check(
    "ティア外の encounter は最も浅い区間に倒す",
    pullProgress(fight({ enc: 9999, pct: 0 }), floors, 4),
    25,
  );

  console.log("\nフェーズモデル (絶)");
  // 2026-12-29: 絶の % は戦闘全体の残りなので、フェーズの数で割らない (前は P3 で
  // 残 50% を (2 + 0.5) / 7 = 35.7% としていた)。
  check(
    "P3 で全体の残 50% は 50 (フェーズの数で割らない)",
    pullProgress(fight({ enc: null, phase: 3, pct: 50 }), null, 7),
    50,
  );
  check(
    "討伐は 100",
    pullProgress(fight({ enc: null, phase: 7, kill: true }), null, 7),
    100,
  );

  // 2026-12-29: FFLogs の画面から写した本物の値 [フェーズ, ボスの残り, 戦闘全体の残り]。
  console.log("\n戦闘全体の残りと、そのフェーズのボスの残り HP");
  const r2 = (v) => (v === null ? null : Math.round(v * 100) / 100);
  const pullsOf = (rows) => rows.map(([phase, boss, pct], i) => fight({ fightId: i + 1, phase, boss, pct, enc: 1079 }));
  const FRU = pullsOf([
    [1, 1.71, 90.17], [4, 2.57, 40.25], [3, 43.79, 58.75], [5, 73.88, 29.55], [3, 72.13, 64.42],
    [5, 68.23, 27.29], [1, 58.8, 95.88], [2, 19.51, 73.9], [4, 0.01, 40], [4, 11.23, 41.12],
  ]);
  const TOP = pullsOf([
    [5, 85.43, 46.35], [5, 85.98, 46.49], [2, 58.99, 85.89], [1, 55.74, 95.57], [3, 0.34, 60.06], [5, 59.22, 39.8],
    [2, 60.49, 86.04], [1, 7.61, 90.76], [1, 15.2, 91.52], [2, 57.47, 85.74], [2, 18.43, 81.84], [3, 33.39, 66.67],
  ]);
  const DSR = pullsOf([
    [1, 60.84, 97.06], [1, 52.83, 96.46], [1, 49.62, 96.22], [2, 98.38, 89.59], [2, 78.95, 84.73], [2, 66.42, 81.6], [2, 48.36, 77.09],
  ]);
  for (const [name, list] of [["絶もうひとつの未来", FRU], ["絶オメガ", TOP], ["絶竜詩", DSR]]) {
    const scale = phaseScale(list);
    const worst = Math.max(
      ...list.filter((f) => scale.get(f.lastPhase).slope !== null).map((f) => Math.abs(wholeRemaining(scale, f.lastPhase, f.bossPercentage) - f.fightPercentage)),
    );
    check(`${name}: フェーズの中は直線 (当てた値との差が 0.02 以内)`, worst < 0.02, true);
  }
  {
    const scale = phaseScale(FRU);
    const span = (p) => [100, 0].map((b) => Math.round(wholeRemaining(scale, p, b)));
    check("フェーズの範囲 (P1 100〜90 / P3 70〜50 / P4 50〜40 / P5 40〜0)", [1, 3, 4, 5].map(span), [[100, 90], [70, 50], [50, 40], [40, 0]]);
    // P2 は 1 本しか無いので直線を当てられない。次のフェーズの入口 (70) から境目を出す。
    check("境目の縦線は実際の位置 (等分ではない)。分からない境目は引かない", phaseBoundaries(scale, 5).map((v) => Math.round(v)), [10, 30, 50, 60]);
    check("  P1 と P3 しか取れていなければ、分かる分だけ", phaseBoundaries(phaseScale(FRU.filter((f) => f.lastPhase === 1)), 5).map((v) => Math.round(v)), [10]);
    check("  層のコンテンツ・ボスの残りが 1 本も無いとき", [phaseBoundaries(null, 5), phaseBoundaries(phaseScale(FRU.map((f) => ({ ...f, bossPercentage: null }))), 5)], [[], []]);
    check("残りが分からなければ、そのフェーズに着いたところとみなす", r2(wholeRemaining(scale, 5, null)) >= 39.9, true);
    check("直線を当てられないフェーズは、そこで終わった pull のいちばん手前", wholeRemaining(scale, 2, 50), 73.9);
    check("1 本も無いフェーズは、前のフェーズのいちばん奥", wholeRemaining(scale, 6, 30), 27.29);
    check("フェーズが分からなければ null", wholeRemaining(scale, null, 30), null);
    // 討伐の pull は、FFLogs が残りを返さないことがある (0 や null が混ざる)。一覧の SQL も除いている。
    check("討伐の pull は位置の計算に入れない", [...phaseScale([...FRU, { ...FRU[0], kill: true, lastPhase: 5, fightPercentage: 0, bossPercentage: 50 }])], [...scale]);

    // 本番の絶竜詩から: P4 と P5 の間の幕間で終わった pull は、番号が 1 で入っている。
    // P1 の後半 (ボスが替わった後) は、同じ P1 でも別の直線に乗る。
    const EYES = pullsOf([[1, 1.34, 25.06], [1, 85.05, 29.25], [1, 100, 29.9]]);
    const SPEAR = pullsOf([[1, 22.88, 90.57], [1, 55.72, 91.39]]);
    const dsr = phaseScale([...DSR, ...EYES]);
    check("幕間で終わった pull を P1 の位置に混ぜない", [...dsr], [...phaseScale(DSR)]);
    check("  混ぜないのは、後のフェーズの pull があるときだけ", phaseScale([...DSR.filter((f) => f.lastPhase === 1), ...EYES]).get(1).min, 25.06);
    check("  境目が同じ値でも、丸めのぶんは残す", phaseScale(pullsOf([[4, 0.01, 40], [5, 100, 40.04]])).get(4)?.min, 40);
    check("縦線は次のフェーズの始まりに引く (P1 の中でボスが替わっても 10%)", phaseBoundaries(phaseScale([...DSR, ...EYES, ...SPEAR]), 2).map((v) => Math.round(v)), [10]);

    const s = summarize(FRU, null, true);
    check("ベストは FFLogs の「68% P5」の pull", [s.bestPhase, s.bestPercentage, s.bestBossPercentage], [5, 27.29, 68.23]);
    const tl = progressTimeline(s.days, null, observedPhaseCount(FRU));
    check("最高到達は 73% (前は 95%)", [r2(tl[0].progress), tl[0].bestBossPercentage], [72.71, 68.23]);
    check("零式にはボスの残りを出さない", summarize(tierFights, floors).bestBossPercentage, null);
  }
  check("同じ全体の残りなら、ボスの残りが少ないほう", bestReachOf([{ segment: 5, pct: 40, boss: 80 }, { segment: 5, pct: 40, boss: 30 }, { segment: 5, pct: 40, boss: null }]), { pct: 40, boss: 30 });
  check("浅いフェーズは、ボスの残りが少なくても選ばない", bestReachOf([{ segment: 1, pct: 90.17, boss: 1.71 }, { segment: 5, pct: 27.29, boss: 68.23 }]), { pct: 27.29, boss: 68.23 });
  check(
    "出す値: 絶はボスの残り / 取れていなければ全体と分かる印 / 零式は今までどおり / どちらも無い",
    [shownRemaining(true, 27.29, 68.23), shownRemaining(true, 27.29, null), shownRemaining(false, 58.15, 16.31), shownRemaining(true, null, null)],
    [{ pct: 68.23, whole: false }, { pct: 27.29, whole: true }, { pct: 58.15, whole: false }, { pct: null, whole: false }],
  );

  console.log("\nレポートごとの最初と最後の pull (pullSpanByReport、2026-10-02)");
  // 動画オフセットの基準 (pull #1)。画面とサーバー (タイトルの録画時刻から
  // 秒数を出す) で同じ関数を使う。
  const p = (reportCode, startMs, encounterId) => ({ reportCode, startMs, encounterId });
  const spans = pullSpanByReport([p("A", 300, 1), p("A", 100, 1), p("B", 50, 1), p("A", 200, 1)]);
  check("A の最初", spans.get("A")?.firstStartMs, 100);
  check("A の最後", spans.get("A")?.lastStartMs, 300);
  check("B は 1 本なら最初 = 最後", spans.get("B"), { firstStartMs: 50, lastStartMs: 50 });
  check("無いレポート", spans.get("C"), undefined);
  check("開始が数でない行は無視", pullSpanByReport([p("A", Number.NaN, 1), p("A", 7, 1)]).get("A"), { firstStartMs: 7, lastStartMs: 7 });
  // 同じレポートの先頭に別コンテンツ (層クラスタ外) の戦闘が混ざっていても、
  // クラスタで絞った後の最初の pull が基準になる (画面と同じ)。
  const mixed = [
    p("R", 1000, 9001), // 別コンテンツ (クラスタ外) が先
    p("R", 2000, 93), p("R", 3000, 94), p("S", 500, 93), p("S", 600, 95), p("T", 700, 96),
  ];
  const tier = filterToFloorCluster(mixed, buildFloorMap(mixed));
  check("クラスタで絞ると R の最初は 2000", pullSpanByReport(tier).get("R")?.firstStartMs, 2000);
  check("絞らなければ 1000 (= 絞らないと秒数がずれる)", pullSpanByReport(mixed).get("R")?.firstStartMs, 1000);

  // 2026-10-06: 練習日数の下に出すログの合計時間。
  console.log("\nログの合計時間 (totalLogMs)");
  const lf = (reportCode, startMs, endMs, reportStartMs = null) => ({
    reportCode, startMs, endMs, reportStartMs,
  });
  check("0 件は 0", totalLogMs([]), 0);
  check(
    "ログの開始〜最後の pull の終わり (pull の間の休憩を含む)",
    totalLogMs([lf("A", 1000, 2000, 0), lf("A", 5000, 6000, 0)]),
    6000,
  );
  check(
    "別の時間帯のログは足す",
    totalLogMs([lf("A", 1000, 2000, 0), lf("B", 11000, 12000, 10000)]),
    2000 + 2000,
  );
  check(
    "重なるログは 1 回だけ数える (同じ時間帯を 2 人が上げた)",
    totalLogMs([lf("A", 1000, 5000, 0), lf("B", 2000, 8000, 1500)]),
    8000,
  );
  check(
    "片方がもう片方に含まれても 1 回",
    totalLogMs([lf("A", 1000, 9000, 0), lf("B", 3000, 4000, 2000)]),
    9000,
  );
  check(
    "ちょうど接するログはつなげる (二重にも欠けにもしない)",
    totalLogMs([lf("A", 500, 1000, 0), lf("B", 1500, 2000, 1000)]),
    2000,
  );
  check(
    "渡す順によらない",
    totalLogMs([lf("B", 11000, 12000, 10000), lf("A", 5000, 6000, 0), lf("A", 1000, 2000, 0)]),
    6000 + 2000,
  );
  check(
    "ログの開始が無ければ最初の pull の開始から",
    totalLogMs([lf("A", 1000, 2000), lf("A", 3000, 4000)]),
    3000,
  );
  check(
    "ログの開始が最初の pull より後ならその pull から (壊れた値で縮めない)",
    totalLogMs([lf("A", 1000, 2000, 1500), lf("A", 3000, 4000, 1500)]),
    3000,
  );
  check(
    "時刻が数でない行は無視",
    totalLogMs([lf("A", Number.NaN, 2000, 0), lf("A", 1000, 2000, 0)]),
    2000,
  );
  check(
    "終わりが開始より前の行で区間を逆にしない",
    totalLogMs([lf("A", 1000, 500, 0)]),
    1000,
  );
  // ⚠ 1 本のログに別コンテンツが先に入っている (ログの開始が最初の pull の
  // ずっと前) とき、その時間を入れない。準備の時間は 30 分まで入れる。
  const MIN = 60 * 1000;
  const t0 = 1_000_000_000;
  check(
    "ログの開始が最初の pull の 10 分前なら全部入れる (準備の時間)",
    totalLogMs([lf("A", t0, t0 + 60 * MIN, t0 - 10 * MIN)]),
    70 * MIN,
  );
  check(
    "ちょうど 30 分前までは全部入れる",
    totalLogMs([lf("A", t0, t0 + 60 * MIN, t0 - 30 * MIN)]),
    90 * MIN,
  );
  check(
    "2 時間前に始まったログ (先に別コンテンツ) は 30 分前から数える",
    totalLogMs([lf("A", t0, t0 + 60 * MIN, t0 - 120 * MIN), lf("A", t0 + 70 * MIN, t0 + 80 * MIN, t0 - 120 * MIN)]),
    110 * MIN,
  );
  // ⚠ pull の間の休憩は 1 回 60 分まで (2026-10-07 ユーザーの選択)。以前は
  // 「3 時間以上空いたら区切る」で、3 時間の前後で値が約 3 時間跳ねていた。
  // 本番の行の session_date はレポートにつき 1 つ (fflogs-fights.ts がレポート
  // 単位で決めて全 pull に書く) なので、材料も同じ形にする。
  const ld = (startMs, endMs, reportStartMs = null) => ({
    reportCode: "A", sessionDate: "2026-10-01", startMs, endMs, reportStartMs,
  });
  const HOUR = 60 * MIN;
  check(
    "1 本のレポートに 2 日分 (練習日は 1 つ = 本番の形) でも、夜の分は 60 分だけ",
    totalLogMs([ld(t0, t0 + HOUR), ld(t0 + 24 * HOUR, t0 + 25 * HOUR)]),
    3 * HOUR,
  );
  check(
    "ログの開始の分は最初の pull の前だけ",
    totalLogMs([ld(t0, t0 + HOUR, t0 - 10 * MIN), ld(t0 + 24 * HOUR, t0 + 25 * HOUR, t0 - 10 * MIN)]),
    10 * MIN + 3 * HOUR,
  );
  check(
    "60 分以内の休憩は全部数える",
    totalLogMs([ld(t0, t0 + HOUR), ld(t0 + 2 * HOUR, t0 + 3 * HOUR)]),
    3 * HOUR,
  );
  check(
    "60 分を超える休憩は 60 分まで (2 部制の日)",
    totalLogMs([ld(t0, t0 + HOUR), ld(t0 + HOUR + 170 * MIN, t0 + 5 * HOUR)]),
    HOUR + HOUR + 70 * MIN,
  );
  check(
    "休憩の長さで値が跳ねない (2 時間 50 分と 3 時間 10 分で休憩の分は同じ 60 分)",
    [
      totalLogMs([ld(t0, t0 + HOUR), ld(t0 + HOUR + 170 * MIN, t0 + HOUR + 170 * MIN + HOUR)]),
      totalLogMs([ld(t0, t0 + HOUR), ld(t0 + HOUR + 190 * MIN, t0 + HOUR + 190 * MIN + HOUR)]),
    ],
    [3 * HOUR, 3 * HOUR],
  );
  check(
    "休憩は 60 分ちょうどまで全部、61 分なら 60 分",
    [
      totalLogMs([ld(t0, t0 + HOUR), ld(t0 + 2 * HOUR, t0 + 3 * HOUR)]),
      totalLogMs([ld(t0, t0 + HOUR), ld(t0 + 2 * HOUR + MIN, t0 + 3 * HOUR + MIN)]),
    ],
    [3 * HOUR, 3 * HOUR],
  );
  check(
    "別のレポートとの間の空きは数えない (ログが動いていなかった時間)",
    totalLogMs([lf("A", t0, t0 + HOUR), lf("B", t0 + HOUR + 20 * MIN, t0 + 2 * HOUR + 20 * MIN)]),
    2 * HOUR,
  );
  check(
    "pull の並び順によらない (後の日の pull が先に来ても)",
    totalLogMs([ld(t0 + 24 * HOUR, t0 + 25 * HOUR, t0 - 10 * MIN), ld(t0, t0 + HOUR, t0 - 10 * MIN)]),
    10 * MIN + 3 * HOUR,
  );
  check(
    "上限は最初の pull から数える (後の pull の前に遡らない)",
    totalLogMs([lf("A", t0 + 70 * MIN, t0 + 80 * MIN, t0 - 120 * MIN), lf("A", t0, t0 + 60 * MIN, t0 - 120 * MIN)]),
    110 * MIN,
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

// 2026-10-06: 練習日数のタイルの配線 (ログの合計時間)。数える pull は練習日数と
// 同じ tierFights で、明細が打ち切られていれば他のカードと同じ注記を添える。
console.log("\n練習日数のタイルの配線");
{
  const view = readFileSync("src/app/(portal)/category/[slug]/logs/logs-view.tsx", "utf8").replace(/\r\n/g, "\n");
  check(
    "合計は練習日数と同じ tierFights から",
    // 2026-11-08: 手動の記録の練習時間を足す形 (`+ manualTotals.logMs`) も許す。
    /const logTotalMs = useMemo\(\s*\(\) => totalLogMs\(tierFights\)(?: \+ manualTotals\.logMs)?,\s*\[tierFights(?:, manualTotals)?\],?\s*\);/.test(view),
    true,
  );
  // 2026-10-07: 説明 (ja / en) の 30 分・60 分が実装の定数と一致すること
  // (数え方を変えて説明が古いまま残っていたのを PR のレビューで検出)。
  const dict = readFileSync("src/lib/i18n/dict/logs.ts", "utf8").replace(/\r\n/g, "\n");
  const prog = readFileSync("src/lib/fflogs-progress.ts", "utf8").replace(/\r\n/g, "\n");
  const sess = readFileSync("src/lib/fflogs-session.ts", "utf8").replace(/\r\n/g, "\n");
  const titles = [...dict.matchAll(/statLogTotalTitle:\s*\n\s*"([^"]+)"/g)].map((mm) => mm[1]);
  check(
    "ログ合計の説明 (ja / en) が実装の 30 分・60 分と一致",
    [
      titles.length,
      /export const MAX_LOG_LEAD_MS = 30 \* 60 \* 1000;/.test(prog),
      /export const BREAK_CAP_MS = 60 \* 60 \* 1000;/.test(sess),
      titles[0]?.includes("30 分前") && titles[0]?.includes("1 回 60 分まで"),
      titles[1]?.includes("30 minutes") && titles[1]?.includes("up to 60 minutes"),
    ],
    [2, true, true, true, true],
  );
  check(
    "打ち切り時は shownOnly を添える",
    /m\.logs\.statLogTotal\(formatMs\(logTotalMs\)\) \+\s*\(truncated \? m\.logs\.shownOnly : ""\)/.test(view),
    true,
  );
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
