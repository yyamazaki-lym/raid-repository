/**
 * 練習ログ: 分析メモの 1 件 (2026-12-24 に `analysis-memos-card.tsx` から切り出した)。
 *
 * ふだんの一覧・承認待ち・公開していないメモ・探した結果 (`analysis-memo-search.tsx`) の
 * どれも、この行を使う。項目・長文・同じ期間の数字は、開いたときに読む。
 */
"use client";

import { useId, useState, useTransition } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { useMessages } from "@/lib/i18n/client";
import type { Messages } from "@/lib/i18n/messages";
import { useServerText } from "@/lib/i18n/use-server-text";
import { jstDateTimeString } from "@/lib/jst-date";
import { safeAction } from "@/lib/safe-action";
import { fetchAnalysisMemoDetailAction } from "@/lib/server/analysis-memo-actions";
import type { AnalysisMemoDetail, AnalysisMemoHit, AnalysisMemoMeta } from "@/lib/server/analysis-memos";
import { cn } from "@/lib/utils";
import {
  AnalysisText,
  FINDING_FRAME,
  FindingEvidence,
  FindingHeader,
  MemoBody,
  NEW_MARK,
  TEXT_BUTTON,
} from "./analysis-memo-parts";
import { AnalysisMemoReview, DeleteMemoButton, WithdrawMemoForm } from "./analysis-memo-review";

/** これより長い項目の文は畳む。 */
const LONG_TEXT = 300;

/** 一覧の行の DOM id (練習日の行から飛んで来る先)。 */
export const memoAnchorId = (memoId: string): string => `analysis-memo-${memoId}`;

/** 対象の期間 (日次は 1 日、週次は火〜月)。 */
export function periodLabel(memo: AnalysisMemoMeta): string {
  const p = memo.period;
  return !p || p.from === p.to ? memo.subject : `${p.from} – ${p.to}`;
}

function archivedReasonLabel(m: Messages, memo: AnalysisMemoMeta): string | null {
  const t = m.logsAnalysis;
  if (memo.archivedReason === "rejected") return t.reasonRejected;
  if (memo.archivedReason === "withdrawn") return t.reasonWithdrawn;
  return memo.archivedReason === "replaced" ? t.reasonReplaced : null;
}

export function MemoRow({
  memo,
  isAdmin,
  isNew,
  hit = null,
}: {
  memo: AnalysisMemoMeta;
  isAdmin: boolean;
  /** 前に見たときから増えた分析か。 */
  isNew: boolean;
  /** 探した結果として出すとき: 探した語が出てくる項目。 */
  hit?: AnalysisMemoHit | null;
}) {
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
    // 探した結果には付けない (隠れている一覧の同じ分析と、id が重なる)。
    <li
      id={hit ? undefined : memoAnchorId(memo.id)}
      className="scroll-mt-24 rounded-md border border-border/40 bg-background/30"
    >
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
            {isNew && <span className={NEW_MARK}>{t.newMark}</span>}
            {/* 週次と日次が混ざる所では、どちらかを出す。 */}
            {(isDraft || reason || hit) && (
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
            {memo.erased ? t.erasedTitle : <AnalysisText text={detail?.title ?? memo.title} />}
          </span>
          {/* 開いた後は下に全文が出るので、畳んでいる間だけ出す。 */}
          {!open && !memo.erased && !hit?.findings.length && (
            <span className="line-clamp-2 text-[12px] leading-relaxed break-words text-muted-foreground">
              <AnalysisText text={detail?.summary ?? memo.summary} />
            </span>
          )}
        </span>
      </button>
      {hit && !open && <HitFindings hit={hit} />}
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
              {t.source(detail.generator, jstDateTimeString(new Date(detail.dataAsOf)))}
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

/** 探した語が出てくる項目 (畳んでいる間だけ。開けば全部の項目が出る)。 */
function HitFindings({ hit }: { hit: AnalysisMemoHit }) {
  const t = useMessages().logsAnalysis;
  if (hit.findings.length === 0) {
    return hit.bodyOnly ? (
      <p className="px-2.5 pb-2 pl-8 text-[11px] text-muted-foreground/80">{t.searchBodyOnly}</p>
    ) : null;
  }
  return (
    <ul className="flex flex-col gap-2.5 px-2.5 pb-2.5 pl-8">
      {hit.findings.map((f, i) => (
        <li key={i} className={cn("flex min-w-0 flex-col gap-1", FINDING_FRAME[f.type])}>
          <FindingHeader finding={f} />
          <p className="line-clamp-3 text-[12px] leading-relaxed break-words text-foreground/85">
            <AnalysisText text={f.text} />
          </p>
        </li>
      ))}
    </ul>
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
        <AnalysisText text={detail.summary} />
      </p>
      {detail.findings.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">{t.noFindings}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {detail.findings.map((f, i) => (
            <li key={i} className={cn("flex min-w-0 flex-col gap-1", FINDING_FRAME[f.type])}>
              <FindingHeader finding={f} />
              <FindingText text={f.text} />
              <FindingEvidence finding={f} videos={detail.videos} dates={detail.dates} />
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
