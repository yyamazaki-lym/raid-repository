/**
 * 練習ログ: 分析メモを、技名などの語で探す欄 (2026-12-24)。
 *
 * 「この技で崩れるのは、減ってきたか」を週をまたいで見るためのもの。当たった分析を
 * 新しい順に並べ、**その語が出てくる項目だけ**を「何回中何回」つきで見せる。押すと
 * その分析の全体が開く。探すのは公開中の分析だけ (サーバーが絞る)。
 */
"use client";

import { useEffect, useEffectEvent, useId, useState, useTransition, type ReactNode } from "react";
import { Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ANALYSIS_MEMO_QUERY_MAX, isNewMemo } from "@/lib/analysis-memo";
import { useMessages } from "@/lib/i18n/client";
import { onShowAnalysis } from "@/lib/portal-commands";
import { safeAction } from "@/lib/safe-action";
import { searchAnalysisMemosAction } from "@/lib/server/analysis-memo-actions";
import type { AnalysisMemoHit } from "@/lib/server/analysis-memos";
import { cn } from "@/lib/utils";
import { MarkedQuery, TEXT_BUTTON } from "./analysis-memo-parts";
import { MemoRow } from "./analysis-memo-row";

export function AnalysisMemoSearch({
  categoryId,
  isAdmin,
  suggestions,
  version,
  newSince,
  children,
}: {
  categoryId: string;
  isAdmin: boolean;
  /** 入力の候補 (練習ログに出てくる技名)。 */
  suggestions: readonly string[];
  /** 一覧の版。承認・取り下げで変わったら、前に探した結果は捨てる。 */
  version: object;
  /** この時刻より後に公開したものが新着。 */
  newSince: string | null;
  /** 探していないときに出す、ふだんの一覧。 */
  children: ReactNode;
}) {
  const t = useMessages().logsAnalysis;
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{
    version: object;
    query: string;
    hits: AnalysisMemoHit[];
    total: number;
  } | null>(null);
  const [loading, startLoading] = useTransition();
  const inputId = useId();
  const listId = useId();
  const found = result?.version === version ? result : null;

  const search = () => {
    const q = query.trim();
    if (q === "") return setResult(null);
    startLoading(async () => {
      const r = await safeAction(searchAnalysisMemosAction({ categoryId, query: q }));
      if (r.ok) setResult({ version, query: q, hits: r.hits, total: r.total });
      else toast.error(t.actionFailed(r.reason));
    });
  };
  const clear = () => {
    setQuery("");
    setResult(null);
  };
  // 練習日の行から一覧の分析へ飛んで来るときは、探した結果をやめて一覧を出す。
  const backToList = useEffectEvent(clear);
  useEffect(() => onShowAnalysis(() => backToList()), []);

  return (
    <>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
        className="flex flex-wrap items-center gap-2"
      >
        <label htmlFor={inputId} className="sr-only">
          {t.searchLabel}
        </label>
        <Input
          id={inputId}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          list={listId}
          value={query}
          maxLength={ANALYSIS_MEMO_QUERY_MAX}
          placeholder={t.searchPlaceholder}
          onChange={(e) => setQuery(e.target.value)}
          className="h-8 w-full min-w-0 flex-1 basis-44 sm:max-w-sm"
        />
        <datalist id={listId}>
          {suggestions.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <Button type="submit" size="sm" variant="outline" disabled={loading || query.trim() === ""}>
          {loading ? <Loader2 className="animate-spin" aria-hidden /> : <Search aria-hidden />}
          {t.search}
        </Button>
        {found && (
          <button type="button" onClick={clear} className={cn(TEXT_BUTTON, "self-center")}>
            {t.searchClear}
          </button>
        )}
      </form>
      {found && (
        <div className="flex flex-col gap-1.5">
          <p role="status" className="text-[12px] leading-relaxed break-words text-muted-foreground">
            {found.total === 0 ? t.searchNone(found.query) : t.searchFound(found.query, found.total)}
            {found.hits.length < found.total ? ` ${t.searchLimited(found.hits.length)}` : ""}
          </p>
          <MarkedQuery value={found.query}>
            <ul className="flex flex-col gap-1.5">
              {found.hits.map((hit) => (
                <MemoRow
                  key={`${found.query}:${hit.memo.id}:${hit.memo.updatedAt}`}
                  memo={hit.memo}
                  isAdmin={isAdmin}
                  isNew={isNewMemo(hit.memo.publishedAt, newSince)}
                  hit={hit}
                />
              ))}
            </ul>
          </MarkedQuery>
        </div>
      )}
      {/* 探している間も捨てない (戻ったときに、開いていた分析と読み込んだ続きが残る)。 */}
      <div hidden={found !== null}>
        <div className="flex flex-col gap-3">{children}</div>
      </div>
    </>
  );
}
