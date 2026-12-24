/**
 * 2026-12-22 の全体の巡回で見つけて直した UI の検査。
 * 実行: `node scripts/check-ui-sweep-2026-12-22.mjs`
 *
 *   1. 設定のダイアログは、画面より高くならない。以前は本文にだけ高さの上限
 *      (80svh) があり、上の余白 8svh + ヘッダー + フッターを足すと画面より高く
 *      なって、スマホではフッターの「閉じる」が画面の外に出ていた (360×800 で 42px)。
 *      ダイアログ全体に上限を置き、本文だけが縮む。2026-12-23 に、同じ作りの
 *      コンテンツの編集・マクロの編集・候補日の追加・リンク (動画)・画像の追加も
 *      同じ形にした
 *   2. 軽減表・ロット管理の「URL を登録」のフォームは、管理者にだけ出す。以前は
 *      権限を見ずに出していて、一般のメンバーや公開デモのゲストが押すと断られた。
 *      2026-12-24 に、同期式のスケジュールの登録フォーム (TOP) も同じ形にした
 *   3. 404 のページがある (存在しない URL 用とポータルの中用)。文言は辞書から読み、
 *      戻るリンクを持つ。以前は Next の既定の 1 行 (英語・リンク無し) だった
 *   4. 出欠の集計の「未回答」の名前の区切りは表示言語に合わせる
 *   5. 文字だけの小さな押し場所 2 つ (パンくずの Contents・「既読にする」) は、
 *      タッチ端末で当たり判定を広げる (`tap-target` と position)
 *   6. 攻略リンクのタグの追加は、保存できてから欄を閉じる (2026-12-23)。以前は
 *      送る前に閉じていて、失敗すると打った文字が消えていた
 *   7. 背景画像の位置は、決めていなければ中央 (2026-12-23)。以前は `Number(null)` が
 *      0 なので左上になり、編集を保存するたびに 0・0 が DB に入っていた
 *
 * TOP の次回開催日のカード (時刻は 1 回だけ) は check-attendance-reminder.mjs、
 * 英語表示の難易度のバッジは check-content-model.mjs が見る。
 */
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";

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
// autocrlf で CRLF になった作業ツリーでも同じ結果になるよう、読むときに揃える。
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
/** `<Tag …>` の開きタグの className の文字列を返す (最初の 1 つ)。 */
const classOf = (src, tag) =>
  new RegExp(`<${tag}\\b[^>]*?className="([^"]*)"`).exec(src)?.[1]?.split(/\s+/) ?? [];

const TALL_DIALOGS = {
  "設定": "src/components/portal/settings-dialog.tsx",
  "コンテンツの編集": "src/components/portal/category-form-dialog.tsx",
  "マクロの編集": "src/app/(portal)/category/[slug]/macros/macros-list.tsx",
  "候補日の追加": "src/components/portal/native-schedule/candidate-date-dialog.tsx",
  "リンク (動画) の追加": "src/components/portal/link-form-dialog.tsx",
  "画像の追加": "src/components/portal/image-form-dialog.tsx",
};
for (const [name, path] of Object.entries(TALL_DIALOGS)) {
  console.log(`1. ${name}のダイアログは画面より高くならない`);
  const src = read(path);
  const content = classOf(src, "DialogContent");
  check("ダイアログ全体が縦並び (flex flex-col)", ["flex", "flex-col"].every((c) => content.includes(c)), true);
  check("ダイアログ全体に、上の余白を引いた高さの上限 (スマホ)",
    content.includes("top-[8svh]") && content.includes("max-h-[calc(92svh-0.75rem)]"), true);
  check("同 (PC: 上の余白 5rem + 下の余白 1rem)",
    content.includes("sm:top-20") && content.includes("sm:max-h-[calc(100svh-6rem)]"), true);
  check("ヘッダーは縮めない", classOf(src, "DialogHeader").includes("shrink-0"), true);
  check("フッターは縮めない", classOf(src, "DialogFooter").includes("shrink-0"), true);
  // 本文 = overflow-y-auto の div。縮められる (min-h-0) こと・縮みを止めていないこと。
  const body = /<div\s+className="([^"]*\boverflow-y-auto\b[^"]*)"/.exec(src)?.[1]?.split(/\s+/) ?? [];
  check("本文は中を送れて、縮められる (overflow-y-auto + min-h-0)",
    [body.includes("overflow-y-auto"), body.includes("min-h-0")], [true, true]);
  check("本文の縮みを止めていない (shrink-0 / flex-none が無い)",
    body.some((c) => c === "shrink-0" || c === "flex-none" || c === "flex-shrink-0"), false);
}

