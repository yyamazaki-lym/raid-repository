/**
 * 2026-12-08 監査の「1000 行の上限で黙って切れる読み取り」と「読み取りの
 * 失敗を無視する箇所」の修正を固定する (RD-2 / RB-2 / RD-3 / RD-4 / RD-5)。
 * 実行: `node scripts/check-audit-reads-2026-12-08.mjs`
 *
 * PostgREST は 1 リクエスト 1000 行しか返さず、超えた分はエラーにならずに
 * 落ちる。順序の無い読み取りはどの行が落ちるかも不定。ここでは次を確かめる:
 *
 *   1. 催促の対象日の範囲 (`jstDayUtcRange`) が `jstDayKey` と同じ JST 暦日を
 *      指す (純関数。tsc で単体コンパイルして叩く)
 *   2. 各読み取りが一意な順序でページを繰っている / 失敗を失敗として扱う
 *      (呼び出し側のソースを読んで確かめる構造検査)
 *
 * ⚠ docstring の言及に当たらないよう、関数の本体か `.from("<表>")` を起点に
 *   窓を切る。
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

const read = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

/** `marker` から始まるトップレベル関数の本体 (次の行頭 `}` まで)。 */
function fnBody(file, marker) {
  const src = read(file);
  const at = src.indexOf(marker);
  if (at < 0) return "";
  const end = src.indexOf("\n}\n", at);
  return src.slice(at, end < 0 ? undefined : end + 2);
}

/** `marker` の前後の窓 (関数の途中の 1 クエリを見る)。 */
function windowAt(text, marker, before = 200, after = 700) {
  const at = text.indexOf(marker);
  return at < 0 ? "" : text.slice(Math.max(0, at - before), at + after);
}

