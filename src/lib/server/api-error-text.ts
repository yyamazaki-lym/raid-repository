import "server-only";

/**
 * 外部連携 (REST `/api/v1/*` と MCP `/api/mcp`) が、失敗したときに返す文 (2026-12-23)。
 *
 * DB やシートの読み取りの失敗は、エラーの文をそのまま持って上がってくる
 * (`throw new Error(error.message)`)。中には表や列の名前・渡した値が入ることが
 * あるので、外へは決まった文だけを返し、元の文はサーバーの記録に残す。
 *
 * 返してよいのは、こちらで書いた文だけ。名前が `ReadApi` で始まるエラー
 * (`read-api-input.ts` の入力の誤りと、下の `ReadApiFailure`) がそれに当たる。
 */

/** 中の事情による失敗で返す文。 */
export const INTERNAL_ERROR_TEXT = "internal error; try again later";

/** 利用側が知らないと直せない失敗 (範囲を絞る、など)。`message` はそのまま応答に出す (英語)。 */
export class ReadApiFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReadApiFailure";
  }
}

const isOwnText = (err: unknown): err is Error =>
  err instanceof Error && err.name.startsWith("ReadApi");

/** 応答に出す文。こちらで書いた文でなければ、記録に残して決まった文にする。 */
export function clientErrorText(where: string, err: unknown): string {
  if (isOwnText(err)) return err.message;
  const detail =
    err && typeof err === "object" && "message" in err ? (err as { message: unknown }).message : err;
  console.error(`[${where}] internal error:`, detail);
  return INTERNAL_ERROR_TEXT;
}

/** `run` の失敗のうち、こちらで書いた文でないものを、決まった文の失敗に替えて投げ直す。 */
export async function hideInternalErrors<T>(where: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isOwnText(err)) throw err;
    throw new Error(clientErrorText(where, err));
  }
}
