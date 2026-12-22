/**
 * 出欠催促の純粋ロジックの検証 (2026-08-30)。
 *
 * 実行: `node scripts/check-attendance-reminder.mjs`
 *   (内部で tsc を直接叩いて attendance-reminder-core.ts だけを
 *    一時ディレクトリに JS 出力し、それを import して検証する)
 *
 * このプロジェクトにはテストランナーが無いが、催促は「実在の人へ
 * メンションが飛ぶ」取り消し不能な副作用なので、対象選定とテンプレート
 * 展開だけは機械的に確認できるようにしておく。
 */

import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SRC = "src/lib/schedule/attendance-reminder-core.ts";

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

const outDir = mkdtempSync(join(tmpdir(), "reminder-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      SRC,
      // W-20 (2026-09-07): 頻度の純関数は attendance-reminder-keys.ts 側。
      "src/lib/schedule/attendance-reminder-keys.ts",
      "--outDir",
      outDir,
      "--rootDir",
      "src/lib",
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
  // 2026-09-06: core が `./attendance-times` を import するようになった (W-14 の
  // Discord 相対時刻)。tsc は拡張子なしのまま出力し Node の ESM は解決できない
  // ため、出力された相対 import に `.js` を付ける (tsc は依存も同じ outDir に
  // 一緒に出力している)。
  // 2026-10-01 (監査 U-9): schedule/ の純モジュールが ../app-timezone を
  // 読むようになったので、出力は src/lib を根に schedule/ 以下へ出る
  // (--rootDir で固定)。相対 import の .js 付与も再帰で行う。
  for (const f of readdirSync(outDir, { recursive: true })) {
    if (!f.endsWith(".js")) continue;
    const fp = join(outDir, f);
    writeFileSync(
      fp,
      readFileSync(fp, "utf8").replace(
        /(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g,
        "$1$2.js$3",
      ),
    );
  }
  const mod = await import(
    pathToFileURL(join(outDir, "schedule", "attendance-reminder-core.js")).href
  );

  // 2026-12-10: 文面の日付 (`{date}`) は、いまの時刻に合わせてから出す。
  // `raw_date` は作った時の時刻入りの文字列で (メモ・Logs の紐づけのキー)、
  // 時刻を変えても書き換えないので、そのまま出すと古い時刻が残った。
  console.log("\n[文面の日付: いまの時刻に合わせる]");
  {
    const times = await import(
      pathToFileURL(join(outDir, "schedule", "attendance-times.js")).href
    );
    const f = times.rawDateWithTimes;
    check("時刻を変えた予定は、いまの時刻にする", f("2026/12/10(木) 21:00~23:00", "22:00", "23:30"), "2026/12/10(木) 22:00~23:30");
    check("終了だけ変えた", f("2026/12/10(木) 21:00~23:00", "21:00", "22:30"), "2026/12/10(木) 21:00~22:30");
    check("開始も終了も変えた", f("2026/12/10(木) 21:00~23:00", "20:30", "22:30"), "2026/12/10(木) 20:30~22:30");
    check("同じ時刻なら元の文字のまま", f("2026/12/10(木) 21:00~23:00", "21:00", "23:00"), "2026/12/10(木) 21:00~23:00");
    check("同期式の 0:00 表記を書き直さない", f("2026/10/07(水) 22:00~0:00", "22:00", "00:00"), "2026/10/07(水) 22:00~0:00");
    check("時刻の付いていない形はそのまま", f("2026/12/10(木)", "22:00", "23:00"), "2026/12/10(木)");
    check("時刻が解釈できなければそのまま", f("2026/12/10(木) 21:00~23:00", null, "23:00"), "2026/12/10(木) 21:00~23:00");
    // 2026-12-18: 日付の文字は曜日を含むので、曜日は無いときだけ足す。
    const w = times.withWeekday;
    check("曜日を含む日付には足さない", w("2026/12/19(土) 21:30~0:00", "土"), "2026/12/19(土) 21:30~0:00");
    check("全角の括弧の曜日にも足さない", w("2026/12/19（土） 21:30~0:00", "土"), "2026/12/19（土） 21:30~0:00");
    check("英語の曜日にも足さない", w("2026/12/19(Sat) 21:30~0:00", "土"), "2026/12/19(Sat) 21:30~0:00");
    check("曜日の無い日付には足す", w("2026/12/19 21:30~0:00", "土"), "2026/12/19 21:30~0:00 (土)");
    check("曜日が空なら日付のまま", [w("2026/12/19 21:30~0:00", ""), w("2026/12/19", null)], ["2026/12/19 21:30~0:00", "2026/12/19"]);
    check("時刻の括弧 (例: (21:30)) は曜日と見なさない", w("2026/12/19 (21:30)", "土"), "2026/12/19 (21:30) (土)");
    // 2026-12-18: 既定の文面は時刻を {date} の 1 か所だけで出すので、{date} は時刻を必ず含む。
    const d = times.dateLabelWithTimes;
    check("時刻の付いた形は rawDateWithTimes と同じ", [d("2026/12/10(木) 21:00~23:00", "22:00", "23:30"), d("2026/10/07(水) 22:00~0:00", "22:00", "00:00")], ["2026/12/10(木) 22:00~23:30", "2026/10/07(水) 22:00~0:00"]);
    check("時刻の付いていない形には開始〜終了を足す", d("2026/12/10(木)", "22:00", "23:00"), "2026/12/10(木) 22:00~23:00");
    check("時刻の付いていない形で時刻が解釈できなければそのまま", [d("2026/12/10(木)", null, "23:00"), d("2026/12/10(木)", "25:00", "23:00")], ["2026/12/10(木)", "2026/12/10(木)"]);
    check("全角の 〜 の時刻も時刻の付いた形と見る", d("2026/12/10(木) 21:00〜23:00", "21:00", "23:00"), "2026/12/10(木) 21:00〜23:00");
    // 2026-12-22: TOP の次回開催日のカードは、日付と「いまの時刻」を別々に出す。
    const n = times.dateLabelWithoutTimes;
    check(
      "日付の文字から末尾の時刻を外す (半角・全角・英語の曜日・時刻なし・前後の空白)",
      [n("2026/12/23(水) 21:00~23:00"), n("2026/12/10(木) 21:00〜23:00"), n("2026/12/23(Wed) 21:00~0:00"), n("2026/12/23(水)"), n(" 2026/12/23(水) 9:00 ~ 11:30 ")],
      ["2026/12/23(水)", "2026/12/10(木)", "2026/12/23(Wed)", "2026/12/23(水)", "2026/12/23(水)"],
    );
    {
      const card = readFileSync("src/components/portal/next-session-card.tsx", "utf8").replace(/\r\n/g, "\n");
      check(
        "次回開催日のカード: 見出しは日付だけ・時刻は横の 1 か所・カレンダーの題はいまの時刻",
        [
          /const dateOnly =\s*startTime \|\| endTime \? dateLabelWithoutTimes\(rawDate\) : rawDate;/.test(card),
          /<Value highlight=\{isToday\} inSession=\{inSession\}>\s*\{dateOnly\}\s*<\/Value>/.test(card),
          // 見出しに時刻入りの文字をそのまま出していない
          /<Value[^>]*>\s*\{rawDate\}\s*<\/Value>/.test(card),
          /calendarEventTitle\(\s*dateLabelWithTimes\(rawDate, startTime, endTime\),\s*\)/.test(card),
        ],
        [true, true, false, true],
      );
    }
    const notify = readFileSync("src/lib/server/native-schedule-discord.ts", "utf8").replace(/\r\n/g, "\n");
    check(
      "確定の通知: {date} と既定の文面の日付の行に通している",
      [
        /"\{date\}": dateLabel,/.test(notify),
        /const dateLine = `📅 \$\{withWeekday\(dateLabel, session\.day_of_week\)\}`;/.test(notify),
        /const dateLabel = dateLabelWithTimes\(session\.raw_date, startTime, endTime\);/.test(notify),
        // 保存値をそのまま読むのは、開始の時刻の計算と、この差し替えの 2 か所だけ。
        (notify.match(/session\.raw_date\b/g) ?? []).length,
      ],
      [true, true, true, 2],
    );
    // 2026-12-18: 既定の書式 (文面が空のとき) は、時刻を日付の行の 1 回だけで出す。
    {
      const start = notify.indexOf("// 既定 (現行) hardcode フォーマット。");
      const end = notify.indexOf("return lines.join", start);
      // 行の注記 (`// …`) は除いて見る (前の形を説明する注記に 🕘 が出てくる)。
      const hard = start < 0 || end < 0 ? "" : notify.slice(start, end).replace(/\/\/[^\n]*/g, "");
      check(
        "確定の通知: 既定の書式は日付の行に相対の表記を付け、時刻の行 (🕘) を出さない",
        [hard.length > 0, /lines\.push\(discordRelative \? `\$\{dateLine\} \(\$\{discordRelative\}\)` : dateLine\);/.test(hard), /🕘|startTime|endTime/.test(hard)],
        [true, true, false],
      );
    }
    const reminder = readFileSync("src/lib/server/attendance-reminder.ts", "utf8");
    check(
      "催促: 文面の日付に通している (印・ボタンのキーは raw_date のまま)",
      /rawDate: dateLabelWithTimes\(preview\.rawDate, preview\.startTime, preview\.endTime\),/.test(reminder),
      true,
    );
  }

  console.log("\n[未回答の判定]");
  check("全角ハイフン (character-sheets の未回答)", mod.isUnanswered("－"), true);
  check("空文字", mod.isUnanswered(""), true);
  check("空白のみ", mod.isUnanswered("   "), true);
  check("undefined (行が無い)", mod.isUnanswered(undefined), true);
  check("◯ は回答済み", mod.isUnanswered("◯"), false);
  check("× は回答済み (不可も意思表示)", mod.isUnanswered("×"), false);
  check("△ は回答済み", mod.isUnanswered("△"), false);

  console.log("\n[JST 暦日キー]");
  // 2026-09-02 21:00 UTC = 2026-09-03 06:00 JST → JST では 3 日
  check(
    "UTC 21:00 は翌日の JST",
    mod.jstDayKey(Date.parse("2026-09-02T21:00:00Z")),
    "2026-9-3",
  );
  // 2026-09-02 14:59 UTC = 2026-09-02 23:59 JST → まだ 2 日
  check(
    "UTC 14:59 は同日の JST",
    mod.jstDayKey(Date.parse("2026-09-02T14:59:00Z")),
    "2026-9-2",
  );
  check(
    "JST hour (UTC 12:00 → JST 21 時)",
    mod.getJstHour(new Date("2026-09-02T12:00:00Z")),
    21,
  );

  console.log("\n[表示名の正規化]");
  check("全角英数 → 半角", mod.normalizeName("Ｌｙｍ"), "lym");
  check("空白除去 + 小文字化", mod.normalizeName(" y.Moshi "), "y.moshi");

  console.log("\n[催促対象の選定]");
  const members = [
    { name: "makiton", answered: true, discordUserId: null },
    { name: "enero", answered: false, discordUserId: null },
    { name: "Ｌｙｍ", answered: false, discordUserId: null },
    { name: "ないり", answered: false, discordUserId: null },
    { name: "カゲツ", answered: false, discordUserId: "222222222222222222" },
  ];
  const audience = mod.selectReminderAudience({
    members,
    // 表記ゆれ (半角 lym) でも対応表が引けること
    memberMap: { lym: "111111111111111111", enero: "not-an-id" },
    excluded: ["ないり"],
  });
  check(
    "対象は未入力かつ非除外のみ",
    audience.targets.map((t) => t.name),
    ["enero", "Ｌｙｍ", "カゲツ"],
  );
  check(
    "表記ゆれを吸収して ID を解決",
    audience.targets.find((t) => t.name === "Ｌｙｍ").discordUserId,
    "111111111111111111",
  );
  check(
    "不正な ID は採用しない (名前のみ)",
    audience.targets.find((t) => t.name === "enero").discordUserId,
    null,
  );
  check(
    "ソース由来 ID (native) はそのまま使う",
    audience.targets.find((t) => t.name === "カゲツ").discordUserId,
    "222222222222222222",
  );
  check("除外者は excluded に退避", audience.excluded, ["ないり"]);
  check("除外者は集計 (total) に含めない", audience.total, 4);
  check("回答済み数", audience.answered, 1);

  console.log("\n[本文テンプレート]");
  const rendered = mod.renderReminderTemplate(
    "{mentions}\n{date} ({day}) {time_start}〜{time_end} 未入力 {count}/{total}\n{site_url}",
    {
      targets: audience.targets,
      rawDate: "2026/09/03(木) 22:00~0:00",
      dayOfWeek: "木",
      startTime: "22:00",
      endTime: "0:00",
      answered: audience.answered,
      total: audience.total,
      siteUrl: "https://example.test",
    },
  );
  check(
    "メンションは ID 有りのみ <@...>、無い人は名前",
    rendered.split("\n")[0],
    "enero <@111111111111111111> <@222222222222222222>",
  );
  check(
    "件数 placeholder",
    rendered.split("\n")[1],
    "2026/09/03(木) 22:00~0:00 (木) 22:00〜0:00 未入力 3/4",
  );

  console.log("\n[メンション無害化]");
  check(
    "@everyone は崩される",
    mod.neutralizeMentions("@everyone").includes("​"),
    true,
  );
  const injected = mod.renderReminderTemplate("{names}", {
    targets: [{ name: "@everyone", discordUserId: null }],
    rawDate: "",
    dayOfWeek: "",
    startTime: "",
    endTime: "",
    answered: 0,
    total: 0,
    siteUrl: "",
  });
  check("名前経由の @everyone も崩される", injected.includes("​"), true);

  console.log("\n[W-20 (2026-09-07) 催促の頻度]");
  const keys = await import(
    pathToFileURL(join(outDir, "schedule", "attendance-reminder-keys.js")).href
  );
  const {
    parseReminderCadence,
    reminderLeadDaysToTry,
    reminderDedupMarker,
    REMINDER_DEFAULT_CADENCE,
  } = keys;

  // 既定は現行挙動。既存の設定を変えないことが最優先。
  check("既定は once (現行挙動)", REMINDER_DEFAULT_CADENCE, "once");
  check("未設定は once", parseReminderCadence(null), "once");
  check("空文字は once", parseReminderCadence("  "), "once");
  check("不正値は once", parseReminderCadence("hourly"), "once");
  check("daily は通る", parseReminderCadence("daily"), "daily");
  check(
    "once_plus_day_of は通る",
    parseReminderCadence("once_plus_day_of"),
    "once_plus_day_of",
  );

  check("once は期限の日だけ", reminderLeadDaysToTry("once", 2), [2]);
  check(
    "once_plus_day_of は期限 + 当日",
    reminderLeadDaysToTry("once_plus_day_of", 2),
    [2, 0],
  );
  // lead=0 のときに [0, 0] と二重に試さない。
  check(
    "lead 0 なら 1 つに畳む",
    reminderLeadDaysToTry("once_plus_day_of", 0),
    [0],
  );
  check("daily は期限から当日まで", reminderLeadDaysToTry("daily", 3), [3, 2, 1, 0]);
  check("daily の lead 0", reminderLeadDaysToTry("daily", 0), [0]);
  check("不正な lead は 0 扱い", reminderLeadDaysToTry("daily", -1), [0]);

  // dedup マーカー: once は開催日だけ、それ以外は暦日を混ぜて
  // 「同じ開催日でも 1 日 1 通」にする (混ぜないと当日分が飛ばない)。
  check(
    "once のマーカーは開催日だけ",
    reminderDedupMarker("once", "2026-09-10", "2026-09-09"),
    "2026-09-10",
  );
  check(
    "daily のマーカーは暦日を含む",
    reminderDedupMarker("daily", "2026-09-10", "2026-09-09"),
    "2026-09-10#2026-09-09",
  );
  check(
    "翌日は別マーカーになる",
    reminderDedupMarker("daily", "2026-09-10", "2026-09-09") !==
      reminderDedupMarker("daily", "2026-09-10", "2026-09-10"),
    true,
  );

  console.log("\n[2026-10-02 複数スケジュールの段階 2: 予定の印]");
  const {
    reminderSessionKey,
    joinReminderMarkers,
    parseReminderMarkers,
    pickReminderBatch,
    REMINDER_DEFAULT_TEMPLATE,
  } = keys;
  const RAW = "2026/10/09(金) 21:00~24:00";
  check("スケジュールが 1 つなら従来どおり rawDate (更新直後に二重送信しない)", reminderSessionKey(RAW, null), RAW);
  check("2 つ以上なら ID を添える", reminderSessionKey(RAW, "sch-ult"), `${RAW}@sch-ult`);
  check("印の組は並べ替え・重複を除いて改行でつなぐ", joinReminderMarkers(["b", "a", "b", ""]), "a\nb");
  check("以前の 1 件だけの印もそのまま読める", parseReminderMarkers(RAW), [RAW]);
  check("空 / null は空", [parseReminderMarkers(""), parseReminderMarkers(null)], [[], []]);
  check("往復", parseReminderMarkers(joinReminderMarkers(["x", "y"])), ["x", "y"]);

  console.log("\n[送る予定の選び方 (pickReminderBatch)]");
  const c = (lead, marker) => ({ lead, marker });
  const order = [2, 1, 0];
  const A = c(2, "A"), B = c(1, "B"), C2 = c(2, "C");
  let r = pickReminderBatch([A, B], order, new Set(), true);
  check("期限が遠い日 (2 日前) を先に送る", r.picked.map((x) => x.marker), ["A"]);
  check("印は A", r.marker, "A");
  r = pickReminderBatch([A, B], order, new Set(parseReminderMarkers(r.marker)), true);
  check("次の実行は B (A は送信済み)", r.picked.map((x) => x.marker), ["B"]);
  check("印は A と B の組 (A を落とさない)", r.marker, "A\nB");
  r = pickReminderBatch([A, B], order, new Set(parseReminderMarkers(r.marker)), true);
  check("その次は何も送らない (以前は A と B を交互に送り直していた)", r.picked, []);
  check("印はそのまま", r.marker, "A\nB");
  r = pickReminderBatch([A, C2, B], order, new Set(), true);
  check("同じ日の 2 つのスケジュールはまとめて 1 通", r.picked.map((x) => x.marker), ["A", "C"]);
  r = pickReminderBatch([B], order, new Set(["A", "B"]), true);
  check("範囲から外れた古い印は落ちる", r.marker, "B");
  r = pickReminderBatch([A, B], order, new Set(["A"]), false);
  check("手動 (respectDedup=false) は送信済みでも選ぶ", r.picked.map((x) => x.marker), ["A"]);
  check("手動でも範囲内の送信済みの印は残る", r.marker, "A");
  check("候補が無ければ何も選ばない", pickReminderBatch([], order, new Set(), true), { picked: [], marker: "" });

  console.log("\n[本文のスケジュール名]");
  const base = {
    targets: [{ name: "Lym", discordUserId: "123456789012345678" }],
    rawDate: RAW, dayOfWeek: "金", startTime: "21:00", endTime: "24:00",
    answered: 3, total: 4, siteUrl: "",
  };
  check("既定テンプレートに {schedule_block}", REMINDER_DEFAULT_TEMPLATE.includes("{schedule_block}"), true);
  check(
    "スケジュールが 1 つ (名前なし) なら従来どおり (曜日は日付の文字の 1 回だけ。2026-12-18)",
    mod.renderReminderTemplate(REMINDER_DEFAULT_TEMPLATE, base).includes("⏰ 2026/10/09(金) 21:00~24:00 の出欠が未入力です"),
    true,
  );
  check(
    "既定の文面で曜日が 2 回出ない",
    (mod.renderReminderTemplate(REMINDER_DEFAULT_TEMPLATE, base).match(/\(金\)/g) ?? []).length,
    1,
  );
  check(
    "名前があれば【名前】",
    mod.renderReminderTemplate(REMINDER_DEFAULT_TEMPLATE, { ...base, scheduleName: "絶PT" }).includes("⏰ 【絶PT】2026/10/09"),
    true,
  );
  check("{schedule} は名前だけ", mod.renderReminderTemplate("{schedule}|{date}", { ...base, scheduleName: "絶PT" }), `絶PT|${RAW}`);
  check(
    "自作テンプレートに差し込みが無ければ先頭に付く",
    mod.renderReminderTemplate("{mentions} 未入力です", { ...base, scheduleName: "絶PT" }).startsWith("【絶PT】\n"),
    true,
  );
  check(
    "名前が無ければ先頭に何も付かない",
    mod.renderReminderTemplate("{mentions} 未入力です", base),
    "<@123456789012345678> 未入力です",
  );
  check(
    "名前の @everyone も崩す",
    mod.renderReminderTemplate("{schedule}", { ...base, scheduleName: "@everyone" }) !== "@everyone",
    true,
  );

  console.log("\n[Discord の本文の上限]");
  check("上限以下はそのまま", mod.clampDiscordContent("abc", 5), "abc");
  check("超えたら末尾を切って …", mod.clampDiscordContent("abcdef", 5), "abcd…");
  check("既定の上限は 2000", Array.from(mod.clampDiscordContent("あ".repeat(2500))).length, 2000);
  check("サロゲートペアを割らない", mod.clampDiscordContent("😀😀😀", 2), "😀…");

  console.log("\n[配線: 表示中のスケジュールで絞らない (段階 2)]");
  const readSrc = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
  const reminderSrc = readSrc("src/lib/server/attendance-reminder.ts");
  const notifySrc = readSrc("src/lib/server/native-schedule-discord.ts");
  const summarySrc = readSrc("src/lib/server/attendance-summary-actions.ts");
  for (const [label, src] of [["催促", reminderSrc], ["開催確定の通知", notifySrc], ["出席サマリー", summarySrc]]) {
    check(`${label}: 表示中のスケジュールの ID を読まない`, /getActiveNativeScheduleId/.test(src), false);
  }
  check("催促: 送る予定は pickReminderBatch で選ぶ", /pickReminderBatch\(\s*candidates,/.test(reminderSrc), true);
  check("催促: 予定の印は reminderSessionKey (スケジュール ID 付き)", /reminderSessionKey\(p\.rawDate, p\.scheduleId\)/.test(reminderSrc), true);
  check("催促: 本文は上限に収める", /clampDiscordContent\(/.test(reminderSrc), true);
  check("催促: 送信済みの印は手動でも読む (範囲内の印を落とさない)", /const lastSent = \(await fetchAppSetting\(REMINDER_LAST_SENT_KEY\)\) \?\? "";/.test(reminderSrc), true);
  check("通知: スケジュールが 2 つ以上のときだけ名前", /schedules\.length > 1/.test(notifySrc), true);
  check("通知: {schedule} / {schedule_block} を置き換える", /\|schedule_block\|schedule\)\\\}/.test(notifySrc), true);
  check("通知: 自作テンプレートに差し込みが無ければ先頭に付ける", /scheduleBlock && !\/\\\{schedule\(\?:_block\)\?\\\}\/\.test\(template\)/.test(notifySrc), true);
  check("通知: 既定の書式の 1 行目にも名前", /\$\{mentionPrefix\}\$\{scheduleBlock\}本日の固定活動予定日です/.test(notifySrc), true);
  const tplSrc = readSrc("src/lib/schedule/native-discord-template.ts");
  check("通知の既定テンプレートに {schedule_block}", /"\{mention\}\{schedule_block\}本日の固定活動予定日です"/.test(tplSrc), true);
  // 2026-12-18: {date} は曜日を含むので、既定の文面に ({day}) を重ねない。
  // 2026-12-18: 時刻も {date} の 1 回だけ。相対の表記は日付の行の後ろ。
  const tplCode = tplSrc.replace(/\/\*[\s\S]*?\*\//g, "");
  check(
    "通知の既定テンプレートの日付の行は {date} と相対の表記だけ (曜日・時刻を重ねない)",
    [/"📅 \{date\}\{discord_relative_block\}",/.test(tplCode), /\(\{day\}\)/.test(tplCode), /\{time_start\}|\{time_end\}|🕘/.test(tplCode)],
    [true, false, false],
  );
  check("催促の既定テンプレートに ({day}) を重ねない", /\(\{day\}\)/.test(REMINDER_DEFAULT_TEMPLATE), false);
  check("催促の既定テンプレートに時刻 ({time_start} / 🕘) を重ねない", /\{time_start\}|\{time_end\}|🕘/.test(REMINDER_DEFAULT_TEMPLATE), false);
  check(
    "催促の既定の文面で時刻 (21:00) が 1 回だけ出る",
    (mod.renderReminderTemplate(REMINDER_DEFAULT_TEMPLATE, base).match(/21:00/g) ?? []).length,
    1,
  );

  // 2026-12-18 (監査 RG-5): 開催確定の通知の自動処理は、方式が自前作成式のときだけ送る。
  // 同期式・使わないでは設定にこの通知の節が出ず、見えない設定のまま送られ得た。
  console.log("\n[開催確定の通知: スケジュールの方式を見る (RG-5)]");
  {
    const start = notifySrc.indexOf("export async function dispatchNoonNotifyForToday");
    const body = start < 0 ? "" : notifySrc.slice(start, notifySrc.indexOf("\nfunction getJstHour", start));
    const gate = body.indexOf("readAppSettingStrict(SCHEDULE_SOURCE_MODE_KEY)");
    const select = body.indexOf('.from("native_schedule_sessions")');
    const token = body.indexOf("process.env.DISCORD_BOT_TOKEN");
    check("方式を、失敗と値なしを分けて読む", gate > 0, true);
    check("方式の確かめは、予定の読み取りと Bot の token の確かめより前", gate > 0 && gate < select && gate < token, true);
    check("読めなければ失敗で返す (同期式とみなして黙って止めない)", /if \(!mode\.ok\) \{\s*return \{ ok: false, reason: "スケジュールの方式を読めませんでした" \};/.test(body), true);
    check("値が無いときは同期式 (getScheduleSourceMode と同じ既定)", /\(mode\.value \?\? "sync"\) !== "native"/.test(body), true);
    check("自前作成式でなければ何もせず、理由を返す", /return \{ ok: true, posted: 0, skipped: 0, skippedReason: "mode not native" \};/.test(body), true);
    const routeSrc = readSrc("src/app/api/cron/notify-native-schedule/route.ts");
    check("自動処理の記録に理由を残す", /recordCronRun\(\s*"notify-native-schedule",\s*result\.posted > 0 \? "ok" : "skipped",\s*result\.skippedReason,\s*\)/.test(routeSrc), true);
    const enSrc = readSrc("src/lib/i18n/server-text-en.ts");
    check("失敗の理由に英語の訳がある", enSrc.includes('"スケジュールの方式を読めませんでした":'), true);
  }

  // 2026-12-10: 催促の文面を設定の画面から変えられるようにした。
  console.log("\n[催促の文面を変える欄]");
  {
    // 画面に並べる差し込みの名前と、置き換える側の正規表現が同じ集まりか。
    const coreSrc = readSrc(SRC);
    const alternation = /template\.replace\(\s*\/\\\{\(([a-z_|]+)\)\\\}\/g/.exec(coreSrc)?.[1] ?? "";
    const rendered = alternation.split("|").filter(Boolean).sort();
    // 定数が無いとき (直す前のコード) も、例外で止まらずに下の各行で落とす。
    const placeholders = keys.REMINDER_TEMPLATE_PLACEHOLDERS ?? [];
    const listed = [...placeholders].sort();
    check("置き換える側の差し込みを読めた", rendered.length > 0, true);
    check("画面に並べる差し込み = 置き換える差し込み", listed, rendered);
    // 並べた名前は、実際に置き換わる (波かっこのまま残らない)。
    const all = placeholders.map((n) => `{${n}}`).join("|");
    const out = mod.renderReminderTemplate(all, { ...base, scheduleName: "絶PT", startUnix: 1_800_000_000 });
    check("並べた差し込みは全部置き換わる", /\{[a-z_]+\}/.test(out), false);
    check("既定の文面の差し込みは、並べた名前だけ", [...REMINDER_DEFAULT_TEMPLATE.matchAll(/\{([a-z_]+)\}/g)].every((m) => listed.includes(m[1])), true);
    check("文面の上限は Discord の本文の上限と同じ", keys.REMINDER_TEMPLATE_MAX, mod.DISCORD_CONTENT_MAX);

    // 保存の入口: admin だけ・上限つき・空は既定に戻す。
    const actionsSrc = readSrc("src/lib/server/attendance-reminder-actions.ts");
    const at = actionsSrc.indexOf("export async function setAttendanceReminderTemplateAction(");
    const body = at < 0 ? "" : actionsSrc.slice(at, actionsSrc.indexOf("\nexport ", at + 10));
    check("保存の Server Action がある", at >= 0, true);
    check("  └ saveSetting を通す (admin の確かめはその中)", /return saveSetting\(REMINDER_TEMPLATE_KEY, value\.trim\(\) \? value : ""\);/.test(body), true);
    check("  └ saveSetting は最初に admin を確かめる", /async function saveSetting\([^)]*\): Promise<WriteResult> \{\s*const auth = await assertAdminResult\(\);\s*if \(!auth\.ok\) return/.test(actionsSrc), true);
    check("  └ 上限を超えたら保存しない", /if \(value\.length > REMINDER_TEMPLATE_MAX\) \{\s*return \{ ok: false,/.test(body), true);
    check("  └ 上限の文の数字が上限と同じ", body.includes(`テンプレートは ${keys.REMINDER_TEMPLATE_MAX} 文字以内で入力してください`), true);

    // 画面: 入力欄があり、Server Action を呼ぶ (呼ぶ所の無い入口にしない)。
    const sectionSrc = readSrc("src/components/portal/settings/attendance-reminder-section.tsx");
    check("画面が保存の Server Action を呼ぶ", /await safeAction\(setAttendanceReminderTemplateAction\(value\)\)/.test(sectionSrc), true);
    check("入力欄の上限が同じ定数", /maxLength=\{REMINDER_TEMPLATE_MAX\}/.test(sectionSrc), true);
    check("既定の文面を placeholder に出す", /placeholder=\{REMINDER_DEFAULT_TEMPLATE\}/.test(sectionSrc), true);
    // 2026-12-18: プレビューの日付は withWeekday を通し、曜日を別に足さない。
    check(
      "プレビューの日付は曜日を重ねない",
      [/withWeekday\(preview\.rawDate, preview\.dayOfWeek\)/.test(sectionSrc), /`\(\$\{preview\.dayOfWeek\}\)`/.test(sectionSrc)],
      [true, false],
    );
    check("差し込みの一覧は定数から並べる", /REMINDER_TEMPLATE_PLACEHOLDERS\.map\(/.test(sectionSrc), true);
    check("読み込んだ保存値を下書きに写す", /setTemplateDraft\(r\.settings\.template\);/.test(sectionSrc), true);
    // 読む側は空を既定の文面として扱う (空で保存 = 既定に戻す、が成り立つ)。
    check("読む側は空なら既定の文面", /const template = templateRaw\?\.trim\(\) \? templateRaw : REMINDER_DEFAULT_TEMPLATE;/.test(reminderSrc), true);
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log("");
if (failures > 0) {
  console.error(`${failures} 件失敗`);
  process.exit(1);
}
console.log("すべて成功");