const paged = (w) =>
  /fetchAllPages\(/.test(w) && /\.order\(/.test(w) && /\.range\(from, to\)/.test(w);
const count = (text, re) => (text.match(re) ?? []).length;

// ---------------------------------------------------------------------------
// 1. jstDayUtcRange (RD-2)
// ---------------------------------------------------------------------------
const outDir = mkdtempSync(join(tmpdir(), "audit-reads-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/schedule/attendance-reminder-core.ts",
      "--outDir", outDir,
      "--rootDir", "src/lib",
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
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
  const core = await import(
    pathToFileURL(join(outDir, "schedule", "attendance-reminder-core.js")).href
  );

  console.log("jstDayUtcRange (RD-2: 催促の対象日を SQL の範囲で絞る)");
  check("関数がある", typeof core.jstDayUtcRange, "function");
  if (typeof core.jstDayUtcRange === "function") {
    const { jstDayUtcRange, jstDayKey } = core;
    // JST 2026-12-09 0:00 ちょうど = UTC 2026-12-08 15:00。
    check(
      "JST 0:00 ちょうど → その日の範囲",
      jstDayUtcRange(Date.parse("2026-12-08T15:00:00.000Z")),
      { startIso: "2026-12-08T15:00:00.000Z", endIso: "2026-12-09T15:00:00.000Z" },
    );
    check(
      "JST 23:59:59.999 → 前の日の範囲",
      jstDayUtcRange(Date.parse("2026-12-08T14:59:59.999Z")),
      { startIso: "2026-12-07T15:00:00.000Z", endIso: "2026-12-08T15:00:00.000Z" },
    );
    check(
      "年またぎ (JST 2027-01-01 21:30)",
      jstDayUtcRange(Date.parse("2027-01-01T12:30:00.000Z")),
      { startIso: "2026-12-31T15:00:00.000Z", endIso: "2027-01-01T15:00:00.000Z" },
    );
    // 範囲の内側は全部同じ jstDayKey、外側は違う日 (cron の JS 側の確かめと一致)。
    let agree = true;
    for (let i = 0; i < 2000; i += 1) {
      const ms = Date.parse("2026-01-01T00:00:00Z") + i * 4_321_987;
      const { startIso, endIso } = jstDayUtcRange(ms);
      const s = Date.parse(startIso);
      const e = Date.parse(endIso);
      const key = jstDayKey(ms);
      if (
        !(s <= ms && ms < e) ||
        jstDayKey(s) !== key ||
        jstDayKey(e - 1) !== key ||
        jstDayKey(e) === key ||
        jstDayKey(s - 1) === key
      ) {
        agree = false;
        break;
      }
    }
    check("範囲は jstDayKey と同じ暦日を指す (2000 点)", agree, true);
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 2. 構造 (呼び出し側)
// ---------------------------------------------------------------------------
console.log("RD-2 催促の対象 (attendance-reminder.ts)");
{
  const body = fnBody(
    "src/lib/server/attendance-reminder.ts",
    "async function collectFromNative(",
  );
  const sessions = windowAt(body, '.from("native_schedule_sessions")', 0, 600);
  check(
    "予定は対象日の範囲で SQL 側で絞る",
    /\.gte\("parsed_date", startIso\)/.test(sessions) &&
      /\.lt\("parsed_date", endIso\)/.test(sessions),
    true,
  );
  check("  └ 順序を付ける (id で一意)", /\.order\("id"/.test(sessions), true);
  check(
    "予定の読み取り失敗は投げる (空配列 = 対象なし に化けない)",
    /if \(sessionsRes\.error\) \{\s*throw new ReminderReadError/.test(body),
    true,
  );
  check(
    "メンバー・出欠の読み取り失敗も投げる (全員未入力に化けない)",
    /if \(membersRes\.error\) \{\s*throw new ReminderReadError/.test(body) &&
      /if \(attendancesRes\.error\) \{\s*throw new ReminderReadError/.test(body),
    true,
  );
  const dispatch = fnBody(
    "src/lib/server/attendance-reminder.ts",
    "export async function dispatchAttendanceReminder(",
  );
  check(
    "送信側は読み取り失敗を ok:false で返す (cron は error で記録)",
    /instanceof ReminderReadError\)\s*\{[^}]*return \{\s*ok: false/.test(dispatch),
    true,
  );
  const route = read("src/app/api/cron/attendance-reminder/route.ts");
  check(
    "  └ route は ok:false を error として記録する",
    /if \(!result\.ok\) \{\s*await recordCronRun\("attendance-reminder", "error"/.test(route),
    true,
  );
}

console.log("RB-2 日付メモ (schedule-memos-fetch.ts / schedule-memos-client.ts)");
{
  const bulk = fnBody(
    "src/lib/server/schedule-memos-fetch.ts",
    "export async function fetchScheduleMemosByDateBulk(",
  );
  check("一括取得はページを繰る", paged(bulk), true);
  check(
    "  └ 順序は (created_at, id) で一意",
    /\.order\("created_at"[^)]*\)\s*\.order\("id"/.test(bulk),
    true,
  );
  check("  └ rawDates の .in() は塊に割る", /chunk\(rawDates\)/.test(bulk), true);
  const client = read("src/lib/schedule-memos-client.ts");
  const refetch = windowAt(client, "const refetchAll = useCallback(", 0, 900);
  check("ブラウザの取り直しもページを繰る", paged(refetch), true);
  check(
    "  └ 順序は (created_at, id) で一意",
    /\.order\("created_at"[^)]*\)\s*\.order\("id"/.test(refetch),
    true,
  );
}

console.log("RD-3 出席サマリーの出欠 (attendance-summary-actions.ts)");
{
  const src = read("src/lib/server/attendance-summary-actions.ts");
  const att = windowAt(src, '.from("native_schedule_attendances")', 300, 500);
  check("出欠はページを繰る", paged(att), true);
  check(
    "  └ 主キー (session_id, discord_user_id) 順",
    /\.order\("session_id"[^)]*\)\s*\.order\("discord_user_id"/.test(att),
    true,
  );
  check("  └ .in() に渡す ID を塊に割る", /chunk\(nativeSessionIds\)/.test(src), true);
  check(
    "  └ 中止・有志練習の日は読まない (集計に入らない)",
    /\.filter\(\(s\) => s\.status !== "CANCELLED" && s\.is_optional !== true\)/.test(src),
    true,
  );
}

console.log("RD-4 動画・Logs の読み取り");
{
  const links = read("src/lib/supabase/category-links.ts");
  check("コンテンツのリンク一覧 (サーバー) はページを繰る", paged(links), true);
  check(
    "  └ 第 3 キー id で順序を一意にする",
    /\.order\("created_at"[^)]*\)\s*\.order\("id"/.test(links),
    true,
  );
  const linksClient = windowAt(
    read("src/lib/category-links-client.ts"),
    'channelPrefix: "category-links"',
    0,
    1400,
  );
  check("コンテンツのリンク一覧 (ブラウザの取り直し) はページを繰る", paged(linksClient), true);
  check(
    "  └ 第 3 キー id で順序を一意にする",
    /\.order\("created_at"[^)]*\)\s*\.order\("id"/.test(linksClient),
    true,
  );

  const ttc = fnBody(
    "src/lib/server/category-aggregates.ts",
    "export async function fetchTimeToClearByCategory(",
  );
  check("クリアまでの時間の動画はページを繰る", paged(ttc), true);
  check("  └ 打ち切りは {} (部分で少ない時間を出さない)", /videosRes\.truncated\) return \{\}/.test(ttc), true);

  const bridge = fnBody(
    "src/lib/server/fflogs-fights.ts",
    "export async function bridgeSyncedReportsToVideos(",
  );
  check("台帳→動画の橋渡し: 2 本ともページを繰る", count(bridge, /fetchAllPages\(/g), 2);
  check("  └ 順序 (id / report_code)", /\.order\("id"/.test(bridge) && /\.order\("report_code"/.test(bridge), true);
  check("  └ 読み取り失敗は投げる", /if \(readErr\) throw/.test(bridge), true);

  const refs = fnBody("src/lib/server/fflogs-fights.ts", "async function collectReportRefs(");
  check("取り込み候補: 4 本ともページを繰る", count(refs, /fetchAllPages\(/g), 4);
  check("  └ 4 本とも順序を付ける", count(refs, /\.order\("/g), 4);
  check("  └ 読み取り失敗を呼び出し側に返す", /if \(readErr\) return \{ refs: out, error:/.test(refs), true);
  const sync = read("src/lib/server/fflogs-fights.ts");
  check(
    "  └ 同期は候補を読めなければ取り込まない",
    /if \(refsRes\.error\) \{[\s\S]{0,200}return \{\s*ok: false/.test(sync),
    true,
  );

  const videoCodes = fnBody(
    "src/lib/server/fflogs.ts",
    "export async function fetchVideoLogCodesByDay(",
  );
  check("動画のレポートコード集計はページを繰る", paged(videoCodes), true);
  check("  └ 順序は id", /\.order\("id"/.test(videoCodes), true);
  check("  └ 失敗・打ち切りは complete: false", /complete: false/.test(videoCodes), true);

  const existing = fnBody("src/lib/server/fflogs.ts", "async function fetchExistingLogCodesByDay(");
  check("既存 Logs の集計: 4 表ともページを繰る", count(existing, /fetchAllPages\(/g), 4);
  check("  └ 4 表とも順序を付ける", count(existing, /\.order\("/g), 4);

  const dedupe = fnBody(
    "src/lib/server/categories-actions.ts",
    "export async function dedupeSessionLogs(",
  );
  check("重複 Logs の整理: 4 表ともページを繰る", count(dedupe, /fetchAllPages\(/g), 4);
  check("  └ 4 表とも順序を付ける", count(dedupe, /\.order\("/g), 4);
  const firstDelete = dedupe.indexOf(".delete()");
  const completeGuard = dedupe.search(/if \(!videoCodes\.complete\)\s*return \{ ok: false/);
  const truncGuard = dedupe.search(/if \(r\.truncated\) \{\s*return \{ ok: false/);
  const errGuard = dedupe.search(/if \(r\.error\) return \{ ok: false/);
  check(
    "  └ 動画の集計が部分なら削除の前に止まる",
    completeGuard >= 0 && firstDelete > completeGuard,
    true,
  );
  check(
    "  └ どれかの表の失敗・打ち切りでも削除の前に止まる",
    truncGuard >= 0 && errGuard >= 0 && firstDelete > truncGuard && firstDelete > errGuard,
    true,
  );
  check("  └ 削除の .in() は塊に割る", /chunk\(deleteIdsSync\)/.test(dedupe) && /chunk\(deleteIdsNative\)/.test(dedupe), true);
}

console.log("RD-5 スナップショットの守り (schedule-snapshot.ts)");
{
  const snap = fnBody("src/lib/server/schedule-snapshot.ts", "export async function runScheduleSnapshot(");
  const manualGuard = snap.search(/if \(manualLogErr\) \{\s*return \{\s*ok: false/);
  const del = snap.indexOf(".delete(");
  check(
    "手入力ログの確認が読めなければ DELETE の前に止まる",
    manualGuard >= 0 && del > manualGuard,
    true,
  );
  const existingGuard = snap.search(/if \(existingErr\) \{\s*return \{\s*ok: false/);
  const upsert = snap.indexOf(".upsert(");
  check(
    "既存行が読めなければ UPSERT の前に止まる (manual を snapshot で上書きしない)",
    existingGuard >= 0 && upsert > existingGuard,
    true,
  );
  check("掃除の DELETE の失敗も見る", /if \(cleanupErr\) \{/.test(snap), true);
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
