/**
 * 2026-12-09 監査 (RE〜RJ) で直した箇所が戻っていないことの検査。
 * 実行: `node scripts/check-audit-2026-12-09.mjs` (リポジトリの直下で)
 *
 * 画面の state は「サーバーを待つ」「props が変わる」をまたぐと壊れやすいが、
 * tsc も eslint も通ってしまう。直した形 (読み直してから書く・持ち主と一緒に
 * 持つ・結果を見てから畳む) がコードに残っていることを、コメントを落とした
 * ソースに対して確かめる。記録は `docs/audit-2026-12-09.md`。
 */
import { readFileSync } from "node:fs";

let failures = 0;
function check(name, ok) {
  if (ok) console.log(`  ok   ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name}`);
  }
}

const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
/** コメントを落とす。文字列の中は残す。 */
function code(src) {
  let out = "";
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
    } else if (c === "/" && n === "*") {
      const j = src.indexOf("*/", i + 2);
      i = j < 0 ? src.length : j + 2;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}
const src = (p) => code(read(p));
/** `from` の出現位置から `to` の出現位置まで (無ければ空文字)。 */
function between(text, from, to) {
  const a = text.indexOf(from);
  if (a < 0) return "";
  const b = text.indexOf(to, a + from.length);
  return b < 0 ? text.slice(a) : text.slice(a, b);
}
/** 空白の違いを無視して含むか。 */
const squash = (s) => s.replace(/\s+/g, " ");
const has = (text, needle) => squash(text).includes(squash(needle));

// =========================================================
// 束 B: 画面の state (RE-1〜RE-12)
// =========================================================
console.log("RE-1 軽減表の列名のダイアログは層ごとに作り直す");
{
  const page = src("src/app/(portal)/category/[slug]/mitigation/page.tsx");
  const el = between(page, "<MitigationColumnsDialog", "/>");
  check("key に層 (gid) を渡している", has(el, 'key={activeGid ?? ""}'));
}

console.log("RE-2 取り込みの除外の一覧はコンテンツと一緒に持つ");
{
  const f = src("src/components/portal/category-form-dialog.tsx");
  check(
    "一覧だけの state を持たない",
    !has(f, "useState< CategoryDiscordBlocklistRow[] | null >") &&
      !has(f, "useState<CategoryDiscordBlocklistRow[] | null>"),
  );
  check(
    "違うコンテンツの一覧は未取得として扱う",
    has(f, "blocklistState.categoryId === category?.id"),
  );
  check(
    "応答は頼んだコンテンツの ID と一緒に入れる",
    has(f, "setBlocklistState({ categoryId, items: r.items })"),
  );
}

console.log("RE-3 通知の設定の下書きは欄ごとに戻す");
{
  const f = src(
    "src/components/portal/settings/native-discord-notify-section.tsx",
  );
  check("3 つまとめて戻す effect が無い", !f.includes("useEffect"));
  for (const v of ["channelId", "roleId", "template"]) {
    check(`${v} は自分の保存値だけを見る`, has(f, `useSavedDraft(${v}, loaded)`));
  }
}

console.log("RE-4 動画の紐づけは、待ったあとに今の内容を読み直す");
{
  const f = src("src/components/portal/logs/offset-dialog.tsx");
  const autofill = between(f, "const autofill = async", "const fromTitle = async");
  const fromTitle = between(f, "const fromTitle = async", "return (");
  check("候補を探す: 読み直している", has(autofill, "stillEditing(started)"));
  check("候補を探す: 待つ前の内容を書き戻さない", !has(autofill, "...target,"));
  check("タイトルから: 読み直している", has(fromTitle, "stillEditing(started)"));
  check("タイトルから: 待つ前の内容を書き戻さない", !has(fromTitle, "...target,"));
  check("待ちの間はボタンを止める", has(f, "disabled={looking}"));
}

