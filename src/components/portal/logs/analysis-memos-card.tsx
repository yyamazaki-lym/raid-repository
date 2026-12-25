/**
 * 練習ログ: 外部の AI が作った分析メモ (2026-12-23)。
 *
 * メンバーには**公開したものだけ** (自動の公開か、管理者の承認) を出す。自動で
 * 公開したものには印を付ける。管理者には、承認待ちの下書きと公開していないメモも出す (操作は `analysis-memo-review.tsx`)。何も無ければ
 * 描かない。`logs-view.tsx` の外の独立したカードで、`page.tsx` から出す。
 *
 * - ふだんは 1 行に畳む (この下の統計が主。長い分析で押し下げない)。畳んでいる間は
 *   件数・承認待ちの数・いちばん新しい題名だけを出す
 * - 練習日の行 (`day-row.tsx`) から、その日の日次へ飛んで来る (`portal-commands.ts` の合図)
 * - 管理者には、日次が届いていない練習日を知らせる (決め方は `missingDailyMemos`)
 * - 前に開いたときから増えた分析には、見ている人ごとに「新着」の印を付ける。開くと、
 *   出ていた分までを見たことにする (印は、開いている間は残す)
 * - 承認済みは週次と日次に分け、対象の日の新しい順。初めは 30 件ずつ配り、残りは
 *   「もっと読む」で開く
 * - 一覧は題名と要約まで。項目・長文・同じ期間の数字は開いたときに読む
 *   (`analysis-memo-row.tsx`)。技名などで探す欄は `analysis-memo-search.tsx`
 * - AI の文は**文字としてだけ**出す (改行は生かす)。HTML・Markdown・本文の中の
 *   URL は解釈しない。押せるリンクは、根拠の pull から組み立てる FFLogs と、
 *   練習ログに登録してある動画だけ
 * - 横に並べる数字はポータルの側で数えたもの。メモの中の数字と見比べられる
 */
"use client";

