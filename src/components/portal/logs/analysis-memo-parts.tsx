/**
 * 練習ログ: 分析メモの、見る画面と承認の画面で共通の部品 (2026-12-23)。
 */
"use client";

import { Fragment, createContext, useContext, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, BarChart3, Film } from "lucide-react";
import { countPercent, groupEvidence, type AnalysisFinding } from "@/lib/analysis-memo";
import { splitAnalysisText, splitByQuery } from "@/lib/analysis-memo-text";
import { pullKey } from "@/lib/fflogs-duplicate-pulls";
import { phaseTextToneClass } from "@/lib/fflogs-progress";
import { buildFflogsReportUrl, formatClock } from "@/lib/fflogs-url";
import { useMessages } from "@/lib/i18n/client";
import { requestShowPull } from "@/lib/portal-commands";
import type { EvidenceVideo } from "@/lib/server/analysis-memos";
import { cn } from "@/lib/utils";
import { pullNoteTagLabel } from "./pull-detail-panel";

export const TEXT_BUTTON =
  "self-start rounded px-1 text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground";

/** 前に見たときから増えた分析の印。 */
export const NEW_MARK =
  "rounded-sm border border-[var(--neon-cyan)]/50 bg-[var(--neon-cyan)]/10 px-1 text-[11px] text-[var(--neon-cyan)]";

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

const QueryContext = createContext("");

/** この中の AI の文で、探した語に印を付ける。 */
export function MarkedQuery({ value, children }: { value: string; children: ReactNode }) {
  return <QueryContext value={value}>{children}</QueryContext>;
}

/**
 * AI の文。フェーズに練習ログと同じ色を、割合に太さを付ける。**文字としてだけ**出す
 * (HTML・Markdown・URL は解釈しない。切り分けは `analysis-memo-text.ts`)。
 */
export function AnalysisText({ text }: { text: string }) {
  const query = useContext(QueryContext);
  return splitByQuery(text, query).map((s, i) =>
    s.hit ? (
      <mark key={i} className="rounded-[2px] bg-amber-300/25 px-0.5 text-inherit">
        {s.text}
      </mark>
    ) : (
      <Fragment key={i}>{coloredParts(s.text)}</Fragment>
    ),
  );
}

function coloredParts(text: string) {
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

/**
 * 根拠の pull。番号は同じページの練習ログの行へ飛び (死亡や注釈はそこで見られる)、
 * 横の印は外で開く: FFLogs と、その pull が始まる場面からの動画 (動画が登録してある
 * pull だけ。URL はサーバーが、登録してある動画から組んだもの)。印の形と色は、練習ログの
 * pull の行と同じ。
 *
 * 同じ番号が別のログにもあるので、2 つ以上にまたがるときは練習日ごとに行を分ける
 * (日付は練習ログの狭い画面の見出しと同じ「12-03」)。
 */
export function FindingEvidence({
  finding,
  videos,
  dates,
}: {
  finding: AnalysisFinding;
  videos: Record<string, EvidenceVideo[]>;
  dates: Record<string, string>;
}) {
  const t = useMessages().logsAnalysis;
  if (finding.evidence.length === 0) return null;
  const groups = groupEvidence(finding.evidence, (e) => dates[pullKey(e)] ?? null);
  const many = groups.length > 1;
  return (
    <div className="flex flex-wrap gap-x-2 gap-y-1 text-[11px] leading-[23px] text-muted-foreground">
      <span className="shrink-0">{t.evidence}:</span>
      <div className={cn("flex min-w-0 flex-1 flex-col gap-1", many && "basis-full sm:basis-0")}>
        {groups.map((g) => (
          <div key={g.key} className="flex min-w-0 gap-x-2">
            {many && (
              <span className="shrink-0 font-mono text-foreground/80 tabular-nums" title={g.date ?? undefined}>
                {g.date === null
                  ? t.evidenceLog(g.nth ?? 1)
                  : `${g.date.slice(5)}${g.nth === null ? "" : ` (${g.nth})`}`}
              </span>
            )}
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {g.pulls.map((e) => (
                // pull と動画は、狭い画面でも別の行に分けない。
                <span key={pullKey(e)} className="inline-flex items-center gap-1 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => requestShowPull({ reportCode: e.reportCode, fightId: e.fightId })}
                    title={t.evidenceShowTitle(e.fightId)}
                    aria-label={t.evidenceShowTitle(e.fightId)}
                    className="font-mono text-[var(--neon-cyan)] tabular-nums underline underline-offset-2 hover:text-foreground"
                  >
                    #{e.fightId}
                  </button>
                  <a
                    href={buildFflogsReportUrl(e.reportCode, e.fightId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={t.evidenceLinkTitle(e.reportCode, e.fightId)}
                    aria-label={t.evidenceLinkTitle(e.reportCode, e.fightId)}
                    className="inline-flex h-[22px] w-5 items-center justify-center rounded-sm border border-amber-400/45 bg-amber-400/10 text-amber-200 transition-colors hover:bg-amber-400/20"
                  >
                    <BarChart3 className="h-2.5 w-2.5" aria-hidden />
                  </a>
                  <EvidenceVideos videos={videos[pullKey(e)] ?? []} fightId={e.fightId} />
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** マークは 1 個だけ置き、右に動画の番号を並べる (練習ログの pull の行と同じ)。 */
function EvidenceVideos({ videos, fightId }: { videos: readonly EvidenceVideo[]; fightId: number }) {
  const m = useMessages();
  if (videos.length === 0) return null;
  return (
    <span className="inline-flex h-[22px] items-stretch overflow-hidden rounded-sm border border-violet-400/45 bg-violet-400/10">
      {/* 14px: 幅 360 で、動画 2 本の pull が 1 行に 2 つ並ぶ大きさ。 */}
      <span className="inline-flex w-3.5 shrink-0 items-center justify-center text-violet-200/70" aria-hidden>
        <Film className="h-2.5 w-2.5" />
      </span>
      {videos.map((v) => {
        const name = v.label?.trim() || m.logs.videoNth(v.nth);
        const label = m.logsAnalysis.evidenceVideoTitle(fightId, name, formatClock(v.seconds));
        return (
          <a
            key={v.id}
            href={v.href}
            target="_blank"
            rel="noopener noreferrer"
            title={label}
            aria-label={label}
            className="inline-flex w-5 items-center justify-center border-l border-violet-400/35 font-mono leading-none text-violet-200 tabular-nums transition-colors hover:bg-violet-400/20"
          >
            {v.nth}
          </a>
        );
      })}
    </span>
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
