/**
 * 軽減表の予習モード (src/lib/mitigation-prep.ts、2026-12-16) の検証。
 * 実行: `node scripts/check-mitigation-prep.mjs`
 *
 * 固定したいのは:
 *   1. いまのカード = 時刻が t 以下で最も遅いもの / 次 = t より後で最も早いもの
 *   2. 端末に覚えた設定は形が違えば捨てる (壊れた値で画面を壊さない)。戦闘開始の
 *      秒は動画ごとに持ち、別の動画を選んでも消えない (2026-12-23)
 *   3. 画面の配線: カードはいまの時刻のものを目立たせるだけでページを動かさず、
 *      枠の中の一覧は scrollTop で送る。プレーヤーとの通信は origin を確かめる
 *
 * ⚠ tsc は `process.execPath` + `node_modules/typescript/bin/tsc` で起動する
 *   (`npx` 経由は Windows で ENOENT / EINVAL になる)。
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
  if (a === e) console.log(`  ok   ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`);
  }
}
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

const outDir = mkdtempSync(join(tmpdir(), "mitigation-prep-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/mitigation-prep.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  const m = await import(pathToFileURL(join(outDir, "mitigation-prep.js")).href);

  console.log("\n[いまのカード・次のカード]");
  const cards = [
    { seconds: 16 },
    { seconds: null },
    { seconds: 28 },
    { seconds: 28 },
    { seconds: 45.5 },
  ];
  check("最初のカードより前は null", m.activeCardIndex(cards, 10), null);
  check("ちょうどの時刻はそのカード", m.activeCardIndex(cards, 16), 0);
  check("間はその前のカード", m.activeCardIndex(cards, 27.9), 0);
  check("同じ時刻なら先のカード", m.activeCardIndex(cards, 30), 2);
  check("最後のカードの後は最後", m.activeCardIndex(cards, 999), 4);
  check("時刻の無いカードは選ばない", m.activeCardIndex([{ seconds: null }], 5), null);
  check("並びが時刻順でなくても読む", m.activeCardIndex([{ seconds: 30 }, { seconds: 10 }], 20), 1);
  check("NaN は null", m.activeCardIndex(cards, Number.NaN), null);
  check("次: 始まる前は最初", m.nextCardIndex(cards, 0), 0);
  check("次: ちょうどの時刻は次へ (同じ時刻は先の方)", m.nextCardIndex(cards, 16), 2);
  check("次: 最後の後は null", m.nextCardIndex(cards, 46), null);
  check("負の時刻 (戦闘開始の前) は いま なし・次は最初", [m.activeCardIndex(cards, -3), m.nextCardIndex(cards, -3)], [null, 0]);

  console.log("\n[端末に覚える設定]");
  const V1 = "dQw4w9WgXcQ";
  const V2 = "abcdefghij_";
  const stored = (v) => m.parsePrepSetting(JSON.stringify(v));
  check("覚えて読み戻す (0.1 秒に丸める)", m.parsePrepSetting(m.serializePrepSetting({ videoId: V1, starts: { [V1]: 12.34, [V2]: 0 } })), { videoId: V1, starts: { [V1]: 12.3, [V2]: 0 } });
  check("戦闘開始が未設定", stored({ videoId: V1, starts: {} }), { videoId: V1, starts: {} });
  check(
    "前の形 (選んでいる動画の 1 つだけ) も読む",
    [stored({ videoId: V1, startSeconds: 12.34 }), stored({ videoId: V1, startSeconds: null })],
    [{ videoId: V1, starts: { [V1]: 12.3 } }, { videoId: V1, starts: {} }],
  );
  check(
    "壊れた値は捨てる (JSON でない・動画 ID の形でない・空)",
    [m.parsePrepSetting("{"), stored({ videoId: "x" }), m.parsePrepSetting(null), m.parsePrepSetting("")],
    [null, null, null, null],
  );
  check(
    "おかしな秒は未設定に倒す (負・12 時間超え・文字)",
    [-1, 50_000, "12"].map((s) => [stored({ videoId: V1, startSeconds: s })?.starts, stored({ videoId: V1, starts: { [V1]: s, x: 1 } })?.starts]),
    [[{}, {}], [{}, {}], [{}, {}]],
  );
  {
    let s = m.withPrepStart(null, V1, 75.5);
    s = m.withPrepVideo(s, V2);
    check("別の動画を選んでも、前の動画の戦闘開始は残る", [s.videoId, m.prepStartOf(s, V2), m.prepStartOf(s, V1)], [V2, null, 75.5]);
    s = m.withPrepStart(s, V2, 0);
    s = m.withPrepVideo(s, V1);
    check("戻ったら前の値を使う。0 秒も「合わせた」", [s.videoId, m.prepStartOf(s, V1), m.prepStartOf(s, V2)], [V1, 75.5, 0]);
    check("設定が無い・動画が無いときは未設定", [m.prepStartOf(null, V1), m.prepStartOf(s, null)], [null, null]);
    const id = (i) => `v${String(i).padStart(10, "0")}`;
    let many = null;
    for (let i = 0; i < m.PREP_MAX_VIDEOS; i++) many = m.withPrepStart(many, id(i), i);
    many = m.withPrepStart(many, id(0), 5); // いちばん古い動画を合わせ直す
    many = m.withPrepStart(many, V1, 1);
    check(
      "覚える数には上限があり、古い方から忘れる (合わせ直した動画は残る)",
      [Object.keys(many.starts).length, m.prepStartOf(many, id(0)), m.prepStartOf(many, id(1)), m.prepStartOf(many, V1)],
      [m.PREP_MAX_VIDEOS, 5, null, 1],
    );
  }
  check("ずらし: 0 未満にしない・0.1 秒に丸める", [m.nudgeStart(0.4, -1), m.nudgeStart(10, 1), m.nudgeStart(10.06, 0)], [0, 11, 10.1]);

  console.log("\n[時刻の書式]");
  check(
    "m:ss / h:mm:ss / 負",
    [m.formatPrepClock(0), m.formatPrepClock(75.9), m.formatPrepClock(3723), m.formatPrepClock(-4.2), m.formatPrepClock(-0.4), m.formatPrepClock(-1)],
    ["0:00", "1:15", "1:02:03", "-0:04", "0:00", "-0:01"],
  );

  console.log("\n[画面の配線 (静的)]");
  const page = read("src/app/(portal)/category/[slug]/mitigation/page.tsx");
  check("軽減表のページは予習モードの枠でカードを包む", /<MitigationPrep\s+categoryId=\{category\.id\}/.test(page) && /<\/MitigationPrep>/.test(page), true);
  check("動画は動画タブと同じ一覧 (YouTube だけ)", /fetchCategoryLinks\(category\.id, "video"\)/.test(page) && /parseYouTubeId\(v\.url\)/.test(page), true);
  check("時刻の一覧は全部の列で作る (絞り込みに左右されない)", /table\.table\.headers\.map\(\(_, i\) => i\)/.test(page), true);
  const cardsSrc = read("src/components/portal/sheet-cards.tsx");
  check("カードはいまの時刻のものを目立たせる", /activeCardIndex\(shown, prepSeconds\)/.test(cardsSrc) && /aria-current=\{prepNow \? "true" : undefined\}/.test(cardsSrc), true);
  check("カードの側でページを動かさない", /scrollIntoView/.test(cardsSrc), false);
  const panel = read("src/components/portal/mitigation-prep.tsx");
  check("枠の中の一覧は scrollTop で送る (scrollIntoView はページも動かす)", /list\.scrollTop = /.test(panel) && !/\.scrollIntoView\(/.test(panel), true);
  check(
    "一覧は relative で、行の位置は offsetTop だけで読む (一覧の offsetTop を引かない)",
    [/ref=\{listRef\}\s+aria-label=\{t\.listAria\}\s+className="relative /.test(panel), /const top = item\.offsetTop;/.test(panel), /list\.offsetTop\b(?!`)/.test(panel.replace(/\/\/.*$/gm, ""))],
    [true, true, false],
  );
  check("書く前に、覚えている設定を読み直す (別のタブの分を消さない)", (panel.match(/update\(withPrep(?:Video|Start)\(latest\(\), /g) ?? []).length, 3);
  check("受け取るメッセージの origin を確かめる", /if \(!isYoutubePlayerOrigin\(e\.origin\)\) return;/.test(panel), true);
  check("送り先は埋め込みの host 固定 (\"*\" を使わない)", /PLAYER_TARGET_ORIGIN = "https:\/\/www\.youtube-nocookie\.com"/.test(panel) && !/postMessage\([^)]*"\*"/.test(panel), true);
  check("動画か時刻のあるカードが無ければ枠を出さない", /if \(videos\.length === 0 \|\| timeline\.length === 0\) return <>\{children\}<\/>;/.test(panel), true);
  check("既定は閉じる", /const \[open, setOpen\] = useState\(false\);/.test(panel), true);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
