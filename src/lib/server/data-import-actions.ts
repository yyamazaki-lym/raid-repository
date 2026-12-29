"use server";

import { assertAdminResult } from "./auth";
import { dbError } from "./db-error";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import {
  isRuntimeStateSettingKey,
  isSensitiveSettingKey,
} from "@/lib/data-export";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import { isSafeUrl } from "@/lib/url-safe";
import {
  IMPORT_BATCH_MAX_ROWS,
  classifyImportRows,
  countBadLogsUrls,
  importKeyColumns,
  keyString,
  rowsToWrite,
  settleAnalysisMemoRows,
  type ImportDiffCounts,
  type ImportRow,
} from "@/lib/data-import";

/**
 * 書き出したデータの取り込み直し (2026-10-05、監査 F-3 の残り)。admin のみ。
 *
 * ブラウザが書き出しのファイルを読み、表ごとに塊に分けて呼ぶ (作りは
 * `src/lib/data-import.ts`)。どちらも admin を確かめてから service role で
 * 動く — 表によっては policy を張っていない (ミス注釈・出席の実績など。
 * 読み書きは server だけが行う設計) ので、admin の cookie では書けない。
 *
 * ⚠ 上書き (ユーザー決定 A): 主キーが同じ行は上書き、無い行は足す。ファイルに
 * 無い行は消さない。日付メモは件数上限のトリガー (1 人 1 日付 10 件) が
 * 取り込みにも効くので、上限を超える日付の行は失敗として返る。
 */

/**
 * 1 回に受け取る行の数の上限。塊を分ける側 (`chunkRowsBySize`) と同じ値を使う
 * (2026-12-09 監査 RG-8。別々の値だと、分けた塊をここが断る)。
 */
const IMPORT_ROWS_MAX = IMPORT_BATCH_MAX_ROWS;
/** `in()` は値を URL に載せるので、確認の照会は小さく分ける。 */
const IN_CHUNK = 100;
/** 確認で DB から 1 回に読む行の数 (PostgREST の既定の上限と同じ)。 */
const DIFF_PAGE = 1000;
/** 確認の 1 回の照会で送るページの上限 (読み切れなければ失敗として返す)。 */
const DIFF_MAX_PAGES = 50;

type Fail = { ok: false; reason: string };

/**
 * リンクの行の URL 列が http(s) か。`url` は必須、`thumbnail_url` /
 * `logs_url` は空なら可 (列が無い行もそのまま通す)。
 */
function linkRowUrlsAreSafe(row: ImportRow): boolean {
  if (!isSafeUrl(typeof row.url === "string" ? row.url : null)) return false;
  for (const col of ["thumbnail_url", "logs_url"] as const) {
    const value = row[col];
    if (value == null || value === "") continue;
    if (typeof value !== "string" || !isSafeUrl(value)) return false;
  }
  return true;
}

function checkInput(
  part: unknown,
  table: unknown,
  rows: unknown,
  max: number,
): { ok: true; keyColumns: string[]; rows: ImportRow[] } | Fail {
  if (typeof part !== "string" || typeof table !== "string") {
    return { ok: false, reason: "取り込みの指定が不正です" };
  }
  const keyColumns = importKeyColumns(part, table);
  if (!keyColumns) return { ok: false, reason: "取り込めない表です" };
  if (!Array.isArray(rows) || rows.length > max) {
    return { ok: false, reason: "取り込みの指定が不正です" };
  }
  for (const r of rows) {
    if (typeof r !== "object" || r === null || Array.isArray(r)) {
      return { ok: false, reason: "取り込みの指定が不正です" };
    }
    for (const c of keyColumns) {
      const v = (r as ImportRow)[c];
      if (v === undefined || v === null) {
        return { ok: false, reason: "取り込みの指定が不正です" };
      }
    }
  }
  return { ok: true, keyColumns, rows: rows as ImportRow[] };
}

/**
 * 送られた行のうち、取り込みの対象になる行 (確認と取り込みで同じ絞り方をする)。
 *
 * - 手で作ったファイルに秘密になり得る設定キーが入っていても書かない
 * - 動いている仕組みの印 (送信済みの印・同期の排他・cron の結果) も書かない
 *   (2026-12-09。過去の値へ戻ると催促などがもう一度飛ぶ)
 *
 * 確認でも同じ行を外す (2026-12-14 監査 RG-9)。確認は中身を比べて件数を返すので、
 * 外さないと「この値は今の秘密と同じか」を件数から読めてしまう。
 */
function importableRows(table: string, rows: ImportRow[]): ImportRow[] {
  if (table !== "app_settings") return rows;
  return rows.filter((r) => {
    const key = String(r.key ?? "");
    return !isSensitiveSettingKey(key) && !isRuntimeStateSettingKey(key);
  });
}

