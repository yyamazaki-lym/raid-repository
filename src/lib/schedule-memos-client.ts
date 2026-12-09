"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  memoLimitError,
  memoTotalLimitError,
  noPermissionError,
  textLengthError,
} from "@/lib/text-length-error";
import {
  MEMO_PER_DATE_LIMIT,
  MEMO_TOTAL_CHARS_LIMIT,
  MEMO_TOTAL_LIMIT,
} from "@/lib/memo-permissions";
import { parseMemoSeverity, type MemoSeverity } from "@/lib/memo-severity";
import { createClient } from "@/lib/supabase/client";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import { useRealtimeChannel } from "@/lib/use-realtime-table";

/**
 * CRUD + Realtime hook for `schedule_session_memos` — per-date shared
 * notes.
 *
 * 権限 (schema 7a-2、TODO #92 / L-18 の所有者モデル。2026-10-01 監査で
 * 古い説明を訂正):
 *
 * - **読み取り**: ログイン済みメンバー全員 (公開デモだけ anon も)
 * - **作成**: ログイン済みメンバー。`author_user_id` は DEFAULT で自分の
 *   Discord ID が入る (他人の ID では作れない。2026-10-02 から admin の代理
 *   作成も無し = S-11)。1 人が 1 つの日付に作れるのは `MEMO_PER_DATE_LIMIT`
 *   件まで (DB のトリガーが弾く。S-3)
 * - **編集**: 所有者か admin。所有者不明 (`author_user_id IS NULL`、
 *   2026-09-09 より前のメモ) は admin だけ
 * - **削除**: 編集と同じ (所有者か admin)。2026-10-02 に所有者不明の行の
 *   削除開放 (L-18) を閉じた (S-10)
 *
 * `author_name` は表示用の名前で、権限には使わない。権限の判定は
 * `memo-permissions.ts` と RLS の両方にある。anon (未ログイン) の書込は RLS で
 * 弾かれ `{ok:false}` を返す (本番は proxy で全 viewer が認証済みメンバーの
 * ため通常は到達しない / demo guest のみ該当)。
 *
 * Author name is persisted to localStorage so a returning user
 * doesn't have to re-type their name every memo session.
 */

export type ScheduleSessionMemo = {
  id: string;
  rawDate: string;
  body: string;
  authorName: string;
  /**
   * 所有者の Discord ID (TODO #92、2026-09-09)。
   *
   * ⚠ `authorName` は localStorage 由来の表示名で**所有者ではない**
   * (誰でも好きな名前を書ける)。編集・削除の可否はこちらで判定する。
   * 移行前に作られた行は null で、admin だけが触れる。
   */
  authorUserId: string | null;
  /** 重要度 (UI-3、2026-09-07)。既定は "none" = 未設定。 */
  severity: MemoSeverity;
  createdAt: string;
  updatedAt: string;
};

