"use server";

import { assertAdminResult } from "./auth";
import { clearClientErrors, readClientErrors } from "./client-error-log";
import type { ClientErrorEntry } from "@/lib/client-error-report";

/**
 * 設定ダイアログの「画面のエラー」節 (2026-12-14)。admin のみ。
 * 記録の中身と保存先は `src/lib/client-error-report.ts` /
 * `client-error-log.ts`。
 *
 * ⚠ "use server" のファイルなので、async の関数だけを export する。
 */

export async function getClientErrorsAction(): Promise<
  { ok: true; entries: ClientErrorEntry[] } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const entries = await readClientErrors();
  if (entries === null) {
    return { ok: false, reason: "画面のエラーの記録を読めませんでした" };
  }
  return { ok: true, entries };
}

export async function clearClientErrorsAction(): Promise<
  { ok: true } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const cleared = await clearClientErrors();
  if (!cleared) {
    return { ok: false, reason: "画面のエラーの記録を消せませんでした" };
  }
  return { ok: true };
}
