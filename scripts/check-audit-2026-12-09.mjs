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

if (failures > 0) {
  console.log(`\n${failures} 件の検査が失敗しました`);
  process.exitCode = 1;
} else {
  console.log("\nすべて通りました");
}
