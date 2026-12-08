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
 *   RA-3 手動の記録の encounter ID に上限が無く、スパークラインの SQL の integer
 *        cast が全コンテンツぶん落ちた
 *        - TS: `validateManualDayInput` が上限 (integer の上限) を見る・読み取りの
 *          `parseManualSegments` は範囲外を「不明」にする (組んで実行する)
 *        - schema: `category_progress_by_day` の手動の記録の cast は範囲と整数を
 *          確かめてからだけ・pull 数の和は上限で止める
 *   RB-4 ミス注釈の 1 日 200 件が「数えてから入れる」の 2 往復で、並列に投げると
 *        越えた
 *        - schema: `add_pull_note` が advisory lock → 数える → 入れるを 1 回で行う。
 *          EXECUTE は service_role だけ。取り込み (同じ service role の upsert) は
 *          対象外 (トリガーにしない)
 *        - Server Action: 追加はこの関数を通し、関数の語を既存の説明に置き換える。
 *          schema 適用前の数分 (関数が無い: PGRST202 / 42883) だけ従来の INSERT に戻す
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

console.log("\nRA-3 スパークラインの手動の記録の cast (schema)");
{
  const start = schema.indexOf("CREATE OR REPLACE FUNCTION public.category_progress_by_day(");
  const spark = start < 0 ? "" : schema.slice(start, schema.indexOf("\n$$;", start));
  check("関数がある", spark !== "", true);
  check(
    "  └ 素の `::numeric::integer` を使わない (範囲外の値 1 つで関数ごと落ちる)",
    /::numeric::integer/.test(spark),
    false,
  );
  const guarded = (col, as) =>
    new RegExp(
      `CASE WHEN mr\\.${col} BETWEEN 1 AND 2147483647\\s+AND mr\\.${col} = trunc\\(mr\\.${col}\\)\\s+THEN mr\\.${col}::integer END AS ${as}`,
    ).test(spark);
  check(
    "  └ encounter / phase / pulls は 1〜2147483647 の整数のときだけ integer にする",
    [guarded("encounter_n", "encounter_id"), guarded("phase_n", "phase"), guarded("pulls_n", "pulls")],
    [true, true, true],
  );
  check(
    "  └ integer への cast は上の 3 か所だけ (kills は numeric のまま)",
    (spark.match(/_n::integer/g) ?? []).length === 3 && !/kills\)?::integer|'kills'\)::numeric::/.test(spark),
    true,
  );
  check(
    "  └ pull 数が範囲外の要素は読まない",
    /FROM manual_raw mr\s+WHERE mr\.pulls_n BETWEEN 1 AND 2147483647\s+AND mr\.pulls_n = trunc\(mr\.pulls_n\)/.test(spark),
    true,
  );
  check(
    "  └ 数でない値の cast は CASE の中だけ (jsonb の型を見てから)",
    (spark.match(/THEN \(s->>'[a-z]+'\)::numeric/g) ?? []).length === 5 &&
      (spark.match(/\(s->>'[a-z]+'\)::/g) ?? []).length === 5,
    true,
  );
  check("  └ 日ごとの pull 数の和は integer の上限で止める", /LEAST\(SUM\(r\.n\), 2147483647\)::integer AS pulls/.test(spark), true);
  const manual = read("src/lib/practice-log-manual.ts");
  check("TS の上限は Postgres の integer の上限と同じ", /export const PG_INT4_MAX = 2_147_483_647;/.test(manual) && /export const MANUAL_MAX_ENCOUNTER_ID = PG_INT4_MAX;/.test(manual), true);
}

console.log("\nRB-4 ミス注釈の 1 日の上限 (schema)");
{
  const fn = sqlFn(schema, "add_pull_note");
  check("関数がある", fn !== "", true);
  check("  └ SECURITY DEFINER にしない (呼ぶのは service role だけ)", /SECURITY DEFINER/i.test(fn), false);
  const lockAt = fn.search(/PERFORM pg_advisory_xact_lock\(\s*hashtextextended\('fflogs_pull_notes:' \|\| p_created_by_id, 0\)\s*\);/);
  const countAt = fn.search(/SELECT count\(\*\) INTO n\s+FROM public\.fflogs_pull_notes\s+WHERE created_by_id = p_created_by_id\s+AND created_at >= now\(\) - interval '24 hours';/);
  const raiseAt = fn.search(/IF n >= (\d+) THEN\s+RAISE EXCEPTION 'pull_note_limit_per_day'/);
  const insertAt = fn.indexOf("INSERT INTO public.fflogs_pull_notes");
  check(
    "  └ 同じ人の追加を lock → 数える → 上限で弾く → 入れる の順で 1 回に行う",
    lockAt > 0 && lockAt < countAt && countAt < raiseAt && raiseAt < insertAt,
    true,
  );
  check("  └ 作成者の無い追加は受けない (誰の上限にも数えられない)", /IF p_created_by_id IS NULL OR p_created_by_id = '' THEN\s+RAISE EXCEPTION/.test(fn), true);
  const notes = read("src/lib/server/pull-notes-actions.ts");
  const tsLimit = notes.match(/^const NOTES_PER_DAY_LIMIT = (\d+);/m)?.[1];
  const sqlLimit = fn.match(/IF n >= (\d+) THEN/)?.[1];
  check("  └ 上限は Server Action の NOTES_PER_DAY_LIMIT と同じ", [sqlLimit, sqlLimit === tsLimit], ["200", true]);
  const sig = "public\\.add_pull_note\\(text, integer, uuid, text, text, text, text, text\\)";
  check(
    "  └ EXECUTE は service_role だけ (anon / authenticated は名指しで外す)",
    new RegExp(`REVOKE EXECUTE ON FUNCTION\\s+${sig}\\s+FROM PUBLIC, anon, authenticated;`).test(schema) &&
      new RegExp(`GRANT EXECUTE ON FUNCTION\\s+${sig}\\s+TO service_role;`).test(schema) &&
      !new RegExp(`GRANT EXECUTE ON FUNCTION\\s+${sig}\\s+TO [^;]*(anon|authenticated)`).test(schema),
    true,
  );
  check(
    "取り込み (service role の upsert) を止めるトリガーを表に付けない",
    /CREATE TRIGGER \w+\s+BEFORE INSERT[^;]*ON public\.fflogs_pull_notes/.test(schema),
    false,
  );
}

