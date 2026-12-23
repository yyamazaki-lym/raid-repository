/**
 * 練習ログ: 分析メモの、見る画面と承認の画面で共通の部品 (2026-12-23)。
 */
"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { countPercent, type AnalysisFinding } from "@/lib/analysis-memo";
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

/** 項目の種類・前回との関係・タグ・「何回中何回」。 */
export function FindingHeader({ finding: f }: { finding: AnalysisFinding }) {
  const m = useMessages();
  const t = m.logsAnalysis;
  const type = { problem: t.typeProblem, progress: t.typeProgress, next: t.typeNext }[f.type];
  const relation =
    f.relation &&
    { new: t.relationNew, continuing: t.relationContinuing, resolved: t.relationResolved }[f.relation];
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
      <span className={cn("rounded-sm border px-1.5", TYPE_TONE[f.type])}>{type}</span>
      {relation && <span>{relation}</span>}
      {f.tag && (
        <span className="rounded-sm border border-border/50 px-1.5">{pullNoteTagLabel(m, f.tag)}</span>
      )}
      {f.count && (
        <span className="break-words tabular-nums">
          {f.count.label ? `${f.count.label}: ` : ""}
          {t.countLine(f.count.hit, f.count.of, countPercent(f.count))}
          {f.previousCount
            ? ` / ${t.previousCount(f.previousCount.hit, f.previousCount.of, countPercent(f.previousCount))}`
            : ""}
        </span>
      )}
    </div>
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
          {body}
        </p>
      )}
    </div>
  );
}
