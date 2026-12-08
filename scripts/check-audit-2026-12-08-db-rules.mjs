/**
 * 2026-12-08 精査 (DB の規則と情報の露出) の回帰ガード。
 * 実行: `node scripts/check-audit-2026-12-08-db-rules.mjs`
 *
 *   RB-1 過去の予定・中止の予定の出欠を書き換えられない
 *        - schema: `native_schedule_attendances` の BEFORE INSERT/UPDATE/DELETE
 *          トリガー。ブラウザからの書き込み (current_user = 'authenticated') だけを
 *          弾き、service role・表の所有者 (CASCADE・SQL Editor) は通す
 *        - Server Action: 書く前に予定 (中止・過去)・本人 (有効なメンバー)・記号
 *          (いまの凡例) を確かめ、トリガーの語を説明に置き換える
 *        - Discord のボタン: 過去の予定を弾く (service role なのでトリガーを通らない)
 *   RB-2 日付メモの作成日時をブラウザに決めさせない (取り込みは対象外)
 *   RB-3 ミス注釈の読み取りが Discord ID を返さない・本人限定の注釈は本人と admin だけ
 *        (`src/lib/logs/pull-note-visibility.ts` を組んで実行する)
 *   RA-2 Upstash のキーの区別: preview は本番と別、本番は従来と同じ値
 *        (`src/lib/kv-namespace.ts` を組んで実行する)
 *
 * トリガーを実際に流した確かめ (ロールごとの可否・CASCADE・2 回の適用) は PGlite
 * で行い、結果は PR に残した (PGlite は依存に入れていない)。ここではその前提が
 * 崩れる書き換え (ロールの見分け・境界・関数の形) を止める。
 *
 * ⚠ tsc は `process.execPath` + `node_modules/typescript/bin/tsc` で起動する
 *   (`npx` 経由は Windows で ENOENT / EINVAL になる)。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
/** SQL の行コメント (`-- ...`) を落とす。経緯の説明に旧い書き方が出てくるため。 */
const sqlCode = (s) => s.replace(/--[^\n]*/g, "");
/** TS の行コメント (`// ...`) を落とす。 */
const tsCode = (s) => s.replace(/^\s*\/\/.*$/gm, "");
/** `CREATE OR REPLACE FUNCTION public.<name>(` から `$fn$;` まで。 */
function sqlFn(src, name) {
  const start = src.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  if (start < 0) return "";
  const end = src.indexOf("$fn$;", start);
  return end < 0 ? "" : src.slice(start, end + 5);
}
/** `<head>(` から次の top-level の "\n}\n" まで。 */
function fnBody(src, head) {
  const start = src.indexOf(head);
  if (start < 0) return "";
  const end = src.indexOf("\n}\n", start);
  return end < 0 ? src.slice(start) : src.slice(start, end);
}

const schema = sqlCode(read("supabase/schema.sql"));

