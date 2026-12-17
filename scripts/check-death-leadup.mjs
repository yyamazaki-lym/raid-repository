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
    console.log("\n[L-25: 区間 (2026-12-17)]");
    check("離れた窓は別の区間", m.mergeLeadUpSegments(wins).map((s) => [s.start - START, s.end - START]), [[90_000, 100_500], [190_000, 200_500]]);
    {
      // 全滅: 数秒のうちに続けて倒れると、窓が重なって 1 つの区間になる。
      const wipe = m.planLeadUpWindows(
        [
          { ts: START + 300_000, targetId: 1, killingAbilityId: null },
          { ts: START + 304_000, targetId: 2, killingAbilityId: null },
          { ts: START + 310_500, targetId: 3, killingAbilityId: null },
          { ts: START + 330_000, targetId: 4, killingAbilityId: null },
        ],
        START,
        END,
      );
      check("重なる窓・接する窓は 1 つにまとめる", m.mergeLeadUpSegments(wipe).map((s) => [s.start - START, s.end - START]), [[290_000, 311_000], [320_000, 330_500]]);
      check("並びが逆でもまとめる", m.mergeLeadUpSegments([...wipe].reverse()).length, 2);
    }

    console.log("\n[L-25: 問い合わせ (events は 1 つだけ)]");
    const qd = m.buildLeadUpEventsQuery("damage", START + 90_000, START + 100_500, true);
    const qb = m.buildLeadUpEventsQuery("buffs", START, START + 200_500, false);
    const qg = m.buildLeadUpEventsQuery("debuffs", START, START + 200_500, false);
    check("1 つの問い合わせに events は 1 つ (別名で束ねない)", [qd, qb, qg].map((q) => (q.match(/events\(/g) ?? []).length), [1, 1, 1]);
    check("別名を付けない", /\b[a-z][0-9]+: events\(/.test(qd + qb + qg), false);
    check("人で絞らない (targetID を付けない)", /targetID/.test(qd + qb + qg), false);
    check("被ダメージは DamageTaken・includeResources つき", /events\(dataType: DamageTaken, fightIDs: \[\$fight\], startTime: 1090000, endTime: 1100500, includeResources: true, limit: 5000\)/.test(qd), true);
    check("付与と弱体は includeResources なし", [/dataType: Buffs/.test(qb) && !/includeResources/.test(qb), /dataType: Debuffs/.test(qg) && !/includeResources/.test(qg)], [true, true]);
    check("続きの時刻を取る", [qd, qb, qg].every((q) => /\{ data nextPageTimestamp \}/.test(q)), true);
    check("ポイントの内訳を取る", /rateLimitData \{ pointsSpentThisHour currentRequest \}/.test(qd), true);
    check("withCost=false では取らない", /rateLimitData/.test(qb), false);
    {
      const fq = m.buildLeadUpEventsQuery("damage", START + 90_000.6, START + 100_500.4, false);
      check("数は整数で埋める (小数の時刻でも小数点が出ない)", /(startTime|endTime): [0-9]+[.]/.test(fq), false);
      check("(対照) 丸めた値が入っている", /startTime: 1090001, endTime: 1100500/.test(fq), true);
    }

    console.log("\n[L-25: ページをたどる]");
    {
      const page = (data, next) => ({ ok: true, data: { reportData: { report: { events: { data, nextPageTimestamp: next } } } } });
      check("1 ページの読み取り", m.readLeadUpEventPage(page([{ timestamp: 1 }, null, 3], 50).data), { events: [{ timestamp: 1 }], next: 50 });
      check("形が違えば空・続きなし", m.readLeadUpEventPage({ reportData: null }), { events: [], next: null });
      const run = async (pages, start, end, maxPages, budget = m.newLeadUpBudget()) => {
        const calls = [];
        const r = await m.collectLeadUpEventPages(
          async (from) => {
            calls.push(from);
            return pages[calls.length - 1] ?? { ok: false, reason: "ページが足りない" };
          },
          start,
          end,
          budget,
          maxPages,
        );
        return { r, calls, budget };
      };
      const a = await run([page([], 150), page([{ timestamp: 160 }], 300), page([{ timestamp: 310 }], null)], 100, 1_000);
      check("data が空でも続きの時刻があればたどる", [a.calls, a.r.ok, a.r.events.map((e) => e.timestamp), a.r.truncated], [[100, 150, 300], true, [160, 310], false]);
      const b = await run([page([{ timestamp: 1 }], 1_000)], 100, 1_000);
      check("続きの時刻が区間の終わり以降なら終える", [b.calls.length, b.r.truncated], [1, false]);
      const c = await run([page([{ timestamp: 1 }], 100)], 100, 1_000);
      check("続きの時刻が進まなければ打ち切る", [c.calls.length, c.r.truncated], [1, true]);
      const d = await run([page([], 200), page([], 300), page([], 400)], 100, 1_000, 2);
      check("ページの上限で打ち切る", [d.calls, d.r.truncated], [[100, 200], true]);
      const e = await run([page([{ timestamp: 1 }], 200), { ok: false, reason: "Too many requests" }], 100, 1_000);
      check("途中で失敗したら理由を返す", [e.r.ok, e.r.reason], [false, "Too many requests"]);

      console.log("\n[L-25: 1 回の押下の予算 (全部の流れで共有)]");
      check("予算の既定 (問い合わせ 16・イベント 40,000)", m.newLeadUpBudget(), { requests: 16, events: 40_000 });
      const shared = { requests: 2, events: 999 };
      const f1 = await run([page([], 200), page([], 300), page([], 400)], 100, 1_000, 5, shared);
      check("問い合わせの予算が尽きたら打ち切る", [f1.calls, f1.r.truncated, shared.requests], [[100, 200], true, 0]);
      const f2 = await run([page([{ timestamp: 1 }], null)], 100, 1_000, 5, shared);
      check("尽きた予算は次の流れでも使えない (1 回も問い合わせない)", [f2.calls.length, f2.r.truncated, f2.r.events.length], [0, true, 0]);
      const g = await run([page([{ timestamp: 1 }, { timestamp: 2 }], 200), page([{ timestamp: 3 }], null)], 100, 1_000, 5, { requests: 9, events: 1 });
      check("イベントの予算を超えたら次のページを取らない", [g.calls.length, g.r.truncated, g.r.events.length], [1, true, 2]);
    }

    console.log("\n[L-25: 同時に流す数]");
    {
      let running = 0;
      let peak = 0;
      const tasks = [30, 5, 20, 10, 1, 15].map((ms, i) => async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, ms));
        running -= 1;
        return i;
      });
      const out = await m.runLeadUpLimited(tasks, 3);
      check("結果は渡した順", out, [0, 1, 2, 3, 4, 5]);
      check("同時に 3 つまで", peak, 3);
      check("仕事が 0 個でも返る", await m.runLeadUpLimited([], 3), []);
    }
    check("ポイントの合計 ({ total } と数)", m.sumLeadUpPoints([{ application: 0, user: 1, total: 1 }, 2, { total: "x" }, null]), 3);
    check("読めるものが無ければ null", m.sumLeadUpPoints([null, {}]), null);

    console.log("\n[L-25: 窓の読み方]");
    const T = START + 200_000;
    const report = {
      d1: { data: [
        // 窓の外 (区間をまとめると他の死亡の窓の分も入る)。致命の一撃に取らない。
        { timestamp: T - 11_000, type: "damage", targetID: 3, packetID: 9, amount: 1, targetResources: { hitPoints: 99_999, maxHitPoints: 100_000 } },
        { timestamp: T + 2_000, type: "damage", targetID: 3, packetID: 12, amount: 7, targetResources: { hitPoints: 1, maxHitPoints: 100_000 } },
        { timestamp: T - 4_000, type: "calculateddamage", targetID: 3, packetID: 10, amount: 30_000, targetResources: { hitPoints: 90_000, maxHitPoints: 100_000, absorb: 0 } },
        { timestamp: T - 3_900, type: "damage", targetID: 3, packetID: 10, abilityGameID: 40_002, amount: 30_000, targetResources: { hitPoints: 60_000, maxHitPoints: 100_000, absorb: 0 } },
        // 致命の一撃は「死亡」の記録の約 2 秒前 (2026-12-17 の本番の FFLogs の形)。
        // absorb は最大 HP に対する % (5 = 5%)。buffs はそのときの効果の ID の列。
        { timestamp: T - 2_100, type: "calculateddamage", targetID: 3, packetID: 11, amount: 80_000, buffs: "1001191.1000082.1000049.1000049.", targetResources: { hitPoints: 52_000, maxHitPoints: 100_000, absorb: 5 } },
        // 当たりの buffs には、計算の後に掛かった効果 (1001934) も入る。1000049 は両方にある。
        { timestamp: T - 2_000, type: "damage", targetID: 3, packetID: 11, abilityGameID: 40_001, amount: 52_000, absorbed: 5_000, overkill: 23_000, buffs: "1000049.1001934.", targetResources: { hitPoints: 0, maxHitPoints: 100_000, absorb: 0 } },
        // 別の人への被ダメージ (混ざっても読まない)。
        { timestamp: T, type: "damage", targetID: 4, packetID: 11, amount: 1, targetResources: { hitPoints: 1, maxHitPoints: 2 } },
      ] },
      b1: { data: [
        { timestamp: START + 1_000, type: "applybuff", targetID: 3, abilityGameID: 1_001_191 },
        { timestamp: START + 5_000, type: "applybuff", targetID: 3, abilityGameID: 1_001_500 },
        { timestamp: START + 9_000, type: "removebuff", targetID: 3, abilityGameID: 1_001_500 },
        // HP が 0 になった瞬間の一斉の解除 (致命の一撃の後・死亡の記録の前) では消さない。
        { timestamp: START + 100_000, type: "applybuff", targetID: 3, abilityGameID: 1_001_362 },
        { timestamp: T - 1_900, type: "removebuff", targetID: 3, abilityGameID: 1_001_362 },
        // 一撃の計算 (calculateddamage) と当たり (damage) の間に外れた効果は出す
        // (軽減は計算の時点で乗る)。
        { timestamp: START + 110_000, type: "applybuff", targetID: 3, abilityGameID: 1_001_999 },
        { timestamp: T - 2_050, type: "removebuff", targetID: 3, abilityGameID: 1_001_999 },
        // 致命の一撃の後に掛かる蘇生待ち (Raise) は出さない。
        { timestamp: T - 1_500, type: "applybuff", targetID: 3, abilityGameID: 1_000_148 },
        { timestamp: T, type: "removebuff", targetID: 3, abilityGameID: 1_001_191 },
      ] },
      g1: { data: [
        { timestamp: START + 50_000, type: "applydebuff", targetID: 3, abilityGameID: 1_000_062 },
        { timestamp: START + 60_000, type: "applydebuffstack", targetID: 3, abilityGameID: 1_000_999, stack: 2 },
        { timestamp: START + 70_000, type: "applydebuff", targetID: 8, abilityGameID: 1_000_777 },
      ] },
    };
    const evs = { damage: report.d1.data, auras: [...report.b1.data, ...report.g1.data] };
    const d = m.readLeadUpWindow(evs, wins[1], master, START);
    check("時刻は pull 相対", d.t, 200_000);
    check("ジョブは名前の表の subType", d.job, "WhiteMage");
    check("致命技は killingAbilityGameID の名前", d.ability, "Hard Hit");
    check("HP は致命の一撃の前 (対の calculateddamage)", [d.hp, d.maxHp], [52_000, 100_000]);
    check("シールドは一撃の前の absorb (最大 HP に対する %)", d.shield, 5);
    check(
      "効果は致命の一撃の手前まで再生 + 一撃の buffs (外れたもの・他人のもの・一撃の後のものは入らない)",
      d.auras.map((a) => [a.id, a.name, a.stacks]),
      [
        [1_001_191, "Rampart", null],
        [1_000_062, "Damage Down", null],
        [1_000_999, "Vulnerability Up", 2],
        [1_001_362, null, null],
        [1_001_999, null, null],
        [1_000_082, null, null],
        [1_000_049, null, null],
        [1_001_934, null, null],
      ],
    );
    check("計算 (calculateddamage) の buffs にだけある効果も出す", d.auras.some((a) => a.id === 1_000_082), true);
    check(
      "付け外しの再生で付与と弱体を見分ける (buffs の列からだけのものは null)",
      [1_001_191, 1_000_062, 1_000_999, 1_000_049].map((id) => d.auras.find((a) => a.id === id)?.kind),
      ["buff", "debuff", "debuff", null],
    );

    console.log("\n[2026-12-17: 軽減・防御と弱体だけを出す]");
    check(
      "防御の効果の名前 (大文字小文字・前後の空白は問わない)",
      [
        m.isDefensiveAura({ name: "Rampart" }),
        m.isDefensiveAura({ name: " kerachole " }),
        m.isDefensiveAura({ name: "Reprisal" }),
        m.isDefensiveAura({ name: "Fight or Flight" }),
        m.isDefensiveAura({ name: "Well Fed" }),
        m.isDefensiveAura({ name: null }),
      ],
      [true, true, true, false, false, false],
    );
    {
      const split = m.splitLeadUpAuras([
        { id: 1, name: "Rampart", stacks: null, kind: "buff" },
        { id: 2, name: "Reprisal", stacks: null, kind: null },
        { id: 1_000_062, name: "Damage Down", stacks: null, kind: "debuff" },
        { id: 4, name: "Vulnerability Up", stacks: 2, kind: "debuff" },
        { id: 5, name: "Fight or Flight", stacks: null, kind: "buff" },
        { id: 6, name: "Well Fed", stacks: null, kind: null },
        { id: 7, name: null, stacks: null, kind: null },
      ]);
      check("軽減・防御", split.defense.map((a) => a.id), [1, 2]);
      check("弱体 (ダメージダウンは別の印で出すので入れない)", split.debuffs.map((a) => a.id), [4]);
      check("ほか (攻撃用のバフ・食事・名前の無いもの)", split.others.map((a) => a.id), [5, 6, 7]);
      check("どれにも入らない効果は無い (ダメージダウン以外は 3 つのどれか)", split.defense.length + split.debuffs.length + split.others.length, 6);
    }
    check("当たり (damage) の buffs にだけある効果も出す (FFLogs の被弾の行のアイコン)", d.auras.some((a) => a.id === 1_001_934), true);
    check("計算と当たりの両方にある効果は 1 つ", d.auras.filter((a) => a.id === 1_000_049).length, 1);
    check("一撃の計算と当たりの間に外れた効果も出す (計算の時刻まで再生)", d.auras.some((a) => a.id === 1_001_999), true);
    check("一撃の後・死亡の記録の前に外れた効果も出す", d.auras.some((a) => a.id === 1_001_362), true);
    check("一撃の後に掛かった蘇生待ちは出さない", d.auras.some((a) => a.id === 1_000_148), false);
    check("一撃の buffs の重なりは 1 つにする", d.auras.filter((a) => a.id === 1_001_191).length, 1);
    check("一撃の buffs の読み方", [m.parseHitBuffs("1001191.1000049.1000049."), m.parseHitBuffs("x..12.-3."), m.parseHitBuffs(null)], [[1_001_191, 1_000_049], [12], []]);
    check("ダメージダウン (汎用の 1000062)", d.damageDown, true);
    check("詳細あり", m.leadUpHasDetail([d]), true);

    // calculateddamage が無いとき: 被弾後の HP + 受けた量で被弾の前を出す。
    const noCalc = { damage: [report.d1.data[5]], auras: [] };
    const d2 = m.readLeadUpWindow(noCalc, wins[1], master, START);
    check("対が無ければ 被弾後の HP + 受けた量", d2.hp, 52_000);
    check("対が無ければ シールドはその一撃で吸った量を % に直す", d2.shield, 5);
    check("付け外しも計算も無ければ、効果は当たりの buffs だけ", d2.auras.map((a) => a.id), [1_000_049, 1_001_934]);

    // 窓が空 (被ダメージが取れなかった) でも、ジョブと致命技は出す。
    // 区間には他の死亡の窓の被弾も入る。窓より前の被弾しか無ければ、HP は出さない。
    const outside = m.readLeadUpWindow({ damage: [report.d1.data[0]], auras: [] }, wins[1], master, START);
    check("窓の外の被弾は読まない (他の死亡の窓の分)", [outside.hp, outside.shield], [null, null]);
    const empty = m.readLeadUpWindow({ damage: [], auras: [] }, wins[1], master, START);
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
    check("2 段目は events を 1 つずつ (別名で束ねた組み立てを使わない)", [/buildLeadUpEventsQuery\(/.test(action), /buildLeadUpWindowQuery/.test(action)], [true, false]);
    check("続きの時刻をたどる (collectLeadUpEventPages)", /collectLeadUpEventPages\(/.test(action), true);
    check("被ダメージは区間ごと・付与と弱体は pull の開始から", /segments\.map\(\(s\) => \(\) => read\("damage", s\.start, s\.end\)\)/.test(action) && /read\("buffs", relStart, auraEnd\)/.test(action) && /read\("debuffs", relStart, auraEnd\)/.test(action), true);
    check("流れは同時に絞って流す (Promise.all で全部を投げない)", [/runLeadUpLimited\(\[/.test(action), /Promise\.all\(\[/.test(action)], [true, false]);
    check("予算は 1 回の押下で 1 つを全部の流れで共有する", (action.match(/newLeadUpBudget\(\)/g) ?? []).length === 1 && /start,\s*end,\s*budget,\s*\)/.test(action), true);
    check("currentRequest が無いと言われたら外して取り直す", /currentRequest/.test(action) && /buildLeadUpEventsQuery\(kind, from, end, false\)/.test(action), true);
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