/**
 * 確認: 送られた行を DB の今の行と突き合わせ、「追加 / 上書きで中身が変わる /
 * 中身が同じ」の件数を返す (2026-12-14 監査 RG-9)。書き込まない。
 *
 * 以前は主キーだけを受け取り、既にある数 (= 上書き) しか返さなかった。上書きの
 * うち何行の中身が実際に変わるのかが分からず、書き出した直後のファイル
 * (何も変わらない) と、古いファイル (今の値を巻き戻す) の区別が付かなかった。
 *
 * 行は取り込みと同じ塊 (`chunkRowsBySize`) で受け取り、比べ方は
 * `classifyImportRows` (`src/lib/data-import.ts`)。DB の行は返さない (件数だけ)。
 *
 * 主キーが複数の列の表は、先頭の列で絞って読むので、1 回の照会が PostgREST の
 * 既定の上限 (1000 行) を超えることがある。ページを送って読み切る (以前の確認は
 * 送っておらず、その分を「追加」に数えていた)。
 */
export async function compareImportRowsAction(input: {
  part: string;
  table: string;
  rows: ImportRow[];
}): Promise<({ ok: true } & ImportDiffCounts) | Fail> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const v = checkInput(input?.part, input?.table, input?.rows, IMPORT_ROWS_MAX);
  if (!v.ok) return v;
  const rows = importableRows(input.table, v.rows);
  if (rows.length === 0) return { ok: true, added: 0, changed: 0, same: 0 };

  const db = createSupabaseServiceRoleClient();
  const read = await readCurrentRows(db, input.table, rows, v.keyColumns);
  if (!read.ok) return { ok: false, reason: read.reason };
  const settled = await settleRows(db, input.table, rows, read.rows);
  if (!settled.ok) return settled;
  return { ok: true, ...classifyImportRows(settled.rows, read.rows, v.keyColumns) };
}

/**
 * そのまま上書きすると困る表の行を、今の DB に合わせる (確認と取り込みで共通)。
 *
 * - 分析メモ: 1 つの対象に公開中 1 件・承認待ち 1 件 (`settleAnalysisMemoRows`)
 * - 練習ログの通知の「前回どこまで」: 今の記録があれば、そちらを残す (2026-12-29)。
 *   過去の値へ戻すと、次の同期で初討伐とベスト更新がもう一度投稿される。無い行は足す
 *   (空の DB へ戻すときに、昔の討伐を初討伐として投稿しないため)
 */
async function settleRows(
  db: ReturnType<typeof createSupabaseServiceRoleClient>,
  table: string,
  rows: ImportRow[],
  current: readonly ImportRow[],
): Promise<{ ok: true; rows: ImportRow[] } | Fail> {
  if (table === "fflogs_notify_state") {
    const now = new Map(current.map((r) => [r.category_id, r]));
    return { ok: true, rows: rows.map((r) => now.get(r.category_id) ?? r) };
  }
  if (table !== "analysis_memos") return { ok: true, rows };
  const categoryIds = [...new Set(rows.map((r) => r.category_id))].filter((v) => typeof v === "string");
  const open: ImportRow[] = [];
  for (let i = 0; i < categoryIds.length; i += IN_CHUNK) {
    const ids = categoryIds.slice(i, i + IN_CHUNK);
    const got = await fetchAllPages<ImportRow>(async (from, to) =>
      db
        .from("analysis_memos")
        .select("id, category_id, kind, subject_key, status")
        .in("category_id", ids)
        .neq("status", "archived")
        .order("id", { ascending: true })
        .range(from, to),
    );
    if (got.error) return { ok: false, reason: dbError("取り込みの確認", got.error) };
    open.push(...got.rows);
  }
  return { ok: true, rows: settleAnalysisMemoRows(rows, current, open) };
}

/**
 * 送られた行と同じ主キーの、DB の今の行を読む (確認と取り込みで共通)。
 *
 * 主キーの先頭の列で絞り、主キーの全部の列で並べてページを送る。読み切れない
 * (ページの上限を超えた) ときは `tooMany` を付けた失敗で返す — 確認は失敗として
 * 見せ、取り込みは「比べずに全部書く」へ倒す。
 */
