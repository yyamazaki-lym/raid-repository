import "server-only";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { loadContentScope } from "./api-content-scope";

/**
 * 「AI の分析」を誰がどこまで見たか (2026-12-24)。練習ログの「新着」の印のため。
 *
 * 外部連携からも呼ばれる `analysis-memos.ts` には書き込みを置かないので、ここに分ける
 * (`check-muse-integration.mjs` が見張る)。書くのはメンバー本人の画面の操作だけ。
 */

const VIEWS_TABLE = "analysis_memo_views";

/** 前に見た分の時刻。まだなら null。補助なので、読めなければ undefined (印を出さない)。 */
export async function lastSeenAt(
  categoryId: string,
  viewerId: string,
): Promise<string | null | undefined> {
  const { data, error } = await createSupabaseServiceRoleClient()
    .from(VIEWS_TABLE)
    .select("seen_at")
    .eq("category_id", categoryId)
    .eq("discord_user_id", viewerId)
    .maybeSingle();
  if (error) {
    console.warn("[analysis-memos] 前に見た分を読めない:", error.message);
    return undefined;
  }
  return (data?.seen_at as string | undefined) ?? null;
}

/**
 * 「ここまで見た」を記録する。前より古い時刻では上書きしない (古い画面を後から
 * 開いたときに、見たものが新着に戻らないように)。見ている人のロールでは見られない
 * コンテンツなら false。
 */
export async function markAnalysisMemosSeen(
  input: { categoryId: string; upTo: string },
  viewer: { discordId: string; roles: readonly string[] },
): Promise<boolean> {
  const scope = await loadContentScope(viewer.roles);
  if (!scope.visible.some((c) => c.id === input.categoryId)) return false;
  const supabase = createSupabaseServiceRoleClient();
  const added = await supabase.from(VIEWS_TABLE).upsert(
    { category_id: input.categoryId, discord_user_id: viewer.discordId, seen_at: input.upTo },
    { onConflict: "category_id,discord_user_id", ignoreDuplicates: true },
  );
  if (added.error) throw new Error(added.error.message);
  const moved = await supabase
    .from(VIEWS_TABLE)
    .update({ seen_at: input.upTo })
    .eq("category_id", input.categoryId)
    .eq("discord_user_id", viewer.discordId)
    .lt("seen_at", input.upTo);
  if (moved.error) throw new Error(moved.error.message);
  return true;
}
