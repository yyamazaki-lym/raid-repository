import "server-only";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import { ReadApiFailure } from "./api-error-text";

/**
 * 外部連携の読み取りで、当たる行を全部読む (2026-12-25)。
 *
 * PostgREST は 1 回 1000 行までしか返さない。`.limit(2000)` と書いても同じで、
 * 超えた分は印なしで落ちる。読み切れないとき (ページの失敗・安全弁の打ち切り) は
 * 投げる — 欠けた一覧を、全部そろった一覧と同じ形で返さない。
 *
 * ⚠ 呼ぶ側で、並びを一意になるところまで決める (`fetch-all-pages.ts` の注記)。
 */
export async function readAllRows<T = Record<string, unknown>>(
  fetchPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const got = await fetchAllPages<T>(async (from, to) => {
    const { data, error } = await fetchPage(from, to);
    return { data: data as T[] | null, error };
  });
  if (got.error) throw new Error(got.error.message);
  if (got.truncated) throw new ReadApiFailure("too many rows to read; narrow the request");
  return got.rows;
}
