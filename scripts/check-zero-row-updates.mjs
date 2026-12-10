/**
 * 「1 行も変わらなかった更新を成功で返さない」ことの検査 (2026-12-10、監査 RG-12)。
 * 実行: `node scripts/check-zero-row-updates.mjs [--list] [--root <dir>]`
 *
 * ## なぜ要るのか
 *
 * PostgREST は `UPDATE` / `DELETE` が **1 行にも当たらなくてもエラーにしない**
 * (`error` は null)。別の人が先に消した行を編集したとき、画面は「保存しました」
 * と出るのに何も保存されていない。型でも lint でも本番ビルドでも捕まらない。
 *
 * 直し方は 1 つ: 鎖の最後に `.select("id")` を付け、返った行が 0 なら失敗に
 * する。
 *
 * ```ts
 * const { data: updated, error } = await supabase
 *   .from("x").update(patch).eq("id", id).select("id");
 * if (error) return { ok: false, reason: dbError("…", error) };
 * if (!updated || updated.length === 0) {
 *   return { ok: false, reason: noPermissionError("update") };
 * }
 * ```
 *
 * ## 何を見るか
 *
 *   1. `src/lib/server/*-actions.ts` の **`.update()` の鎖には `.select()` が
 *      付いている**。付けない所は下の `EXEMPT` に理由つきで書く (並び順の一括・
 *      裏の埋め直しなど、0 行が正常な所)
 *   2. 2026-12-10 に直した関数 (`MUST`) は、0 行を失敗にする分岐を持ち続ける
 *
 * `.delete()` は見ない。消そうとした行が既に無いのは、利用者が望んだ結果と
 * 同じなので成功のままにしている (カテゴリの削除だけは Storage の後始末が
 * 続くので 0 行を失敗にした → `MUST` に入れてある)。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const LIST = process.argv.includes("--list");
const rootAt = process.argv.indexOf("--root");
const ROOT = rootAt >= 0 ? process.argv[rootAt + 1] : ".";
const DIR = join(ROOT, "src", "lib", "server");

/**
 * `.select()` を付けない `.update()`。キーは `ファイル:関数:表`、値は
 * [その関数の中で許す本数, 理由]。
 */
const EXEMPT = {
  "categories-actions.ts:setCategoryOrderAction:categories": [1, "並び順の一括 (id ごとに 1 本)"],
  "categories-actions.ts:maybeSetFirstClearAtAction:categories": [1, "まだ空のときだけ入れる (0 行が正常)"],
  "categories-actions.ts:backfillFirstClearFromExistingVideos:categories": [1, "裏の埋め直し"],
  "categories-actions.ts:setCategoryLinkOrderAction:category_links": [1, "並び順の一括"],
  "categories-actions.ts:enrichVideoLinkDuration:category_links": [2, "裏の補完 (失敗しても登録は成功)"],
  "categories-actions.ts:backfillVideoDurations:category_links": [1, "裏の埋め直し"],
  "categories-actions.ts:backfillVideoDurationsChunk:category_links": [1, "裏の埋め直し"],
  "categories-actions.ts:backfillStrategyThumbnailsChunk:category_links": [1, "裏の埋め直し"],
  "categories-actions.ts:syncGphotoAlbumAction:category_gphoto_albums": [1, "同期の記録 (リンクの差し替えは済んでいる)"],
  "category-bis-actions.ts:setCategoryBisLinkOrderAction:category_bis_links": [1, "並び順の一括"],
  "category-macros-actions.ts:setCategoryMacroCurrentAction:category_macros": [1, "他の採用中を外す段 (0 行が正常)。立てる段は select 付き"],
  "category-macros-actions.ts:setCategoryMacroOrderAction:category_macros": [1, "並び順の一括"],
  "category-waymarks-actions.ts:setCategoryWaymarkOrderAction:category_waymarks": [1, "並び順の一括"],
  "fflogs-fights-actions.ts:deleteReportVideoAction:category_links": [1, "紐づけを外した後の印の掃除 (0 行が正常)"],
  "fflogs-fights-actions.ts:assignFflogsReportsToCategoryAction:fflogs_report_syncs": [1, "複数のレポートの一括"],
  "fflogs-fights-actions.ts:recategorizeFflogsReportsAction:fflogs_fights": [1, "複数のレポートの一括"],
  "fflogs-fights-actions.ts:recategorizeFflogsReportsAction:fflogs_report_syncs": [1, "複数のレポートの一括"],
  "member-data-actions.ts:purgeMemberPersonalDataAction:?": [1, "count: exact で件数を数え、affected として返している"],
  "recruitment-templates-actions.ts:setRecruitmentTemplateOrderAction:recruitment_templates": [1, "並び順の一括"],
};