console.log("RE-5 上部テキストの楽観値は保存される形にし、失敗では下書きを戻す");
{
  const f = src("src/components/portal/schedule/legend.tsx");
  const save = between(f, "const typed = draft;", "router.refresh();");
  check("前後の空白を落とす", has(save, "const text = typed.trim();"));
  check("空は削除 (null) として扱う", has(save, 'text === "" ? null : text'));
  check("失敗では下書きを戻す", has(save, "setDraft(typed);"));
  check("入力欄にサーバーと同じ上限", has(f, "maxLength={8000}"));
}

console.log("RE-6 新規作成は編集と同じ patch を入れ、結果を見る");
{
  const f = src("src/components/portal/category-form-dialog.tsx");
  check("列を 1 つずつ写す followUp が無い", !f.includes("followUp"));
  check(
    "編集と同じ patch を渡す",
    has(f, "await updateCategory(r.category.id, patch)"),
  );
  check("2 段目の失敗を別の文言で知らせる", has(f, "createdSettingsFailed("));
}

console.log("RE-7 追加のダイアログは、待ちの間に閉じたら何もしない");
{
  const link = src("src/components/portal/link-form-dialog.tsx");
  const submit = between(link, "const onSubmit = async", "setBusy(true);");
  check("リンク: 二重の送信を止める", has(submit, "if (busy || fetchingTitle) return;"));
  check("リンク: 閉じていたら追加しない", has(submit, "if (!openRef.current)"));
  check("リンク: 待ちの間は追加ボタンを止める", has(link, "disabled={busy || fetchingTitle}"));
  const image = src("src/components/portal/image-form-dialog.tsx");
  const upload = between(image, "const onFileChange = async", "const onSubmit = async");
  check(
    "画像: 閉じていたらアップロードを消す",
    has(upload, "if (!openRef.current) { removeOrphanUpload(path); return; }"),
  );
}

console.log("RE-8 アイコンからの判定は、いまの入力を土台にする");
{
  const f = src("src/components/portal/mitigation-columns-dialog.tsx");
  const detect = between(f, "const onDetect =", "const applyBulk =");
  check("いまの入力を読む", has(detect, "{ ...latestLabels.current }"));
  check("始めた時点の入力を土台にしない", !has(detect, "{ ...labels }"));
}

console.log("RE-9 BiS の楽観値は保存値が追いついたら畳む");
{
  const f = src("src/components/portal/loot-extras.tsx");
  const bis = between(f, "function BisSlotChecks(", "return (");
  check("失敗で逆の値を入れない", !has(bis, "[slot]: !next"));
  check(
    "追いついた部位を畳む",
    has(bis, "optimistic[s] === obtainedSlots.includes(s)"),
  );
}

console.log("RE-10 ミス注釈は、追加できてから入力を畳む");
{
  const f = src("src/components/portal/logs/pull-detail-panel.tsx");
  check("結果を待つ", has(f, "const added = await onAdd("));
  check("追加できなければ入力を残す", has(f, "if (!added) return;"));
}

console.log("RE-11 読み直しは最後に始めたものだけを採る");
for (const p of [
  "src/lib/use-realtime-table.ts",
  "src/lib/schedule-memos-client.ts",
]) {
  const f = src(p);
  check(`${p}: 始めた順を数える`, has(f, "const seq = ++refetchSeq.current;"));
  check(`${p}: 古い応答を捨てる`, has(f, "if (seq !== refetchSeq.current) return;"));
}

console.log("RE-12 お気に入りは、action が投げても楽観値を取り下げる");
{
  const f = src("src/app/(portal)/category/[slug]/videos/videos-list.tsx");
  const fav = between(f, "const onToggleFavorite = useCallback(", "[m],");
  check(
    "呼び出しを try で囲む",
    has(fav, "try { result = await setCategoryLinkFavorite(video.id, next); } catch (e)"),
  );
}