console.log("\nRB-4 ミス注釈の 1 日の上限 (Server Action)");
{
  const src = tsCode(read("src/lib/server/pull-notes-actions.ts"));
  const add = fnBody(src, "export async function addPullNoteAction(");
  const rpcAt = add.indexOf('db.rpc("add_pull_note", {');
  const fallbackAt = add.indexOf("if (error && isMissingFunctionError(error)) {");
  const insertAt = add.indexOf('db.from("fflogs_pull_notes").insert({');
  check("追加は add_pull_note を通す", rpcAt > 0, true);
  check(
    "  └ 作成者と個人タグの相手は server 側の本人の ID",
    /const discordUserId = input\.scope === "self" \? user\.discordId : null;/.test(add) &&
      /p_discord_user_id: discordUserId,/.test(add) &&
      /p_created_by_id: user\.discordId,/.test(add),
    true,
  );
  // schema 適用前の数分だけ、関数が無いときに限って従来の INSERT に戻す (デプロイ順の穴)。
  check(
    "  └ 表へ直接 INSERT するのは「関数が無い」ときの戻り経路の中だけ (1 か所)",
    rpcAt < fallbackAt && fallbackAt < insertAt && add.split('.from("fflogs_pull_notes").insert(').length === 2,
    true,
  );
  const fallback = add.slice(fallbackAt, add.indexOf("\n    }\n", fallbackAt));
  check(
    "  └ 戻り経路は console.warn を残し、同じ値 (本人の ID・pull の行のカテゴリ) で入れる",
    /console\.warn\("\[pull-notes\] add_pull_note が無い/.test(fallback) &&
      /category_id: categoryId,/.test(fallback) &&
      /discord_user_id: discordUserId,/.test(fallback) &&
      /created_by_id: user\.discordId,/.test(fallback),
    true,
  );
  check(
    "  └ 「関数が無い」は PGRST202 (schema cache) と 42883 (undefined_function) だけ",
    /function isMissingFunctionError\(error: \{ code\?: string \| null \}\): boolean \{\s*return error\.code === "PGRST202" \|\| error\.code === "42883";\s*\}/.test(src),
    true,
  );
  check(
    "  └ 戻した結果の 23505・上限の語も同じ扱いを通る (判定は戻り経路の後)",
    insertAt < add.indexOf('if (error.code === "23505")') && insertAt < add.indexOf('.includes("pull_note_limit_per_day")'),
    true,
  );
  check(
    "  └ 関数の語 pull_note_limit_per_day を既存の説明に置き換える",
    /if \(\(error\.message \?\? ""\)\.includes\("pull_note_limit_per_day"\)\) \{\s*return notesLimitReached\(\);/.test(add),
    true,
  );
  check(
    "  └ 説明の文言は従来と同じ (英語の辞書のキーと一致)",
    /reason: `注釈は 1 日 \$\{NOTES_PER_DAY_LIMIT\} 件までです。時間をおいてから付けてください`,/.test(fnBody(src, "function notesLimitReached(")),
    true,
  );
}

const outDir = mkdtempSync(join(tmpdir(), "audit-2026-12-08-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/kv-namespace.ts",
      "src/lib/logs/pull-note-visibility.ts",
      "src/lib/practice-log-manual.ts",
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

  console.log("\nRA-3 手動の記録の入力と読み取り (実行)");
  const manual = await import(pathToFileURL(join(outDir, "practice-log-manual.js")).href);
  const input = (encounterId) => ({
    date: "2026-12-01",
    segments: [{ encounterId, phase: null, pulls: 3, kills: 0, bestPercentage: null }],
    logMinutes: null,
    note: null,
  });
  const v = (encounterId) => {
    const r = manual.validateManualDayInput(input(encounterId), "2026-12-08");
    return r.ok ? "ok" : r.error;
  };
  check("encounter ID 1e20 は弾く (Server Action を直接呼んだとき)", v(1e20), "segmentKey");
  check("  └ 2147483648 (integer の上限 + 1) は弾く", v(2147483648), "segmentKey");
  check("  └ 2147483647 (integer の上限) は通す", v(2147483647), "ok");
  check("  └ 通常の値 (101) は通す", v(101), "ok");
  check("  └ 0 は従来どおり弾く", v(0), "segmentKey");
  check(
    "読み取り: 範囲外の encounter / phase は「不明」(null) にする",
    manual
      .parseManualSegments([
        { encounter: 1e20, phase: null, pulls: 2, kills: 0, best: null },
        { encounter: null, phase: 3e9, pulls: 4, kills: 0, best: null },
        { encounter: 2147483647, phase: null, pulls: 5, kills: 0, best: null },
      ])
      .map((s) => [s.encounterId, s.phase, s.pulls]),
    [[null, null, 2], [null, null, 4], [2147483647, null, 5]],
  );
  check(
    "読み取り: pull 数が integer に収まらない要素は捨てる",
    manual.parseManualSegments([
      { encounter: 101, phase: null, pulls: 1e20, kills: 0, best: null },
      { encounter: 102, phase: null, pulls: 7, kills: 1, best: null },
    ]).map((s) => s.encounterId),
    [102],
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