console.log("RB-1 過去・中止の予定の出欠 (schema)");
{
  const fn = sqlFn(schema, "native_schedule_attendances_enforce_open");
  check("トリガー関数がある", fn !== "", true);
  check(
    "  └ SECURITY DEFINER にしない (current_user で書き手を見分けるため)",
    /SECURITY DEFINER/i.test(fn),
    false,
  );
  check(
    "  └ ブラウザからの書き込みだけを見る (current_user = 'authenticated')",
    /from_client boolean := current_user = 'authenticated';/.test(fn) &&
      /IF NOT from_client THEN\s*IF TG_OP = 'DELETE' THEN\s*RETURN OLD;\s*END IF;\s*RETURN NEW;\s*END IF;/.test(fn),
    true,
  );
  check(
    "  └ 境界は JST の今日 0:00 (画面の jstTodayStartMs・13d と同じ)",
    /today_start :=\s*\(\(now\(\) AT TIME ZONE 'Asia\/Tokyo'\)::date\)::timestamp AT TIME ZONE 'Asia\/Tokyo';/.test(fn) &&
      /IF s_date < today_start THEN\s*RAISE EXCEPTION 'attendance_session_past'/.test(fn),
    true,
  );
  check(
    "  └ 中止の予定は attendance_session_cancelled",
    /IF s_status = 'CANCELLED' THEN\s*RAISE EXCEPTION 'attendance_session_cancelled'/.test(fn),
    true,
  );
  check(
    "  └ INSERT は新しい行・DELETE は元の行・UPDATE は両方の予定を見る",
    /IF TG_OP = 'INSERT' THEN\s*ids := ARRAY\[NEW\.session_id\];\s*ELSIF TG_OP = 'DELETE' THEN\s*ids := ARRAY\[OLD\.session_id\];\s*ELSE\s*ids := ARRAY\[OLD\.session_id, NEW\.session_id\];/.test(fn),
    true,
  );
  check(
    "トリガーは INSERT / UPDATE / DELETE の前・行ごと (DROP してから作る)",
    /DROP TRIGGER IF EXISTS native_schedule_attendances_open_only\s+ON public\.native_schedule_attendances;\s*CREATE TRIGGER native_schedule_attendances_open_only\s+BEFORE INSERT OR UPDATE OR DELETE\s+ON public\.native_schedule_attendances\s+FOR EACH ROW EXECUTE FUNCTION public\.native_schedule_attendances_enforce_open\(\);/.test(schema),
    true,
  );
}

console.log("\nRB-2 日付メモの作成日時 (schema)");
{
  const fn = sqlFn(schema, "schedule_session_memos_enforce_limit");
  check(
    "ブラウザからの INSERT は now()、UPDATE は元の値",
    /IF from_client THEN\s*IF TG_OP = 'INSERT' THEN\s*NEW\.created_at := now\(\);\s*ELSE\s*NEW\.created_at := OLD\.created_at;\s*END IF;\s*END IF;/.test(fn),
    true,
  );
  check(
    "  └ 作成日時の書き換えより前に UPDATE の早期 return が無い",
    fn.indexOf("NEW.created_at := OLD.created_at") > 0 &&
      fn.indexOf("NEW.created_at := OLD.created_at") < fn.indexOf("RETURN NEW"),
    true,
  );
  check(
    "  └ 取り込み (service role) は対象外のまま (from_client で分ける)",
    /from_client boolean := current_user = 'authenticated';/.test(fn),
    true,
  );
  check(
    "トリガーは created_at だけの UPDATE でも走る",
    /CREATE TRIGGER schedule_session_memos_limit\s+BEFORE INSERT OR UPDATE OF raw_date, author_user_id, body, created_at\s+ON public\.schedule_session_memos/.test(schema),
    true,
  );
}

