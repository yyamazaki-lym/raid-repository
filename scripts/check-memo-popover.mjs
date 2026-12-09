/**
 * 日付メモの popover の修正 (2026-12-08 監査 RC-1 / RC-2 / RC-4 ほか) の検査。
 * 実行: `node scripts/check-memo-popover.mjs`
 *
 *   1. RC-1: FFLogs URL 欄は sync の admin にだけ出す。native の行
 *      (`native_schedule_session_logs`) を同期式の Server Action
 *      (`deleteSessionLogsUrl` / `addSessionLogsUrl`) で触らない。
 *      mode は必須 prop で、2 か所の呼び出しが渡している
 *   2. RC-2: URL の削除は useConfirm で確かめてから。追加は形を事前に確かめる
 *   3. RC-4: 書きかけ・編集中・確認中は外側タップ / Escape で閉じない (`locked`)。
 *      削除確認の Escape は親 popover まで届かない。native のメンバーコメントは
 *      開き直しても下書きを消さない
 *   4. 20px のアイコンボタンに tap-target。編集と削除の間隔を空ける
 *   5. URL 欄は Enter で追加する (IME の確定の Enter は除く)
 *
 * どれもソースの形を見る構造検査 (他の check-*.mjs と同じ方式)。
 */
import { readFileSync } from "node:fs";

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

// CRLF (autocrlf・マージ結果) でも同じに読めるよう改行を揃える。
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

const POPOVER = "src/components/portal/session-memo-popover.tsx";
const MODAL = "src/components/portal/schedule/session-memo-delete-modal.tsx";
const NATIVE_COMMENT =
  "src/components/portal/native-schedule/native-member-comment-popover.tsx";
const popover = read(POPOVER);

/** `const name = async (...) => { ... };` の本体を返す (無ければ "")。 */
function arrowBody(src, name) {
  const at = src.indexOf(`const ${name} = async`);
  if (at < 0) return "";
  const end = src.indexOf("\n  };\n", at);
  return end < 0 ? "" : src.slice(at, end);
}

/** `<Tag` の開きタグ (最初の `>` 単独行まで) を返す。 */
function openingTags(src, tag) {
  const out = [];
  let at = src.indexOf(`<${tag}\n`);
  while (at >= 0) {
    const end = src.indexOf(">\n", at);
    out.push(src.slice(at, end));
    at = src.indexOf(`<${tag}\n`, end);
  }
  return out;
}

console.log("1. RC-1 FFLogs URL 欄は sync の admin だけ");
{
  check("mode は必須 prop (既定値で sync に倒れない)",
    /\n  mode: ScheduleSourceMode;\n/.test(popover), true);
  check("MemoList へ sync かつ admin のときだけ編集可を渡す",
    /logsEditable=\{mode === "sync" && viewerIsAdmin\}/.test(popover), true);
  const gateAt = popover.indexOf("{logsEditable && (");
  const gateEnd = gateAt < 0 ? -1 : popover.indexOf("\n      )}\n", gateAt);
  const gated = gateAt < 0 || gateEnd < 0 ? "" : popover.slice(gateAt, gateEnd);
  check("URL の一覧 (削除ボタン) は logsEditable の内側",
    gated.includes("handleDeleteLogs(entry.id)"), true);
  check("URL の入力欄は logsEditable の内側",
    gated.includes('aria-label="FFLogs URL"'), true);
  check("削除ボタン・入力欄は他の場所に無い",
    [
      popover.split("handleDeleteLogs(entry.id)").length - 1,
      popover.split('aria-label="FFLogs URL"').length - 1,
    ],
    [1, 1]);
  for (const [file, label] of [
    ["src/components/portal/schedule-list.tsx", "詳細表"],
    ["src/components/portal/schedule-past-simple.tsx", "過去の日付チップ"],
  ]) {
    const tags = openingTags(read(file), "SessionMemoPopover");
    check(`${label}の SessionMemoPopover は mode を渡す`,
      tags.length > 0 && tags.every((t) => /\bmode=\{mode\}/.test(t)), true);
  }
  check("過去の日付チップへ schedule-page-body が mode を渡す",
    // 開きタグの中だけを見る (`[^>]`)。`[\s\S]` だと後ろの <ScheduleList> の
    // mode={mode} まで届いて、渡し忘れでも通ってしまう。
    /<SchedulePastSimple\b[^>]*\bmode=\{mode\}[^>]*\/>/.test(
      read("src/components/portal/schedule-page-body.tsx"),
    ), true);
}

