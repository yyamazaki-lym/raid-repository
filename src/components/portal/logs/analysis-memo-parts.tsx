/**
 * 練習ログ: 分析メモの、見る画面と承認の画面で共通の部品 (2026-12-23)。
 */
"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, ExternalLink } from "lucide-react";
import { countPercent, type AnalysisFinding } from "@/lib/analysis-memo";
import { splitAnalysisText } from "@/lib/analysis-memo-text";
import { phaseTextToneClass } from "@/lib/fflogs-progress";
import { buildFflogsReportUrl } from "@/lib/fflogs-url";
import { useMessages } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { pullNoteTagLabel } from "./pull-detail-panel";

export const TEXT_BUTTON =
  "self-start rounded px-1 text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground";

const TYPE_TONE: Record<AnalysisFinding["type"], string> = {
  problem: "border-rose-400/40 bg-rose-400/10 text-rose-200",
  progress: "border-emerald-400/40 bg-emerald-400/10 text-emerald-200",
  next: "border-sky-400/40 bg-sky-400/10 text-sky-200",
};

/** 項目の左の線。種類が、札を読まなくても分かるように (見る画面と承認の画面で同じ)。 */
export const FINDING_FRAME: Record<AnalysisFinding["type"], string> = {
  problem: "border-l-2 border-rose-400/60 pl-2.5",
  progress: "border-l-2 border-emerald-400/60 pl-2.5",
  next: "border-l-2 border-sky-400/60 pl-2.5",
};

/**
 * AI の文。フェーズに練習ログと同じ色を、割合に太さを付ける。**文字としてだけ**出す
 * (HTML・Markdown・URL は解釈しない。切り分けは `analysis-memo-text.ts`)。
 */
export function AnalysisText({ text }: { text: string }) {
  return splitAnalysisText(text).map((p, i) =>
    p.phase !== undefined ? (
      <span key={i} className={cn("font-semibold", phaseTextToneClass(p.phase))}>
        {p.text}
      </span>
    ) : p.percent ? (
      <span key={i} className="font-semibold text-foreground tabular-nums">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );
}

/** 項目の種類・前回との関係・タグと、「何回中何回」。 */
export function FindingHeader({ finding: f }: { finding: AnalysisFinding }) {
  const m = useMessages();
  const t = m.logsAnalysis;
  const type = { problem: t.typeProblem, progress: t.typeProgress, next: t.typeNext }[f.type];
  const relation =
    f.relation &&
    { new: t.relationNew, continuing: t.relationContinuing, resolved: t.relationResolved }[f.relation];
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[11px] text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={cn("rounded-sm border px-1.5", TYPE_TONE[f.type])}>{type}</span>
        {relation && <span className="rounded-sm border border-border/50 px-1.5">{relation}</span>}
        {f.tag && (
          <span className="rounded-sm border border-border/50 px-1.5">{pullNoteTagLabel(m, f.tag)}</span>
        )}
      </div>
      {f.count && <CountLine count={f.count} previous={f.previousCount} />}
    </div>
  );
}

/**
 * 「何回中何回」。割合を大きく、母数は横に小さく (少ない母数の割合だけを見せない)。
 *
 * 増減には**良し悪しの色を付けない**。何を数えたかは項目ごとに違い、「P4 → P5 の到達」は
 * 増えるほど良く、「塔で全滅」は増えるほど悪い。向きだけを出す。
 */
function CountLine({
  count,
  previous,
}: {
  count: NonNullable<AnalysisFinding["count"]>;
  previous: AnalysisFinding["previousCount"];
}) {
  const t = useMessages().logsAnalysis;
  const percent = countPercent(count);
  const delta = previous ? percent - countPercent(previous) : 0;
  const Arrow = delta > 0 ? ArrowUp : ArrowDown;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
      {count.label && (
        <span className="min-w-0 break-words text-foreground/80">
          <AnalysisText text={count.label} />
        </span>
      )}
      {/* 割合と母数は、狭い画面でも別の行に分けない。 */}
      <span className="whitespace-nowrap">
        <span className="mr-1 text-[16px] leading-tight font-semibold text-foreground">{percent}%</span>{" "}
        {t.countOf(count.hit, count.of)}
      </span>
      {previous && (
        <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
          <span className="inline-flex items-center gap-0.5 self-center rounded-sm border border-border/50 px-1 text-foreground/80">
            {delta !== 0 && <Arrow className="h-2.5 w-2.5 shrink-0" aria-hidden />}
            {t.countDelta(delta)}
          </span>
          <span>{t.previousCount(previous.hit, previous.of, countPercent(previous))}</span>
        </span>
      )}
    </p>
  );
}

/** 根拠の pull への FFLogs のリンク。 */
export function FindingEvidence({ finding }: { finding: AnalysisFinding }) {
  const t = useMessages().logsAnalysis;
  if (finding.evidence.length === 0) return null;
  // 同じ番号が別のログにもあるので、2 本以上のログにまたがるときだけ頭を付ける。
  const manyReports = new Set(finding.evidence.map((e) => e.reportCode)).size > 1;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
      {t.evidence}:
      {finding.evidence.map((e) => (
        <a
          key={`${e.reportCode}:${e.fightId}`}
          href={buildFflogsReportUrl(e.reportCode, e.fightId)}
          target="_blank"
          rel="noopener noreferrer"
          title={t.evidenceLinkTitle(e.reportCode, e.fightId)}
          className="inline-flex items-center gap-0.5 font-mono text-[var(--neon-cyan)] tabular-nums underline underline-offset-2 hover:text-foreground"
        >
          {manyReports ? `${e.reportCode.slice(0, 4)}…` : ""}#{e.fightId}
          <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden />
        </a>
      ))}
    </p>
  );
}

/** 補足の長文。ふだんは畳んでおく。 */
export function MemoBody({ body }: { body: string }) {
  const t = useMessages().logsAnalysis;
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={TEXT_BUTTON}>
        {open ? t.hideBody : t.showBody(body.length)}
      </button>
      {open && (
        <p className="rounded-sm border border-border/30 px-2 py-1.5 text-[12px] leading-relaxed break-words whitespace-pre-line text-foreground/85">
          <AnalysisText text={body} />
        </p>
      )}
    </div>
  );
}
