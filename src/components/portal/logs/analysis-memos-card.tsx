/**
 * 練習ログ: 外部の AI が作った分析メモ (2026-12-23)。
 *
 * メンバーには**公開したものだけ** (自動の公開か、管理者の承認) を出す。自動で
 * 公開したものには印を付ける。管理者には、承認待ちの下書きと公開していないメモも出す (操作は `analysis-memo-review.tsx`)。何も無ければ
 * 描かない。`logs-view.tsx` の外の独立したカードで、`page.tsx` から出す。
 *
 * - ふだんは 1 行に畳む (この下の統計が主。長い分析で押し下げない)。畳んでいる間は
 *   件数・承認待ちの数・いちばん新しい題名だけを出す
 * - 承認済みは週次と日次に分け、対象の日の新しい順。初めは 30 件ずつ配り、残りは
 *   「もっと読む」で開く
 * - 一覧は題名と要約まで。項目・長文・同じ期間の数字は開いたときに読む
 * - AI の文は**文字としてだけ**出す (改行は生かす)。HTML・Markdown・本文の中の
 *   URL は解釈しない。押せるリンクは、根拠の pull から組み立てる FFLogs だけ
 * - 横に並べる数字はポータルの側で数えたもの。メモの中の数字と見比べられる
 */
"use client";

import { useId, useRef, useState, useTransition } from "react";
import { Bot, ChevronDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useMessages } from "@/lib/i18n/client";
import type { Messages } from "@/lib/i18n/messages";
import { useServerText } from "@/lib/i18n/use-server-text";
import { jstDateTimeString } from "@/lib/jst-date";
import { safeAction } from "@/lib/safe-action";
import {
  fetchAnalysisMemoDetailAction,
  fetchOlderAnalysisMemosAction,
} from "@/lib/server/analysis-memo-actions";
import type {
  AnalysisMemoDetail,
  AnalysisMemoGroup,
  AnalysisMemoMeta,
  AnalysisMemoOverview,
  AnalysisMemoPage,
} from "@/lib/server/analysis-memos";
import { cn } from "@/lib/utils";
import {
  AnalysisText,
  FINDING_FRAME,
  FindingEvidence,
  FindingHeader,
  MemoBody,
  TEXT_BUTTON,
} from "./analysis-memo-parts";
import { AnalysisMemoReview, DeleteMemoButton, WithdrawMemoForm } from "./analysis-memo-review";

/** 種別ごとに最初に見せる数。 */
const INITIAL = 2;
/** これより長い項目の文は畳む。 */
const LONG_TEXT = 300;

const HEADING = "font-mono text-[11px] tracking-[0.16em] uppercase";

export function AnalysisMemosCard({
  categoryId,
  overview,
  isAdmin,
}: {
  categoryId: string;
  overview: AnalysisMemoOverview;
  isAdmin: boolean;
}) {
  const m = useMessages();
  const t = m.logsAnalysis;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const contentId = useId();
  if (!overview.ok) {
    // メンバーには出さない (分析メモを使っていない固定にも出てしまう)。
    return isAdmin ? (
      <p className="rounded-md border border-border/40 bg-secondary/15 px-3 py-2 text-[12px] text-muted-foreground">
        {t.loadFailed}
      </p>
    ) : null;
  }
  const { approved, drafts, archived } = overview;
  if (approved.weekly.total + approved.daily.total + drafts.length + archived.length === 0) return null;
  const groups = (["weekly", "daily"] as const).map((group) => ({
    group,
    title: group === "weekly" ? t.groupWeekly : t.groupDaily,
    page: approved[group],
  }));
  const latest = latestMemo(groups.flatMap((g) => g.page.memos.slice(0, 1)));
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
          onClick={() => setOpen((v) => !v)}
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
              {drafts.length > 0 && (
                <span className="rounded-sm border border-amber-400/35 bg-amber-400/5 px-1 text-amber-200/90">
                  {t.waiting(drafts.length)}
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
          {drafts.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-md border border-amber-400/35 bg-amber-400/5 px-2.5 py-2">
              <h4 className={cn(HEADING, "text-amber-200/90")}>
                {t.draftsTitle} <span className="tracking-normal normal-case">{t.count(drafts.length)}</span>
              </h4>
              <p className="text-[11px] leading-relaxed text-muted-foreground">{t.draftsHint}</p>
              <MemoList memos={drafts} isAdmin={isAdmin} />
            </div>
          )}
          {groups.map(({ group, title, page }) => (
            <MemoGroup key={group} categoryId={categoryId} group={group} title={title} page={page} isAdmin={isAdmin} />
          ))}
          {archived.length > 0 && <ArchivedMemos memos={archived} />}
          <button type="button" onClick={closeFromBottom} className={TEXT_BUTTON}>
            {t.close}
          </button>
        </div>
      </div>
    </section>
  );
}

