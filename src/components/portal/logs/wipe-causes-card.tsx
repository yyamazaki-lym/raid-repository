/**
 * 練習ログ: ワイプ原因の内訳カード (2026-09-06 W-1)。
 *
 * 2026-09-07 に `logs-view.tsx` から切り出した (#20)。分割の経緯と依存の
 * 向きは `./README.md` を参照。
 *
 * 2026-12-17 (利用者の要望「右の欄に合わせて縦に伸びて見える」): 隣の
 * フェーズ滞在時間のカードと同じ高さに引き伸ばされ、下が空いていた。
 * 技を 8 つまで出し、初死亡のフェーズを右のカードと同じ形の表にして
 * カードの下端にそろえる (`mt-auto`)。手動の記録の pull 数も母数に出す。
 */
"use client";

import { type WipeCauseCount } from "@/lib/fflogs-fight-detail";
import { phaseTextToneClass } from "@/lib/fflogs-progress";
import { isIntermissionPhase, phaseLabel, phaseName } from "@/lib/fflogs-phase";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { PERF_BAR, PERF_TEXT } from "@/lib/perf-tone";

/** 環境の行に添える「最後に受けた技」の数。残りは「ほか」にまとめる。 */
const LAST_HITS_SHOWN = 3;

/**
 * 敵の技でない死亡 (落下など) の、最後に受けた技の内訳 (2026-12-24)。
 * 死因ではないので、上の行の件数とは別の文にして「推定」と付ける。
 */
function LastHits({ hits, count }: { hits: NonNullable<WipeCauseCount["hits"]>; count: number }) {
  const m = useMessages();
  const shown = hits.slice(0, LAST_HITS_SHOWN);
  const rest = hits.slice(LAST_HITS_SHOWN).reduce((acc, h) => acc + h.count, 0);
  const none = count - hits.reduce((acc, h) => acc + h.count, 0);
  return (
    <p className="pl-2 leading-snug text-muted-foreground" title={m.logs.lastHitHint}>
      {m.logs.lastHitBreakdown(shown, rest, none)}
    </p>
  );
}

/**
 * ワイプ原因の内訳カード (2026-09-06 W-1)。「初死亡の致命技」を技名で数え、
 * 多い順に並べる。絶ではどのフェーズで崩れたかも添える。
 * 誰が落ちたかは出さない (pull 行のジョブ略称までが粒度の上限)。
 */
export function WipeCausesCard({
  causes,
  wipeCount,
  phaseCounts,
  truncated,
  manualPulls = 0,
}: {
  causes: WipeCauseCount[];
  wipeCount: number;
  phaseCounts: Array<{ phase: number; count: number }>;
  truncated: boolean;
  /** 手動の記録の pull 数 (2026-12-17)。死亡が無いので数えない。 */
  manualPulls?: number;
}) {
  const m = useMessages();
  const locale = useLocale();
  const phaseTotal = phaseCounts.reduce((acc, p) => acc + p.count, 0);
  return (
    <div className="flex h-full flex-col gap-1 rounded-md border border-border/40 bg-secondary/15 px-3 py-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase">
          {m.logs.wipeCauses}
        </span>
        <span
          className="font-mono text-[11px] tracking-[0.12em] whitespace-nowrap text-muted-foreground/70"
          title={m.logs.wipeCausesHint}
        >
          {m.logs.wipeCausesSub(wipeCount)}
          {truncated ? m.logs.shownOnly : ""}
        </span>
      </div>
      {manualPulls > 0 && (
        <p className="font-mono text-[11px] leading-snug text-muted-foreground/70">
          {m.logs.manualPullsExcluded(manualPulls)}
        </p>
      )}
      <ul className="flex flex-col gap-0.5" aria-label={m.logs.wipeCausesAria}>
        {causes.map((c) => (
          <li key={c.ability} className="font-mono text-[11px] tabular-nums">
            <div className="flex items-center gap-2">
              <span className={"min-w-0 flex-1 truncate " + PERF_TEXT.bad} title={c.ability}>
                {c.ability}
              </span>
              <span className="relative h-1.5 w-20 shrink-0 overflow-hidden rounded-sm bg-secondary/50">
                <span
                  className={"absolute inset-y-0 left-0 rounded-sm " + PERF_BAR.bad}
                  style={{
                    width: `${Math.max(4, Math.round((c.count / Math.max(1, wipeCount)) * 100))}%`,
                  }}
                  aria-hidden
                />
              </span>
              <span className="w-8 shrink-0 text-right text-muted-foreground">
                ×{c.count}
              </span>
            </div>
            {c.hits && <LastHits hits={c.hits} count={c.count} />}
          </li>
        ))}
      </ul>
      {phaseCounts.length > 0 && (
        <div className="mt-auto flex flex-col gap-0.5 border-t border-border/30 pt-1">
          <span
            className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground/70 uppercase"
            title={m.logs.wipePhaseTitle}
          >
            {m.logs.wipePhaseSection}
          </span>
          <table
            className="w-full border-collapse font-mono text-[12px] tabular-nums"
            aria-label={m.logs.wipePhaseAria}
          >
            <thead>
              <tr className="text-[11px] text-muted-foreground/70">
                <th scope="col" className="py-px pr-2 text-left font-normal">
                  {m.logs.phaseFunnelPhase}
                </th>
                <th scope="col" className="py-px pr-2 text-right font-normal">
                  {m.logs.wipePhaseCount}
                </th>
                <th scope="col" className="py-px text-right font-normal">
                  {m.logs.phaseTimeShare}
                </th>
              </tr>
            </thead>
            <tbody>
              {phaseCounts.map((p) => (
                <tr key={p.phase}>
                  <th scope="row" className="py-px pr-2 text-left font-normal">
                    <span
                      className={phaseTextToneClass(p.phase)}
                      title={isIntermissionPhase(p.phase) ? phaseName(p.phase, locale) : undefined}
                    >
                      {phaseLabel(p.phase, locale)}
                    </span>
                  </th>
                  <td className="py-px pr-2 text-right text-foreground/80">{p.count}</td>
                  <td className="py-px text-right text-muted-foreground">
                    {Math.round((p.count / Math.max(1, phaseTotal)) * 100)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
