/**
 * 死亡の直前 (src/lib/logs/death-leadup.ts) の検証 (2026-09-08、W-8)。
 * 実行: `node scripts/check-death-leadup.mjs`
 *
 * FFLogs の実 API はこの環境から叩けないため、`events(dataType: Deaths,
 * includeResources: true)` のレスポンス形 (v2 スキーマ / 実装例から確認した
 * フィールド名) に対する契約検証という位置づけ。固定したいのは:
 *
 *   1. timestamp が **レポート相対** で来るので pull 相対に直すこと
 *      (直さないと「開始 0:00 に全員死亡」になる)
 *   2. 資源が `targetResources` / `sourceResources` のどちらでも読めること
 *   3. **ダメージダウン (1002911) の判定** が効いていること
 *   4. 範囲外のイベントを捨てること (別 pull の混入)
 *
 * ⚠ tsc は `process.execPath` + `node_modules/typescript/bin/tsc` で起動する
 *   (`npx` 経由は Windows で ENOENT / EINVAL になり、CI の ubuntu では
 *   通るので壊れていることに気付けない)。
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

const outDir = mkdtempSync(join(tmpdir(), "death-leadup-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/logs/death-leadup.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  const m = await import(pathToFileURL(join(outDir, "death-leadup.js")).href);

  const START = 1_000_000;
  const END = 1_480_000;

  const parsed = m.parseDeathLeadUp(
    {
      data: [
        {
          timestamp: START + 200_000,
          icon: "WhiteMage",
          ability: { name: "アク・モーン", guid: 1 },
          targetResources: {
            hitPoints: 0,
            maxHitPoints: 120_000,
            absorb: 0,
            auras: [
              { ability: 1001203, name: "堅陣", stacks: 1 },
              { ability: 1002911, name: "ダメージダウン" },
              { ability: 1001203, name: "堅陣" },
            ],
          },
        },
        {
          // 資源が sourceResources 側に来るケース。
          timestamp: START + 100_000,
          type: "Paladin",
          ability: { name: "エクサフレア" },
          sourceResources: {
            hitPoints: 4_500,
            maxHitPoints: 150_000,
            absorb: 2_000,
            auras: [{ abilityGameID: 1001191, name: "インビンシブル" }],
          },
        },
        // 別 pull の混入 (範囲外)。
        { timestamp: 9_000_000, icon: "Bard" },
        // 形が違う要素。
        { icon: "Bard" },
        null,
      ],
    },
    START,
    END,
  );

  console.log("\n[時刻と並び]");
  check(
    "レポート相対 → pull 相対 / 時刻昇順 / 範囲外を捨てる",
    parsed.map((d) => [d.t, d.job]),
    [
      [100_000, "Paladin"],
      [200_000, "WhiteMage"],
    ],
  );

  console.log("\n[資源]");
  check(
    "targetResources から HP / シールド",
    [parsed[1].hp, parsed[1].maxHp, parsed[1].shield],
    [0, 120_000, 0],
  );
  check(
    "sourceResources でも読める",
    [parsed[0].hp, parsed[0].maxHp, parsed[0].shield],
    [4_500, 150_000, 2_000],
  );

  console.log("\n[効果]");
  check(
    "重複を畳んで名前のまま並べる",
    parsed[1].auras.map((a) => [a.id, a.name]),
    [
      [1001203, "堅陣"],
      [1002911, "ダメージダウン"],
    ],
  );
  check(
    "ダメージダウンの判定",
    [parsed[1].damageDown, parsed[0].damageDown],
    [true, false],
  );
  check("ID は定数で持つ", m.DAMAGE_DOWN_ABILITY_ID, 1002911);

  console.log("\n[入力の形]");
  check("素の配列", m.parseDeathLeadUp([{ timestamp: START, icon: "Bard" }], START, END).length, 1);
  check(
    "events.data の入れ子",
    m.parseDeathLeadUp({ events: { data: [{ timestamp: START, icon: "Bard" }] } }, START, END).length,
    1,
  );
  check("配列でなければ空", m.parseDeathLeadUp(null, START, END), []);
  check("data が無ければ空", m.parseDeathLeadUp({ foo: 1 }, START, END), []);

  // 2026-12-15: 本番の実データでは、死亡イベントは時刻と `type: "death"` だけだった
  // (致命技も資源も無い)。画面には「8:13 DEA」のような行だけが並んでいた。
  console.log("\n[本番で見た形: 時刻と type: \"death\" だけ]");
  {
    const bare = m.parseDeathLeadUp(
      { data: [
        { timestamp: START + 493_000 - 13_000, type: "death", sourceID: 3, targetID: 3, fight: 1 },
        { timestamp: START + 479_000, type: "death", sourceID: 5, targetID: 5, fight: 1 },
      ] },
      START,
      END,
    );
    check("行は読める (時刻は pull 相対)", bare.map((d) => d.t), [479_000, 480_000]);
    check("出来事の種類 (death) をジョブ名にしない (以前は DEA と出ていた)", bare.map((d) => d.job), [null, null]);
    check("時刻しか無い → 詳細なし", m.leadUpHasDetail(bare), false);
    check("(対照) 最初の例 (HP・効果つき) は詳細あり", m.leadUpHasDetail(parsed), true);
    check("0 件は詳細なし", m.leadUpHasDetail([]), false);
    const one = (over) => [{ t: 1, job: null, ability: null, hp: null, maxHp: null, shield: null, auras: [], damageDown: false, ...over }];
    check(
      "ジョブ・致命技・HP・シールド・効果のどれか 1 つでもあれば詳細あり",
      [one({ job: "Bard" }), one({ ability: "A" }), one({ hp: 0 }), one({ shield: 0 }), one({ auras: [{ name: "x", id: 1, stacks: null }] })].map((d) => m.leadUpHasDetail(d)),
      [true, true, true, true, true],
    );
    check("type がジョブ名の形 (大文字で始まる) なら今までどおり使う", m.parseDeathLeadUp([{ timestamp: START, type: "DarkKnight" }], START, END)[0].job, "DarkKnight");
    check("icon があれば type より先に使う", m.parseDeathLeadUp([{ timestamp: START, icon: "Sage", type: "death" }], START, END)[0].job, "Sage");
    const panel = readFileSync("src/components/portal/logs/pull-detail-panel.tsx", "utf8").replace(/\r\n/g, "\n");
    check(
      "画面: 時刻しか無いときは行を並べず、取れなかったと伝える",
      /if \(!leadUpHasDetail\(leadUp\.deaths\)\) \{\s*return \(\s*<span[^>]*>\s*\{m\.logs\.leadUpTimeOnly\}/.test(panel),
      true,
    );
  }


  // 2026-12-16 (L-25): 死亡ごとの「直前の窓」を読む。応答の形は、調査 第 5 回で
  // 実物の応答 JSON と公開の実装から確かめたフィールド名で作った (本番の応答
  // そのものではない。本番で 1 回読んで確かめる)。
  console.log("\n[L-25: 死亡の一覧と名前の表]");
  {
    const refs = m.parseDeathRefs({
      data: [
        { timestamp: START + 200_000, type: "death", sourceID: 3, targetID: 3, killerID: 40, killingAbilityGameID: 40_001, abilityGameID: 40_001, fight: 7 },
        { timestamp: START + 100_000, type: "death", sourceID: 5, targetID: 5, killerID: 40, killingAbilityGameID: 0, fight: 7 },
        { timestamp: START + 150_000, type: "resurrect", targetID: 5 },
        { timestamp: START + 160_000, type: "death" },
        null,
      ],
    });
    check(
      "death だけを時刻順に・targetID の無いものは捨てる・致命技 0 は null",
      refs.map((r) => [r.ts - START, r.targetId, r.killingAbilityId]),
      [
        [100_000, 5, null],
        [200_000, 3, 40_001],
      ],
    );
    const master = m.parseLeadUpMaster({
      abilities: [
        { gameID: 40_001, name: "Hard Hit" },
        { gameID: 1_000_062, name: "Damage Down" },
        { gameID: 1_001_191, name: "Rampart" },
        { gameID: 1_002_000, name: "ダメージ低下" },
        { gameID: 1_000_999, name: "Vulnerability Up" },
        { gameID: "x", name: "壊れた行" },
      ],
      actors: [
        { id: 3, name: "A", subType: "WhiteMage" },
        { id: 5, name: "B", subType: "Paladin" },
        { id: 9, name: "Pet", subType: "pet" },
      ],
    });
    check("技・効果の名前の表", [...master.abilities.keys()], [40_001, 1_000_062, 1_001_191, 1_002_000, 1_000_999]);
    check("ジョブは大文字で始まる subType だけ", [...master.jobs.entries()], [[3, "WhiteMage"], [5, "Paladin"]]);
    check("形が違えば空の表", [m.parseLeadUpMaster(null).abilities.size, m.parseLeadUpMaster(null).jobs.size], [0, 0]);

    console.log("\n[L-25: 窓と問い合わせ]");
    const wins = m.planLeadUpWindows(refs, START, END);
    check(
      "窓は死亡の 10 秒前〜0.5 秒後 (pull の開始より前にはしない)",
      wins.map((w) => [w.index, w.start - START, w.end - START]),
      [
        [0, 90_000, 100_500],
        [1, 190_000, 200_500],
      ],
    );
    const early = m.planLeadUpWindows([{ ts: START + 3_000, targetId: 2, killingAbilityId: null }], START, END);
    check("開始 3 秒の死亡は pull の開始から", early[0].start, START);
    const many = Array.from({ length: 12 }, (_, i) => ({ ts: START + 10_000 * (i + 1), targetId: i + 1, killingAbilityId: null }));
    check("死亡は先の 8 件まで", m.planLeadUpWindows(many, START, END).length, 8);
    check("pull の範囲外の死亡は捨てる", m.planLeadUpWindows([{ ts: 9_000_000, targetId: 1, killingAbilityId: null }], START, END).length, 0);
    const q = m.buildLeadUpWindowQuery(wins, START, true);
    check("別名は死亡ごとに 3 本 (被ダメージ・付与・弱体)", (q.match(/\b[dbg][0-9]+: events\(/g) ?? []).length, 6);
    check("被ダメージは includeResources つき", /d0: events\(dataType: DamageTaken, fightIDs: \[\$fight\], targetID: 5, startTime: 1090000, endTime: 1100500, includeResources: true/.test(q), true);
    check("付与と弱体は pull の開始から", /b1: events\(dataType: Buffs, fightIDs: \[\$fight\], targetID: 3, startTime: 1000000, endTime: 1200500/.test(q), true);
    check("ポイントの内訳を取る", /rateLimitData \{ pointsSpentThisHour currentRequest \}/.test(q), true);
    check("withCost=false では取らない", /rateLimitData/.test(m.buildLeadUpWindowQuery(wins, START, false)), false);
    {
      const fq = m.buildLeadUpWindowQuery(m.planLeadUpWindows([{ ts: START + 100_000.6, targetId: 5, killingAbilityId: null }], START + 0.4, END), START + 0.4, false);
      check("数は整数で埋める (小数の時刻でも小数点が出ない)", /(startTime|endTime|targetID): [0-9]+[.]/.test(fq), false);
      check("(対照) 丸めた値が入っている", /startTime: 1090001, endTime: 1100501/.test(fq), true);
    }

    console.log("\n[L-25: 窓の読み方]");
    const T = START + 200_000;
    const report = {
      d1: { data: [
        { timestamp: T - 4_000, type: "calculateddamage", targetID: 3, packetID: 10, amount: 30_000, targetResources: { hitPoints: 90_000, maxHitPoints: 100_000, absorb: 0 } },
        { timestamp: T - 3_900, type: "damage", targetID: 3, packetID: 10, abilityGameID: 40_002, amount: 30_000, targetResources: { hitPoints: 60_000, maxHitPoints: 100_000, absorb: 0 } },
        { timestamp: T - 10, type: "calculateddamage", targetID: 3, packetID: 11, amount: 80_000, targetResources: { hitPoints: 52_000, maxHitPoints: 100_000, absorb: 5_000 } },
        { timestamp: T + 20, type: "damage", targetID: 3, packetID: 11, abilityGameID: 40_001, amount: 52_000, absorbed: 5_000, overkill: 23_000, targetResources: { hitPoints: 0, maxHitPoints: 100_000, absorb: 0 } },
        // 別の人への被ダメージ (混ざっても読まない)。
        { timestamp: T, type: "damage", targetID: 4, packetID: 11, amount: 1, targetResources: { hitPoints: 1, maxHitPoints: 2 } },
      ] },
      b1: { data: [
        { timestamp: START + 1_000, type: "applybuff", targetID: 3, abilityGameID: 1_001_191 },
        { timestamp: START + 5_000, type: "applybuff", targetID: 3, abilityGameID: 1_001_500 },
        { timestamp: START + 9_000, type: "removebuff", targetID: 3, abilityGameID: 1_001_500 },
        // 死亡と同じ時刻の一斉の解除では消さない。
        { timestamp: T, type: "removebuff", targetID: 3, abilityGameID: 1_001_191 },
      ] },
      g1: { data: [
        { timestamp: START + 50_000, type: "applydebuff", targetID: 3, abilityGameID: 1_000_062 },
        { timestamp: START + 60_000, type: "applydebuffstack", targetID: 3, abilityGameID: 1_000_999, stack: 2 },
        { timestamp: START + 70_000, type: "applydebuff", targetID: 8, abilityGameID: 1_000_777 },
      ] },
    };
    const d = m.readLeadUpWindow(report, wins[1], master, START);
    check("時刻は pull 相対", d.t, 200_000);
    check("ジョブは名前の表の subType", d.job, "WhiteMage");
    check("致命技は killingAbilityGameID の名前", d.ability, "Hard Hit");
    check("HP は致命の一撃の前 (対の calculateddamage)", [d.hp, d.maxHp], [52_000, 100_000]);
    check("シールドは一撃の前の absorb", d.shield, 5_000);
    check(
      "効果は死亡の手前まで再生 (外れたもの・他人のものは入らない)",
      d.auras.map((a) => [a.id, a.name, a.stacks]),
      [
        [1_001_191, "Rampart", null],
        [1_000_062, "Damage Down", null],
        [1_000_999, "Vulnerability Up", 2],
      ],
    );
    check("ダメージダウン (汎用の 1000062)", d.damageDown, true);
    check("詳細あり", m.leadUpHasDetail([d]), true);

    // calculateddamage が無いとき: 被弾後の HP + 受けた量で被弾の前を出す。
    const noCalc = { d1: { data: [report.d1.data[3]] } };
    const d2 = m.readLeadUpWindow(noCalc, wins[1], master, START);
    check("対が無ければ 被弾後の HP + 受けた量", d2.hp, 52_000);
    check("対が無ければ シールドはその一撃で吸った量", d2.shield, 5_000);
    check("付け外しが無ければ効果は空", d2.auras, []);

    // 窓が空 (被ダメージが取れなかった) でも、ジョブと致命技は出す。
    const empty = m.readLeadUpWindow({}, wins[1], master, START);
    check("窓が空: HP・シールドは null、ジョブと致命技は出す", [empty.hp, empty.shield, empty.job, empty.ability], [null, null, "WhiteMage", "Hard Hit"]);

    console.log("\n[L-25: ダメージダウンの拾い方]");
    check(
      "ID の集合 (62・628・2911) と名前の一致",
      [
        m.isDamageDownAura({ id: 1_000_062, name: null }),
        m.isDamageDownAura({ id: 1_000_628, name: "x" }),
        m.isDamageDownAura({ id: 1_002_911, name: null }),
        m.isDamageDownAura({ id: 1_002_000, name: "ダメージ低下" }),
        m.isDamageDownAura({ id: 5, name: " damage down " }),
        m.isDamageDownAura({ id: 1_000_999, name: "Vulnerability Up" }),
        m.isDamageDownAura({ id: null, name: null }),
      ],
      [true, true, true, true, true, false, false],
    );
    check("以前の形 (死亡イベントに資源あり) の判定", [m.leadUpHasResources(parsed), m.leadUpHasResources([empty])], [true, false]);

    console.log("\n[L-25: Server Action の作り (静的)]");
    const action = readFileSync("src/lib/server/death-leadup-actions.ts", "utf8").replace(/\r\n/g, "\n");
    check("1 往復目で masterData を取る", /masterData \{\s*abilities \{ gameID name \}\s*actors\(type: "Player"\) \{ id subType \}/.test(action), true);
    check("2 往復目は buildLeadUpWindowQuery", /buildLeadUpWindowQuery\(/.test(action), true);
    check("currentRequest が無いと言われたら外して取り直す", /currentRequest/.test(action) && /buildLeadUpWindowQuery\(windows, relStart, false\)/.test(action), true);
    check("ポイントは実行時のログに残す (画面には出さない)", /console\.info\(\s*"\[death-leadup\] points"/.test(action), true);
  }

  console.log("\n[書式]");
  check("HP と割合", m.formatLeadUpHp(4_500, 150_000), "4500 / 150000 (3%)");
  check("max 不明なら実数だけ", m.formatLeadUpHp(4_500, null), "4500");
  check("HP 不明なら null", m.formatLeadUpHp(null, 150_000), null);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