type ScheduleSessionMemoRow = {
  id: string;
  raw_date: string;
  body: string;
  author_user_id?: string | null;
  author_name: string;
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
    // schema 適用前 (列が無い) の応答では null に倒す = admin のみ編集可。
    authorUserId: row.author_user_id ?? null,
    // schema 適用前 (列が無い) の応答でも落ちないよう既定へ倒す。
    severity: parseMemoSeverity(row.severity),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const AUTHOR_NAME_KEY = "raid-repo:memo-author-name";

export function getStoredAuthorName(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(AUTHOR_NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export function persistAuthorName(name: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTHOR_NAME_KEY, name);
  } catch {
    // ignore
  }
}

// schema 側 CHECK (schedule_session_memos_text_sane、2026-07-12 監査 B-5) と
// 同じ上限。DB が弾く前に友好的なエラーを返すための入口検証
// (recruitment-templates-client の validateTemplateText と同方針)。
export const MEMO_BODY_MAX = 4000;
export const MEMO_AUTHOR_NAME_MAX = 100;

/** 表示言語。辞書は import せず引数で受ける (url-validation.ts と同方針)。 */
type TextLocale = "ja" | "en";

function validateMemoText(
  body: string | undefined,
  authorName: string | undefined,
  locale: TextLocale = "ja",
): string | null {
  return textLengthError(
    [
      { field: "note", value: body, max: MEMO_BODY_MAX },
      { field: "name", value: authorName, max: MEMO_AUTHOR_NAME_MAX },
    ],
    locale,
  );
}

/**
 * author_name から制御文字を除去する (2026-07-12 監査 follow-up)。
 * DB CHECK は `author_name !~ '[[:cntrl:]]'` を要求するが、UI 側 trim は
 * 端の空白しか落とさないため、貼り付けた内部タブ等が生 Postgres エラーに
 * なっていた。native-schedule-actions の symbol/comment と同じ `\p{Cc}`
 * 除去で表示名を無害化する (表示名に制御文字は不要)。body は本文で改行を
 * 含むため触らない (DB CHECK も body には cntrl 節を持たない)。
 */
function sanitizeAuthorName(name: string): string {
  return name.replace(/\p{Cc}/gu, "");
}

export async function createScheduleMemo(
  input: {
    rawDate: string;
    body: string;
    authorName: string;
    severity?: MemoSeverity;
  },
  locale: TextLocale = "ja",
): Promise<
  { ok: true; memo: ScheduleSessionMemo } | { ok: false; reason: string }
> {
  const lenError = validateMemoText(input.body, input.authorName, locale);
  if (lenError) return { ok: false, reason: lenError };
  const supabase = createClient();
  const { data, error } = await supabase
    .from("schedule_session_memos")
    .insert({
      raw_date: input.rawDate,
      body: input.body,
      author_name: sanitizeAuthorName(input.authorName),
      // 既定値のときは列を送らない。schema の適用 (GitHub Actions) と
      // デプロイが前後した数分の窓で、列がまだ無い DB へ severity を送ると
      // **メモの投稿そのものが失敗する**。既定のままなら送らなければ
      // 従来どおり投稿でき、壊れるのは新機能 (重要度の指定) だけになる
      // (2026-09-07 マージ前レビュー)。
      ...(input.severity && input.severity !== "none"
        ? { severity: input.severity }
        : {}),
    })
    .select("*")
    .single();
  // 2026-10-02 (S-3): 件数上限のトリガーの語を見分けて、説明に置き換える。
  if (error?.message?.includes("memo_limit_per_date")) {
    return { ok: false, reason: memoLimitError(MEMO_PER_DATE_LIMIT, locale) };
  }
  // 2026-10-07 (M-3): 1 人の総数・合計文字数の上限。
  if (error?.message?.includes("memo_limit_total")) {
    return {
      ok: false,
      reason: memoTotalLimitError(MEMO_TOTAL_LIMIT, MEMO_TOTAL_CHARS_LIMIT, locale),
    };
  }
  if (error || !data) return { ok: false, reason: error?.message ?? "unknown" };
  return { ok: true, memo: rowToMemo(data as ScheduleSessionMemoRow) };
}

export async function updateScheduleMemo(
  id: string,
  patch: Partial<{ body: string; authorName: string; severity: MemoSeverity }>,
  locale: TextLocale = "ja",
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const lenError = validateMemoText(patch.body, patch.authorName, locale);
  if (lenError) return { ok: false, reason: lenError };
  const supabase = createClient();
  const dbPatch: Record<string, unknown> = {};
  if (patch.body !== undefined) dbPatch.body = patch.body;
  if (patch.authorName !== undefined)
    dbPatch.author_name = sanitizeAuthorName(patch.authorName);
  if (patch.severity !== undefined) dbPatch.severity = patch.severity;
  // `.select("id")` で返却 0 件 (= RLS USING で弾かれた非 admin) を失敗扱いに。
  const { data, error } = await supabase
    .from("schedule_session_memos")
    .update(dbPatch)
    .eq("id", id)
    .select("id")
    .maybeSingle();
  // 2026-10-07 (M-3): 本文を長くして合計文字数の上限に当たったとき。
  if (error?.message?.includes("memo_limit_total")) {
    return {
      ok: false,
      reason: memoTotalLimitError(MEMO_TOTAL_LIMIT, MEMO_TOTAL_CHARS_LIMIT, locale),
    };
  }
  if (error) return { ok: false, reason: error.message };
  if (!data)
    return { ok: false, reason: noPermissionError("update", locale) };
  return { ok: true };
}

export async function deleteScheduleMemo(
  id: string,
  locale: TextLocale = "ja",
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("schedule_session_memos")
    .delete()
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, reason: error.message };
  if (!data)
    return { ok: false, reason: noPermissionError("delete", locale) };
  return { ok: true };
}