console.log("2. RC-2 削除の確認と追加の事前チェック");
{
  check("useConfirm を使う", /const confirm = useConfirm\(\);/.test(popover), true);
  const del = arrowBody(popover, "handleDeleteLogs");
  const confirmAt = del.indexOf("await confirm(");
  const okAt = del.indexOf("if (!ok) return;");
  const callAt = del.indexOf("deleteSessionLogsUrl(");
  check("削除は確認 → 中止なら戻る → server の順",
    confirmAt > 0 && okAt > confirmAt && callAt > okAt, true);
  const add = arrowBody(popover, "handleAddLogs");
  const addCall = add.indexOf("addSessionLogsUrl(");
  const httpAt = add.indexOf("HTTP_RE.test(value)");
  // 2026-12-09 監査 RF-3: レポートの URL かどうかは、画面もサーバーも
  // `parseFflogsReportCode` で見る (以前はどちらも「文字列に
  // fflogs.com/reports/ を含むか」だけで、別のサイトの URL も通った)。
  const reportAt = add.indexOf("parseFflogsReportCode(value) === null");
  check("追加は http(s) とレポート URL を確かめてから server へ",
    httpAt > 0 && reportAt > 0 && addCall > httpAt && addCall > reportAt, true);
  const serverActions = readFileSync("src/lib/server/categories-actions.ts", "utf8");
  check("事前チェックの条件は server と同じ",
    popover.includes("const HTTP_RE = /^https?:\\/\\//i;") &&
      !popover.includes("FFLOGS_REPORT_RE") &&
      serverActions.split("if (parseFflogsReportCode(t) === null)").length - 1 === 2,
    true);
}

console.log("3. RC-4 下書きを失わない");
{
  const hook = popover.match(/useDismissablePopup\(\{[\s\S]*?\}\);/)?.[0] ?? "";
  check("useDismissablePopup に locked を渡す", /\n\s*locked,?\n/.test(hook), true);
  const lockExpr = popover.match(/const locked =([\s\S]*?);\n/)?.[1] ?? "";
  check("lock の条件: 編集中 / 書きかけ / URL 入力中 / 削除確認中",
    [
      /editingId !== null/.test(lockExpr),
      /draftBody\.trim\(\)\.length > 0/.test(lockExpr),
      /newLogsInput\.trim\(\)\.length > 0/.test(lockExpr),
      /pendingDelete !== null/.test(lockExpr),
      /confirmingLogs/.test(lockExpr),
    ],
    [true, true, true, true, true]);
  check("lock は親へ通知し、外れたら戻す",
    /onLockedChange\(locked\);/.test(popover) &&
      /useEffect\(\(\) => \(\) => onLockedChange\(false\), \[onLockedChange\]\);/.test(popover),
    true);

  const modal = read(MODAL);
  check("削除確認の Escape は伝播を止める",
    /if \(e\.key === "Escape"\) \{\s*e\.stopPropagation\(\);\s*onCancel\(\);/.test(modal), true);
  check("削除確認の keydown は window の capture 段 (document の listener より先)",
    /window\.addEventListener\("keydown", onKey, \{ capture: true \}\)/.test(modal) &&
      !/document\.addEventListener\("keydown"/.test(modal),
    true);

  const native = read(NATIVE_COMMENT);
  check("メンバーコメントは開くたびに下書きを保存済みの値へ戻さない",
    /useEffect\(\(\) => \{\s*if \(open\) \{\s*setDraft\(/.test(native), false);
  check("下書きを戻すのは空のときと保存済みの値が変わったときだけ",
    /if \(draft\.trim\(\) === ""\) setDraft\(currentComment \?\? ""\);/.test(native) &&
      /if \(currentComment !== prevComment\) \{\s*setPrevComment\(currentComment\);\s*setDraft\(currentComment \?\? ""\);/.test(native),
    true);
}

console.log("4. 20px のアイコンボタンに tap-target");
{
  for (const [file, src] of [
    [POPOVER, popover],
    [NATIVE_COMMENT, read(NATIVE_COMMENT)],
  ]) {
    const lines = src.split("\n");
    const small = [];
    const missing = [];
    lines.forEach((line, i) => {
      // className の文字列で h-5 を持つもの (= 20px のボタン / リンク)。
      if (!/"[^"]*\binline-flex\b[^"]*\bh-5\b[^"]*"/.test(line)) return;
      small.push(i + 1);
      if (!/\btap-target relative\b/.test(line)) missing.push(`${file}:${i + 1}`);
    });
    check(`${file} の 20px 要素 (${small.length} 個) はすべて tap-target relative`,
      small.length > 0 && missing.length === 0 ? [] : missing.length ? missing : ["0 個"],
      []);
  }
  check("編集と削除の間隔は gap-3 (広げた当たり判定がほぼ重ならない)",
    /<span className="flex shrink-0 items-center gap-3 opacity-60/.test(popover), true);
}

console.log("5. URL 欄は Enter で追加 (IME の確定は除く)");
{
  const input = popover.match(/<input\n\s*value=\{newLogsInput\}[\s\S]*?\/>/)?.[0] ?? "";
  check("Enter で handleAddLogs",
    /if \(e\.key !== "Enter"\) return;/.test(input) && /void handleAddLogs\(\)/.test(input), true);
  check("変換中 (isComposing / keyCode 229) は除く",
    /e\.nativeEvent\.isComposing \|\| e\.keyCode === 229\) return;/.test(input), true);
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
