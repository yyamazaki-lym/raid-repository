import "server-only";
import { isCategoryVisibleToRoles } from "@/lib/category-visibility";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

/**
 * 外部連携に出してよいコンテンツの範囲 (2026-12-23)。
 *
 * 外部連携は service role で読むので、ロールで限定したコンテンツ
 * (`categories.required_role_ids`) も条件なしで読めていた。**キーを作った人が
 * 画面で見られるコンテンツだけ**を返す。判定は画面と同じ関数
 * (`isCategoryVisibleToRoles`)、ロールはキーが使われたときに Discord で確かめた値
 * (`api-key-owner.ts`)。
 *
 * コンテンツの表は小さい (多くて数十行) ので、1 回の呼び出しにつき 1 回、全部読む。
 * 読めなければ投げる (「見られないコンテンツは無い」と読み違えない)。
 */

export type ContentRow = {
  id: string;
  slug: string;
  name: string;
  status: string | null;
  sort_order: number | null;
  updated_at: string | null;
  mitigation_sheet_url: string | null;
  loot_sheet_url: string | null;
};

export type ContentScope = {
  /** 見られるコンテンツ (画面の並び順)。 */
  visible: ContentRow[];
  /** 見られないコンテンツの id。空なら絞り込みは要らない。 */
  hiddenIds: string[];
};

const CONTENT_COLUMNS =
  "id, slug, name, status, sort_order, updated_at, mitigation_sheet_url, loot_sheet_url, required_role_ids";

export async function loadContentScope(roles: readonly string[]): Promise<ContentScope> {
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("categories")
    .select(CONTENT_COLUMNS)
    .order("sort_order", { ascending: true });
  if (error) throw new Error(error.message);
  const visible: ContentRow[] = [];
  const hiddenIds: string[] = [];
  for (const row of (data ?? []) as unknown as (ContentRow & { required_role_ids: string[] | null })[]) {
    const { required_role_ids, ...content } = row;
    if (isCategoryVisibleToRoles({ requiredRoleIds: required_role_ids ?? [] }, roles)) {
      visible.push(content);
    } else {
      hiddenIds.push(content.id);
    }
  }
  return { visible, hiddenIds };
}

/**
 * コンテンツの指定 (slug) を id にする。指定なしは undefined、該当なしは null。
 * 見られないコンテンツも「該当なし」にする (あることも教えない)。
 */
export function contentIdBySlug(scope: ContentScope, slug: string | null): string | null | undefined {
  if (!slug) return undefined;
  return scope.visible.find((c) => c.slug === slug)?.id ?? null;
}

/**
 * 見られないコンテンツの行を除く絞り込み (`.or()` に渡す)。要らなければ null。
 * コンテンツ未割り当ての行 (`category_id` が空) は残す (`not in` だけだと、
 * 空の行まで落ちる)。
 */
export function visibleContentFilter(scope: ContentScope): string | null {
  return scope.hiddenIds.length === 0
    ? null
    : `category_id.is.null,category_id.not.in.(${scope.hiddenIds.join(",")})`;
}
