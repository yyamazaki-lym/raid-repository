/**
 * 外部連携 (REST `/api/v1/*` と MCP `/api/mcp`) の入力の読み取り (2026-12-23)。
 *
 * 絞り込みの値が読めないときは、絞り込みを外さずに断る。以前は `2026/12/20` の
 * ように形が違う日付を「指定なし」と同じに扱い、全期間の数字を、頼まれた期間の
 * 数字のように返していた (外の AI は違いに気付けない)。
 *
 * REST は 400、MCP は -32602 (引数の誤り) で返す (呼ぶ側が `ReadApiInputError` を
 * 見分ける)。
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

export function parsePageParams(params: URLSearchParams): PageParams {
  const limitRaw = Number(params.get("limit") ?? 50);
  const offsetRaw = Number(params.get("offset") ?? 0);
  return {
    limit: Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50,
    offset: Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0,
  };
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

/** MCP の引数の日付 (`validDate` と同じ決まり)。 */
export function dateArg(args: Record<string, unknown>, name: string): string | null {
  return validDate(stringArg(args, name), name);
}