/**
 * 全 memo 行を「リクエスト一発 / 単一 channel」で監視するフック (TODO #11
 * phase 7, 2.1)。
 *
 * 旧 `useRealtimeScheduleMemos(rawDate, initial)` は各 SessionMemoPopover が
 * 個別に subscribe していたため、スケジュール表で 30+ セッション行が同時に
 * 30+ 個の Realtime channel を張り、1 INSERT/UPDATE/DELETE で全リスナーが
 * 「自分宛か?」を判定 → マッチした 1 つが per-rawDate refetch という設計
 * だった。さらに DELETE は raw_date が分からないため全 listener が refetch
 * → 30 倍の SELECT 発生。これを親 component (ScheduleList /
 * SchedulePastSimple) で 1 回だけ subscribe + payload delta で in-memory
 * map を更新する方式に置き換えた。子は `memosByDate[rawDate]` を props で
 * 受け取るだけで Realtime 知識を持たない。
 *
 * payload delta のセマンティクス:
 *   - INSERT: `payload.new` を rowToMemo してバケットに append + createdAt 昇順 sort
 *   - UPDATE: 全バケットから id で除去 (raw_date 変更の可能性があるため) →
 *     新バケットに append + sort
 *   - DELETE: REPLICA IDENTITY FULL があれば `old.raw_date` で対象バケットを
 *     特定できる。無い環境では `old.id` のみが届くので全バケットから id で
 *     除去 (1 度の sweep で済むので O(total memos) を許容)。万一 id すら
 *     無い payload (e.g. broken policy) は refetchAll に fallback。
 */