import { useEffect, useEffectEvent, useId, useRef, useState, useTransition } from "react";
import { Bot, ChevronDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { MISSING_DAILY_DAYS, isNewMemo } from "@/lib/analysis-memo";
import { useMessages } from "@/lib/i18n/client";
import { onShowAnalysis } from "@/lib/portal-commands";
import { safeAction } from "@/lib/safe-action";
import {
  fetchOlderAnalysisMemosAction,
  markAnalysisMemosSeenAction,
} from "@/lib/server/analysis-memo-actions";
import type {
  AnalysisMemoGroup,
  AnalysisMemoMeta,
  AnalysisMemoOverview,
  AnalysisMemoPage,
} from "@/lib/server/analysis-memos";
import { cn } from "@/lib/utils";
import { AnalysisText, NEW_MARK, TEXT_BUTTON } from "./analysis-memo-parts";
import { MemoRow, memoAnchorId, periodLabel } from "./analysis-memo-row";
import { AnalysisMemoSearch } from "./analysis-memo-search";

/** 種別ごとに最初に見せる数。 */
const INITIAL = 2;

const HEADING = "font-mono text-[11px] tracking-[0.16em] uppercase";

export function AnalysisMemosCard({
  categoryId,
  overview,
  abilityNames,
  isAdmin,
}: {
  categoryId: string;
  overview: AnalysisMemoOverview;
  /** 練習ログに出てくる技名 (探す欄の候補)。 */
  abilityNames: readonly string[];
  isAdmin: boolean;
}) {
  const m = useMessages();
  const t = m.logsAnalysis;
  const [open, setOpen] = useState(false);
  /** 一度でも開いたか (見出しの新着の数を消す)。 */
  const [opened, setOpened] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const contentId = useId();
  const openCard = () => {
    setOpen(true);
    if (opened) return;
    setOpened(true);
    // 失敗しても知らせない (次に開いたときに、印がもう一度出るだけ)。
    const upTo = overview.ok ? overview.seenUpTo : null;
    if (upTo) void safeAction(markAnalysisMemosSeenAction({ categoryId, upTo }));
  };
  // 練習日の行から飛んで来る。畳んでいた一覧が出てから、その行を開いて見える所へ動かす
  // (`logs-view.tsx` の日への移動と同じ 2 段 rAF)。
  const show = useEffectEvent((memoId: string) => {
    openCard();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const row = document.getElementById(memoAnchorId(memoId));
        const button = row?.querySelector("button");
        if (button?.getAttribute("aria-expanded") === "false") button.click();
        button?.focus({ preventScroll: true });
        row?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  });
  useEffect(() => onShowAnalysis((memoId) => show(memoId)), []);
  if (!overview.ok) {
    // メンバーには出さない (分析メモを使っていない固定にも出てしまう)。
    return isAdmin ? (
      <p className="rounded-md border border-border/40 bg-secondary/15 px-3 py-2 text-[12px] text-muted-foreground">
        {t.loadFailed}
      </p>
    ) : null;
  }
  const { approved, drafts, archived, replaced, missingDaily, newSince } = overview;
  if (approved.weekly.total + approved.daily.total + drafts.length + archived.length + replaced.length === 0) {
    return null;
  }
  const groups = (["weekly", "daily"] as const).map((group) => ({
    group,
    title: group === "weekly" ? t.groupWeekly : t.groupDaily,
    page: approved[group],
  }));
  const lists = groups.map(({ group, title, page }) => (
    <MemoGroup
      key={group}
      categoryId={categoryId}
      group={group}
      title={title}
      page={page}
      isAdmin={isAdmin}
      newSince={newSince}
    />
  ));
  const newCount = [...approved.weekly.memos, ...approved.daily.memos].filter((x) =>
    isNewMemo(x.publishedAt, newSince),
  ).length;
  const latest = latestMemo(groups.flatMap((g) => g.page.memos.slice(0, 1)));
  const toggle = () => (open ? setOpen(false) : openCard());
  const closeFromBottom = () => {
    setOpen(false);
    // 長い中身が消えるので、見出しが見える所へ戻す。
    requestAnimationFrame(() => rootRef.current?.scrollIntoView({ block: "nearest" }));
  };
  return (
    <section ref={rootRef} className="scroll-mt-24 rounded-md border border-border/40 bg-secondary/15">
      <h3>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={contentId}
          className="flex w-full items-start gap-2 rounded-md px-3 py-2 text-left transition-colors hover:bg-secondary/30"
        >
          <ChevronDown
            className={cn("mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")}
            aria-hidden
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
              <span className={cn(HEADING, "inline-flex items-center gap-1.5")}>
                <Bot className="h-3 w-3 shrink-0 text-violet-300/80" aria-hidden />
                {t.title}
              </span>
              {groups.map(({ group, title, page }) =>
                page.total > 0 ? (
                  <span key={group}>
                    {title} {t.count(page.total)}
                  </span>
                ) : null,
              )}
              {newCount > 0 && !opened && <span className={NEW_MARK}>{t.newCount(newCount)}</span>}
              {drafts.length > 0 && (
                <span className="rounded-sm border border-amber-400/35 bg-amber-400/5 px-1 text-amber-200/90">
                  {t.waiting(drafts.length)}
                </span>
              )}
              {missingDaily.length > 0 && (
                <span className="rounded-sm border border-amber-400/35 bg-amber-400/5 px-1 text-amber-200/90">
                  {t.missingDaily(missingDaily.length)}
                </span>
              )}
            </span>
            {!open && latest && (
              <span className="truncate text-[12px] text-foreground/80">
                {t.latest} <span className="font-mono text-[11px] tabular-nums">{periodLabel(latest)}</span>{" "}
                <AnalysisText text={latest.title} />
              </span>
            )}
          </span>
        </button>
      </h3>
      {/* 畳んでも消さずに隠すだけにする (開いて読んだ中身と、直しかけの文を捨てない)。 */}
      <div id={contentId} hidden={!open}>
        <div className="flex flex-col gap-3 px-3 pb-2.5">
          <p className="text-[11px] leading-relaxed text-muted-foreground/80">{t.hint}</p>
          {missingDaily.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-md border border-amber-400/35 bg-amber-400/5 px-2.5 py-2">
              <h4 className={cn(HEADING, "text-amber-200/90")}>{t.missingDailyTitle}</h4>
              <p className="font-mono text-[12px] text-foreground/85 tabular-nums">{missingDaily.join(" / ")}</p>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t.missingDailyHint(MISSING_DAILY_DAYS)}
              </p>
            </div>
          )}
          {drafts.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-md border border-amber-400/35 bg-amber-400/5 px-2.5 py-2">
              <h4 className={cn(HEADING, "text-amber-200/90")}>
                {t.draftsTitle} <span className="tracking-normal normal-case">{t.count(drafts.length)}</span>
              </h4>
              <p className="text-[11px] leading-relaxed text-muted-foreground">{t.draftsHint}</p>
              <MemoList memos={drafts} isAdmin={isAdmin} />
            </div>
          )}
          {/* 1 件だけのときは、探す欄を出さない。 */}
          {approved.weekly.total + approved.daily.total > 1 ? (
            <AnalysisMemoSearch
              categoryId={categoryId}
              isAdmin={isAdmin}
              suggestions={abilityNames}
              version={overview}
              newSince={newSince}
            >
              {lists}
            </AnalysisMemoSearch>
          ) : (
            lists
          )}
          {archived.length > 0 && (
            <ArchivedMemos title={t.archivedTitle} hint={t.archivedHint} memos={archived} />
          )}
          {replaced.length > 0 && (
            <ArchivedMemos title={t.replacedTitle} hint={t.replacedHint} memos={replaced} />
          )}
          <button type="button" onClick={closeFromBottom} className={TEXT_BUTTON}>
            {t.close}
          </button>
        </div>
      </div>
    </section>
  );
}