console.log("2. 「URL を登録」のフォームは管理者にだけ出す");
{
  const src = read("src/components/portal/sheet-url-onboarding.tsx");
  check("canEdit を受け取る", /\bcanEdit,\n\}: \{[\s\S]{0,160}canEdit: boolean;/.test(src), true);
  const guard = src.indexOf("if (!canEdit) {");
  const form = src.indexOf("<Input");
  check("入力欄より前に、管理者でない人の分岐がある", guard > 0 && form > guard, true);
  const readOnly = guard < 0 ? "" : src.slice(guard, src.indexOf("\n  }\n", guard));
  check("その分岐は案内だけ (入力欄・保存のボタンを持たない)",
    [/m\.sheetOnboarding\.readOnly\(categoryName, label\)/.test(readOnly), /<Input|<Button|onSave/.test(readOnly)],
    [true, false]);
  for (const page of ["mitigation", "loot"]) {
    const p = read(`src/app/(portal)/category/[slug]/${page}/page.tsx`);
    check(`${page} のページが canEdit を渡す`,
      /<SheetUrlOnboarding\b[^>]*\bcanEdit=\{canEdit\}[^>]*\/>/.test(p), true);
  }
  const dict = read("src/lib/i18n/dict/content.ts");
  check("案内の文が日本語と英語の両方にある", (dict.match(/^    readOnly: \(/gm) ?? []).length, 2);

  const schedule = read("src/components/portal/schedule-onboarding.tsx");
  const gate = schedule.indexOf("if (!canEdit) {");
  const notice = gate < 0 ? "" : schedule.slice(gate, schedule.indexOf("\n  }\n", gate));
  check("スケジュール: 入力欄より前に分岐があり、案内だけを出す",
    [gate > 0 && schedule.indexOf("<Input") > gate, notice.includes("m.onboarding.readOnly"), /<Input|<Button|onSave/.test(notice)],
    [true, true, false]);
  check("スケジュール: TOP が、管理者かどうかを渡す",
    read("src/app/(portal)/page.tsx").includes("<ScheduleOnboarding canEdit={userIsAdmin(await getAuthorizedUserRoles())} />"), true);
  check("スケジュール: 案内の文が日本語と英語の両方にある",
    (read("src/lib/i18n/dict/core.ts").match(/^    readOnly:$/gm) ?? []).length, 2);
}

console.log("3. 404 のページ");
{
  check("存在しない URL 用とポータルの中用がある",
    [existsSync("src/app/not-found.tsx"), existsSync("src/app/(portal)/not-found.tsx")], [true, true]);
  const card = read("src/components/portal/not-found-card.tsx");
  check("どちらも同じ中身 (NotFoundCard) を出す",
    [/<NotFoundCard \/>/.test(read("src/app/not-found.tsx")), /<NotFoundCard \/>/.test(read("src/app/(portal)/not-found.tsx"))],
    [true, true]);
  check("画面側のスクリプトを増やさない (use client が無い)", /^["']use client["']/m.test(card), false);
  check("文言は辞書から読む",
    ["notFoundTitle", "notFoundText", "notFoundHome", "notFoundContents"].filter((k) => !card.includes(`m.app.${k}`)), []);
  check("戻るリンクが 2 つ (スケジュール・コンテンツの一覧)",
    [/<Link href="\/" /.test(card), /<Link href="\/category" /.test(card)], [true, true]);
  const core = read("src/lib/i18n/dict/core.ts");
  for (const k of ["notFoundTitle", "notFoundText", "notFoundHome", "notFoundContents"]) {
    check(`文言 ${k}: 日本語と英語の両方にある`, (core.match(new RegExp(`^    ${k}:`, "gm")) ?? []).length, 2);
  }
}

console.log("4. 未回答の名前の区切りは表示言語に合わせる");
{
  const src = read("src/components/portal/schedule/attendance-summary-chip.tsx");
  check("英語は「, 」・日本語は「、」", /summary\.unansweredNames\.join\(locale === "en" \? ", " : "、"\)/.test(src), true);
}

console.log("5. 文字だけの小さな押し場所は、タッチ端末で当たり判定を広げる");
{
  const layout = read("src/app/(portal)/category/[slug]/layout.tsx");
  const crumb = /<Link\s+href="\/category"[\s\S]*?className="([^"]*)"/.exec(layout)?.[1]?.split(/\s+/) ?? [];
  check("パンくずの Contents: tap-target と relative", ["tap-target", "relative"].every((c) => crumb.includes(c)), true);
  const footer = read("src/components/portal/link-card-footer.tsx");
  const at = footer.indexOf("onClick={() => setRead(!readState.read)}");
  const cls = at < 0 ? "" : (/"([^"]*inline-flex[^"]*)"/.exec(footer.slice(at, at + 600))?.[1] ?? "");
  check("「既読にする」: tap-target と relative", ["tap-target", "relative"].every((c) => cls.split(/\s+/).includes(c)), true);
}

console.log("6. 攻略リンクのタグの追加は、保存できてから欄を閉じる");
{
  const footer = read("src/components/portal/link-card-footer.tsx");
  const from = footer.indexOf("const addTag = (label: string) => {");
  const add = from < 0 ? "" : footer.slice(from, footer.indexOf("\n  };\n", from));
  /** 保存の結果を見て、失敗なら抜けた後に、文字を消して欄を閉じているか。 */
  const closesAfterSave = (body) => {
    const at = (s) => body.indexOf(s);
    const order = [
      at("await safeAction(addCategoryLinkTagAction(linkId, value))"),
      at("if (!result.ok) {"),
      at("return;\n      }"),
      at('setDraft("");'),
      at("setAdding(false);"),
    ];
    return order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1]));
  };
  check("送る前に閉じない・失敗したら閉じない", closesAfterSave(add), true);
  const early = add.replace("    startTransition(", '    setDraft("");\n    setAdding(false);\n    startTransition(');
  check("  └ 対照: 送る前に閉じる写しは落ちる", [early !== add, closesAfterSave(early)], [true, false]);
  check("保存を待つ間は、もう一度送れない・文字を変えられない",
    [/if \(!value \|\| pending\) return;/.test(add), /value=\{draft\}\n\s+readOnly=\{pending\}/.test(footer)], [true, true]);
}

