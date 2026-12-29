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
  // 2026-12-10: ロールの一覧を引く effect を 1 つ足した (下の「RG-12 の残り」)。
  // effect を全部禁じるのではなく、「下書きを戻す effect が無い」を見る。
  const effects = f.split("useEffect(").slice(1).map((part) => between(`useEffect(${part}`, "useEffect(", "\n  }, ["));
  check(
    "3 つまとめて戻す effect が無い (effect は下書きに触らない)",
    effects.length <= 1 && effects.every((body) => !/set(Channel|Role|Template)Draft\(/.test(body)),
  );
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
  // 2026-12-21: 作成のときは打っている途中から形と重複を欄の下に出し、誤りの間は作成を押せない。
  check("画面: 打っている途中で重複を見る (既にある識別子を受け取る)", has(dialog, "isTakenCategorySlug(trimmedSlugInput, existingSlugs)"));
  check("画面: 誤りの間は作成を押せない", has(dialog, "disabled={busy || slugProblem !== null}"));
  check("画面: 誤りを欄に結び付けて読ませる", has(dialog, 'aria-describedby={slugProblem !== null ? "category-slug-problem" : undefined}'));
  check("画面: 変換中は値をそろえない", has(dialog, "(e.nativeEvent as InputEvent).isComposing === true") && has(dialog, "onCompositionEnd="));
  check("一覧のページ: 作成のダイアログへ既にある識別子を渡す", has(src("src/app/(portal)/category/page.tsx"), "existingSlugs={result.categories.map((c) => c.slug)}"));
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
  // 2026-12-10: 解決先の確認を覚える仕組みごと外した (スケジュールの取得を
  // safeFetch に替えた。形は check-security-followups.mjs の S-2 が見る)。
  const f = src("src/lib/server/safe-fetch.ts");
  check("解決先の確認を覚える仕組みは残っていない", !has(f, "RESOLUTION_OK_TTL_MS") && !has(f, "resolutionOk"));
  const actions = src("src/lib/server/data-import-actions.ts");
  check("断る側は分ける側と同じ上限", has(actions, "const IMPORT_ROWS_MAX = IMPORT_BATCH_MAX_ROWS;"));
  // 2026-12-14 (RG-9): 外す行の絞り方を `importableRows` にまとめ、確認と取り込みの
  // 両方が通る形にした (配線の細かい確かめは check-data-import.mjs)。
  check(
    "動いている仕組みの印は書かない",
    has(actions, "return !isSensitiveSettingKey(key) && !isRuntimeStateSettingKey(key);") &&
      (actions.match(/const rows = importableRows\(input\.table, v\.rows\);/g) ?? []).length === 2,
  );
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
      // 2026-12-21: 入力のそろえ方と重複の判定
      check("全角・大文字を半角の小文字に", slug.normalizeCategorySlugInput("ＡｒＣ－１2") === "arc-12");
      check("空白と日本語はそろえずに残す", slug.normalizeCategorySlugInput("a b絶") === "a b絶");
      check("重複: 大文字・小文字を区別しない", slug.isTakenCategorySlug("Arcadion-Heavy", ["arcadion-heavy"]) === true);
      check("重複: 前後の空白を除いて見る", slug.isTakenCategorySlug(" p1 ", ["p1"]) === true);
      check("重複: 無いものは false", slug.isTakenCategorySlug("p2", ["p1", "p10"]) === false);
      check("重複: 空は false", slug.isTakenCategorySlug("  ", ["p1"]) === false);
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

  // 2026-12-14: 本番と同じ next build を CI で走らせる (判断待ちだったのを実装)。
  console.log("RJ-2 CI で next build を走らせる");
  {
    const build = ci.slice(ci.indexOf("\n  build:\n"));
    check("build のジョブがある", ci.includes("\n  build:\n") && ci.indexOf("\n  lint:\n") < ci.indexOf("\n  build:\n"));
    check("build: 時間切れ", /\n\s+timeout-minutes: \d+\n/.test(build));
    check("build: next build の後に出力を確かめる", has(build, "run: npx next build - name: Build output checks run: node scripts/assert-build-output.mjs"));
    check(
      "build: env は置き場の値だけ (secrets を渡さない)",
      has(build, "NEXT_PUBLIC_SUPABASE_URL: https://ci-placeholder.supabase.co NEXT_PUBLIC_SUPABASE_ANON_KEY: ci-placeholder-anon-key") &&
        !/secrets\./.test(build),
    );
    check("build: 前のビルドの出力を持ち越さない", !/\.next\/cache|actions\/cache/.test(build));
    // 出力の確かめは、lint の「check-*.mjs を全部回す」に入らない名前にしてある。
    const assert = read("scripts/assert-build-output.mjs");
    check("出力の確かめ: proxy と Edge の関数を見る", assert.includes('configured.includes("/_middleware")') && assert.includes('["/api/fflogs/scrape-proxy/route"]'));
    check("ci.yml の権限は読み取りだけ", has(ci, "permissions: contents: read") && !/contents: write|pull-requests: write/.test(ci));
  }

  console.log("RJ-3 本番の DB への適用の後に、HTTP の cron のジョブがあることを確かめる");
  {
    // schema.sql 13-0 は、叩く先が決まらないと NOTICE を出すだけで登録しない
    // (適用は成功で終わる)。適用の後に cron.job を読んで確かめる節が、schema が
    // 登録するジョブと同じ名前を見ていること・落とす分岐が残っていることを見る。
    const schemaJobs = [...sql.matchAll(/pg_temp\.raid_upsert_http_cron\(\s*'([^']+)'/g)].map((m) => m[1]).sort();
    const prod = read(".github/workflows/deploy-database.yml")
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    const stepAt = prod.indexOf("- name: Assert HTTP cron jobs are registered");
    const step = stepAt < 0 ? "" : prod.slice(stepAt).split("\n      - name: ")[0];
    const stepJobs = [...between(step, "unnest(ARRAY[", "])").matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    check("schema が登録する HTTP のジョブを読めている (3 本)", schemaJobs.length === 3 && new Set(schemaJobs).size === 3);
    check("確かめる節がある", step !== "");
    check("schema の適用より後ろにある", stepAt > prod.indexOf("- name: Apply supabase/schema.sql") && prod.includes("- name: Apply supabase/schema.sql"));
    check("secret の無い fork では飛ばす", has(step, "if: steps.guard.outputs.skip == 'false'"));
    check(
      "見るジョブの名前が schema と同じ",
      stepJobs.length > 0 && JSON.stringify(stepJobs) === JSON.stringify(schemaJobs),
    );
    check(
      "登録・有効・https の宛先を net.http_get で叩く、を見る",
      has(step, "LEFT JOIN cron.job j ON j.jobname = e.jobname") &&
        has(step, "j.jobid IS NULL") &&
        has(step, "OR NOT j.active") &&
        has(step, "OR j.command NOT ILIKE '%net.http_get%'") &&
        has(step, "OR j.command NOT LIKE '%url := ''https://%'"),
    );
    check("cron.job を読めなかったら落とす", has(step, 'if [ -z "$out" ] || [ "$out" = "$registered" ]; then echo "::error::'));
    check(
      "注意で済ませるのは、1 本も登録が無く宛先も渡していないときだけ",
      (step.match(/::warning::/g) ?? []).length === 1 &&
        has(step, 'if [ "$registered" = "0" ] && [ -z "$CRON_BASE_URL" ]; then echo "::warning::') &&
        has(step, "CRON_BASE_URL: ${{ vars.CRON_BASE_URL }}"),
    );
    check("それ以外は落とす (節の最後が exit 1)", /::error::本番 DB で HTTP の pg_cron ジョブ[^\n]*\n\s+exit 1\s*$/.test(step));
    // デモは逆 (1 本も無いこと) を確かめる。両方が同じ「HTTP を叩く」の見分け方をしている。
    const demo = read(".github/workflows/deploy-database-demo.yml")
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    check("対照: デモは HTTP のジョブが 1 本も無いことを確かめる", has(demo, "FROM cron.job WHERE command ILIKE '%net.http_get%';"));
  }
}

// =========================================================
// 束 D: 英語表示と、キーボード・読み上げ (RI-1 / 3 / 4 / 6 / 7 / 9 / 10 / 12、RF-6、RG-7)
// =========================================================
{
  const NS = "src/components/portal/native-schedule";

  console.log("RI-1 クリックで開くポップオーバーは、キーボードで閉じたら開いたボタンへ戻す");
  {
    const ui = src("src/components/ui/popover.tsx");
    const fn = between(ui, "function returnFocusOnKeyboardClose(closeType: string): boolean {", "\n}");
    check("キーボードで閉じたら戻す", has(fn, 'if (closeType === "keyboard") return true'));
    // 保存のあとにこちらで閉じると、Base UI は理由を知らない (closeType が空)。
    // 実測では、これが無いと Enter で保存したあとフォーカスが body へ落ちた。
    check("こちらで閉じたときは、直前の入力がキーボードなら戻す", has(fn, 'return closeType === "" && lastInputWasKeyboard'));
    check("ポインターを使ったら、キーボードではないと覚える", has(ui, '"pointerdown", () => { lastInputWasKeyboard = false }'));
    check("キーを押したら、キーボードだと覚える", has(ui, '"keydown", (e) => {') && has(ui, "lastInputWasKeyboard = true"));
    for (const f of [
      "native-attendance-popover.tsx",
      "session-time-edit-popover.tsx",
      "native-fflogs-link-popover.tsx",
    ]) {
      const body = src(`${NS}/${f}`);
      check(`${f}: その関数を渡している`, has(body, "finalFocus={returnFocusOnKeyboardClose}"));
      check(`${f}: 常に戻さない指定が残っていない`, !has(body, "finalFocus={false}"));
    }
  }

  console.log("RI-6 保存の失敗は、出た時点で読み上げられる");
  for (const f of [
    `${NS}/native-attendance-popover.tsx`,
    `${NS}/session-time-edit-popover.tsx`,
    `${NS}/native-member-comment-popover.tsx`,
    `${NS}/candidate-date-dialog.tsx`,
    "src/components/portal/my-job-picker.tsx",
  ]) {
    check(`${f}: role="alert"`, has(src(f), 'role="alert"'));
  }
  check("ジョブの保存の完了は role=\"status\"", has(src("src/components/portal/my-job-picker.tsx"), 'role="status"'));

  console.log("RI-11 の続き: ジョブのチップの × で外した後、フォーカスがページの先頭に落ちない (2026-12-14)");
  {
    const picker = src("src/components/portal/my-job-picker.tsx");
    const removeAt = picker.indexOf("const remove = (key: string) => {");
    const removeBody = removeAt < 0 ? "" : picker.slice(removeAt, picker.indexOf("\n  };", removeAt));
    check("外す前に、隣のチップ (無ければ 1 つ前) の × か追加の select を選ぶ", has(removeBody, "const neighbor = rest[i] ?? rest[i - 1];") && has(removeBody, ": selectRef.current;"));
    check("フォーカスを移してから保存する", removeBody.indexOf("target?.focus();") > 0 && removeBody.indexOf("target?.focus();") < removeBody.indexOf("save(rest);"));
    check("保存中の操作は無視する", has(removeBody, "if (pending) return;"));
    // 保存中に disabled にすると、移したフォーカスがすぐ外れる (select も同じ理由で外してある)。
    const chips = picker.slice(picker.indexOf("{current.map((key) => ("), picker.indexOf("</ul>"));
    check("チップの × は、保存中も disabled にしない (aria-disabled)", chips.length > 0 && !has(chips, "disabled={pending}") && has(chips, "aria-disabled={pending || undefined}"));
    check("追加の select も、保存中に disabled にしない", !/<select[^>]*\sdisabled=/.test(picker));
  }

  console.log("RI-7 placeholder だけだった欄に名前がある");
  {
    const notify = src("src/components/portal/settings/native-discord-notify-section.tsx");
    for (const k of ["dailyLabel", "hourLabel", "channelLabel", "roleLabel", "onDecisionLabel", "templateLabel"]) {
      check(`開催通知: ${k}`, has(notify, `aria-label={m.nativeDiscordNotify.${k}}`));
    }
    const members = src("src/components/portal/settings/native-members-section.tsx");
    check("メンバー: 追加の 3 欄", ["keyPlaceholder", "displayNamePlaceholder", "sortPlaceholder"].every((k) => has(members, `aria-label={m.nativeMembers.${k}}`)));
    check("メンバー: 行の表示名はキーを添える", has(members, "aria-label={`${m.nativeMembers.displayNamePlaceholder} (${mem.discord_user_id})`}"));
    check("時刻: 開始", has(src(`${NS}/session-time-edit-popover.tsx`), "aria-label={m.candidateDate.startAria}"));
    check("時刻: 終了", has(src(`${NS}/session-time-edit-popover.tsx`), "aria-label={m.candidateDate.endAria}"));
    check("時刻: 備考", has(src(`${NS}/session-time-edit-popover.tsx`), "aria-label={m.sessionTime.noteLabel}"));
    check("Logs の URL", has(src(`${NS}/native-fflogs-link-popover.tsx`), "aria-label={m.fflogsLink.inputAria}"));
    check("コメント", has(src(`${NS}/native-member-comment-popover.tsx`), "aria-label={m.comment.ofUser(userName)}"));
    check("FFLogs の cookie", has(src("src/components/portal/settings/fflogs-sync-section.tsx"), "aria-label={m.fflogsSync.cookieSummary}"));
    check("上部テキスト", has(src("src/components/portal/schedule/legend.tsx"), "aria-label={m.legend.rulesTitle}"));
    check("軽減表の一括入力", has(src("src/components/portal/mitigation-columns-dialog.tsx"), "aria-label={m.mitigationColumns.bulkSummary}"));
  }

  console.log("RI-10 出欠の記号は、意味と一緒に読み上げる");
  {
    const pop = src(`${NS}/native-attendance-popover.tsx`);
    check("開くボタン: いまの回答を添える", has(pop, "describeSymbol(currentSymbol),"));
    check("選ぶボタン: 意味を名前にする", has(pop, "name={describeSymbol(sym)}") && has(pop, "aria-label={named ? name : undefined}"));
    const list = src("src/components/portal/schedule-list.tsx");
    check("読むだけのセル: 意味を文字で置く", has(list, 'className="sr-only"> {[attMeaning, timesTitle].filter(Boolean).join(" / ")}'));
    check("役割の無い span の aria-label に頼らない", !has(list, "aria-label={`${u.name}: ${att}`"));
  }

  console.log("RI-4 日付の曜日は表示言語に合わせる (保存値・照合のキーは変えない)");
  {
    const list = src("src/components/portal/schedule-list.tsx");
    check("出欠表: 表示用の日付を 1 か所で作る", has(list, 'const dayLabel = localizeDateLabel( session.rawDate.split(" ")[0] ?? session.rawDate, locale, );'));
    check("出欠表: 表示に生の日付を渡さない", !has(list, 'displayDate={session.rawDate.split(" ")[0]') && !has(list, 'text={session.rawDate.split(" ")[0]'));
    check("予定の一覧", has(src("src/components/portal/schedule/agenda-list.tsx"), "const dateLabel = localizeDateLabel("));
    check("次回の活動", has(src("src/components/portal/next-session-card.tsx"), "const rawDate = localizeDateLabel(result.session.rawDate, locale);"));
    check("候補日の曜日ボタン", has(src(`${NS}/candidate-date-dialog.tsx`), "{dowLabel(i, locale)}"));
  }

  console.log("RI-3 FFLogs の取り込み失敗の理由は、画面に出す前に訳す");
  check("ログ画面", has(src("src/app/(portal)/category/[slug]/logs/logs-view.tsx"), "{sr(humanizeFflogsSyncReason(f.reason))}"));
  check("失敗の一覧", has(src("src/components/portal/logs/failed-list.tsx"), "{sr(humanizeFflogsSyncReason(f.reason))}"));

  console.log("RI-9 エラーと警告のトーストは長めに出し、自分で閉じられる");
  {
    const loc = src("src/components/server-text-localizer.tsx");
    check("エラーと警告は 8 秒", has(loc, "const LONG_TOAST_MS = { error: 8000, warning: 8000 } as const;"));
    check("日本語表示でも掛ける (言語を見る前に差し替える)", loc.indexOf("patchToastMethods(target, (text) => text, LONG_TOAST_MS)") > 0 && loc.indexOf("patchToastMethods(target, (text) => text, LONG_TOAST_MS)") < loc.indexOf('if (locale !== "en") return cleanup;'));
    const toaster = between(src("src/components/ui/sonner.tsx"), "<Sonner", "/>");
    check("閉じるボタンを出す", /\n\s*closeButton\n/.test(toaster));
    // (`toaster` は最初の `/>` = アイコンの手前で切れるので、こちらはファイル全体で見る)
    check(
      "閉じるボタンの名前は表示言語で出す",
      has(src("src/components/ui/sonner.tsx"), "closeButtonAriaLabel: m.common.close"),
    );
    check("閉じるボタンは、指で押せる範囲を広げる", has(src("src/components/ui/sonner.tsx"), 'closeButton: "tap-target",'));
    const layout = src("src/app/layout.tsx");
    check(
      "トーストは LocaleProvider の中に置く (名前を訳すため)",
      between(layout, "<LocaleProvider", "</LocaleProvider>").includes("<DynamicToaster"),
    );
  }

  console.log("RF-6 / RG-7 説明の文が実際の動きと合っている");
  {
    // 説明の「1 分ほど」は、シートを覚えておく時間 (60 秒) から来ている。
    // どちらかだけ変えると説明が嘘になるので、両方を見る。
    const settings = read("src/lib/i18n/dict/settings.ts");
    check("シートを覚えておくのは 60 秒", has(src("src/lib/server/sheet-table.ts"), "const FRESH_MS = 60_000;"));
    check("同期の遅れの説明 (日本語): 1 分ほど", settings.includes('delayStrong: "1 分ほど"'));
    check("同期の遅れの説明 (英語): about a minute", settings.includes('delayStrong: "about a minute"'));
    check("「10 分」の説明が残っていない", !/delayStrong: "[^"]*10/.test(settings));

    // コンテンツを消すと一緒に消える表 (schema の ON DELETE CASCADE) を、確認の文が
    // 挙げていること。pull は消えない (SET NULL) ことも書く。
    const logs = read("src/lib/i18n/dict/logs.ts");
    const descs = [...logs.matchAll(/deleteConfirmDescription:\s*\n\s*"([^"]+)"/g)].map((m) => m[1]);
    const ja = descs.find((d) => d.startsWith("このコンテンツの")) ?? "";
    const en = descs.find((d) => d.startsWith("Its videos")) ?? "";
    for (const w of ["マクロ", "マーカー", "BiS", "ロット管理", "ミス注釈", "手動の記録", "ジョブ設定", "未分類に戻ります"]) {
      check(`コンテンツの削除の確認 (日本語): 「${w}」`, ja.includes(w));
    }
    for (const w of ["macros", "waymarks", "BiS", "loot data", "pull notes", "manual practice records", "job settings", "become uncategorized"]) {
      check(`コンテンツの削除の確認 (英語): "${w}"`, en.includes(w));
    }
  }

  // 純関数は JS にして動かす。
  {
    const { execFileSync } = await import("node:child_process");
    const { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const outDir = mkdtempSync(join(tmpdir(), "audit-1209-d-check-"));
    try {
      let compiled = true;
      try {
        execFileSync(
          process.execPath,
          [
            "node_modules/typescript/bin/tsc",
            "src/lib/fflogs-sync-reason.ts", "src/lib/schedule/recurring-frames.ts",
            "src/lib/i18n/plural.ts", "src/lib/i18n/server-text.ts", "src/lib/i18n/server-text-en.ts",
            "--outDir", outDir, "--rootDir", "src/lib",
            "--target", "es2022", "--module", "es2022", "--moduleResolution", "bundler", "--strict",
          ],
          { stdio: "pipe" },
        );
      } catch {
        compiled = false;
      }
      check("純関数を JS にできる (理由の定数 / 曜日 / 複数形 / 訳の辞書)", compiled);
      if (compiled) {
        const walk = (dir) =>
          readdirSync(dir).flatMap((name) => {
            const p = join(dir, name);
            return statSync(p).isDirectory() ? walk(p) : [p];
          });
        for (const fp of walk(outDir)) {
          if (!fp.endsWith(".js")) continue;
          writeFileSync(fp, readFileSync(fp, "utf8").replace(/(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3"));
        }
        const load = (p) => import(pathToFileURL(join(outDir, p)).href);
        const reason = await load("fflogs-sync-reason.js");
        const frames = await load("schedule/recurring-frames.js");
        const { plural } = await load("i18n/plural.js");
        const st = await load("i18n/server-text.js");
        const { SERVER_TEXT_EN } = await load("i18n/server-text-en.js");
        const tr = (s) => st.localizeServerText(s, st.compileServerTextDict(SERVER_TEXT_EN));
        const JA = /[぀-ヿ一-鿿]/;

        console.log("RI-3 理由の定数が、そのまま訳の辞書のキーになっている");
        for (const k of ["PRIVATE_REPORT_REASON", "CONFIRMED_PRIVATE_REASON"]) {
          const en = tr(reason[k]);
          check(`${k} が英語になる`, en !== reason[k] && !JA.test(en));
        }
        const chain = `${reason.PERMISSION_CHAIN_PREFIX}v2: You do not have permission to view this report. / cookie: 未登録`;
        check("経路を並べた理由も英語になる", tr(chain) === "Possibly a private report — v2: You do not have permission to view this report. / cookie: not set");
        check("英文で保存された古い理由も、寄せてから訳せる", !JA.test(tr(reason.humanizeFflogsSyncReason("You do not have permission to view this report."))));

        console.log("RI-4 曜日の置き換え");
        // 関数ごと消えていても、残りの検査は続ける。
        const dateLabel = (label, locale) =>
          typeof frames.localizeDateLabel === "function" ? frames.localizeDateLabel(label, locale) : null;
        check("英語: 半角の括弧", dateLabel("2026/12/09(水)", "en") === "2026/12/09(Wed)");
        check("英語: 全角の括弧・時刻つき", dateLabel("2026/12/13（日） 21:00~24:00", "en") === "2026/12/13(Sun) 21:00~24:00");
        check("日本語: そのまま", dateLabel("2026/12/09(水)", "ja") === "2026/12/09(水)");
        check("曜日でない括弧は触らない", dateLabel("12/09 (仮)", "en") === "12/09 (仮)");

        console.log("RI-12 英語の数え方");
        check("1 は単数", plural(1, "pull") === "pull");
        check("0 と 2 は複数", plural(0, "pull") === "pulls" && plural(2, "pull") === "pulls");
        check("s を足すだけでない語", plural(1, "match", "matches") === "match" && plural(3, "match", "matches") === "matches");
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }

  console.log("RI-12 英語の辞書は数を見て単数・複数を書き分ける");
  for (const f of ["core", "content", "logs", "settings"]) {
    const dict = read(`src/lib/i18n/dict/${f}.ts`);
    check(`${f}.ts: 共通の plural を使う`, dict.includes('import { plural } from "../plural";') && !/\n(?:export )?function plural\(/.test(dict));
    check(`${f}.ts: 「word(s)」の逃げ書きが無い`, !/\$\{\w+\} (?:[\w/]+ )*\w+\(s\)/.test(dict));
  }
  {
    const logs = read("src/lib/i18n/dict/logs.ts");
    check("見本: 残りの pull を割り当てる", logs.includes('`Assign the remaining ${n} ${plural(n, "pull")} to this content`'));
  }
}

// =========================================================
// 束 E: 案内している操作に画面がある (RF-4)
// =========================================================
console.log("RF-4 除外したレポートは画面から解除できる");
{
  const view = src("src/app/(portal)/category/[slug]/logs/logs-view.tsx");
  const actions = src("src/lib/server/fflogs-fights-actions.ts");
  check("一覧を読む action がある (admin だけ)", has(between(actions, "export async function listBlockedFflogsReportsAction", "export async function unblockFflogsReportAction"), "const auth = await assertAdminResult(); if (!auth.ok) return"));
  check("解除の action は admin だけで、コードの形を確かめる", has(between(actions, "export async function unblockFflogsReportAction", "export async function setCategoryMinDifficultyAction"), "assertAdminResult()") && between(actions, "export async function unblockFflogsReportAction", "export async function setCategoryMinDifficultyAction").includes("{8,64}$/.test(code)"));
  check("画面が一覧を読み、解除を呼ぶ", view.includes("listBlockedFflogsReportsAction()") && view.includes("unblockFflogsReportAction(code)"));
  check("解除のボタンは、どのレポートのものか名前で分かる", has(view, "aria-label={m.logsImport.unblockLabel("));
  const dict = read("src/lib/i18n/dict/logs.ts");
  check("削除の確認は、無い画面 (設定) を案内しない", !dict.includes("設定から解除できます") && !dict.includes("can be undone in settings"));
  check("削除の確認は、解除する場所の名前を画面の見出しと同じ語で言う", dict.includes("「URL から取り込む」の「除外しているレポート」から解除できます") && dict.includes('button: "URL から取り込む"') && dict.includes("blockedTitle: (n: number) => `除外しているレポート (${n})`"));
}

// =========================================================
// 持ち越しの消化: RF-4 の残り / RI-1 の残り / RJ-4 / RJ-9 / RJ-12
// =========================================================
console.log("RF-4 呼び出し元の無い Server Action・export を戻さない");
{
  // Server Action は、画面から呼ばなくても外から呼べる入口になる。使わないものは置かない。
  // 2026-12-10: 催促の文面の Server Action は、設定の画面に入力欄を足して戻した。
  // 「呼ぶ所の無い入口」に戻っていないこと (あるなら、画面が呼んでいること) を見る。
  // 中身 (admin・上限・空の扱い) は check-attendance-reminder.mjs。
  const reminder = src("src/lib/server/attendance-reminder-actions.ts");
  const reminderSection = src("src/components/portal/settings/attendance-reminder-section.tsx");
  check(
    "催促の文面の Server Action は、あるなら設定の画面が呼んでいる",
    !reminder.includes("setAttendanceReminderTemplateAction") ||
      reminderSection.includes("await safeAction(setAttendanceReminderTemplateAction("),
  );
  const categories = src("src/lib/server/categories-actions.ts");
  check("YouTube の診断の Server Action が無い", !categories.includes("diagnoseYouTubeUrl") && !categories.includes("fetchYouTubeMetaWithDebug"));
  for (const [file, name] of [
    ["src/lib/cron-status.ts", "isCronJob"],
    ["src/lib/google-photos-classify.ts", "isGooglePhotosUrl"],
    ["src/lib/mitigation-terms.ts", "hasLatinLetters"],
    ["src/lib/practice-log-manual.ts", "manualDayKills"],
    ["src/lib/schedule-memos-client.ts", "fetchScheduleMemosByDate"],
    ["src/lib/schedule/next-session.ts", "fetchNextConfirmedSession"],
    ["src/lib/schedule/registered-schedules.ts", "findActiveSchedule"],
    ["src/lib/schedule/source-url.ts", "getDefaultScheduleSourceUrl"],
    ["src/lib/server/youtube-duration.ts", "fetchYouTubeDuration"],
    ["src/lib/supabase/types.ts", "isCategoryStatus"],
  ]) {
    check(`参照の無かった ${name} が無い`, !new RegExp(`\\b${name}\\b`).test(src(file)));
  }
  // 対照: 同じ読み方で、残した関数は見つかる (検査が空振りしていない)。
  check(
    "対照: 残した関数は見つかる",
    /\bclassifyGphotoInput\b/.test(src("src/lib/google-photos-classify.ts")) &&
      /\bmanualDayPulls\b/.test(src("src/lib/practice-log-manual.ts")) &&
      /\bpickNextDecision\b/.test(src("src/lib/schedule/next-session.ts")),
  );
}

console.log("RI-1 hover で開く小窓は、hover で閉じたときだけフォーカスを戻さない");
for (const f of [
  "src/components/portal/comment-popover.tsx",
  "src/components/portal/native-schedule/native-member-comment-popover.tsx",
]) {
  const s = src(f);
  const name = f.split("/").at(-1);
  check(`${name}: どの閉じ方でも戻さない指定 (finalFocus={false}) が無い`, !has(s, "finalFocus={false}"));
  check(
    `${name}: hover が外れて閉じる直前に印を立てる`,
    has(s, "closeTimer.current = setTimeout(() => { closedByHover.current = true; setOpen(false); }, 120);"),
  );
  // 2026-12-10: 載せて開いただけのとき (フォーカスは小窓の外) も戻さない、を
  // 間に足した。ほかは returnFocusOnKeyboardClose に任せるまま。
  check(
    `${name}: 印があれば戻さず、無ければ returnFocusOnKeyboardClose に任せる`,
    has(
      s,
      "finalFocus={(closeType) => { if (closedByHover.current) { closedByHover.current = false; return false; } if (openedByHover && !focusInside.current) return false; return returnFocusOnKeyboardClose(closeType); }}",
    ),
  );
  check(
    `${name}: 開くたびに印を戻す`,
    has(s, "if (next) { closedByHover.current = false; setOpenedByHover(false); }"),
  );
  // 2026-12-10 (hover で開く小窓がフォーカスを奪う): 載せて開いただけのときは
  // フォーカスを小窓へ移さない。押して開いた・キーボードで開いたときは移す。
  check(`${name}: 載せて開いたときはフォーカスを移さない`, has(s, "initialFocus={!openedByHover}"));
  check(`${name}: 常に移さない・常に移す指定になっていない`, !has(s, "initialFocus={false}") && !has(s, "initialFocus={true}"));
  check(
    `${name}: 載せて開くときに印を立てる (もう開いているときは変えない)`,
    has(s, "if (open) return; closedByHover.current = false; focusInside.current = false; setOpenedByHover(true);"),
  );
  check(
    `${name}: フォーカスが小窓の中に居るかを追う`,
    has(s, "onFocus={() => { focusInside.current = true; }}") &&
      has(s, "onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) focusInside.current = false; }}"),
  );
}
// 名前のセルから開くとき (親が open を直接変える) は setOpen を通らないので、
// 閉じたときに開き方の印を戻す。
check(
  "native-member-comment-popover.tsx: 閉じたら開き方の印を戻す",
  has(
    src("src/components/portal/native-schedule/native-member-comment-popover.tsx"),
    "} else if (openedByHover) { setOpenedByHover(false); }",
  ),
);

console.log("RG-12 の残り: 通知の mention のロールが Discord から消えたら設定で知らせる");
{
  const s = src("src/components/portal/settings/native-discord-notify-section.tsx");
  check("保存済みの ID があるときだけ、編集できる人の画面で一覧を引く", has(s, "if (!canEdit || !loaded || !roleId) return;"));
  check(
    "どの ID について引いた一覧かを一緒に持つ (保存し直した直後に前の一覧で判定しない)",
    has(s, "setRoleLookup({ forRoleId: roleId, roles });") && has(s, "roleLookup?.forRoleId === roleId"),
  );
  // 空の一覧 (bot の設定が無い・Discord が応えない・admin でない) を「無い」と
  // 読むと、全部のロールが消えたように見える。
  check(
    "一覧が空のときは判定しない",
    has(
      s,
      'roleId && roleLookup?.forRoleId === roleId && roleLookup.roles.length > 0 ? (roleLookup.roles.find((r) => r.id === roleId) ?? "missing") : null;',
    ),
  );
  check(
    "無いときは警告、あるときはロールの名前を出す",
    has(s, 'savedRole === "missing" ? (') &&
      has(s, "{m.nativeDiscordNotify.roleMissing}") &&
      has(s, "{m.nativeDiscordNotify.roleFound(savedRole.name)}"),
  );
  const dict = read("src/lib/i18n/dict/settings.ts");
  for (const key of ["roleFound:", "roleMissing:"]) {
    const n = dict.split(key).length - 1;
    check(`辞書に ${key.slice(0, -1)} が日本語と英語の 2 つある`, n === 2);
  }
  // 一覧を返す action は admin に限ったまま (bot の token で Discord を叩く)。
  check(
    "ロールの一覧の action は admin に限る",
    has(
      between(src("src/lib/server/categories-actions.ts"), "export async function fetchAvailableGuildRoles()", "\n}\n"),
      "const auth = await assertAdminResult(); if (!auth.ok) return []; return fetchGuildRoles();",
    ),
  );
}

console.log("RJ-4 セットアップ診断は schema.sql が作る表を全部見る");
{
  const { pathToFileURL } = await import("node:url");
  const { resolve } = await import("node:path");
  const doctor = read("scripts/doctor.mjs");
  check("表の一覧を schema.sql から取る", doctor.includes('new URL("../supabase/schema.sql", import.meta.url)'));
  check("行を読まずに聞く (limit=0)", doctor.includes("?select=*&limit=0`") && !doctor.includes("&limit=1`"));
  check("権限が無い (42501) を、鍵の間違いと分けて出す", doctor.includes('x.r.body?.code === "42501"'));
  const { schemaTables } = await import(pathToFileURL(resolve("scripts/doctor.mjs")).href);
  const got = schemaTables();
  const inSchema = [...read("supabase/schema.sql").matchAll(/^[ \t]*CREATE TABLE IF NOT EXISTS public\.([a-z0-9_]+)/gim)].map((m) => m[1]);
  check(`schema.sql の表 (${inSchema.length} 個) と同じ一覧になる`, got.fromSchema === true && JSON.stringify(got.tables) === JSON.stringify([...new Set(inSchema)]) && inSchema.length >= 38);
  check("あとから足した表が入っている", ["practice_log_manual_days", "fflogs_attendance_actuals", "fflogs_report_blocklist"].every((t) => got.tables.includes(t)));
  const fallback = schemaTables(pathToFileURL(resolve("supabase/no-such-schema.sql")));
  check("schema.sql を読めないときは、取れなかったと分かる形で返す", fallback.fromSchema === false && fallback.tables.length === 5);
}

console.log("RJ-9 依存の見張りは、確かめられなかった依存を緑にしない");
{
  const watch = read("scripts/advisory-watch.mjs");
  check("registry の失敗をメモに落とさない", !watch.includes("registry から repository を取れなかった"));
  check("取れなかった依存は「未確認」として数える", has(watch, 'unchecked("registry から repository を取れず、リポジトリの advisory を見ていない", e, {'));
  check("未確認は findings に入る (1 件でもあれば exit 1)", has(watch, 'kind: "未確認",') && has(watch, "if (findings.length > 0) {") && has(watch, "process.exit(1);"));
  check(
    "通信の失敗・5xx・429 は取り直し、ほかの 4xx はすぐ諦める",
    has(watch, "for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt += 1) {") && has(watch, "if (res.status < 500 && res.status !== 429) break;"),
  );
  check("全体の DB を引けなくても、残りの依存と Node の知らせまで進む", has(watch, 'unchecked("全体の DB を引けなかった", e, { pkg: d.name, version: d.version }); continue;'));
  check("Node の知らせの窓は、前回の定期の実行から取る", has(watch, "const window = await nodeNoticeWindow();") && watch.includes("runs?event=schedule&status=completed"));
  const wf = read(".github/workflows/advisory-watch.yml");
  check("workflow が前回の実行を引ける (actions: read)", /\npermissions:\n  contents: read\n(?:  #.*\n)*  actions: read\n/.test(wf));

  console.log("RJ-12 Node の系列を 1 か所で決める (package.json の engines)");
  const pkg = JSON.parse(read("package.json"));
  const major = /^(\d+)\.x$/.exec(pkg.engines?.node ?? "")?.[1];
  check("engines.node が「<系列>.x」の形", Boolean(major));
  check("package-lock.json の engines が同じ", JSON.parse(read("package-lock.json")).packages[""].engines?.node === pkg.engines?.node);
  for (const f of ["ci.yml", "advisory-watch.yml"]) {
    check(`${f} の node-version が同じ系列`, new RegExp(`node-version: ${major}\\n`).test(read(`.github/workflows/${f}`)));
  }
  check("見張りが見る Node の系列は engines から取る", watch.includes('process.env.NODE_MAJOR ?? /^(\\d+)/.exec(pkg.engines?.node ?? "")?.[1] ?? "24"'));
}

if (failures > 0) {
  console.log(`\n${failures} 件の検査が失敗しました`);
  process.exitCode = 1;
} else {
  console.log("\nすべて通りました");
}
