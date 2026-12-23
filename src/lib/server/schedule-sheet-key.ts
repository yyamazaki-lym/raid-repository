import "server-only";
import { createHash } from "node:crypto";

/**
 * 同期式のシート 1 枚を表す短い印 (`schedule_past_sessions.sheet_key`、2026-12-23)。
 *
 * character-sheets の URL の `key` は、そのシートを編集できる鍵でもある。保存した
 * 行は書き出し (JSON / CSV) にも載るので、URL や `key` をそのまま持たせず、ハッシュの
 * 先頭だけを持つ。逆引きはしない (登録してある URL から同じ計算をして比べる)。
 *
 * 同じシートを指す URL の書き方の違い (http / https・`list` と `edit`・ほかの
 * クエリ) で印が変わらないよう、ホスト名と `key` だけを使う。`key` の無い URL は
 * スキームを除いた全体を使う。
 */
export function scheduleSheetKey(url: string): string {
  return createHash("sha256").update(sheetIdentity(url)).digest("hex").slice(0, 16);
}

function sheetIdentity(url: string): string {
  const trimmed = url.trim();
  try {
    const u = new URL(trimmed);
    const host = u.host.toLowerCase();
    const key = u.searchParams.get("key");
    return key ? `${host}|${key}` : `${host}${u.pathname}${u.search}`;
  } catch {
    return trimmed;
  }
}