console.log("7. 背景画像の位置は、決めていなければ中央");
{
  const load = async (source) => {
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText.replace(/^import \{ isProgressModel \} from [^;]+;$/m, "const isProgressModel = () => false;");
    return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
  };
  const source = read("src/lib/supabase/types.ts");
  const { clampPercent, rowToCategory } = await load(source);
  check("未設定 (null・undefined・空文字) と読めない値は 50",
    [null, undefined, "", "abc", NaN].map((v) => clampPercent(v)), [50, 50, 50, 50, 50]);
  check("0 は 0 のまま (わざと左上にできる)。範囲の外は端に寄せる",
    [0, "0", 100, -5, 130, 33.4].map((v) => clampPercent(v)), [0, 0, 100, 0, 100, 33]);
  const at = (mod, x, y) => {
    const c = mod.rowToCategory({ background_pos_x: x, background_pos_y: y });
    return [c.backgroundPosX, c.backgroundPosY];
  };
  check("DB の行から: 未設定は中央・片方だけ決めた行はもう片方が中央",
    [at({ rowToCategory }, null, null), at({ rowToCategory }, null, 20), at({ rowToCategory }, 0, 0)],
    [[50, 50], [50, 20], [0, 0]]);
  const old = source.replace('  if (v == null || v === "") return fallback;\n', "");
  check("  └ 対照: 未設定を先に外さない写しは左上になる", [old !== source, at(await load(old), null, null)], [true, [0, 0]]);
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