// =========================================================
// 束 C: サーバー側 (RF-2 / RF-3 / RF-5 / RG-2 / RG-6 / RG-8 / RH-5 / 取り込みの印 / DNS)
// =========================================================
console.log("RF-2 Discord の本文は送る直前に 2000 字へ収める");
for (const p of [
  "src/lib/server/native-schedule-discord.ts",
  "src/lib/server/logs-notify.ts",
  "src/lib/server/logs-weekly-summary.ts",
]) {
  const post = between(src(p), "async function postToDiscord(", "catch (err)");
  check(`${p}: 送る本文を収める`, has(post, "content: clampDiscordContent(input.content)"));
}
{
  const action = src("src/lib/server/native-schedule-actions.ts");
  check("開催通知のテンプレートの保存は 2000 字まで", has(action, "trimmed.length > 2000") && !has(action, "trimmed.length > 4000"));
  const ui = src("src/components/portal/settings/native-discord-notify-section.tsx");
  check("入力欄も 2000 字まで", has(ui, "maxLength={2000}") && !has(ui, "maxLength={4000}"));
}

console.log("RF-3 FFLogs のレポートの URL は 1 つの判定で見る");
{
  const actions = src("src/lib/server/categories-actions.ts");
  // 正規表現の中の `//` はコメント落としに食われるので、ここは元のソースで見る。
  check(
    "サーバー: 文字列を含むかだけの判定が無い",
    !read("src/lib/server/categories-actions.ts").includes("/fflogs\\.com\\/reports\\//i.test("),
  );
  check(
    "サーバー: 2 か所とも parseFflogsReportCode",
    squash(actions).split("if (parseFflogsReportCode(t) === null)").length - 1 === 2,
  );
  for (const p of [
    "src/components/portal/session-memo-popover.tsx",
    "src/components/portal/native-schedule/native-fflogs-link-popover.tsx",
  ]) {
    const f = src(p);
    check(`${p}: 緩い式が無い`, !f.includes("FFLOGS_REPORT_RE"));
    check(`${p}: parseFflogsReportCode で見る`, has(f, "if (parseFflogsReportCode(value) === null)"));
  }
}

console.log("RF-5 / RH-5 コンテンツの URL 識別子はサーバーでも確かめ、重複はそれと分かる理由で返す");
{
  const actions = src("src/lib/server/categories-actions.ts");
  const create = between(actions, "export async function createCategoryAction(", "const CATEGORY_UPDATE_KEYS");
  const update = between(actions, "export async function updateCategoryAction(", "const STORAGE_CLEANUP_BUCKETS");
  check("作成: 形を確かめる", has(create, "if (!isValidCategorySlug(input?.slug))"));
  check("作成: 重複はそれと分かる理由", has(create, 'if (isUniqueViolation(error)) return { ok: false, reason: "duplicate slug" };'));
  check("更新: slug を変えるときも形を確かめる", has(update, "normalized.slug !== undefined && !isValidCategorySlug(normalized.slug)"));
  check("更新: 重複はそれと分かる理由", has(update, 'if (isUniqueViolation(error)) return { ok: false, reason: "duplicate slug" };'));
  const dialog = src("src/components/portal/category-form-dialog.tsx");
  check("画面: サーバーと同じ式で見る", has(dialog, "if (!isValidCategorySlug(trimmedSlug))") && !dialog.includes("SLUG_RE"));
  check("画面: 重複の案内は理由の duplicate を見る", has(dialog, 'result.reason.includes("duplicate")'));
  const link = between(actions, "export async function createCategoryLinkAction(", "export async function updateCategoryLinkAction(");
  check("リンクの二重登録は原因が分かる文で返す", has(link, 'reason: "同じ URL が既に登録されています"'));
}

console.log("RG-2 催促は、時刻を入れていない予定に既定の時刻を当てる");
{
  const f = src("src/lib/server/attendance-reminder.ts");
  check("開始", has(f, "startTime: session.start_time ?? timeDefaults.startTime"));
  check("終了", has(f, "endTime: session.end_time ?? timeDefaults.endTime"));
  check("空文字を当てない", !has(f, 'session.start_time ?? ""'));
}

console.log("RG-6 「全 logs URL クリア」は自前作成式の予定のログも消す");
{
  const actions = src("src/lib/server/categories-actions.ts");
  const clear = between(actions, "export async function clearAllFflogsLinks(", "export async function addSessionLogsUrl(");
  check("native の表を消す", has(clear, '.from("native_schedule_session_logs") .delete()'));
  check("件数は過去予定に合算する", has(clear, "(ses?.length ?? 0) + (nativeSes?.length ?? 0)"));
}