function MemoList({
  memos,
  isAdmin,
  newSince = null,
}: {
  memos: AnalysisMemoMeta[];
  isAdmin: boolean;
  newSince?: string | null;
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {memos.map((memo) => (
        // 送り直し・承認で中身が変わったら、開いて読んだ内容と直しかけの文を捨てる。
        <MemoRow
          key={`${memo.id}:${memo.updatedAt}`}
          memo={memo}
          isAdmin={isAdmin}
          isNew={isNewMemo(memo.publishedAt, newSince)}
        />
      ))}
    </ul>
  );
}

function MemoGroup({
  categoryId,
  group,
  title,
  page,
  isAdmin,
  newSince,
}: {
  categoryId: string;
  group: AnalysisMemoGroup;
  title: string;
  page: AnalysisMemoPage;
  isAdmin: boolean;
  newSince: string | null;
}) {
  const t = useMessages().logsAnalysis;
  const [showAll, setShowAll] = useState(false);
  /** 「もっと読む」で足した分。`base` は、どの初期値に続けて読んだか。 */
  const [older, setOlder] = useState<(AnalysisMemoPage & { base: AnalysisMemoPage }) | null>(null);
  const [loading, startLoading] = useTransition();
  // 承認・取り下げで一覧が新しくなったら、前に読んだ続きは捨てる (取り下げたメモが
  // 残って見えないように)。
  const extra = older?.base === page ? older : null;
  // 読む間に新しいメモが承認されると位置がずれて、同じメモがもう一度返ることがある。
  const memos = extra
    ? [...new Map([...page.memos, ...extra.memos].map((x) => [x.id, x])).values()]
    : page.memos;
  const total = extra?.total ?? page.total;
  // 飛んで来る先が「残り」に隠れていたら、先に出す。
  useEffect(
    () =>
      onShowAnalysis((memoId) => {
        if (page.memos.findIndex((x) => x.id === memoId) >= INITIAL) setShowAll(true);
      }),
    [page],
  );
  if (memos.length === 0) return null;

  const loadOlder = () =>
    startLoading(async () => {
      const r = await safeAction(fetchOlderAnalysisMemosAction({ categoryId, group, offset: memos.length }));
      if (r.ok) setOlder({ base: page, memos: [...(extra?.memos ?? []), ...r.memos], total: r.total });
      else toast.error(t.actionFailed(r.reason));
    });
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className={cn(HEADING, "text-muted-foreground")}>
        {title} <span className="tracking-normal normal-case">{t.count(total)}</span>
      </h4>
      <MemoList memos={showAll ? memos : memos.slice(0, INITIAL)} isAdmin={isAdmin} newSince={newSince} />
      {showAll && memos.length < total && (
        <button
          type="button"
          onClick={loadOlder}
          disabled={loading}
          className={cn(TEXT_BUTTON, "inline-flex items-center gap-1")}
        >
          {loading && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
          {t.loadOlder(total - memos.length)}
        </button>
      )}
      {memos.length > INITIAL && (
        <button type="button" onClick={() => setShowAll((v) => !v)} className={TEXT_BUTTON}>
          {showAll ? t.showLess : t.showAll(total - INITIAL)}
        </button>
      )}
    </div>
  );
}

/** 公開していないメモ・置き換わった前の版 (管理者だけ)。ふだんは見ないので畳んでおく。 */
function ArchivedMemos({ title, hint, memos }: { title: string; hint: string; memos: AnalysisMemoMeta[] }) {
  const t = useMessages().logsAnalysis;
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <div className="flex flex-col gap-1.5 border-t border-border/30 pt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={listId}
        className={cn(HEADING, "inline-flex items-center gap-1.5 self-start text-muted-foreground hover:text-foreground")}
      >
        <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", !open && "-rotate-90")} aria-hidden />
        {title} <span className="tracking-normal normal-case">{t.count(memos.length)}</span>
      </button>
      <div id={listId} hidden={!open}>
        {open && (
          <div className="flex flex-col gap-1.5">
            <p className="text-[11px] leading-relaxed text-muted-foreground">{hint}</p>
            <MemoList memos={memos} isAdmin />
          </div>
        )}
      </div>
    </div>
  );
}

/** 期間の終わりがいちばん新しいメモ。同じ日なら先に渡した方 (週次)。 */
function latestMemo(memos: AnalysisMemoMeta[]): AnalysisMemoMeta | null {
  const endOf = (memo: AnalysisMemoMeta) => memo.period?.to ?? memo.subject;
  return memos.reduce<AnalysisMemoMeta | null>((a, b) => (a && endOf(a) >= endOf(b) ? a : b), null);
}
