/**
 * 死亡イベント / フェーズ遷移の正規化と要約 (src/lib/fflogs-fight-detail.ts)
 * の検証 (2026-09-06、調査ノート第 4 回 W-1 / W-2)。
 * 実行: `node scripts/check-fflogs-fight-detail.mjs`
 *
 * FFLogs 実 API には本環境から到達できないため、Summary table の
 * `deathEvents` と fights の `phaseTransitions` の形 (v2 スキーマ / 実装例
 * から確認したフィールド名) に対する契約検証という位置づけ。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SRC = "src/lib/fflogs-fight-detail.ts";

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

const outDir = mkdtempSync(join(tmpdir(), "fight-detail-check-"));
try {
  execFileSync(
    process.execPath,
    [
      // ⚠ `npx` 経由にすると Windows で ENOENT / EINVAL になる。tsc の実体を
      // 直接叩けば両方の OS で動く (全 check スクリプトで揃えてある)。
      "node_modules/typescript/bin/tsc",
      SRC,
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
  // 相対 import に拡張子を補う (tsc は付けないので、そのままでは node が読めない)。
  const compiled = join(outDir, "fflogs-fight-detail.js");
  writeFileSync(compiled, readFileSync(compiled, "utf8").replace('from "./fflogs-phase"', 'from "./fflogs-phase.js"'));
  const m = await import(
    pathToFileURL(join(outDir, "fflogs-fight-detail.js")).href
  );

  // fight はレポート開始から 1,000,000ms に始まり 8 分 (480,000ms) 続いた。
  const START = 1_000_000;
  const END = 1_480_000;

  console.log("\n[時刻の正規化]");
  check("レポート相対 → pull 相対", m.toFightRelativeMs(1_120_000, START, END), 120_000);
  check("既に pull 相対ならそのまま", m.toFightRelativeMs(120_000, START, END), 120_000);
  check("終了直後 (余白内) は許容", m.toFightRelativeMs(END + 3_000, START, END), 483_000);
  check("範囲外は捨てる", m.toFightRelativeMs(5_000_000, START, END), null);
  check("開始直前 (余白内) は 0 に丸める", m.toFightRelativeMs(START - 2_000, START, END), 0);

  console.log("\n[死亡イベントの抽出]");
  const deaths = m.extractDeathEvents(
    [
      { name: "Alice", icon: "WhiteMage", type: "WhiteMage", deathTime: START + 200_000, ability: { name: "アク・モーン", guid: 1 } },
      { name: "Bob", icon: "Paladin", deathTime: START + 195_000, ability: { name: "アク・モーン" } },
      { name: "Carol", type: "Dragoon", deathTime: START + 260_000, ability: { name: "エクサフレア" } },
      { name: "junk" },
      { deathTime: 99_999_999, icon: "Bard" },
    ],
    START,
    END,
  );
  check(
    "時刻順 / 名前は保存しない / 形が違う要素は捨てる",
    deaths,
    [
      { t: 195_000, job: "Paladin", ability: "アク・モーン" },
      { t: 200_000, job: "WhiteMage", ability: "アク・モーン", id: 1 },
      { t: 260_000, job: "Dragoon", ability: "エクサフレア" },
    ],
  );
  check("配列以外は空", m.extractDeathEvents(null, START, END), []);

  // 2026-12-15: Summary table の deathTime は pull 相対で返る。以前はレポート相対を
  // 先に試していたので、レポートの 1 本目の pull (開始から数十秒で始まる) では、
  // pull の開始までの秒数ぶん早い時刻で保存していた (本番の 2 レポートで 43〜45 秒)。
  console.log("\n[死亡の時刻: レポートの 1 本目の pull]");
  {
    // 本番で見た形: レポートの開始から 43 秒で始まり、8 分 37 秒続いた pull。
    const S1 = 43_000;
    const E1 = S1 + 517_000;
    const at = (min, sec) => (min * 60 + sec) * 1000;
    check("pull 相対の 8:13 は 8:13 のまま (以前は 7:30 になっていた)", m.deathTimeToFightRelativeMs(at(8, 13), S1, E1), at(8, 13));
    check("(対照) レポート相対を先に試す読み方では 43 秒早くなる", m.toFightRelativeMs(at(8, 13), S1, E1), at(7, 30));
    check("pull の開始直後の死亡 (0:10) もそのまま", m.deathTimeToFightRelativeMs(at(0, 10), S1, E1), at(0, 10));
    check("pull の終わり直後 (余白内) は許容", m.deathTimeToFightRelativeMs(517_000 + 3_000, S1, E1), 520_000);
    check("pull の長さを大きく超える値は、レポート相対としても収まらなければ捨てる", m.deathTimeToFightRelativeMs(5_000_000, S1, E1), null);
    const first = m.extractDeathEvents(
      [
        { icon: "WhiteMage", deathTime: at(8, 13), ability: { name: "A" } },
        { icon: "Paladin", deathTime: at(8, 35), ability: { name: "B" } },
      ],
      S1,
      E1,
    );
    check("抽出: 全滅の最後の死亡が pull の終わりの 2 秒前に来る (45 秒前ではない)", first.map((d) => d.t), [at(8, 13), at(8, 35)]);
    check("  最後の死亡から pull の終わりまで", 517_000 - first.at(-1).t, 2_000);

    // 2 本目以降: レポートの 600 秒目に始まった pull でも、経過が 600 秒を超えると
    // 以前は同じずれが起きた (pull 相対の 650 秒がレポート相対の範囲に入る)。
    const S2 = 600_000;
    const E2 = S2 + 700_000;
    check("長い 2 本目: pull 相対の 10:50 はそのまま", m.deathTimeToFightRelativeMs(650_000, S2, E2), 650_000);
    check("(対照) 以前の読み方では 0:50 になる", m.toFightRelativeMs(650_000, S2, E2), 50_000);
    check("2 本目の前半 (3:48) は、どちらの読み方でも同じ", [m.deathTimeToFightRelativeMs(228_000, S2, E2), m.toFightRelativeMs(228_000, S2, E2)], [228_000, 228_000]);
    // レポート相対で来た場合 (pull 相対の範囲に収まらない) は、従来どおり読む。
    check("レポート相対の値 (pull の長さを超える) は、開始を引く", m.deathTimeToFightRelativeMs(START + 200_000, START, END), 200_000);
    check("数でない値は捨てる", m.deathTimeToFightRelativeMs(Number.NaN, S1, E1), null);
    // `deathTime` が無く `timestamp` だけの形は、events API と同じレポート相対として読む。
    check(
      "timestamp だけの形はレポート相対 (1 本目でも開始を引く)",
      m.extractDeathEvents([{ icon: "Bard", timestamp: S1 + at(8, 13) }], S1, E1).map((d) => d.t),
      [at(8, 13)],
    );
    check(
      "deathTime があれば timestamp より先に使う",
      m.extractDeathEvents([{ icon: "Bard", deathTime: at(1, 0), timestamp: S1 + at(5, 0) }], S1, E1).map((d) => d.t),
      [at(1, 0)],
    );
  }
  // 同期済みのレポートを 1 回だけ取り直す印 (配った後の時刻で、取り直しの判定に入っている)。
  {
    const sync = readFileSync("src/lib/server/fflogs-fights.ts", "utf8").replace(/\r\n/g, "\n");
    const since = sync.match(/const DEATH_TIME_FIX_SINCE_MS = Date\.parse\("([^"]+)"\);/)?.[1] ?? "";
    check("取り直しの印がある (2026-12-15 以降の時刻)", Date.parse(since) >= Date.parse("2026-12-15T00:00:00Z"), true);
    check(
      "取り直しの判定が、3 つの印のいちばん新しい時刻を見る",
      /Date\.parse\(prev\.syncedAt\) <\s*Math\.max\(\s*DEATH_DETAIL_FORMAT_SINCE_MS,\s*DETAIL_REFETCH_SINCE_MS,\s*DEATH_TIME_FIX_SINCE_MS,\s*\)/.test(sync),
      true,
    );
    const detail = readFileSync("src/lib/fflogs-fight-detail.ts", "utf8").replace(/\r\n/g, "\n");
    check("フェーズの切り替わりは、今までどおりレポート相対を先に試す", /const t = toFightRelativeMs\(startTime, fightStartMs, fightEndMs\);/.test(detail), true);
  }
  check(
    "guid 0 / 文字列の guid",
    m.extractDeathEvents(
      [
        { deathTime: START + 1_000, icon: "Bard", ability: { name: "Unknown", guid: 0 } },
        { deathTime: START + 2_000, icon: "Bard", ability: { name: "Akh Morn", guid: "26814" } },
      ],
      START,
      END,
    ),
    [
      { t: 1_000, job: "Bard", ability: "Unknown" },
      { t: 2_000, job: "Bard", ability: "Akh Morn", id: 26814 },
    ],
  );
  // L-7 (2026-09-08): 表示名は **表示言語で選ぶ**。その言語の名前が
  // 無ければ FFLogs が返した名前に落ちる (別言語の名前は出さない)。
  check(
    "表示名: ja は ja を、無ければ元の名前",
    [
      m.deathAbilityLabel({ ability: "Akh Morn", ja: "アク・モーン" }, "ja"),
      m.deathAbilityLabel({ ability: "Akh Morn" }, "ja"),
      m.deathAbilityLabel({ ability: null }, "ja"),
    ],
    ["アク・モーン", "Akh Morn", null],
  );
  check(
    "表示名: en は en を使い、ja が入っていても使わない",
    [
      m.deathAbilityLabel({ ability: "アク・モーン", en: "Akh Morn" }, "en"),
      m.deathAbilityLabel({ ability: "アク・モーン", ja: "アク・モーン" }, "en"),
    ],
    ["Akh Morn", "アク・モーン"],
  );
  check("locale 既定は ja", m.deathAbilityLabel({ ability: "x", ja: "エックス" }), "エックス");
  // ⚠ summarizeWipe は **表示言語を決めない** (DB 行を読む server 側で
  //   locale を知らないまま呼ばれる)。生の名前 + id + ja / en を持たせ、
  //   言語の選択は wipeAbilityLabel / formatWipeLabel が行う。
  const wipeJa = m.summarizeWipe(
    [
      {
        t: 5_000,
        job: "Paladin",
        ability: "Akh Morn",
        id: 26814,
        ja: "アク・モーン",
      },
    ],
    null,
    false,
  );
  check(
    "ワイプ要約は生の名前 / id / ja を持つ",
    [wipeJa.ability, wipeJa.id, wipeJa.ja ?? null, wipeJa.en ?? null],
    ["Akh Morn", 26814, "アク・モーン", null],
  );
  check(
    "ワイプ要約の技名は locale で選ぶ",
    [m.wipeAbilityLabel(wipeJa, "ja"), m.wipeAbilityLabel(wipeJa, "en")],
    ["アク・モーン", "Akh Morn"],
  );

  console.log("\n[フェーズ遷移の正規化]");
  const transitions = m.normalizePhaseTransitions(
    [
      { id: 2, startTime: START + 130_000 },
      { id: 1, startTime: START },
      { id: 2, startTime: START + 130_000 },
      { id: 3, startTime: START + 300_000 },
    ],
    START,
    END,
  );
  check("昇順 + 同 ID 連続は畳む", transitions, [
    { id: 1, t: 0 },
    { id: 2, t: 130_000 },
    { id: 3, t: 300_000 },
  ]);
  check(
    "先頭が 0 でなければ前フェーズを補う",
    m.normalizePhaseTransitions([{ id: 2, startTime: START + 90_000 }], START, END),
    [
      { id: 1, t: 0 },
      { id: 2, t: 90_000 },
    ],
  );
  check(
    "先頭 ID が 1 で 0 から始まらないなら 0 に寄せる",
    m.normalizePhaseTransitions([{ id: 1, startTime: START + 500 }], START, END),
    [{ id: 1, t: 0 }],
  );
  check("空 / 非配列は null", m.normalizePhaseTransitions([], START, END), null);
  check("非配列は null", m.normalizePhaseTransitions(undefined, START, END), null);

  console.log("\n[滞在区間]");
  check("区間の長さ", m.phaseSpans(transitions, END - START), [
    { id: 1, start: 0, dur: 130_000 },
    { id: 2, start: 130_000, dur: 170_000 },
    { id: 3, start: 300_000, dur: 180_000 },
  ]);
  check(
    "戦闘時間を超える遷移は切り詰める",
    m.phaseSpans([{ id: 1, t: 0 }, { id: 2, t: 600_000 }], 480_000),
    [{ id: 1, start: 0, dur: 480_000 }],
  );
  check("null は null", m.phaseSpans(null, 100), null);
  check("時刻 → フェーズ", m.phaseAt(transitions, 200_000), 2);
  check("時刻 → フェーズ (境界)", m.phaseAt(transitions, 300_000), 3);
  check("遷移なし → null", m.phaseAt(null, 10), null);

  console.log("\n[ワイプ要約]");
  const wipe = m.summarizeWipe(deaths, transitions, false);
  check("最初の死亡 + 10 秒以内クラスタ + フェーズ", wipe, {
    t: 195_000,
    job: "Paladin",
    ability: "アク・モーン",
    cluster: 2,
    total: 3,
    phase: 2,
  });
  check("kill は null", m.summarizeWipe(deaths, transitions, true), null);
  check("死亡 0 は null", m.summarizeWipe([], null, false), null);
  check("未取得は null", m.summarizeWipe(null, null, false), null);
  check("表示ラベル", m.formatWipeLabel(wipe), "PLD ← アク・モーン +1");
  // 2026-12-24: 技名も ID も無い死亡は、敵の技でない死亡 (FFLogs の Environment)。
  // ID だけあるものは名前が引けていないだけなので「不明」のまま。
  const nameless = (extra = {}) => ({ t: 0, job: "Unknown Job", ability: null, cluster: 1, total: 1, phase: null, ...extra });
  check(
    "環境の死亡か (名前も ID も無い / ID だけある / ID が 0 / 名前がある / 片方の言語だけある)",
    [{}, { id: 26814 }, { id: 0 }, { ability: "Akh Morn" }, { en: "Akh Morn" }].map((x) => m.isEnvironmentDeath(nameless(x))),
    [true, false, true, false, false],
  );
  check("環境の死亡のラベル", m.formatWipeLabel(nameless()), "UNK ← 環境 (落下など)");
  check("環境の死亡のラベル (en)", m.formatWipeLabel(nameless({ cluster: 2, total: 3 }), "en"), "UNK ← Environment (falls etc.) +1");
  check("ID だけある技は不明", [m.formatWipeLabel(nameless({ id: 26814 })), m.deathCauseLabel(nameless({ id: 26814 }), "en")], ["UNK ← 不明", "Unknown"]);
  check("locale 省略時は日本語", m.formatWipeLabel(wipe, "ja"), "PLD ← アク・モーン +1");

  // 2026-12-24: 敵の技でない死亡の「最後に受けた技」。Deaths の表の形は公開実装の型
  // から取ったもの (実物の応答は本番の同期で確かめる)。
  console.log("\n[最後に受けた技 (推定)]");
  {
    const env = (t, job) => ({ t, job, ability: null });
    const ev = (timestamp, name, guid, extra = {}) => ({ timestamp, type: "damage", ability: { name, guid, type: 1024 }, amount: 90887, ...extra });
    const row = (fight, timestamp, icon, events, extra = {}) => ({ name: "Alice", id: 3, type: icon, icon, fight, timestamp, events, ...extra });
    const run = (deaths, entries, { id = 8, start = START, end = END } = {}) => {
      const list = deaths.map((d) => ({ ...d }));
      const stats = m.attachLastHits([{ id, startMs: start, endMs: end, deaths: list }], { data: { entries } });
      return { hits: list.map((d) => d.hit ?? null), stats };
    };
    const one = (events, extra) => run([env(200_000, "Bard")], [row(8, START + 200_000, "Bard", events, extra)]).hits[0];
    const AT = START + 200_000;

    check("いちばん新しい被弾を採る (並びは新しい順でも古い順でもよい)", [
      one([ev(AT - 2_100, "光の津波", 40187), ev(AT - 6_000, "光の波動", 40186)]),
      one([ev(AT - 6_000, "光の波動", 40186), ev(AT - 2_100, "光の津波", 40187)]),
    ], [
      { ability: "光の津波", id: 40187, gap: 2_100 },
      { ability: "光の津波", id: 40187, gap: 2_100 },
    ]);
    check("通常攻撃・継続ダメージ・味方から・回復は飛ばして、その前の技を採る", [
      one([ev(AT - 500, "攻撃", 40099), ev(AT - 3_000, "バーンアウト", 40150)])?.ability,
      one([ev(AT - 500, "Attack", 7), ev(AT - 3_000, "Burnout", 40150)])?.ability,
      one([ev(AT - 500, "ペイン", 1000001, { tick: true }), ev(AT - 3_000, "バーンアウト", 40150)])?.ability,
      one([ev(AT - 500, "何か", 5, { sourceIsFriendly: true }), ev(AT - 3_000, "バーンアウト", 40150)])?.ability,
      one([ev(AT - 500, "ケアルラ", 135, { type: "heal" }), ev(AT - 3_000, "バーンアウト", 40150)])?.ability,
    ], ["バーンアウト", "Burnout", "バーンアウト", "バーンアウト", "バーンアウト"]);
    check("10 秒より前の被弾・死亡より後の被弾・被弾なしは付けない", [
      one([ev(AT - 10_000, "ぎりぎり", 9)])?.gap,
      one([ev(AT - 10_001, "前の場面", 9)]),
      one([ev(AT + 1, "後", 9)]),
      one([]),
      one(undefined),
    ], [10_000, null, null, null, null]);
    check("致命の一撃の名前がある行には付けない (空の欄は「無い」と同じ)", [
      one([ev(AT - 1_000, "光の津波", 1)], { killingBlow: { name: "アク・モーン", guid: 2 } }),
      one([ev(AT - 1_000, "光の津波", 1)], { killingBlow: {} })?.ability,
      one([ev(AT - 1_000, "光の津波", 1)], { killingBlow: null })?.ability,
    ], [null, "光の津波", "光の津波"]);
    check(
      "同じ pull・近い時刻・同じジョブの行だけに当てる",
      [
        run([env(200_000, "Bard")], [row(9, AT, "Bard", [ev(AT - 1, "別の pull", 1)])]).stats.matched,
        run([env(200_000, "Bard")], [row(8, AT, "Dancer", [ev(AT - 1, "別の人", 1)])]).stats.matched,
        run([env(200_000, "Bard")], [row(8, AT + 3_001, "Bard", [ev(AT, "離れた時刻", 1)])]).stats.matched,
        run([env(200_000, "Dark Knight")], [row(8, AT + 2_000, "DarkKnight", [ev(AT, "同じ死亡", 1)])]).stats.matched,
      ],
      [0, 0, 0, 1],
    );
    check(
      "同じジョブが続けて落ちても、1 行は 1 つの死亡にだけ使う",
      run(
        [env(200_000, "Bard"), env(201_000, "Bard")],
        [row(8, AT + 1_000, "Bard", [ev(AT, "後の技", 2)]), row(8, AT, "Bard", [ev(AT - 1_000, "先の技", 1)])],
      ).hits.map((h) => h?.ability),
      ["先の技", "後の技"],
    );
    check(
      "敵の技の死亡には付けない (数にも入れない)",
      run([{ t: 200_000, job: "Bard", ability: "アク・モーン" }, { t: 200_000, job: "Bard", ability: null, id: 26814 }], [row(8, AT, "Bard", [ev(AT - 1, "光の津波", 1)])]),
      { hits: [null, null], stats: { environment: 0, entries: 1, matched: 0, hinted: 0 } },
    );
    // 1 本目の pull (開始 43 秒) で、行が pull 相対で返っても、レポート相対で返っても当たる。
    const first = { id: 1, start: 43_000, end: 560_000 };
    check(
      "時刻がレポート相対でも pull 相対でも当たる (pull 相対は fight の番号があるときだけ)",
      [
        run([env(100_000, "Bard")], [row(1, 143_000, "Bard", [ev(142_000, "A", 1)])], first).hits[0]?.gap,
        run([env(100_000, "Bard")], [row(1, 100_000, "Bard", [ev(99_000, "A", 1)])], first).hits[0]?.gap,
        run([env(100_000, "Bard")], [row(undefined, 143_000, "Bard", [ev(142_000, "A", 1)])], first).hits[0]?.gap,
        run([env(100_000, "Bard")], [row(undefined, 100_000, "Bard", [ev(99_000, "A", 1)])], first).stats.matched,
      ],
      [1_000, 1_000, 1_000, 0],
    );
    check(
      "形が違う応答では何も付けず、落ちない",
      [null, "x", {}, { data: null }, { data: { entries: {} } }, { data: { entries: [null, 3, {}] } }].map(
        (raw) => m.attachLastHits([{ id: 8, startMs: START, endMs: END, deaths: [env(1, "Bard")] }], raw).hinted,
      ),
      [0, 0, 0, 0, 0, 0],
    );
    const shape = m.describeDeathTable({ data: { entries: [row(8, AT, "Bard", [ev(AT - 1, "光の津波", 1)])] } });
    check(
      "ログに残す形の文は欄の名前だけ (プレイヤー名と技名は出ない)",
      [shape, /Alice|光の津波/.test(shape), m.describeDeathTable(null), m.describeDeathTable({ data: { entries: [] } })],
      ["entry name,id,type,icon,fight,timestamp,events / events array(1) timestamp,type,ability,amount", false, "table null", "table data"],
    );

    const hit = { ability: "Luminous Hammer", id: 40187, ja: "光の津波", gap: 2_100 };
    // Deaths の表だけ読めなかった回に、保存してある分を写す (2026-12-29)。
    const keep = (deaths, before) => {
      const list = deaths.map((d) => ({ ...d }));
      return [m.keepLastHits(list, before), list.map((d) => d.hit?.ability ?? null)];
    };
    const SAVED = [{ ...env(200_000, "Bard"), hit }, { ...env(200_000, "Bard"), hit: { ...hit, ability: "二人目" } }, { ...env(300_000, "Dancer"), hit }];
    check(
      "保存してある分を、時刻とジョブが同じ環境の死亡にだけ写す (同じ時刻の 2 人は 1 つずつ)",
      [
        keep([env(200_000, "Bard"), env(200_000, "Bard"), env(200_000, "Bard")], SAVED),
        keep([env(200_001, "Bard"), env(300_000, "Bard")], SAVED),
        keep([{ ...env(300_000, "Dancer"), ability: "アク・モーン" }, { ...env(300_000, "Dancer"), hit: { ...hit, ability: "今回の分" } }], SAVED),
        [null, "x", [], [null, { t: 1 }]].map((before) => keep([env(200_000, "Bard")], before)[0]),
      ],
      [[2, ["Luminous Hammer", "二人目", null]], [0, [null, null]], [0, [null, "今回の分"]], [0, 0, 0, 0]],
    );
    // 技名の辞書を引けなかった回に、保存してある名前を写す (2026-12-29)。
    const names = (deaths, before) => {
      const list = JSON.parse(JSON.stringify(deaths));
      const n = m.keepAbilityNames(list, before);
      return [n, m.deathAbilities(list).map((a) => [a.ja ?? null, a.en ?? null])];
    };
    const blow = (id, ability, over) => ({ t: 1_000, job: "Bard", ability, id, ...over });
    const NAMED = [[blow(26814, "Akh Morn", { ja: "アク・モーン" })], null, "x", [{ ...env(5, "Bard"), hit }], [blow(7, "光る剣", { en: "Shining Blade" })]];
    check(
      "保存してある技名を、同じ ID の技に写す (別の pull の分も・最後に受けた技も)",
      [
        names([blow(26814, "Akh Morn"), { ...env(9, "Bard"), hit: { ability: "Luminous Hammer", id: 40187, gap: 5 } }], NAMED),
        names([blow(40187, "Luminous Hammer"), blow(7, "光る剣")], NAMED),
      ],
      [[2, [["アク・モーン", null], [null, null], ["光の津波", null]]], [2, [["光の津波", null], [null, "Shining Blade"]]]],
    );
    check(
      "  今回引けた名前・元の名前と同じもの・ID の無い技・知らない ID は変えない",
      [
        names([blow(26814, "Akh Morn", { ja: "今回の名前" })], NAMED),
        names([blow(26814, "アク・モーン")], NAMED),
        names([blow(undefined, "Akh Morn"), blow(999, "Akh Morn")], NAMED), names([blow(0, "別の技")], [[blow(0, "Akh Morn", { ja: "アク・モーン" })]]),
        [[], [null], [[blow(0, "Akh Morn", { ja: "アク・モーン" })]]].map((before) => names([blow(26814, "Akh Morn")], before)[0]),
      ],
      [[0, [["今回の名前", null]]], [0, [[null, null]]], [0, [[null, null], [null, null]]], [0, [[null, null]]], [0, 0, 0]],
    );
    const saved = m.asDeathEvents(JSON.parse(JSON.stringify([
      { t: 200_000, job: "Bard", ability: null, hit },
      { t: 201_000, job: "Bard", ability: null, hit: { ability: "", gap: 1 } },
      { t: 202_000, job: "Bard", ability: null, hit: { ability: "x" } },
      { t: 203_000, job: "Bard", ability: null, hit: "x" },
    ])));
    check("保存した形を読み戻せる (欠けた形は捨てる)", saved.map((d) => d.hit ?? null), [hit, null, null, null]);
    const w1 = m.summarizeWipe(saved, null, false);
    check("ワイプ要約に入る / 敵の技の死亡に付いていても出さない", [
      w1.hit ?? null,
      m.summarizeWipe([{ t: 1, job: "Bard", ability: "A", hit }], null, false).hit ?? null,
    ], [hit, null]);
    check("ラベルは死因と分けて添える (日英)", [m.formatWipeLabel(w1), m.formatWipeLabel(w1, "en"), m.lastHitNote(null)], [
      "BRD ← 環境 (落下など)・推定: 光の津波 +3",
      "BRD ← Environment (falls etc.) · last hit: Luminous Hammer +3",
      "",
    ]);
    const c = (ability, h) => ({ t: 0, job: null, ability, cluster: 1, total: 1, phase: null, ...(h ? { hit: { ability: h, gap: 1 } } : {}) });
    check(
      "集計の名前と件数は「環境」のまま変えず、内訳を別に添える",
      m.wipeCauseCounts([c(null, "光の津波"), c(null, "バーンアウト"), c(null, "光の津波"), c(null), c("アク・モーン")]),
      [
        { ability: "環境 (落下など)", count: 4, hits: [{ ability: "光の津波", count: 2 }, { ability: "バーンアウト", count: 1 }] },
        { ability: "アク・モーン", count: 1 },
      ],
    );
  }

  console.log("\n[ジョブ略称]");
  check("既知", m.jobAbbr("Pictomancer"), "PCT");
  check("スペース入り", m.jobAbbr("Dark Knight"), "DRK");
  check("null", m.jobAbbr(null), "—");

  console.log("\n[集計]");
  const w = (ability, phase = null) => ({ t: 0, job: null, ability, cluster: 1, total: 1, phase });
  check(
    "技名で数え多い順 (同数は名前順)",
    m.wipeCauseCounts([w("B"), w("A"), null, w("B"), w(null), undefined]),
    [
      { ability: "B", count: 2 },
      { ability: "A", count: 1 },
      { ability: "環境 (落下など)", count: 1 },
    ],
  );
  check("上限", m.wipeCauseCounts([w("A"), w("B"), w("C")], 2).length, 2);
  check(
    "環境の死亡も locale で選ぶ",
    m.wipeCauseCounts([w(null), w(null), w("A")], 5, "en"),
    [
      { ability: "Environment (falls etc.)", count: 2 },
      { ability: "A", count: 1 },
    ],
  );
  const totals = m.phaseTimeTotals([
    [{ id: 1, start: 0, dur: 100 }, { id: 2, start: 100, dur: 300 }],
    null,
    [{ id: 1, start: 0, dur: 100 }],
  ]);
  check("フェーズ合計と割合", totals, [
    { id: 1, ms: 200, share: 0.4 },
    { id: 2, ms: 300, share: 0.6 },
  ]);
  check("区間なしは空", m.phaseTimeTotals([null, undefined]), []);

  console.log("\n[フェーズ初到達]");
  const reach = m.firstPhaseReaches([
    // 1 本目 P1 まで (10 分) → 2 本目 P2 (5 分) → 3 本目 P1 に戻る → 4 本目 P4 まで一気に
    { startMs: 400, durationMs: 600_000, reachedPhase: 1, date: "2026-01-01" },
    { startMs: 100, durationMs: 300_000, reachedPhase: 1, date: "2026-01-01" },
    { startMs: 900, durationMs: 120_000, reachedPhase: 2, date: "2026-01-02" },
    { startMs: 1200, durationMs: 60_000, reachedPhase: 1, date: "2026-01-02" },
    { startMs: 1500, durationMs: 240_000, reachedPhase: 4, date: "2026-01-03" },
  ]);
  check("開始時刻順に累積し、飛ばした P3 もその pull で記録", reach, [
    { id: 2, ms: 1_020_000, pulls: 3, date: "2026-01-02" },
    { id: 3, ms: 1_320_000, pulls: 5, date: "2026-01-03" },
    { id: 4, ms: 1_320_000, pulls: 5, date: "2026-01-03" },
  ]);
  check("到達フェーズ不明の pull は数だけ進む", m.firstPhaseReaches([
    { startMs: 1, durationMs: 1000, reachedPhase: null, date: null },
    { startMs: 2, durationMs: 1000, reachedPhase: 2, date: "2026-02-02" },
  ]), [{ id: 2, ms: 2000, pulls: 2, date: "2026-02-02" }]);
  check("P1 止まりなら空", m.firstPhaseReaches([
    { startMs: 1, durationMs: 1000, reachedPhase: 1, date: null },
  ]), []);
  check("空入力", m.firstPhaseReaches([]), []);

  console.log("\n[参加者名 (W-6)]");
  check(
    "composition から名前を拾う",
    m.extractPlayerNames([
      { name: "Taro Yamada", type: "WhiteMage" },
      { name: "Hanako Sato", type: "Warrior" },
    ]),
    ["Taro Yamada", "Hanako Sato"],
  );
  check(
    "damageDone の形 (total つき) でも拾える",
    m.extractPlayerNames([{ name: "Taro Yamada", type: "Samurai", total: 12345 }]),
    ["Taro Yamada"],
  );
  check("ペット行は落とす", m.extractPlayerNames([
    { name: "Taro Yamada", type: "Summoner" },
    { name: "Demi-Bahamut", type: "Pet" },
  ]), ["Taro Yamada"]);
  check("重複は 1 回だけ", m.extractPlayerNames([
    { name: "Taro Yamada", type: "Samurai" },
    { name: "Taro Yamada", type: "Samurai" },
  ]), ["Taro Yamada"]);
  check("名前を持たない形は null", m.extractPlayerNames([{ total: 1 }]), null);
  check("配列以外は null", m.extractPlayerNames(null), null);
  check("空配列は null", m.extractPlayerNames([]), null);
  check(
    "制御文字入り / 長すぎる名前は落とす",
    m.extractPlayerNames([
      { name: "bad" + String.fromCharCode(1) + "name" },
      { name: "x".repeat(65) },
      { name: "Ok Name" },
    ]),
    ["Ok Name"],
  );

  console.log("\n[書式]");
  check("m:ss", m.formatMs(125_400), "2:05");
  check("h:mm:ss", m.formatMs(3_725_000), "1:02:05");
  check("負値は 0", m.formatMs(-5), "0:00");
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