console.log("取り込みで覚える時間・印 (DNS / 件数の上限 / 動いている仕組みの印)");
{
  const f = src("src/lib/server/safe-fetch.ts");
  check("解決先の確認を覚えるのは 60 秒", has(f, "const RESOLUTION_OK_TTL_MS = 60 * 1000;"));
  const actions = src("src/lib/server/data-import-actions.ts");
  check("断る側は分ける側と同じ上限", has(actions, "const IMPORT_ROWS_MAX = IMPORT_BATCH_MAX_ROWS;"));
  check("動いている仕組みの印は書かない", has(actions, "!isRuntimeStateSettingKey(String(r.key ?? \"\"))"));
  // 印のキーは data-export.ts に文字列で写してある。定義元と一致していること。
  const exportSrc = read("src/lib/data-export.ts");
  const defs = [
    ["src/lib/cron-status.ts", /CRON_STATUS_KEY_PREFIX = "([^"]+)"/],
    ["src/lib/server/sync-lease-db.ts", /FFLOGS_LINK_LEASE_KEY = "([^"]+)"/],
    ["src/lib/server/sync-lease-db.ts", /FFLOGS_FIGHTS_LEASE_KEY = "([^"]+)"/],
    ["src/lib/schedule/attendance-reminder-keys.ts", /REMINDER_LAST_SENT_KEY = "([^"]+)"/],
    ["src/lib/server/logs-weekly-summary.ts", /WEEKLY_SUMMARY_LAST_SENT_KEY = "([^"]+)"/],
  ];
  for (const [p, re] of defs) {
    const value = re.exec(read(p))?.[1] ?? null;
    check(`${p} の ${re.source.split(" ")[0]} が写しにある`, value !== null && exportSrc.includes(`"${value}"`));
  }
}