function MemoList({ memos, isAdmin }: { memos: AnalysisMemoMeta[]; isAdmin: boolean }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {memos.map((memo) => (
        // 送り直し・承認で中身が変わったら、開いて読んだ内容と直しかけの文を捨てる。
        <MemoRow key={`${memo.id}:${memo.updatedAt}`} memo={memo} isAdmin={isAdmin} />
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
}: {
  categoryId: string;
  group: AnalysisMemoGroup;
  title: string;
  page: AnalysisMemoPage;
  isAdmin: boolean;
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
      <MemoList memos={showAll ? memos : memos.slice(0, INITIAL)} isAdmin={isAdmin} />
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

/** 公開していないメモ (管理者だけ)。ふだんは見ないので畳んでおく。 */
function ArchivedMemos({ memos }: { memos: AnalysisMemoMeta[] }) {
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
        {t.archivedTitle} <span className="tracking-normal normal-case">{t.count(memos.length)}</span>
      </button>
      <div id={listId} hidden={!open}>
        {open && (
          <div className="flex flex-col gap-1.5">
            <p className="text-[11px] leading-relaxed text-muted-foreground">{t.archivedHint}</p>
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

/** 対象の期間 (日次は 1 日、週次は火〜月)。 */
function periodLabel(memo: AnalysisMemoMeta): string {
  const p = memo.period;
  return !p || p.from === p.to ? memo.subject : `${p.from} – ${p.to}`;
}

function archivedReasonLabel(m: Messages, memo: AnalysisMemoMeta): string | null {
  const t = m.logsAnalysis;
  if (memo.archivedReason === "rejected") return t.reasonRejected;
  if (memo.archivedReason === "withdrawn") return t.reasonWithdrawn;
  return memo.archivedReason === "replaced" ? t.reasonReplaced : null;
}

function MemoRow({ memo, isAdmin }: { memo: AnalysisMemoMeta; isAdmin: boolean }) {
  const m = useMessages();
  const t = m.logsAnalysis;
  const sr = useServerText();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<AnalysisMemoDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  const panelId = useId();

  const load = () =>
    startLoading(async () => {
      const r = await safeAction(fetchAnalysisMemoDetailAction(memo.id));
      if (r.ok) {
        setError(null);
        setDetail(r.detail);
      } else {
        setError(sr(r.reason));
      }
    });
  const toggle = () => {
    if (!open && !detail && !loading && !memo.erased) load();
    setOpen(!open);
  };

  const isDraft = memo.status === "draft";
  const reason = archivedReasonLabel(m, memo);
  return (
    <li className="rounded-md border border-border/40 bg-background/30">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex w-full items-start gap-2 px-2.5 py-2 text-left transition-colors hover:bg-secondary/30"
      >
        <ChevronDown
          className={cn("mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")}
          aria-hidden
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{periodLabel(memo)}</span>
            {(isDraft || reason) && (
              <span className="rounded-sm border border-border/50 px-1 text-[11px] text-muted-foreground">
                {reason ?? (memo.kind === "weekly" ? t.groupWeekly : t.groupDaily)}
              </span>
            )}
            {memo.autoPublished && (
              <span className="rounded-sm border border-border/50 px-1 text-[11px] text-muted-foreground">
                {t.autoPublished}
              </span>
            )}
          </span>
          <span className="text-[13px] leading-snug font-medium break-words text-foreground/90">
            {memo.erased ? t.erasedTitle : <AnalysisText text={memo.title} />}
          </span>
          {/* 開いた後は下に全文が出るので、畳んでいる間だけ出す。 */}
          {!open && !memo.erased && (
            <span className="line-clamp-2 text-[12px] leading-relaxed break-words text-muted-foreground">
              <AnalysisText text={memo.summary} />
            </span>
          )}
        </span>
      </button>
      {/* 開いた後は隠すだけにする (直しかけの文を、畳んだだけで捨てない)。 */}
      <div id={panelId} hidden={!open} className="border-t border-border/30 px-2.5 py-2.5">
        {memo.erased ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-[12px] leading-relaxed text-muted-foreground">{t.erasedHint}</p>
            <DeleteMemoButton memo={memo} />
          </div>
        ) : detail ? (
          <div className="flex flex-col gap-3">
            {/* 承認の前は、数字を見比べるので先に全部出す。公開した後は中身が主。 */}
            {isDraft ? (
              <>
                <MemoStats detail={detail} expanded />
                <AnalysisMemoReview memo={memo} detail={detail} />
              </>
            ) : (
              <>
                <MemoContent memo={memo} detail={detail} />
                <MemoStats detail={detail} />
              </>
            )}
            <p className="text-[11px] leading-relaxed text-muted-foreground/80">
              {t.source(memo.generator, jstDateTimeString(new Date(memo.dataAsOf)))}
              {memo.edited ? ` · ${t.edited}` : ""}
            </p>
            {isAdmin && !isDraft && (
              <div className="flex flex-wrap items-start gap-2 border-t border-border/30 pt-2">
                {memo.status === "approved" && <WithdrawMemoForm id={memo.id} />}
                <DeleteMemoButton memo={memo} />
              </div>
            )}
          </div>
        ) : error && !loading ? (
          <div className="flex flex-col gap-1.5">
            <p role="alert" className="text-[12px] text-rose-300">
              {error}
            </p>
            <button type="button" onClick={load} className={TEXT_BUTTON}>
              {t.retry}
            </button>
          </div>
        ) : (
          <p className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
            {t.loading}
          </p>
        )}
      </div>
    </li>
  );
}

/** 同じ期間の、ポータルの側で数えた数字。フェーズごとの到達は、ふだん畳んでおく。 */
function MemoStats({ detail, expanded = false }: { detail: AnalysisMemoDetail; expanded?: boolean }) {
  const t = useMessages().logsAnalysis;
  const [open, setOpen] = useState(expanded);
  const { stats, pullsAtPost } = detail;
  const reach = stats?.phaseReach.filter((p) => p.phase > 1) ?? [];
  return (
    <div className="flex flex-col gap-1 text-[11px] leading-relaxed text-muted-foreground/80">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <p className="tabular-nums">
          {t.statsTitle}: {stats ? t.statsLine(stats.days, stats.pulls, stats.kills) : t.statsUnavailable}
        </p>
        {reach.length > 0 && (
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={TEXT_BUTTON}>
            {open ? t.statsPhasesHide : t.statsPhasesShow}
          </button>
        )}
      </div>
      {open && reach.length > 0 && (
        <p className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
          {reach.map((p) => (
            <span key={p.phase}>
              <AnalysisText text={t.statsPhase(p.phase, p.pulls)} />
            </span>
          ))}
        </p>
      )}
      {stats && pullsAtPost !== null && stats.pulls !== pullsAtPost && (
        <p className="text-amber-200/90">{t.pullsChanged(pullsAtPost, stats.pulls)}</p>
      )}
    </div>
  );
}

function MemoContent({ memo, detail }: { memo: AnalysisMemoMeta; detail: AnalysisMemoDetail }) {
  const t = useMessages().logsAnalysis;
  return (
    <>
      <p className="text-[12px] leading-relaxed break-words whitespace-pre-line text-foreground/85">
        <AnalysisText text={memo.summary} />
      </p>
      {detail.findings.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">{t.noFindings}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {detail.findings.map((f, i) => (
            <li key={i} className={cn("flex min-w-0 flex-col gap-1", FINDING_FRAME[f.type])}>
              <FindingHeader finding={f} />
              <FindingText text={f.text} />
              <FindingEvidence finding={f} />
            </li>
          ))}
        </ul>
      )}
      {detail.body !== null && <MemoBody body={detail.body} />}
      {memo.reviewNote && (
        <p className="text-[12px] leading-relaxed break-words whitespace-pre-line text-muted-foreground">
          {t.reviewNote(memo.reviewNote)}
        </p>
      )}
    </>
  );
}

function FindingText({ text }: { text: string }) {
  const t = useMessages().logsAnalysis;
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_TEXT;
  return (
    <>
      <p
        className={cn(
          "text-[12px] leading-relaxed break-words whitespace-pre-line text-foreground/90",
          long && !open && "line-clamp-5",
        )}
      >
        <AnalysisText text={text} />
      </p>
      {long && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={TEXT_BUTTON}>
          {open ? t.readLess : t.readMore}
        </button>
      )}
    </>
  );
}
