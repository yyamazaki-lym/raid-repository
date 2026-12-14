import "server-only";
import { Redis } from "@upstash/redis";
import { kvNamespace } from "@/lib/kv-namespace";
import {
  CLIENT_ERROR_LOG_MAX,
  CLIENT_ERROR_TTL_SECONDS,
  parseClientErrorEntries,
  type ClientErrorEntry,
} from "@/lib/client-error-report";

/**
 * 画面のエラーの記録の保存先 (2026-12-14)。作りの理由は
 * `src/lib/client-error-report.ts`。
 *
 * Upstash Redis のリスト 1 本 (回数制限・共有キャッシュと同じ DB。本番とデモは
 * `kvNamespace()` で別のキー)。新しい順に `CLIENT_ERROR_LOG_MAX` 件だけ残し、
 * 最後の記録から `CLIENT_ERROR_TTL_SECONDS` で消える。env が無ければプロセス内の
 * 配列に落とす (`rate-limit.ts`・`redis-swr-store.ts` と同じ縮退。手元の dev や
 * fork はこちらで、インスタンスを跨がない)。
 *
 * ⚠ DB (`app_settings`) には置かない。公開デモでは匿名のゲストもエラーを
 * 送れるので、ゲストの要求で DB に書く経路を作らないため。
 *
 * ⚠ `@upstash/redis` は既定で 5 回まで再試行するので `retry: false` にして、
 * 要求ごとに 3 秒で打ち切る (記録の失敗でエラー画面を待たせない)。
 */

const TIMEOUT_MS = 3_000;
const KEY = `clienterr:${kvNamespace()}`;

/** 本文の読み込みまで含めて打ち切る (signal は応答の頭までしか見ない)。 */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error(`timed out after ${ms}ms`);
      e.name = "TimeoutError";
      reject(e);
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

let cachedRedis: Redis | null | undefined;
function getRedis(): Redis | null {
  if (cachedRedis !== undefined) return cachedRedis;
  const url =
    process.env.KV_REST_API_URL?.trim() ||
    process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token =
    process.env.KV_REST_API_TOKEN?.trim() ||
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  cachedRedis =
    url && token
      ? new Redis({
          url,
          token,
          retry: false,
          // 値は自分で JSON にして文字列で入れる (読むときも文字列で受ける)。
          automaticDeserialization: false,
          signal: () => AbortSignal.timeout(TIMEOUT_MS),
        })
      : null;
  return cachedRedis;
}

/**
 * env が無いときの保存先 (新しい順)。
 *
 * `globalThis` に置く。モジュールの変数にすると、受け口 (Route Handler) と
 * 設定の読み取り (Server Action) が別の束として読み込まれ、**それぞれが別の
 * 配列を持つ** (dev で実測: 送信は 204 で通るのに、設定には 0 件と出た)。
 */
const MEMORY_KEY = Symbol.for("raid-repository.client-error-log");
const globalStore = globalThis as { [MEMORY_KEY]?: string[] };
const memory: string[] = (globalStore[MEMORY_KEY] ??= []);

/** 1 件足す。失敗しても投げない (呼び出し側は結果だけ見る)。 */
export async function appendClientError(entry: ClientErrorEntry): Promise<boolean> {
  const value = JSON.stringify(entry);
  const redis = getRedis();
  if (!redis) {
    memory.unshift(value);
    memory.length = Math.min(memory.length, CLIENT_ERROR_LOG_MAX);
    return true;
  }
  try {
    await withTimeout(
      redis
        .multi()
        .lpush(KEY, value)
        .ltrim(KEY, 0, CLIENT_ERROR_LOG_MAX - 1)
        .expire(KEY, CLIENT_ERROR_TTL_SECONDS)
        .exec(),
      TIMEOUT_MS,
    );
    return true;
  } catch (e) {
    console.warn("[client-error] store write failed:", e instanceof Error ? e.name : String(e));
    return false;
  }
}

/** 残っている記録を新しい順に読む。読めなければ null。 */
export async function readClientErrors(): Promise<ClientErrorEntry[] | null> {
  const redis = getRedis();
  if (!redis) return parseClientErrorEntries(memory);
  try {
    const raws = await withTimeout(
      redis.lrange<string>(KEY, 0, CLIENT_ERROR_LOG_MAX - 1),
      TIMEOUT_MS,
    );
    return parseClientErrorEntries(raws ?? []);
  } catch (e) {
    console.warn("[client-error] store read failed:", e instanceof Error ? e.name : String(e));
    return null;
  }
}

/** 記録を全部消す。 */
export async function clearClientErrors(): Promise<boolean> {
  const redis = getRedis();
  if (!redis) {
    memory.length = 0;
    return true;
  }
  try {
    await withTimeout(redis.del(KEY), TIMEOUT_MS);
    return true;
  } catch (e) {
    console.warn("[client-error] store clear failed:", e instanceof Error ? e.name : String(e));
    return false;
  }
}