console.log("\nRB-1 過去・中止の予定の出欠 (Server Action)");
{
  const src = read("src/lib/server/native-schedule-actions.ts");
  const upsert = tsCode(fnBody(src, "export async function upsertNativeScheduleAttendanceAction("));
  const firstWrite = Math.min(
    ...[upsert.indexOf(".delete()"), upsert.indexOf(".upsert(")].filter((i) => i >= 0),
  );
  const before = upsert.slice(0, firstWrite);
  check("書く前に予定の状態と日時を読む", /\.from\("native_schedule_sessions"\)\s*\.select\("id, status, parsed_date"\)/.test(before), true);
  check("  └ 中止の予定を弾く", /if \(session\.status === "CANCELLED"\) \{\s*return \{ ok: false, reason: "中止になった予定の出欠は変更できません" \};/.test(before), true);
  check("  └ 過去の予定を弾く (JST の今日 0:00 より前)", /if \(new Date\(session\.parsed_date\)\.getTime\(\) < jstTodayStartMs\(\)\) \{\s*return \{ ok: false, reason: "過去の予定の出欠は変更できません" \};/.test(before), true);
  check("  └ 有効なメンバーだけ", /\.from\("native_schedule_members"\)/.test(before) && /memberRow\.is_active !== true/.test(before), true);
  check("  └ 記号はいまの凡例にあるもの", /fetchAppSetting\(NATIVE_CHOICE_VALUES_KEY\)/.test(before) && /parseChoiceValues\(choiceCsv\)\.values\.some\(/.test(before), true);
  check(
    "DB のトリガーの語を説明に置き換える (削除・保存の両方)",
    (upsert.match(/lockedAttendanceReason\(error\) \?\? dbError\(/g) ?? []).length,
    2,
  );
  const locked = fnBody(src, "function lockedAttendanceReason(");
  check(
    "  └ 語は schema のトリガーと同じ",
    ["attendance_session_past", "attendance_session_cancelled"].every(
      (w) => locked.includes(`"${w}"`) && schema.includes(`'${w}'`),
    ),
    true,
  );
}

console.log("\nRB-1 Discord のボタン");
{
  const src = tsCode(read("src/lib/server/discord-attendance.ts"));
  const answer = fnBody(src, "export async function answerAttendanceFromDiscord(");
  const upsertAt = answer.indexOf('.from("native_schedule_attendances").upsert(');
  const pastAt = answer.indexOf("new Date(session.parsed_date).getTime() < jstTodayStartMs()");
  check("予定の日時を読む", /\.select\("id, raw_date, parsed_date, status, schedule_id"\)/.test(answer), true);
  check("書く前に過去の予定を弾く", pastAt > 0 && upsertAt > pastAt, true);
}

console.log("\nRB-3 ミス注釈の読み取り");
{
  const tags = read("src/lib/logs/pull-note-tags.ts");
  const type = fnBody(tags, "export type PullNote = {").split("\n};")[0];
  check("PullNote に Discord ID の欄が無い", /\b(createdById|discordUserId)\b/.test(tsCode(type).replace(/\/\*[\s\S]*?\*\//g, "")), false);
  check("PullNote は mine を持つ", /\bmine: boolean;/.test(type), true);
  const actions = tsCode(read("src/lib/server/pull-notes-actions.ts")).replace(/\/\*[\s\S]*?\*\//g, "");
  check(
    "pull 単位の取得は見ている人の ID を返さない",
    /viewerId|user\.discordId,?\s*\n\s*isAdmin/.test(fnBody(actions, "export async function fetchPullNotesAction(")) ||
      /viewerId/.test(actions.slice(actions.indexOf("export type PullNotesResult"), actions.indexOf("export async function fetchPullNotesAction("))),
    false,
  );
  const readSrc = tsCode(read("src/lib/server/pull-notes-read.ts"));
  check(
    "2 本の読み取りとも toPullNotes を通す",
    /toPullNotes\(rows\.slice\(0, PULL_NOTES_LIMIT\), pullNoteViewerOf\(user\)\)/.test(readSrc) &&
      /toPullNotes\(\(data \?\? \[\]\) as NoteRow\[\], viewer\)/.test(actions),
    true,
  );
  const panel = read("src/components/portal/logs/pull-detail-panel.tsx");
  check("画面は mine で削除ボタンを出す", /const canDelete = notes\.isAdmin \|\| n\.mine;/.test(panel), true);
}

console.log("\nRA-2 Upstash のキーの区別");
{
  const store = tsCode(read("src/lib/server/redis-swr-store.ts"));
  const rl = tsCode(read("src/lib/rate-limit.ts"));
  check("共有キャッシュは kvNamespace()", /export const SWR_NAMESPACE = kvNamespace\(\);/.test(store), true);
  check("回数制限は kvNamespace()", /const RL_NAMESPACE = kvNamespace\(\);/.test(rl), true);
}

const outDir = mkdtempSync(join(tmpdir(), "audit-2026-12-08-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/kv-namespace.ts",
      "src/lib/logs/pull-note-visibility.ts",
      "--outDir", outDir,
      "--rootDir", "src/lib",
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
      "--types", "node",
    ],
    { stdio: "inherit" },
  );
  for (const f of readdirSync(outDir, { recursive: true })) {
    if (!f.endsWith(".js")) continue;
    const fp = join(outDir, f);
    writeFileSync(
      fp,
      readFileSync(fp, "utf8").replace(/(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3"),
    );
  }

  console.log("\nRA-2 kvNamespace (実行)");
  const { kvNamespace } = await import(pathToFileURL(join(outDir, "kv-namespace.js")).href);
  const prodUrl = "raid.example.vercel.app";
  check(
    "本番は従来と同じ値 (本番の URL そのもの)",
    kvNamespace({ VERCEL_PROJECT_PRODUCTION_URL: prodUrl, VERCEL_ENV: "production" }),
    prodUrl,
  );
  check(
    "  └ 前後の空白は従来どおり落とす",
    kvNamespace({ VERCEL_PROJECT_PRODUCTION_URL: ` ${prodUrl} `, VERCEL_ENV: "production" }),
    prodUrl,
  );
  check(
    "preview は本番と別 (本番の URL が入っていても)",
    kvNamespace({ VERCEL_PROJECT_PRODUCTION_URL: prodUrl, VERCEL_ENV: "preview" }),
    `${prodUrl}:preview`,
  );
  check(
    "development も本番と別",
    kvNamespace({ VERCEL_PROJECT_PRODUCTION_URL: prodUrl, VERCEL_ENV: "development" }),
    `${prodUrl}:development`,
  );
  check("Vercel 以外 (VERCEL_ENV なし) は従来どおり", kvNamespace({ VERCEL_PROJECT_PRODUCTION_URL: prodUrl }), prodUrl);
  check("何も無ければ local", kvNamespace({}), "local");
  check("ローカルの dev で preview の env を写したとき", kvNamespace({ VERCEL_ENV: "preview" }), "local:preview");

  console.log("\nRB-3 toPullNotes (実行)");
  const { toPullNotes } = await import(pathToFileURL(join(outDir, "logs", "pull-note-visibility.js")).href);
  const row = (over) => ({
    id: "n",
    report_code: "abc12345",
    fight_id: 1,
    tag: "aoe-hit",
    scope: "team",
    discord_user_id: null,
    note: null,
    created_by_id: "u1",
    created_at: "2026-12-08T00:00:00Z",
    ...over,
  });
  const rows = [
    row({ id: "t1", created_by_id: "u1" }),
    row({ id: "t2", created_by_id: "u2" }),
    row({ id: "s1", scope: "self", discord_user_id: "u1", created_by_id: "u1" }),
    row({ id: "s2", scope: "self", discord_user_id: "u2", created_by_id: "u2" }),
    row({ id: "x", scope: "legacy", created_by_id: null }),
  ];
  const member = toPullNotes(rows, { discordId: "u1", isAdmin: false });
  check(
    "メンバー: 他人の本人限定は返さない / 自分のものだけ mine",
    member.map((n) => `${n.id}:${n.scope}:${n.mine}`),
    ["t1:team:true", "t2:team:false", "s1:self:true", "x:team:false"],
  );
  check(
    "  └ Discord ID の欄を持たない",
    member.every((n) => !("createdById" in n) && !("discordUserId" in n) && !JSON.stringify(n).includes("u2")),
    true,
  );
  const admin = toPullNotes(rows, { discordId: "adm", isAdmin: true });
  check(
    "admin: 本人限定も返す (自分のものではない)",
    admin.map((n) => `${n.id}:${n.mine}`),
    ["t1:false", "t2:false", "s1:false", "s2:false", "x:false"],
  );
  check(
    "作成者が無い行は誰のものでもない",
    toPullNotes([row({ created_by_id: null })], { discordId: "", isAdmin: false })[0].mine,
    false,
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
