"use server";

import { assertAdminResult } from "@/lib/server/auth";
import { dbError } from "@/lib/server/db-error";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

const BUCKET = "category-strategy-images";
/** `image-form-dialog.tsx` が付ける名前: `<コンテンツの id>/<時刻>-<乱数>.<拡張子>`。 */
const PATH_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/\d{10,16}-[a-z0-9]{1,12}\.[a-z0-9]{1,8}$/;

/**
 * 画像の追加・編集のダイアログで、アップロードしたのに保存に使わなかった画像を
 * 消す (2026-12-23)。管理者だけ。
 *
 * 以前はブラウザから Storage の `remove()` を直接呼んでいた。Storage は消す前に
 * その行を読むので、読み取りのポリシーが無いバケット (一覧を見せないため、わざと
 * 外してある) では何も消えずに成功が返り、画像が残り続けていた。サーバーから
 * service role で消す。どこかの行が使っている画像は消さない。
 */
export async function removeUnusedStrategyImageAction(
  path: string,
): Promise<{ ok: true; removed: boolean } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: auth.reason };
  if (typeof path !== "string" || !PATH_RE.test(path)) {
    return { ok: false, reason: "画像の場所の形が違います" };
  }
  const db = createSupabaseServiceRoleClient();
  const usedIn = (column: "url" | "thumbnail_url") =>
    db
      .from("category_links")
      .select("id")
      .like(column, `%/${BUCKET}/${path}%`)
      .limit(1);
  const [byUrl, byThumbnail] = await Promise.all([
    usedIn("url"),
    usedIn("thumbnail_url"),
  ]);
  const readErr = byUrl.error ?? byThumbnail.error;
  if (readErr) return { ok: false, reason: dbError("使わなかった画像の確認", readErr) };
  if ((byUrl.data?.length ?? 0) + (byThumbnail.data?.length ?? 0) > 0) {
    return { ok: true, removed: false };
  }
  const { data, error } = await db.storage.from(BUCKET).remove([path]);
  if (error) return { ok: false, reason: dbError("使わなかった画像の削除", error) };
  return { ok: true, removed: (data?.length ?? 0) > 0 };
}
