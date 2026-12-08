import "server-only";
import { createClient } from "@/lib/supabase/server";

/**
 * 1.9 (2026-04-28) — TODO #11: スケジュールページの初期 paint 高速化。
 *
 * 旧: `<DateChip>` / `<SessionRow>` が各々 `useRealtimeScheduleMemos`
 * を呼び、`mount` 時に SELECT クエリを発行 + Postgres realtime
 * subscription を張る。30+ 行ある場合 30+ 並列クエリ + 30+ websocket
 * になり、メモバッジが「遅れて表示」される体感の主因になっていた。
 *
 * 新: ページの server component (`page.tsx`) で全メモを一括 fetch して
 * Map<rawDate, memos[]> を子コンポーネントに props として降す。
 * 初期 paint 時にメモバッジが既に表示される。クライアント側は単一
 * subscription で live 更新のみ受け取る。
 */
import type { ScheduleSessionMemo } from "@/lib/schedule-memos-client";
import { parseMemoSeverity } from "@/lib/memo-severity";
import { chunk, fetchAllPages } from "@/lib/fetch-all-pages";

type ScheduleSessionMemoRow = {
  id: string;
  raw_date: string;
  body: string;
  author_name: string;
  /** TODO #92 (2026-09-09): 所有者の Discord ID。schema 適用前は無い。 */
  author_user_id?: string | null;
  severity?: string | null;
  created_at: string;
  updated_at: string;
};

function rowToMemo(row: ScheduleSessionMemoRow): ScheduleSessionMemo {
  return {
    id: row.id,
    rawDate: row.raw_date,
    body: row.body,
    authorName: row.author_name ?? "",
    // 列が無い応答では null = admin のみ編集可に倒す (TODO #92)。
    authorUserId: row.author_user_id ?? null,
    // UI-3 (2026-09-07)。schema 適用前の応答でも落ちないよう既定へ倒す。
    severity: parseMemoSeverity(row.severity),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 全 schedule session memo を rawDate でバケット化した Map を返す。
 * 引数の rawDates が指定された場合は `.in()` で絞り込み (塊に割る)、未指定なら
 * 全件取得。
 *
 * RB-2 (2026-12-08 監査): 以前は 1 回の SELECT (created_at 昇順) で、メモが
 * 1000 件を超えると PostgREST の上限で **新しいメモから** 黙って消えていた。
 * (created_at, id) の一意な順序でページを繰って取り切る。途中で失敗したら
 * 従来どおり空 (部分的なメモ一覧を正しいものとして出さない)。
 */
export async function fetchScheduleMemosByDateBulk(
  rawDates?: string[],
): Promise<Record<string, ScheduleSessionMemo[]>> {
  try {
    const supabase = await createClient();
    const pageOf = (dates: string[] | null) =>
      fetchAllPages(async (from, to) => {
        let query = supabase
          .from("schedule_session_memos")
          .select("*")
          .order("created_at", { ascending: true })
          .order("id", { ascending: true });
        if (dates) query = query.in("raw_date", dates);
        const { data, error } = await query.range(from, to);
        return { data: data as ScheduleSessionMemoRow[] | null, error };
      });
    const results =
      rawDates && rawDates.length > 0
        ? await Promise.all(chunk(rawDates).map((dates) => pageOf(dates)))
        : [await pageOf(null)];
    const failed = results.find((r) => r.error || r.truncated);
    if (failed) {
      console.warn(
        "[schedule-memos-fetch] bulk fetch error:",
        failed.error?.message ?? "truncated",
      );
      return {};
    }
    // 塊ごとの結果をまとめたあとも作成順に並べ直す (塊をまたぐと順序が崩れる)。
    const rows = results.flatMap((r) => r.rows);
    if (results.length > 1) {
      rows.sort(
        (a, b) =>
          Date.parse(a.created_at) - Date.parse(b.created_at) ||
          a.id.localeCompare(b.id),
      );
    }
    const out: Record<string, ScheduleSessionMemo[]> = {};
    for (const row of rows) {
      const memo = rowToMemo(row);
      const list = out[memo.rawDate];
      if (list) list.push(memo);
      else out[memo.rawDate] = [memo];
    }
    return out;
  } catch (err) {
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
    console.warn("[schedule-memos-fetch] unexpected error:", err);
    return {};
  }
}
