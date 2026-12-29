/**
 * 書き出したデータの取り込み直し (2026-10-05、監査 F-3 の残り、純モジュール)。
 *
 * `/api/admin/export` が書き出した JSON (`data-export.ts`) を、設定画面から
 * 本番の DB に書き戻す。ユーザー決定 (2026-10-05):
 *
 * - **上書き (A)**: ファイルの行を主キーで照合し、同じキーは上書き、無い行は
 *   足す。**ファイルに無い行は消さない**
 * - **確認画面あり**: 書き込む前に、表ごとに「追加 / 上書き」の件数を見せる
 *
 * ## 作り
 *
 * ブラウザがファイルを読み (`parseExportFile`)、表ごとに 1MB 未満の塊に分けて
 * Server Action に送る (`chunkRowsBySize`。Server Action の受け取りの既定上限が
 * 1MB)。確認も取り込みも同じ塊で送る。確認は DB の今の行と中身を比べて
 * 「追加 / 上書きで中身が変わる / 中身が同じ」を数え (`classifyImportRows`。
 * 2026-12-14 監査 RG-9 — 以前は主キーの重なりしか見せなかった)、取り込みは
 * 塊ごとに upsert する (`src/lib/server/data-import-actions.ts`)。
 *
 * ## 書き戻さないもの
 *
 * - `secrets` 表 (書き出しにも含まれない)
 * - `app_settings` の秘密になり得るキー (`isSensitiveSettingKey`)。手で作った
 *   ファイルに入っていても飛ばす
 * - `app_settings` の、動いている仕組みの印 (`isRuntimeStateSettingKey`。
 *   送信済みの印・同期の排他・cron の結果)。過去の値へ戻すと催促などが
 *   もう一度飛ぶ
 * - その種類に含まれない表 (ファイルの `part` と表の組が書き出しと一致しない行)
 *
 * `@/` を import しない (`scripts/check-data-import.mjs` が tsc で動かす)。
 */
import {
  EXPORT_FORMAT,
  EXPORT_PARTS,
  EXPORT_VERSION,
  isRuntimeStateSettingKey,
  isSensitiveSettingKey,
  type ExportPart,
} from "./data-export";
import { LOGS_URL_MAX } from "./text-limits";
import { isSafeUrl } from "./url-safe";

/** 1 回の Server Action で送る行の上限 (UTF-8 のバイト数)。既定上限 1MB に余裕を残す。 */
export const IMPORT_BATCH_MAX_BYTES = 700_000;
/**
 * 1 回の Server Action で送る行の数の上限 (2026-12-09 監査 RG-8)。
 *
 * サーバー (`applyImportBatchAction`) はこの数を超える塊を断る。以前は塊を
 * バイト数だけで分けていたので、1 行が小さい表 (既読の記録など、1 行 130
 * バイトほど) では 1 塊が 5000 行を超え、その表の取り込みは必ず
 * 「取り込みの指定が不正です」で失敗した。分ける側と断る側が同じ値を使う。
 */
export const IMPORT_BATCH_MAX_ROWS = 5000;

/**
 * 取り込む順番の案内。表どうしの参照 (外部キー) があるので、参照される側から
 * 入れる。種類の中の表は `EXPORT_PARTS` の並び (参照される側が先) で入れる。
 */
export const IMPORT_PART_ORDER: ReadonlyArray<ExportPart["id"]> = [
  "settings",
  "content",
  "schedule",
  "loot",
  "logs",
  "fights",
];

export type ImportRow = Record<string, unknown>;

export type ParsedImportTable = {
  table: string;
  /** upsert の照合と既存の数えに使う主キー (書き出しの並びと同じ列)。 */
  keyColumns: string[];
  rows: ImportRow[];
  /** 飛ばした行 (秘密になり得る設定キー・主キーが欠けた行・オブジェクトでない行)。 */
  skipped: number;
};

