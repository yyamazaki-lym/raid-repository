/**
 * 書き出したデータの取り込み直し (2026-10-05、監査 F-3 の残り) の検証。
 * 実行: `node scripts/check-data-import.mjs`
 *
 * ユーザー決定は「上書き (主キーが同じ行は上書き、無い行は足す、ファイルに無い
 * 行は消さない)」+「確認画面あり」。ここでは次を固定する:
 *
 *   1. ファイルの読み取り (`src/lib/data-import.ts`): 別のアプリの JSON・版違い・
 *      知らない種類を弾く / 表は種類の並び (参照される側が先) / 秘密になり得る
 *      設定キー・主キーが欠けた行を飛ばす / 種類に無い表は読まない
 *   2. 塊の分け方: JSON のバイト数で上限を超えない (Server Action の 1MB)
 *   2a. 確認の比べ方 (2026-12-14 監査 RG-9): 追加 / 上書きで中身が変わる / 中身が
 *      同じ に分ける。比べない列 (updated_at) は、schema のトリガーが前提
 *   3. **上書きが効く前提**: 全種類の全表で、主キーの列 (書き出しの並び) に
 *      schema の PRIMARY KEY / UNIQUE がある (無いと upsert の onConflict が失敗する)
 *   4. 配線: admin を確かめてから service role / 種類に無い表は弾く / 秘密に
 *      なり得る設定キーは書かない / 画面は確認してから取り込む
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

const outDir = mkdtempSync(join(tmpdir(), "data-import-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc", "src/lib/data-import.ts",
      "--outDir", outDir, "--rootDir", "src/lib",
      "--target", "es2022", "--module", "es2022", "--moduleResolution", "bundler", "--strict",
    ],
    { stdio: "inherit" },
  );
  for (const f of readdirSync(outDir)) {
    if (!f.endsWith(".js")) continue;
    const fp = join(outDir, f);
    writeFileSync(fp, readFileSync(fp, "utf8").replace(/(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3"));
  }
  const imp = await import(pathToFileURL(join(outDir, "data-import.js")).href);
  const exp = await import(pathToFileURL(join(outDir, "data-export.js")).href);
  const { parseExportFile, importKeyColumns, keyString, chunkRowsBySize, countBadLogsUrls, canonicalJson, importRowDiffers, classifyImportRows, rowsToWrite, IMPORT_DIFF_IGNORED_COLUMNS, IMPORT_PART_ORDER, IMPORT_BATCH_MAX_BYTES } = imp;
  const { LOGS_URL_MAX } = await import(pathToFileURL(join(outDir, "text-limits.js")).href);
  const { EXPORT_PARTS, EXPORT_FORMAT, EXPORT_VERSION } = exp;

  console.log("1. ファイルの読み取り");
  const file = (over = {}) => ({ format: EXPORT_FORMAT, version: EXPORT_VERSION, part: "schedule", exportedAt: "2026-10-05T00:00:00.000Z", tables: {}, errors: [], ...over });
  check("別のアプリの JSON は弾く", parseExportFile({ foo: 1 }), { ok: false, reason: "format" });
  check("配列は弾く", parseExportFile([]), { ok: false, reason: "format" });
  check("版が違えば弾く", parseExportFile(file({ version: 999 })), { ok: false, reason: "version" });
  check("知らない種類は弾く", parseExportFile(file({ part: "secrets" })), { ok: false, reason: "part" });
  const sched = parseExportFile(file({
    tables: {
      // わざと参照する側を先に書く
      native_schedule_sessions: [{ id: "s1", raw_date: "x" }, { raw_date: "no id" }, "not an object"],
      native_schedules: [{ id: "sc1", name: "メイン" }],
      secrets: [{ key: "k" }],
    },
    errors: [{ table: "schedule_session_memos", reason: "boom" }],
  }));
  check("読める", sched.ok, true);
  check("表は種類の並び (参照される側が先)", sched.value.tables.map((t) => t.table), ["native_schedules", "native_schedule_sessions"]);
  check("主キーが欠けた行・オブジェクトでない行は飛ばす", [sched.value.tables[1].rows.length, sched.value.tables[1].skipped], [1, 2]);
  check("種類に無い表は読まない", sched.value.ignoredTables, ["secrets"]);
  check("書き出しの失敗を伝える", sched.value.exportErrors, ["schedule_session_memos"]);
  const settings = parseExportFile(file({ part: "settings", tables: { app_settings: [
    { key: "native_schedule_discord_notify_hour", value: "12" },
    { key: "fflogs_oauth_token", value: "x" },
    { key: "discord_cookie", value: "y" },
  ] } }));
  check("秘密になり得る設定キーは飛ばす", settings.value.tables[0].rows.map((r) => r.key), ["native_schedule_discord_notify_hour"]);
  check("飛ばした数", settings.value.tables[0].skipped, 2);
  check("主キー (単一)", importKeyColumns("schedule", "native_schedules"), ["id"]);
  check("主キー (複合)", importKeyColumns("schedule", "native_schedule_attendances"), ["session_id", "discord_user_id"]);
  check("種類に無い表は null", importKeyColumns("schedule", "categories"), null);
  check("知らない種類は null", importKeyColumns("secrets", "secrets"), null);
  check("主キーの文字列は並び順で比べられる", keyString({ b: 2, a: 1 }, ["a", "b"]), "[1,2]");

  console.log("\n   取り込む順番の案内");
  check("全種類を 1 回ずつ", [...IMPORT_PART_ORDER].sort(), EXPORT_PARTS.map((p) => p.id).sort());
  check("設定値とコンテンツが先、明細が最後", [IMPORT_PART_ORDER[0], IMPORT_PART_ORDER[1], IMPORT_PART_ORDER.at(-1)], ["settings", "content", "fights"]);

  console.log("\n2. 塊の分け方");
  const big = Array.from({ length: 50 }, (_, i) => ({ id: String(i), body: "あ".repeat(100) }));
  const chunks = chunkRowsBySize(big, 2000);
  const enc = new TextEncoder();
  check("どの塊も上限以下", chunks.every((c) => enc.encode(JSON.stringify(c)).length <= 2000), true);
  check("全行が順に入る", chunks.flat().map((r) => r.id), big.map((r) => r.id));
  check("1 行で上限を超える行はその 1 行で 1 塊", chunkRowsBySize([{ x: "a".repeat(5000) }, { x: "b" }], 1000).map((c) => c.length), [1, 1]);
  check("空", chunkRowsBySize([]), []);
  check("既定の上限は 1MB 未満", IMPORT_BATCH_MAX_BYTES < 1_000_000, true);

  // 2026-12-14 監査 RG-9: 確認は主キーの重なりだけでなく、上書きで中身が実際に
  // 変わる行と、今と同じ行を分けて数える。
  console.log("\n2a. 確認の比べ方 (追加 / 上書きで中身が変わる / 中身が同じ)");
  check("オブジェクトはキーの並びに左右されない", canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } }), canonicalJson({ a: { c: null, d: [1, { y: 2, z: 1 }] }, b: 1 }));
  check("配列の並びは区別する", canonicalJson([1, 2]) === canonicalJson([2, 1]), false);
  check("数と文字列は区別する", canonicalJson(1) === canonicalJson("1"), false);
  check("null と空文字は区別する", canonicalJson(null) === canonicalJson(""), false);
  const dbRow = { id: "a", name: "メイン", sort_order: 0, meta: { x: 1, y: [1, 2] }, note: null, created_at: "2026-10-01T00:00:00+00:00", updated_at: "2026-12-01T00:00:00+00:00" };
  check("同じ行は変わらない", importRowDiffers({ ...dbRow }, dbRow), false);
  check("jsonb のキーの並びだけの違いは変わらない", importRowDiffers({ ...dbRow, meta: { y: [1, 2], x: 1 } }, dbRow), false);
  check("updated_at だけの違いは数えない (トリガーが上書きする列)", importRowDiffers({ ...dbRow, updated_at: "2026-01-01T00:00:00+00:00" }, dbRow), false);
  check("比べない列は updated_at だけ", [...IMPORT_DIFF_IGNORED_COLUMNS], ["updated_at"]);
  check("文字の列が違えば変わる", importRowDiffers({ ...dbRow, name: "サブ" }, dbRow), true);
  check("null → 値 は変わる", importRowDiffers({ ...dbRow, note: "x" }, dbRow), true);
  check("値 → null は変わる", importRowDiffers({ ...dbRow, name: null }, dbRow), true);
  check("jsonb の中身が違えば変わる", importRowDiffers({ ...dbRow, meta: { x: 1, y: [2, 1] } }, dbRow), true);
  check("created_at の違いは変わる (上書きで入る列)", importRowDiffers({ ...dbRow, created_at: "2026-10-02T00:00:00+00:00" }, dbRow), true);
  check("ファイルに無い列は比べない (upsert は触らない)", importRowDiffers({ id: "a", name: "メイン" }, dbRow), false);
  check("DB に無い列がファイルにあれば「同じ」とは言わない", importRowDiffers({ id: "a", gone_column: null }, dbRow), true);
  check("継承した名前の列 (constructor) でも DB に無ければ変わる", importRowDiffers({ id: "a", constructor: "x" }, dbRow), true);
  check(
    "3 つに分ける (単一の主キー)",
    classifyImportRows(
      [{ id: "a", name: "メイン" }, { id: "b", name: "変えた" }, { id: "c", name: "新しい" }],
      [{ id: "a", name: "メイン", extra: 1 }, { id: "b", name: "元" }, { id: "zzz", name: "ファイルに無い行" }],
      ["id"],
    ),
    { added: 1, changed: 1, same: 1 },
  );
  check(
    "3 つに分ける (複数の列の主キー。先頭の列が同じ別の行と混ざらない)",
    classifyImportRows(
      [{ session_id: "s1", discord_user_id: "u1", symbol: "○" }, { session_id: "s1", discord_user_id: "u2", symbol: "×" }, { session_id: "s1", discord_user_id: "u3", symbol: "△" }],
      [{ session_id: "s1", discord_user_id: "u1", symbol: "○" }, { session_id: "s1", discord_user_id: "u2", symbol: "○" }, { session_id: "s2", discord_user_id: "u3", symbol: "△" }],
      ["session_id", "discord_user_id"],
    ),
    { added: 1, changed: 1, same: 1 },
  );
  check("DB が空なら全部が追加", classifyImportRows([{ id: "a" }, { id: "b" }], [], ["id"]), { added: 2, changed: 0, same: 0 });
  check("ファイルが空なら 0", classifyImportRows([], [{ id: "a" }], ["id"]), { added: 0, changed: 0, same: 0 });
  // 2026-12-15: 取り込みは、今と同じ行を書かない。書く行は「追加 + 中身が変わる」と一致する。
  {
    const fileRows = [{ id: "a", name: "メイン", updated_at: "2026-01-01T00:00:00+00:00" }, { id: "b", name: "変えた" }, { id: "c", name: "新しい" }, { id: "d", meta: { y: 2, x: 1 } }];
    const dbRows = [{ id: "a", name: "メイン", updated_at: "2026-12-01T00:00:00+00:00" }, { id: "b", name: "元" }, { id: "d", meta: { x: 1, y: 2 } }, { id: "zzz", name: "ファイルに無い行" }];
    check("書く行: 追加と、中身が変わる行だけ (ファイルの並びのまま)", rowsToWrite(fileRows, dbRows, ["id"]).map((r) => r.id), ["b", "c"]);
    const counts = classifyImportRows(fileRows, dbRows, ["id"]);
    check("  確認の「追加 + 変わる」と、書く行の数が同じ", rowsToWrite(fileRows, dbRows, ["id"]).length, counts.added + counts.changed);
    check("  DB が空なら全部を書く", rowsToWrite(fileRows, [], ["id"]).length, 4);
    check("  全部が今と同じなら 1 行も書かない", rowsToWrite(dbRows, dbRows, ["id"]), []);
    check("  書く行はファイルの行そのもの (列を落とさない)", rowsToWrite(fileRows, dbRows, ["id"])[0], { id: "b", name: "変えた" });
  }
  // updated_at を比べないのは、取り込める表では必ずトリガーが今の時刻で上書きする
  // から。トリガーの無い表に updated_at が足されたら、その表では比べる必要がある。
  {
    const schemaForDiff = read("supabase/schema.sql");
    const withoutTrigger = EXPORT_PARTS.flatMap((p) => p.tables.map((t) => t.table)).filter((table) => {
      const m = schemaForDiff.match(new RegExp(`CREATE TABLE IF NOT EXISTS (?:public\\.)?${table} \\(([\\s\\S]*?)\\n\\);`));
      const alters = [...schemaForDiff.matchAll(new RegExp(`ALTER TABLE (?:public\\.)?${table}\\s+ADD COLUMN IF NOT EXISTS (\\w+)`, "g"))].map((a) => a[1]);
      const hasColumn = /\n\s*updated_at\s+timestamptz/.test(m?.[1] ?? "") || alters.includes("updated_at");
      const hasTrigger = new RegExp(`BEFORE UPDATE ON (?:public\\.)?${table}\\s+FOR EACH ROW EXECUTE FUNCTION public\\.set_updated_at\\(\\);`).test(schemaForDiff);
      return hasColumn && !hasTrigger;
    });
    check("updated_at を持つ取り込める表は、どれも set_updated_at のトリガーつき", withoutTrigger, []);
    check(
      "set_updated_at は無条件に今の時刻を入れる (この検査が効く前提)",
      /CREATE OR REPLACE FUNCTION public\.set_updated_at\(\)[\s\S]{0,120}?BEGIN\s+NEW\.updated_at = now\(\);\s+RETURN NEW;/.test(schemaForDiff),
      true,
    );
    check(
      "updated_at を持つ表が実際にある (この検査が空振りしていない)",
      /\n\s*updated_at\s+timestamptz/.test(schemaForDiff.match(/CREATE TABLE IF NOT EXISTS public\.app_settings \(([\s\S]*?)\n\);/)?.[1] ?? ""),
      true,
    );
  }

  // 2026-12-10: FFLogs のレポートの URL の列は、画面からの保存と同じく http(s) と
  // 長さの上限を確かめる (取り込みは service role で列をそのまま書くので、
  // Server Action の確かめを通らない)。
  console.log("\n2b. FFLogs のレポートの URL の列 (http(s)・長さの上限)");
  const okUrl = "https://www.fflogs.com/reports/aBcD1234efGH5678";
  const atMax = okUrl + "#" + "a".repeat(LOGS_URL_MAX - okUrl.length - 1);
  check("上限ちょうどの長さを作れている (この検査が効く前提)", atMax.length, LOGS_URL_MAX);
  for (const table of ["schedule_past_session_logs", "native_schedule_session_logs"]) {
    check(`${table}: 本物の URL と上限ちょうどは通る`, countBadLogsUrls(table, [{ url: okUrl }, { url: atMax }]), { unsafe: 0, tooLong: 0 });
    check(`${table}: 上限を 1 字超えたら数える`, countBadLogsUrls(table, [{ url: atMax + "a" }]), { unsafe: 0, tooLong: 1 });
    check(
      `${table}: http(s) でない・空・文字列でない url を数える`,
      countBadLogsUrls(table, [{ url: "javascript:alert(1)" }, { url: "" }, {}, { url: 1 }, { url: okUrl }]),
      { unsafe: 4, tooLong: 0 },
    );
  }
  check("category_links: logs_url は空でよい", countBadLogsUrls("category_links", [{ url: "x" }, { logs_url: null }, { logs_url: "" }]), { unsafe: 0, tooLong: 0 });
  check(
    "category_links: logs_url の http(s) と長さを数える",
    countBadLogsUrls("category_links", [{ logs_url: okUrl }, { logs_url: "data:text/html,x" }, { logs_url: atMax + "a" }]),
    { unsafe: 1, tooLong: 1 },
  );
  check("対象の列が無い表は数えない", countBadLogsUrls("categories", [{ url: "javascript:alert(1)" }]), { unsafe: 0, tooLong: 0 });
  check("知らない表の名前 (Object の既定の名前) でも落ちない", countBadLogsUrls("constructor", [{ url: "x" }]), { unsafe: 0, tooLong: 0 });
  // 取り込める表のうち、FFLogs のレポートの URL が入る列を持つ表が増えたら気付く。
  const schemaForLogs = read("supabase/schema.sql");
  const tablesWithLogsUrl = EXPORT_PARTS.flatMap((p) => p.tables.map((t) => t.table)).filter((table) => {
    const m = schemaForLogs.match(new RegExp(`CREATE TABLE IF NOT EXISTS (?:public\\.)?${table} \\(([\\s\\S]*?)\\n\\);`));
    const alters = [...schemaForLogs.matchAll(new RegExp(`ALTER TABLE (?:public\\.)?${table}\\s+ADD COLUMN IF NOT EXISTS (\\w+)`, "g"))].map((a) => a[1]);
    return /\n\s*logs_url\s+text/.test(m?.[1] ?? "") || alters.includes("logs_url") || /_session_logs$/.test(table);
  }).sort();
  check(
    "FFLogs の URL の列を持つ取り込める表は、3 つとも確かめの対象",
    tablesWithLogsUrl.map((table) => [table, countBadLogsUrls(table, [{ url: "javascript:x", logs_url: "javascript:x" }]).unsafe]),
    [["category_links", 1], ["native_schedule_session_logs", 1], ["schedule_past_session_logs", 1]],
  );

  console.log("\n3. 上書きが効く前提 (主キーの列に schema の PRIMARY KEY / UNIQUE)");
  const schema = read("supabase/schema.sql");
  const norm = (cols) => cols.split(",").map((c) => c.trim().replace(/"/g, "")).filter(Boolean).sort().join(",");
  function uniqueSets(table) {
    const sets = new Set();
    const createRe = new RegExp(`CREATE TABLE IF NOT EXISTS (?:public\\.)?${table} \\(([\\s\\S]*?)\\n\\);`);
    const m = schema.match(createRe);
    if (m) {
      for (const line of m[1].split("\n")) {
        const col = line.match(/^\s*([a-z_][a-z0-9_]*)\s+[a-z].*\b(PRIMARY KEY|UNIQUE)\b/);
        if (col) sets.add(col[1]);
      }
      for (const t of m[1].matchAll(/(?:PRIMARY KEY|UNIQUE)\s*\(([^)]+)\)/g)) sets.add(norm(t[1]));
    }
    for (const t of schema.matchAll(new RegExp(`ALTER TABLE (?:public\\.)?${table}\\s+ADD CONSTRAINT \\w+\\s+(?:PRIMARY KEY|UNIQUE)\\s*\\(([^)]+)\\)`, "g"))) sets.add(norm(t[1]));
    for (const t of schema.matchAll(new RegExp(`CREATE UNIQUE INDEX IF NOT EXISTS \\w+\\s+ON (?:public\\.)?${table}\\s*\\(([^)]+)\\)\\s*;`, "g"))) {
      if (!/\(/.test(t[1])) sets.add(norm(t[1]));
    }
    return sets;
  }
  for (const p of EXPORT_PARTS) {
    for (const t of p.tables) {
      check(`${p.id}/${t.table}: (${t.order.join(", ")}) が一意`, uniqueSets(t.table).has(norm(t.order.join(","))), true);
    }
  }

  // 2026-10-07: 種類の中の表は「参照される側が先」の順で入れる (外部キー)。
  // content で category_links (gphoto_album_id → category_gphoto_albums) が
  // アルバムより先に並んでいて、アルバムがまだ無い DB に取り込むとアルバムに
  // 紐づくリンクの塊が外部キーで失敗していた。schema の REFERENCES と突き合わせる。
  console.log("\n3b. 種類の中の表の順番 (参照される側が先)");
  function referencedTables(table) {
    const refs = new Set();
    const createRe = new RegExp(`CREATE TABLE IF NOT EXISTS (?:public\\.)?${table} \\(([\\s\\S]*?)\\n\\);`);
    const m = schema.match(createRe);
    const bodies = m ? [m[1]] : [];
    for (const a of schema.matchAll(new RegExp(`ALTER TABLE (?:public\\.)?${table}\\b([^;]*);`, "g"))) bodies.push(a[1]);
    for (const b of bodies) {
      for (const r of b.matchAll(/REFERENCES\s+(?:public\.)?([a-z_][a-z0-9_]*)\s*\(/g)) {
        if (r[1] !== table) refs.add(r[1]);
      }
    }
    return refs;
  }
  for (const p of EXPORT_PARTS) {
    const pos = new Map(p.tables.map((t, i) => [t.table, i]));
    const late = [];
    p.tables.forEach((t, i) => {
      for (const ref of referencedTables(t.table)) {
        if (pos.has(ref) && pos.get(ref) > i) late.push(`${t.table} → ${ref}`);
      }
    });
    check(`${p.id}: 参照される表が先に並ぶ`, late, []);
  }
  // 種類をまたぐ参照は、取り込み順の案内 (IMPORT_PART_ORDER) で参照される側の
  // 種類が先に来ること。
  const partOf = new Map(EXPORT_PARTS.flatMap((p) => p.tables.map((t) => [t.table, p.id])));
  const partPos = new Map(IMPORT_PART_ORDER.map((id, i) => [id, i]));
  const crossLate = [];
  for (const p of EXPORT_PARTS) {
    for (const t of p.tables) {
      for (const ref of referencedTables(t.table)) {
        const rp = partOf.get(ref);
        if (rp && rp !== p.id && partPos.get(rp) > partPos.get(p.id)) crossLate.push(`${p.id}/${t.table} → ${rp}/${ref}`);
      }
    }
  }
  check("種類をまたぐ参照は、参照される種類が案内の順で先", crossLate, []);
  check(
    "content: category_links はアルバム (category_gphoto_albums) を参照する (この検査が効く前提)",
    referencedTables("category_links").has("category_gphoto_albums"),
    true,
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log("\n4. 配線");
const actions = read("src/lib/server/data-import-actions.ts");
const actionBody = (fn) => {
  const at = actions.indexOf(`export async function ${fn}(`);
  if (at < 0) return "";
  const next = actions.indexOf("\nexport ", at + 1);
  return actions.slice(at, next < 0 ? undefined : next);
};
for (const fn of ["compareImportRowsAction", "applyImportBatchAction"]) {
  const body = actionBody(fn);
  check(`${fn}: admin を確かめてから service role`, body.indexOf("assertAdminResult()") > 0 && body.indexOf("assertAdminResult()") < body.indexOf("createSupabaseServiceRoleClient()"), true);
  check(`${fn}: 種類に無い表を弾く入力検査を通す`, /const v = checkInput\(/.test(body), true);
  // 確認と取り込みで同じ行を外す。確認は中身を比べた件数を返すので、外さないと
  // 「この値は今の秘密と同じか」を件数から読めてしまう (2026-12-14)。
  check(
    `${fn}: 秘密になり得る設定キー・動いている仕組みの印を外してから DB に触る`,
    body.indexOf("const rows = importableRows(input.table, v.rows);") > 0 &&
      body.indexOf("const rows = importableRows(input.table, v.rows);") < body.indexOf("createSupabaseServiceRoleClient()"),
    true,
  );
}
check("入力検査は importKeyColumns で表を照合する", /const keyColumns = importKeyColumns\(part, table\);\s*if \(!keyColumns\) return/.test(actions), true);
check("upsert は主キーで照合する (上書き)", /\.upsert\(toWrite, \{ onConflict: v\.keyColumns\.join\(","\), ignoreDuplicates: false \}\)/.test(actions), true);
check(
  "外す行: app_settings の、秘密になり得るキーと動いている仕組みの印",
  /function importableRows\(table: string, rows: ImportRow\[\]\): ImportRow\[\] \{\s*if \(table !== "app_settings"\) return rows;\s*return rows\.filter\(\(r\) => \{\s*const key = String\(r\.key \?\? ""\);\s*return !isSensitiveSettingKey\(key\) && !isRuntimeStateSettingKey\(key\);/.test(actions),
  true,
);
check("delete を使わない (ファイルに無い行は消さない)", /\.delete\(/.test(actions), false);
{
  const body = actionBody("compareImportRowsAction");
  check("確認: 書き込まない", /\.(insert|update|upsert|delete|rpc)\(/.test(body), false);
  // 2026-12-15: 今の行を読む所を `readCurrentRows` に出した (取り込みも同じ読み方で
  // 同じ行を見分ける)。export していない関数なので、body には続きとして入っている。
  check("確認: 純関数で 3 つに分け、件数だけを返す (行は返さない)", /return \{ ok: true, \.\.\.classifyImportRows\(settled\.rows, read\.rows, v\.keyColumns\) \};/.test(body), true);
  check("確認: 今の行は readCurrentRows で読み、読めなければ失敗で返す", /const read = await readCurrentRows\(db, input\.table, rows, v\.keyColumns\);\s*if \(!read\.ok\) return \{ ok: false, reason: read\.reason \};/.test(body), true);
  check(
    "確認: 1 回の照会が 1000 行を超えても読み切る (主キーの並びでページを送る)",
    /query = query\.order\(column, \{ ascending: true \}\);/.test(body) &&
      /await query\.range\(\s*page \* DIFF_PAGE,\s*page \* DIFF_PAGE \+ DIFF_PAGE - 1,\s*\)/.test(body) &&
      body.includes("if (got.length < DIFF_PAGE) break;"),
    true,
  );
  check("確認: ページの上限を超えたら「同じ」と言わずに失敗で返す", /if \(page >= DIFF_MAX_PAGES\) \{\s*return \{ ok: false, reason: "取り込みの確認で読む行が多すぎます", tooMany: true \};/.test(body), true);
  check("確認と取り込みで、受け取る行の上限が同じ", (actions.match(/checkInput\(input\?\.part, input\?\.table, input\?\.rows, IMPORT_ROWS_MAX\)/g) ?? []).length, 2);
}
{
  const at = actions.indexOf("export async function applyImportBatchAction(");
  const body = actions.slice(at);
  const guardAt = body.indexOf("const badLogs = countBadLogsUrls(input.table, rows);");
  check(
    "FFLogs の URL の列を確かめてから書く (秘密の行を除いた後の rows で)",
    guardAt > 0 && guardAt < body.indexOf(".upsert(toWrite,") && /if \(badLogs\.unsafe > 0 \|\| badLogs\.tooLong > 0\) \{[\s\S]{0,200}?return \{\s*ok: false,/.test(body),
    true,
  );
  // 2026-12-15: 今と同じ行は書かない。URL の確かめは、書かない行も含めた全部の行で先に済ませる
  // (同じ行でも、ファイルに http(s) でない URL があれば塊ごと断る動きは変えない)。
  const readAt = body.indexOf("const read = await readCurrentRows(db, input.table, rows, v.keyColumns);");
  check("取り込み: URL の確かめの後で今の行を読み、その後で書く", guardAt < readAt && readAt < body.indexOf(".upsert(toWrite,"), true);
  check(
    "取り込み: 読み切れないときだけ全部を書き、読み取りの失敗は塊の失敗で返す",
    /if \(!read\.ok && !read\.tooMany\) return \{ ok: false, reason: read\.reason \};\s*const settled = read\.ok \? await settleRows\(db, input\.table, rows, read\.rows\) : null;\s*if \(settled && !settled\.ok\) return settled;\s*const toWrite = read\.ok && settled\s*\? rowsToWrite\(settled\.rows, read\.rows, v\.keyColumns\)\s*: rows;/.test(body),
    true,
  );
  check(
    "取り込み: 書く行が無ければ DB に書かずに返す (書かなかった数は返す)",
    /const unchanged = rows\.length - toWrite\.length;\s*if \(toWrite\.length === 0\) return \{ ok: true, written: 0, unchanged \};/.test(body),
    true,
  );
}
const panel = read("src/components/portal/settings/data-import-panel.tsx");
const importAt = panel.indexOf("const onImport = async");
const importBody = panel.slice(importAt, panel.indexOf("\n  };", importAt));
check("画面: 確認ダイアログのあとで取り込む", importBody.indexOf("await confirm(") > 0 && importBody.indexOf("await confirm(") < importBody.indexOf("applyImportBatchAction("), true);
check("画面: 件数の確認が済むまで取り込めない", /disabled=\{busy !== null \|\| counts === null\}/.test(panel), true);
{
  const checkAt = panel.indexOf("const onCheck = async");
  const checkBody = panel.slice(checkAt, panel.indexOf("\n  };", checkAt));
  check(
    "画面: 確認は取り込みと同じ塊で行を送る",
    /chunkRowsBySize\(tb\.rows\)\.map\(\(rows\) => \(\{ tb, rows \}\)\)/.test(checkBody) && checkBody.includes("compareImportRowsAction({ part: parsed.part, table: tb.table, rows })"),
    true,
  );
  check("画面: 確認は書き込みの Action を呼ばない", checkBody.includes("applyImportBatchAction("), false);
  // 2026-12-14 の見直し: 古い確認の件数を残さない (確認をやり直して失敗した後・
  // 取り込んだ後に、前の件数のまま取り込みへ進めた)。
  check(
    "画面: 確認を始めるとき、前の件数を先に消す (途中で失敗したら、確認が済むまで取り込めない)",
    checkBody.indexOf("setCounts(null);") > 0 && checkBody.indexOf("setCounts(null);") < checkBody.indexOf("compareImportRowsAction("),
    true,
  );
  check(
    "画面: 取り込んだ後は確認の件数を消す (同じファイルをもう一度取り込むなら確認から)",
    /setResults\(out\);[\s\S]{0,400}?setCounts\(null\);/.test(importBody) && importBody.indexOf("applyImportBatchAction(") < importBody.indexOf("setCounts(null);"),
    true,
  );
  check("画面: 表ごとに 3 つの件数を出す", panel.includes("t.counts(c.added, c.changed, c.same)"), true);
  check(
    "画面: 確認ダイアログに 3 つの件数を渡す",
    /t\.confirmDescription\(\s*m\.dataExport\.partLabel\(parsed\.part\),\s*sum\(\(c\) => c\.added\),\s*sum\(\(c\) => c\.changed\),\s*sum\(\(c\) => c\.same\),\s*\)/.test(importBody),
    true,
  );
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
