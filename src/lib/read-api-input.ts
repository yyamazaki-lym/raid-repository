/**
 * 外部連携 (REST `/api/v1/*` と MCP `/api/mcp`) の入力の読み取り (2026-12-23)。
 *
 * 絞り込みの値が読めないときは、絞り込みを外さずに断る。以前は `2026/12/20` の
 * ように形が違う日付を「指定なし」と同じに扱い、全期間の数字を、頼まれた期間の
 * 数字のように返していた (外の AI は違いに気付けない)。
 *
 * REST は 400、MCP は -32602 (引数の誤り) で返す (呼ぶ側が `ReadApiInputError` を
 * 見分ける)。
 *
 * 2026-12-29: 件数・ページの位置・お気に入り・種類も同じ決まりにした。**空 (`limit=`) は
 * 指定なし、読めない値は断る**。以前は `limit=&offset=` が 1 件だけ、MCP の
 * `offset: "50"` が先頭のページ、`favorite=yes` が絞り込みなしになっていた。
 */

/** 呼ぶ側の入力の誤り。`message` はそのまま応答に出す (英語)。 */
export class ReadApiInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReadApiInputError";
  }
}

/** キーに範囲が足りない (口そのものは通るが、頼まれた中身は返せない)。REST は 403。 */
export class ReadApiScopeError extends Error {
  constructor(scope: string) {
    super(`scope ${scope} required`);
    this.name = "ReadApiScopeError";
  }
}

export type PageParams = { limit: number; offset: number };

/** 件数とページの位置を範囲に収める (範囲の外は、いちばん近い値にする)。 */
const pageOf = (limit: number, offset: number): PageParams => ({
  limit: Math.min(200, Math.max(1, Math.floor(limit))),
  offset: Math.max(0, Math.floor(offset)),
});

/** REST の引数の数。指定が無い (null・空文字) ときは `fallback`、読めなければ断る。 */
export function numberParam(params: URLSearchParams, name: string, fallback: number): number {
  const raw = params.get(name)?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new ReadApiInputError(`${name} must be a number`);
  return n;
}

export function parsePageParams(params: URLSearchParams): PageParams {
  return pageOf(numberParam(params, "limit", 50), numberParam(params, "offset", 0));
}

/** REST の引数の真偽 (`true` / `1` / `false` / `0`)。指定が無いときは null。 */
export function booleanParam(params: URLSearchParams, name: string): boolean | null {
  const raw = params.get(name)?.trim().toLowerCase();
  if (!raw) return null;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new ReadApiInputError(`${name} must be true or false`);
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * `YYYY-MM-DD` の日付。指定が無い (null・空文字) ときは null。形が違う・実在しない
 * 日付 (2026-02-30) は `ReadApiInputError`。
 */
export function validDate(value: string | null, name = "date"): string | null {
  if (value === null || value === "") return null;
  const m = DATE_RE.exec(value);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d) return value;
  }
  throw new ReadApiInputError(`${name} must be an existing date in YYYY-MM-DD format`);
}

/**
 * MCP の引数の文字列。指定が無い (undefined・null・空文字) ときは null。文字列で
 * ない値 (`20261220` など) は、絞り込みを外さずに断る。
 */
export function stringArg(args: Record<string, unknown>, name: string): string | null {
  const v = args[name];
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") throw new ReadApiInputError(`${name} must be a string`);
  return v;
}

/** MCP の引数の数。指定が無いときは `fallback`、数でない値は断る。 */
export function numberArg(args: Record<string, unknown>, name: string, fallback: number): number {
  const v = args[name];
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new ReadApiInputError(`${name} must be a number`);
  }
  return v;
}

/** MCP の引数の件数とページの位置 (`parsePageParams` と同じ範囲)。 */
export function pageArgs(args: Record<string, unknown>): PageParams {
  return pageOf(numberArg(args, "limit", 50), numberArg(args, "offset", 0));
}

/** MCP の引数の真偽。指定が無いときは null、真偽でない値は断る。 */
export function booleanArg(args: Record<string, unknown>, name: string): boolean | null {
  const v = args[name];
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "boolean") throw new ReadApiInputError(`${name} must be a boolean`);
  return v;
}

/** MCP の引数の日付 (`validDate` と同じ決まり)。 */
export function dateArg(args: Record<string, unknown>, name: string): string | null {
  return validDate(stringArg(args, name), name);
}