export type ParsedImport = {
  part: ExportPart["id"];
  exportedAt: string | null;
  tables: ParsedImportTable[];
  /** 書き出しのときに失敗していた表 (ファイルの `errors`)。 */
  exportErrors: string[];
  /** ファイルにあったが、この種類に含まれないので読まなかった表。 */
  ignoredTables: string[];
};

/** 表の主キー (知らない種類・この種類に含まれない表は null)。外から来た値をそのまま渡せる。 */
export function importKeyColumns(part: string, table: string): string[] | null {
  const p = EXPORT_PARTS.find((x) => x.id === part);
  const t = p?.tables.find((x) => x.table === table);
  return t ? [...t.order] : null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 書き出しのファイルを読む。形が違う・別のアプリの JSON・知らない種類は
 * 理由つきで弾く。表は **その種類の並び** に並べ直して返す (参照される側が先)。
 */
export function parseExportFile(
  data: unknown,
): { ok: true; value: ParsedImport } | { ok: false; reason: "format" | "version" | "part" } {
  if (!isPlainObject(data) || data.format !== EXPORT_FORMAT) {
    return { ok: false, reason: "format" };
  }
  if (data.version !== EXPORT_VERSION) return { ok: false, reason: "version" };
  const part = EXPORT_PARTS.find((p) => p.id === data.part);
  if (!part) return { ok: false, reason: "part" };
  const tablesIn = isPlainObject(data.tables) ? data.tables : {};
  const known = new Set(part.tables.map((t) => t.table));
  const tables: ParsedImportTable[] = [];
  for (const t of part.tables) {
    const raw = tablesIn[t.table];
    if (!Array.isArray(raw)) continue;
    const rows: ImportRow[] = [];
    let skipped = 0;
    for (const r of raw) {
      if (!isPlainObject(r)) {
        skipped += 1;
        continue;
      }
      if (t.order.some((c) => r[c] === undefined || r[c] === null)) {
        skipped += 1;
        continue;
      }
      if (t.table === "app_settings" && isSensitiveSettingKey(String(r.key ?? ""))) {
        skipped += 1;
        continue;
      }
      // 動いている仕組みの印 (送信済みの印・同期の排他・cron の結果) は
      // 過去の値へ戻さない (`isRuntimeStateSettingKey`)。
      if (t.table === "app_settings" && isRuntimeStateSettingKey(String(r.key ?? ""))) {
        skipped += 1;
        continue;
      }
      rows.push(r);
    }
    tables.push({ table: t.table, keyColumns: [...t.order], rows, skipped });
  }
  const errorsIn = Array.isArray(data.errors) ? data.errors : [];
  return {
    ok: true,
    value: {
      part: part.id,
      exportedAt: typeof data.exportedAt === "string" ? data.exportedAt : null,
      tables,
      exportErrors: errorsIn
        .map((e) => (isPlainObject(e) && typeof e.table === "string" ? e.table : null))
        .filter((t): t is string => t !== null),
      ignoredTables: Object.keys(tablesIn).filter((k) => !known.has(k)),
    },
  };
}

/**
 * FFLogs のレポートの URL が入る列 (2026-12-10)。`required` は、空のままでは
 * 入れられない列 (日程のログの `url` は NOT NULL で、画面のリンクの href になる)。
 *
 * 画面からの保存 (Server Action 4 本) は http(s) と長さの上限 (`LOGS_URL_MAX`)
 * を確かめるが、取り込みは service role で列をそのまま書くので、どちらも
 * 通っていなかった。動画の Logs URL は http(s) だけ見ていて長さを見ず、日程の
 * ログの URL は何も見ていなかった。
 */
const IMPORT_LOGS_URL_COLUMNS: ReadonlyMap<string, { column: string; required: boolean }> =
  new Map([
    ["category_links", { column: "logs_url", required: false }],
    ["schedule_past_session_logs", { column: "url", required: true }],
    ["native_schedule_session_logs", { column: "url", required: true }],
  ]);

/**
 * 取り込む行のうち、FFLogs のレポートの URL が http(s) でない行と、上限
 * (`LOGS_URL_MAX`) を超える行を数える。対象の列が無い表は 0 / 0。
 *
 * 長さは画面からの保存 (`textLengthError`) と同じ数え方 (`String#length`)。
 */
export function countBadLogsUrls(
  table: string,
  rows: readonly ImportRow[],
): { unsafe: number; tooLong: number } {
  const target = IMPORT_LOGS_URL_COLUMNS.get(table);
  let unsafe = 0;
  let tooLong = 0;
  if (!target) return { unsafe, tooLong };
  for (const r of rows) {
    const value = r[target.column];
    if (value == null || value === "") {
      if (target.required) unsafe += 1;
      continue;
    }
    if (typeof value !== "string" || !isSafeUrl(value)) unsafe += 1;
    else if (value.length > LOGS_URL_MAX) tooLong += 1;
  }
  return { unsafe, tooLong };
}

/** 主キーの値を比べられる 1 本の文字列にする。 */
export function keyString(row: ImportRow, keyColumns: readonly string[]): string {
  return JSON.stringify(keyColumns.map((c) => row[c] ?? null));
}

/**
 * 確認で比べない列 (2026-12-14 監査 RG-9)。
 *
 * `updated_at` は、取り込める表では必ず BEFORE UPDATE のトリガー
 * (`set_updated_at`) が今の時刻で上書きする (`scripts/check-data-import.mjs` が
 * schema と突き合わせる)。ファイルの値は上書きでは入らず、取り込み直すたびに
 * 変わるので、比べると「前に取り込んだ行が全部『変わる』」と出てしまう。
 */
export const IMPORT_DIFF_IGNORED_COLUMNS: ReadonlySet<string> = new Set(["updated_at"]);

/**
 * 値を、オブジェクトのキーの並びに左右されない 1 本の文字列にする。jsonb の列は
 * DB がキーを並べ直して返すので、`JSON.stringify` のままだと同じ値が違って見える。
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * ファイルの行を上書きすると、DB の行の中身が変わるか。
 *
 * 比べるのは **ファイルの行にある列だけ** (upsert はファイルに無い列に触らない)。
 * DB の行に無い列がファイルにあれば「変わる」にする (その列は upsert で失敗する
 * ので、少なくとも「同じ」とは言わない)。値は書き出しと同じ経路 (PostgREST の
 * JSON) で読んだもの同士を、表記のまま比べる — 手で書き換えたファイルで時刻の
 * 表記だけが違う場合は「変わる」に数える (少なく見せる側には倒さない)。
 */
export function importRowDiffers(fileRow: ImportRow, dbRow: ImportRow): boolean {
  for (const column of Object.keys(fileRow)) {
    if (IMPORT_DIFF_IGNORED_COLUMNS.has(column)) continue;
    if (!Object.prototype.hasOwnProperty.call(dbRow, column)) return true;
    if (canonicalJson(fileRow[column]) !== canonicalJson(dbRow[column])) return true;
  }
  return false;
}

/** 確認の件数。`added` = DB に無い行、`changed` = 上書きで中身が変わる行、`same` = 中身が同じ行。 */
export type ImportDiffCounts = { added: number; changed: number; same: number };

/**
 * ファイルの行を、DB から読んだ同じ主キーの行と突き合わせて 3 つに分ける。
 * `dbRows` は、ファイルの行の主キーを含む範囲で読んだ行 (余分な行が混ざって
 * いてよい)。
 */
export function classifyImportRows(
  fileRows: readonly ImportRow[],
  dbRows: readonly ImportRow[],
  keyColumns: readonly string[],
): ImportDiffCounts {
  const byKey = new Map<string, ImportRow>();
  for (const r of dbRows) byKey.set(keyString(r, keyColumns), r);
  const out: ImportDiffCounts = { added: 0, changed: 0, same: 0 };
  for (const r of fileRows) {
    const current = byKey.get(keyString(r, keyColumns));
    if (!current) out.added += 1;
    else if (importRowDiffers(r, current)) out.changed += 1;
    else out.same += 1;
  }
  return out;
}

/**
 * 取り込みで実際に書く行 (2026-12-15)。DB に無い行と、上書きで中身が変わる行。
 * 中身が同じ行は外す — 書いても値は変わらず、`updated_at` だけが今の時刻に
 * そろってしまう (`applyImportBatchAction` の注記)。分け方は確認
 * (`classifyImportRows`) と同じ関数を通すので、「変わる + 追加」の件数と
 * 書く行の数は一致する。ファイルの中の並びは保つ。
 */
export function rowsToWrite(
  fileRows: readonly ImportRow[],
  dbRows: readonly ImportRow[],
  keyColumns: readonly string[],
): ImportRow[] {
  const byKey = new Map<string, ImportRow>();
  for (const r of dbRows) byKey.set(keyString(r, keyColumns), r);
  return fileRows.filter((r) => {
    const current = byKey.get(keyString(r, keyColumns));
    return !current || importRowDiffers(r, current);
  });
}

/**
 * 分析メモ (`analysis_memos`) の行を、「1 つの対象に、公開中は 1 件・承認待ちは 1 件」に
 * 合わせる (2026-12-29)。ほかの表には使わない。
 *
 * 書き出した後に同じ日・週の分析が新しい版に替わっていると、ファイルの前の版は
 * 「公開中」のまま。そのまま書くと DB の unique 索引に当たり、主キーの照合では
 * 拾えないので、その塊 (分析メモはほぼ全部が 1 塊) が 1 行も入らなかった。
 * **いま公開中・承認待ちの分析を優先する**:
 *
 * - 同じ対象に別の公開中 (承認待ち) があるとき: DB にある行は今のまま。DB に無い行は
 *   「新しい版に置き換わったもの」として足す
 * - もう公開・却下・取り下げをした分析は、承認待ちに戻さない (今のまま)
 *
 * 「今のまま」は DB の行をそのまま返す (中身が同じ行に数えられ、書かれない)。
 * `sameKey` は同じ主キーの今の行、`open` は同じコンテンツの公開中と承認待ちの行。
 */
export function settleAnalysisMemoRows(
  fileRows: readonly ImportRow[],
  sameKey: readonly ImportRow[],
  open: readonly ImportRow[],
): ImportRow[] {
  const slotOf = (r: ImportRow) => keyString(r, ["category_id", "kind", "subject_key", "status"]);
  const currentById = new Map(sameKey.map((r) => [r.id, r]));
  const holderOf = new Map(open.map((r) => [slotOf(r), r.id]));
  return fileRows.map((r) => {
    if (r.status !== "approved" && r.status !== "draft") return r;
    const current = currentById.get(r.id);
    if (r.status === "draft" && current && current.status !== "draft") return current;
    const holder = holderOf.get(slotOf(r));
    if (holder === undefined || holder === r.id) return r;
    return current ?? { ...r, status: "archived", archived_reason: "replaced" };
  });
}

/**
 * 行を、JSON にしたときのバイト数が `maxBytes` を超えず、行の数が `maxRows`
 * を超えない塊に分ける。1 行だけでバイト数の上限を超える行は、その 1 行で
 * 1 塊にする (送ってみて、Server Action の上限で失敗したらその塊の失敗として
 * 見せる)。
 */
export function chunkRowsBySize<T>(
  rows: readonly T[],
  maxBytes: number = IMPORT_BATCH_MAX_BYTES,
  maxRows: number = IMPORT_BATCH_MAX_ROWS,
): T[][] {
  const enc = new TextEncoder();
  const out: T[][] = [];
  let cur: T[] = [];
  let size = 2; // "[]"
  for (const r of rows) {
    const n = enc.encode(JSON.stringify(r)).length + 1; // 区切りの ","
    if (cur.length > 0 && (size + n > maxBytes || cur.length >= maxRows)) {
      out.push(cur);
      cur = [];
      size = 2;
    }
    cur.push(r);
    size += n;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}
