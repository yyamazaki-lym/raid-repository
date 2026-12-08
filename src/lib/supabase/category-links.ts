import { cache } from "react";
import { createClient } from "./server";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import {
  rowToCategoryLink,
  type CategoryLink,
  type CategoryLinkKind,
  type CategoryLinkRow,
} from "./types";

/**
 * Server-side fetch of `category_links` for a single category, optionally
 * filtered by kind ("strategy" or "video"). Cached per request via
 * React.cache so multiple sub-tabs in the same render share one query.
 */
export const fetchCategoryLinks = cache(
  async (
    categoryId: string,
    kind?: CategoryLinkKind,
  ): Promise<CategoryLink[]> => {
    try {
      const supabase = await createClient();
      // RD-4 (2026-12-08 監査): 1 回の SELECT だと 1000 行の上限で黙って切れ、
      // 並びの最後 (= 新しく足した動画) から消えていた。第 3 キー id で順序を
      // 一意にしてページを繰って取り切る。途中の失敗は従来どおり空
      // (部分的な一覧を正しいものとして出さない)。
      const res = await fetchAllPages(async (from, to) => {
        let query = supabase
          .from("category_links")
          .select("*")
          .eq("category_id", categoryId);
        if (kind) query = query.eq("kind", kind);
        const { data, error } = await query
          .order("sort_order", { ascending: true })
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to);
        return { data: data as CategoryLinkRow[] | null, error };
      });
      if (res.error || res.truncated) {
        console.warn(
          "[supabase/category-links] fetch error:",
          res.error?.message ?? "truncated",
        );
        return [];
      }
      return res.rows.map(rowToCategoryLink);
    } catch (err) {
      // Re-throw Next.js prerender bailouts.
      if (
        err &&
        typeof err === "object" &&
        "digest" in err &&
        typeof (err as { digest?: unknown }).digest === "string"
      ) {
        const digest = (err as { digest: string }).digest;
        if (digest === "DYNAMIC_SERVER_USAGE" || digest.startsWith("NEXT_")) {
          throw err;
        }
      }
      console.warn("[supabase/category-links] unexpected error:", err);
      return [];
    }
  },
);