/** 0 行を失敗にする分岐を持ち続ける関数 (2026-12-10 に直した所)。 */
const MUST = {
  "categories-actions.ts": [
    "updateCategoryAction",
    "deleteCategoryAction",
    "updateCategoryStatusAction",
    "updateCategoryLinkAction",
    "setCategoryLinkFavoriteAction",
    "setMitigationSheetTabsAction",
    "setMitigationColumnLabelsAction",
  ],
  "category-bis-actions.ts": ["updateCategoryBisLinkAction"],
  "category-macros-actions.ts": ["updateCategoryMacroAction", "setCategoryMacroCurrentAction"],
  "category-waymarks-actions.ts": ["updateCategoryWaymarkAction"],
  "fflogs-fights-actions.ts": ["setReportVideoAction", "setCategoryMinDifficultyAction"],
  "native-schedule-actions.ts": [
    "updateNativeScheduleSessionTimeAction",
    "updateNativeScheduleSessionNoteAction",
    "updateNativeScheduleSessionOptionalAction",
    "updateNativeScheduleMemberAction",
    "updateNativeScheduleMemberCommentAction",
  ],
  "recruitment-templates-actions.ts": ["updateRecruitmentTemplateAction"],
};

/** 0 行の分岐。`x.length === 0` か、`maybeSingle()` の `!x` を見ている。 */
const ZERO_ROW_BRANCH = /[.]length\s*===\s*0|[.]length\s*<\s*1/;

const files = readdirSync(DIR).filter((name) => name.endsWith("-actions.ts")).sort();
const updates = [];
const functions = new Map();

for (const name of files) {
  // 関数を切り出すので改行を揃える (autocrlf で CRLF になる)。
  const src = readFileSync(join(DIR, name), "utf8").replace(/\r\n/g, "\n");
  const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true);
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      functions.set(`${name}:${stmt.name.text}`, stmt.getText(sf));
    }
  }
  const enclosing = (node) => {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
    }
    return "(トップレベル)";
  };
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "update" &&
      /[.]from[(]/.test(node.expression.expression.getText(sf))
    ) {
      // `.update(...)` から鎖の先頭まで上り、後ろに付いたメソッドを集める。
      const chained = [];
      let top = node;
      while (
        top.parent &&
        ts.isPropertyAccessExpression(top.parent) &&
        top.parent.parent &&
        ts.isCallExpression(top.parent.parent)
      ) {
        chained.push(top.parent.name.text);
        top = top.parent.parent;
      }
      const fromText = node.expression.expression.getText(sf);
      const table = /[.]from[(]\s*["'`]([^"'`]+)/.exec(fromText)?.[1] ?? "?";
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      updates.push({
        file: name,
        line: line + 1,
        fn: enclosing(node),
        table,
        select: chained.includes("select"),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

let failures = 0;
function check(name, ok, detail = "") {
  if (ok) console.log(`  ok   ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? `\n       ${detail}` : ""}`);
  }
}

const bare = updates.filter((u) => !u.select);
const bareByKey = new Map();
for (const u of bare) {
  const key = `${u.file}:${u.fn}:${u.table}`;
  bareByKey.set(key, [...(bareByKey.get(key) ?? []), u]);
}

if (LIST) {
  console.log(`.update() ${updates.length} 本 (select 付き ${updates.length - bare.length} / 無し ${bare.length}):`);
  for (const u of updates) {
    console.log(`  ${u.select ? "select" : "  --  "} ${u.file}:${u.line} ${u.fn} ${u.table}`);
  }
  console.log("");
}

console.log(`*-actions.ts ${files.length} 件・.update() ${updates.length} 本を走査`);
check(
  ".update() が見つかる (走査が空振りしていない)",
  files.length >= 10 && updates.length >= 30,
  `ファイル ${files.length} 件・.update() ${updates.length} 本。走査条件か書き方が変わった`,
);

const offenders = [];
for (const [key, list] of bareByKey) {
  const allowed = EXEMPT[key]?.[0] ?? 0;
  if (list.length > allowed) {
    for (const u of list.slice(allowed)) {
      offenders.push(`${u.file}:${u.line} — ${u.fn} (${u.table})`);
    }
  }
}
check(
  ".update() の鎖には .select() が付いている (0 行を数えられる)",
  offenders.length === 0,
  offenders.join("\n       ") +
    (offenders.length > 0
      ? "\n       → 鎖の最後に .select(\"id\") を付け、返った行が 0 なら失敗で返す。" +
        "\n         0 行が正常な所 (並び順の一括など) は EXEMPT に理由つきで足す。"
      : ""),
);

const unusedExempt = Object.keys(EXEMPT).filter((key) => {
  const used = bareByKey.get(key)?.length ?? 0;
  return used !== EXEMPT[key][0];
});
check(
  "EXEMPT に、使われていない行・本数の合わない行が無い",
  unusedExempt.length === 0,
  unusedExempt.join("\n       "),
);

const missing = [];
for (const [file, names] of Object.entries(MUST)) {
  for (const fn of names) {
    const text = functions.get(`${file}:${fn}`);
    if (!text) {
      missing.push(`${file}: ${fn} が見つからない (名前が変わったら MUST も直す)`);
      continue;
    }
    if (!/[.]select[(]/.test(text)) missing.push(`${file}: ${fn} に .select() が無い`);
    if (!ZERO_ROW_BRANCH.test(text)) missing.push(`${file}: ${fn} に 0 行の分岐が無い`);
  }
}
check("直した関数は、0 行を失敗にする分岐を持っている", missing.length === 0, missing.join("\n       "));

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