// 純関数は tsc で JS にして動かす (check-data-import.mjs と同じやり方)。
{
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, readdirSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const outDir = mkdtempSync(join(tmpdir(), "audit-1209-check-"));
  try {
    let compiled = true;
    try {
      execFileSync(
        process.execPath,
        [
          "node_modules/typescript/bin/tsc", "src/lib/data-import.ts", "src/lib/category-slug.ts",
          "--outDir", outDir, "--rootDir", "src/lib",
          "--target", "es2022", "--module", "es2022", "--moduleResolution", "bundler", "--strict",
        ],
        { stdio: "pipe" },
      );
    } catch {
      compiled = false;
    }
    check("純関数を JS にできる (data-import / category-slug)", compiled);
    if (compiled) {
      for (const f of readdirSync(outDir)) {
        if (!f.endsWith(".js")) continue;
        const fp = join(outDir, f);
        writeFileSync(fp, readFileSync(fp, "utf8").replace(/(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3"));
      }
      const imp = await import(pathToFileURL(join(outDir, "data-import.js")).href);
      const exp = await import(pathToFileURL(join(outDir, "data-export.js")).href);
      const slug = await import(pathToFileURL(join(outDir, "category-slug.js")).href);

      console.log("RG-8 小さい行の表でも、1 塊は件数の上限を超えない");
      const small = Array.from({ length: 12000 }, (_, i) => ({ link_id: `l${i}`, discord_user_id: "1" }));
      const chunks = imp.chunkRowsBySize(small);
      check("上限の値が公開されている", imp.IMPORT_BATCH_MAX_ROWS === 5000);
      check("どの塊も上限以内", chunks.every((c) => c.length <= 5000));
      check("行は落とさない", chunks.reduce((n, c) => n + c.length, 0) === small.length);

      console.log("取り込みは、動いている仕組みの印を読まない");
      const parsed = imp.parseExportFile({
        format: exp.EXPORT_FORMAT,
        version: exp.EXPORT_VERSION,
        part: "settings",
        tables: {
          app_settings: [
            { key: "schedule_url", value: "https://example.com/" },
            { key: "cron_status:fflogs-sync", value: "{}" },
            { key: "fflogs_link_sync_lease", value: "x" },
            { key: "fflogs_fights_sync_lease", value: "x" },
            { key: "attendance_reminder_last_sent_date", value: "2026-12-01" },
            { key: "logs_weekly_summary_last_week", value: "2026-11-24" },
          ],
        },
      });
      const table = parsed.ok ? parsed.value.tables[0] : null;
      check("設定は残す", table?.rows.map((r) => r.key).join(",") === "schedule_url");
      check("印は飛ばした数に入る", table?.skipped === 5);
      check("人が決めた設定は印ではない", exp.isRuntimeStateSettingKey("logs_notify_weekly_summary") === false);

      console.log("RF-5 URL 識別子の形");
      const good = ["ab", "p1", "arcadion-heavy", "a".repeat(42)];
      const bad = ["", "a", "a/b", "A-b", " ab", "ab ", "-ab", "a..b", "a".repeat(43), null, 12];
      check("受け付ける形", good.every((s) => slug.isValidCategorySlug(s)));
      check("断る形", bad.every((s) => !slug.isValidCategorySlug(s)));
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

// =========================================================
// 束 E: schema と、適用のワークフロー
// =========================================================
{
  const schemaRaw = read("supabase/schema.sql");
  /** SQL の行コメントを落とす (検査で見る文に `--` を含む文字列は無い)。 */
  const sql = schemaRaw
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n");

  console.log("RH-6 適用のたびに走る、名前で選ぶコンテンツの DELETE が無い");
  check("旧 seed の片付けの DELETE を外した", !/DELETE FROM public\.categories\b/.test(sql));
  check("対照: ほかの DELETE は読めている", /DELETE FROM public\.\w+/.test(sql));

  console.log("RH-7 並び順の RPC を service role に名指しで配る");
  const execRoles = between(sql, "exec_roles text := CASE", "END;");
  check("デモ: anon, authenticated, service_role", has(execRoles, "THEN 'anon, authenticated, service_role'"));
  check("本番: authenticated, service_role", has(execRoles, "ELSE 'authenticated, service_role'"));
  check("そのまま GRANT に渡す", has(sql, "EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', fn, exec_roles);"));
  for (const [file, client] of [
    ["src/lib/server/discord-import.ts", "supabase"],
    ["src/lib/server/youtube-playlist-import.ts", "db"],
  ]) {
    const body = src(file);
    const call = between(body, `error: nextOrderErr } = await ${client}.rpc(`, "const ");
    check(`${file}: RPC の失敗を受け取る`, has(call, '"next_category_link_sort_order"'));
    check(`${file}: 失敗をログに出す`, has(call, "if (nextOrderErr) { console.warn("));
  }

  console.log("schema の冒頭の説明が今の権限と合っている");
  const head = schemaRaw.slice(0, schemaRaw.indexOf("-- ---- 1. Helpers"));
  check("「anon が読み書きできる」と書いていない", !/Anon key has full read\/write/i.test(head));
  check("メンバーの確認の関数を指している", head.includes("is_portal_member()") && head.includes("is_portal_admin()"));

  console.log("RJ-1 DB への適用は 1 本ずつ・時間切れつき");
  for (const [file, group] of [
    [".github/workflows/deploy-database.yml", "deploy-database-production"],
    [".github/workflows/deploy-database-demo.yml", "deploy-database-demo"],
  ]) {
    const yml = read(file)
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    check(`${file}: 同時に 1 本`, has(yml, `concurrency: group: ${group} cancel-in-progress: false`));
    check(`${file}: 時間切れ`, /\n\s+timeout-minutes: \d+\n/.test(yml));
  }
  const ci = read(".github/workflows/ci.yml")
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  check("ci.yml: 時間切れ", /\n\s+timeout-minutes: \d+\n/.test(ci));
}

if (failures > 0) {
  console.log(`\n${failures} 件の検査が失敗しました`);
  process.exitCode = 1;
} else {
  console.log("\nすべて通りました");
}