async function readCurrentRows(
  db: ReturnType<typeof createSupabaseServiceRoleClient>,
  table: string,
  rows: readonly ImportRow[],
  keyColumns: readonly string[],
): Promise<{ ok: true; rows: ImportRow[] } | (Fail & { tooMany?: true })> {
  const first = keyColumns[0]!;
  const firstValues = [...new Set(rows.map((r) => r[first]))];
  const wanted = new Set(rows.map((r) => keyString(r, keyColumns)));
  const current: ImportRow[] = [];
  for (let i = 0; i < firstValues.length; i += IN_CHUNK) {
    const slice = firstValues.slice(i, i + IN_CHUNK) as never[];
    for (let page = 0; ; page += 1) {
      if (page >= DIFF_MAX_PAGES) {
        return { ok: false, reason: "取り込みの確認で読む行が多すぎます", tooMany: true };
      }
      let query = db.from(table).select("*").in(first, slice);
      for (const column of keyColumns) {
        query = query.order(column, { ascending: true });
      }
      const { data, error } = await query.range(
        page * DIFF_PAGE,
        page * DIFF_PAGE + DIFF_PAGE - 1,
      );
      if (error) return { ok: false, reason: dbError("取り込みの確認", error) };
      const got = (data ?? []) as unknown as ImportRow[];
      for (const row of got) {
        if (wanted.has(keyString(row, keyColumns))) current.push(row);
      }
      if (got.length < DIFF_PAGE) break;
    }
  }
  return { ok: true, rows: current };
}

/**
 * 取り込み: 1 塊を主キーで upsert する (同じキーは上書き、無い行は足す)。
 * 書いた行の数を返す。参照先が無い (外部キー違反) などで塊ごと失敗したら
 * その理由を返す (呼び出し側は次の塊へ進み、最後にまとめて見せる)。
 *
 * 2026-12-15: **DB の今の行と中身が同じ行は書かない** (`unchanged` に数えて返す)。
 * 以前は同じ行もそのまま上書きしていた。値は変わらないが、`updated_at` は
 * トリガーが今の時刻で上書きし、1 回の upsert の行は全部同じ時刻になる。
 * `updated_at` を並びの決め手にしている所 (レポートに紐づく動画の「動画 1 / 2」)
 * では、書き出した直後のファイルを取り込み直しただけで決め手が消えていた。
 * 比べ方は確認と同じ (`importRowDiffers`。`updated_at` は比べない)。
 *
 * 今の行を読み切れない (主キーの先頭の列で絞ると 5 万行を超える) ときは、
 * 比べずに全部を書く (以前の動き。取り込みを止めない)。読み取りが失敗した
 * ときは、その塊を失敗として返す (書かない)。
 */
export async function applyImportBatchAction(input: {
  part: string;
  table: string;
  rows: ImportRow[];
}): Promise<{ ok: true; written: number; unchanged: number } | Fail> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const v = checkInput(input?.part, input?.table, input?.rows, IMPORT_ROWS_MAX);
  if (!v.ok) return v;
  const rows = importableRows(input.table, v.rows);
  if (rows.length === 0) return { ok: true, written: 0, unchanged: 0 };
  // 2026-10-07 セキュリティ精査: リンクの URL は画面で href / src になるので、
  // 通常の登録 (Server Action の isSafeUrl) と同じく http(s) に限る。取り込みは
  // service role で列をそのまま書くため、この確かめを迂回していた。
  if (input.table === "category_links") {
    const bad = rows.filter((r) => !linkRowUrlsAreSafe(r)).length;
    if (bad > 0) {
      return {
        ok: false,
        reason: `http(s) でない URL を含むリンクが ${bad} 行あります (この塊は取り込みませんでした)`,
      };
    }
  }
  // 2026-12-10: FFLogs のレポートの URL の列 (動画の Logs URL・日程のログ) は、
  // 画面からの保存と同じく http(s) と長さの上限を確かめる。動画の Logs URL は
  // 上で http(s) だけ見ていて長さを見ず、日程のログの URL はどちらも見て
  // いなかった (長い URL は UNIQUE の索引の 1 行の上限に当たり、塊ごと原因の
  // 分からない失敗になる)。
  const badLogs = countBadLogsUrls(input.table, rows);
  if (badLogs.unsafe > 0 || badLogs.tooLong > 0) {
    const unsafe = badLogs.unsafe;
    const tooLong = badLogs.tooLong;
    return {
      ok: false,
      reason: `FFLogs の URL が http(s) でない行が ${unsafe} 行、長すぎる行が ${tooLong} 行あります (この塊は取り込みませんでした)`,
    };
  }

  const db = createSupabaseServiceRoleClient();
  const read = await readCurrentRows(db, input.table, rows, v.keyColumns);
  if (!read.ok && !read.tooMany) return { ok: false, reason: read.reason };
  const settled = read.ok ? await settleRows(db, input.table, rows, read.rows) : null;
  if (settled && !settled.ok) return settled;
  const toWrite = read.ok && settled
    ? rowsToWrite(settled.rows, read.rows, v.keyColumns)
    : rows;
  const unchanged = rows.length - toWrite.length;
  if (toWrite.length === 0) return { ok: true, written: 0, unchanged };
  const { data, error } = await db
    .from(input.table)
    .upsert(toWrite, { onConflict: v.keyColumns.join(","), ignoreDuplicates: false })
    .select(v.keyColumns.join(","));
  if (error) return { ok: false, reason: dbError("取り込み", error) };
  return { ok: true, written: data?.length ?? 0, unchanged };
}