export function useRealtimeAllScheduleMemos(
  initialByDate: Record<string, ScheduleSessionMemo[]>,
): {
  memosByDate: Record<string, ScheduleSessionMemo[]>;
  refetchAll: () => Promise<void>;
} {
  const [memosByDate, setMemosByDate] =
    useState<Record<string, ScheduleSessionMemo[]>>(initialByDate);

  // server prefetch の initial が SSR 後に差し替わったら state を追従させる
  // (ScheduleList の initialMemosByDate prop が new reference で来るケース)。
  const initialRef = useRef(initialByDate);
  useEffect(() => {
    if (initialByDate !== initialRef.current) {
      initialRef.current = initialByDate;
      setMemosByDate(initialByDate);
    }
  }, [initialByDate]);

  // 2026-12-09 監査 RE-11: 読み直しは「最後に始めたもの」だけを採る
  // (`use-realtime-table.ts` の refetch と同じ守り)。メモの追加・削除のたびに
  // 呼ばれるので重なりやすく、先に始めた遅い応答が新しい内容を上書きした。
  const refetchSeq = useRef(0);
  const refetchAll = useCallback(async () => {
    const supabase = createClient();
    const seq = ++refetchSeq.current;
    try {
      // RB-2 (2026-12-08 監査): 1 回の SELECT だと 1000 件を超えたところで
      // 新しいメモから黙って消える。(created_at, id) の一意な順序でページを
      // 繰って取り切る。失敗・打ち切りは今の表示を保つ (部分で上書きしない)。
      const res = await fetchAllPages(async (from, to) => {
        const { data, error } = await supabase
          .from("schedule_session_memos")
          .select("*")
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to);
        return { data: data as ScheduleSessionMemoRow[] | null, error };
      });
      if (res.error || res.truncated) {
        console.warn(
          "[schedule-memos:all] refetch error:",
          res.error?.message ?? "truncated",
        );
        return;
      }
      if (seq !== refetchSeq.current) return;
      const next: Record<string, ScheduleSessionMemo[]> = {};
      for (const row of res.rows) {
        const m = rowToMemo(row);
        const list = next[m.rawDate];
        if (list) list.push(m);
        else next[m.rawDate] = [m];
      }
      setMemosByDate(next);
    } catch (e) {
      console.warn("[schedule-memos:all] refetch exception:", e);
    }
  }, []);

  // channel ライフサイクルは共通土台 `useRealtimeChannel` に委譲。grouped-map
  // への delta 適用 (rawDate バケット) はこのフック固有のため onChange に残す。
  useRealtimeChannel({
    channelPrefix: "schedule-memos-all",
    table: "schedule_session_memos",
    // 一時的な subscribe 失敗 (CHANNEL_ERROR / TIMED_OUT / CLOSED) 後に全件
    // 再取得して stale 表示から自己回復する (refetch モードの他フックと同様)。
    onSubscribeError: () => {
      void refetchAll();
    },
    // U-5 (2026-10-01): 背面 / スリープ / 回線断から戻ったら取り直す
    // (Realtime は切れている間の変更を再送しない)。
    onResume: () => {
      void refetchAll();
    },
    onChange: (payload) => {
      if (payload.eventType === "INSERT") {
        const row = payload.new as ScheduleSessionMemoRow | null;
        if (!row) return;
        const m = rowToMemo(row);
        setMemosByDate((prev) => {
          const list = prev[m.rawDate] ?? [];
          // ⚠ **id で重複を落とす** (L-13、2026-09-09 実機報告
          // 「メモを追加すると二重になる」)。メモの追加後は
          // `session-memo-popover` が realtime の取りこぼし対策として
          // `refetchAll()` も走らせるので、**realtime の INSERT と全件
          // 再取得が競合**し、同じ行が 2 回積まれていた。共通土台の
          // `use-realtime-table.ts` は元から id で畳んでいて、この
          // grouped-map 版 (rawDate バケット) だけが漏れていた。
          const merged = [...list.filter((x) => x.id !== m.id), m].sort((a, b) =>
            a.createdAt.localeCompare(b.createdAt),
          );
          return { ...prev, [m.rawDate]: merged };
        });
        return;
      }
      if (payload.eventType === "UPDATE") {
        const row = payload.new as ScheduleSessionMemoRow | null;
        if (!row) return;
        const m = rowToMemo(row);
        setMemosByDate((prev) => {
          const next: Record<string, ScheduleSessionMemo[]> = {};
          for (const [k, v] of Object.entries(prev)) {
            const filtered = v.filter((x) => x.id !== m.id);
            // 空になったバケットは残さない (memory 蓄積 + 空/未取得の区別が
            // つかなくなるのを防ぐ。表示は length 0 = 非表示で従来と同じ)。
            if (filtered.length) next[k] = filtered;
          }
          const list = next[m.rawDate] ?? [];
          next[m.rawDate] = [...list, m].sort((a, b) =>
            a.createdAt.localeCompare(b.createdAt),
          );
          return next;
        });
        return;
      }
      if (payload.eventType === "DELETE") {
        const oldRow = payload.old as
          | { id?: string; raw_date?: string }
          | null;
        const targetId = oldRow?.id;
        if (!targetId) {
          void refetchAll();
          return;
        }
        setMemosByDate((prev) => {
          const next: Record<string, ScheduleSessionMemo[]> = {};
          for (const [k, v] of Object.entries(prev)) {
            const filtered = v.filter((x) => x.id !== targetId);
            // 空バケットは落とす (UPDATE 分岐と同方針)。
            if (filtered.length) next[k] = filtered;
          }
          return next;
        });
      }
    },
  });

  return { memosByDate, refetchAll };
}

/** Browser-side initial fetch for a single date. */
export async function fetchScheduleMemosByDate(
  rawDate: string,
): Promise<ScheduleSessionMemo[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("schedule_session_memos")
    .select("*")
    .eq("raw_date", rawDate)
    .order("created_at", { ascending: true });
  if (error || !data) return [];
  return (data as ScheduleSessionMemoRow[]).map(rowToMemo);
}
