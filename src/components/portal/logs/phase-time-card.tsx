/**
 * 練習ログ: フェーズ滞在時間 + 各フェーズへの初到達カード
 * (2026-09-06 W-2 / 初到達は 2026-09-07)。絶でのみ表示する。
 *
 * 2026-09-07 に `logs-view.tsx` から切り出した (#20)。分割の経緯と依存の
 * 向きは `./README.md` を参照。
 */
"use client";

import { type PhaseFirstReach, formatMs } from "@/lib/fflogs-fight-detail";
import type { PhaseFunnel } from "@/lib/fflogs-phase-totals";
import { phaseBarToneClass, phaseTextToneClass } from "@/lib/fflogs-progress";
import { useMessages } from "@/lib/i18n/client";
import { PencilLine } from "lucide-react";
import type { ManualMark } from "@/lib/practice-log-manual-merge";

/**
 * フェーズ滞在時間カード (2026-09-06 W-2、絶のみ)。取得済み pull の各
 * フェーズ滞在時間を合計し、積み上げバー + 凡例で出す。「P3 に時間の
 * 何割を使っているか」がそのまま練習の重心になる。
 */
export function PhaseTimeCard({
  totals,
  firstReach,
  truncated,
  allPulls,
  totalPulls,
  funnel = null,
}: {
  totals: Array<{ id: number; ms: number; share: number }>;
  /** 各フェーズへの初到達 (2026-09-07)。空なら節ごと出さない。 */
  firstReach: Array<PhaseFirstReach & { manual?: ManualMark }>;
  truncated: boolean;
  /** 全件集計のときの母数 (pull 数)。null なら表示中の明細からの集計。 */
  allPulls: number | null;
  /** カテゴリの全 pull 数。母数がこれより少ないときに「情報あり N / 全 M」と出す。 */
  totalPulls: number;
  /** 直近 2 週の突破の表 (2026-12-16)。null かフェーズが 1 つなら節ごと出さない。 */
  funnel?: PhaseFunnel | null;
}) {
  const m = useMessages();
  const totalMs = totals.reduce((acc, t) => acc + t.ms, 0);
  // 2026-09-07: フェーズ遷移は 2026-09-06 以降に取得した pull にしか無く、
  // 古い pull は同期の取り直し (1 回 40 レポート) で順に埋まる。母数が全 pull
  // より少ない間は、それが分かる表記にする (実機: 「P7 が 12 分は短すぎる」)。
  const partial = allPulls !== null && allPulls < totalPulls;
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border/40 bg-secondary/15 px-3 py-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase">
          {m.logs.phaseTimeTitle}
        </span>
        <span
          className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground/70"
          title={partial ? m.logs.phaseTimePartialTitle : undefined}
        >
          {m.logs.phaseTimeTotal(formatMs(totalMs))}
          {allPulls !== null
            ? partial
              ? m.logs.phaseTimePartial(allPulls, totalPulls)
              : m.logs.phaseTimeAll(allPulls)
            : truncated
              ? m.logs.shownOnly
              : ""}
        </span>
      </div>
      <div
        className="flex h-2 w-full overflow-hidden rounded-sm bg-secondary/50"
        role="img"
        aria-label={totals
          .map((t) => `P${t.id} ${Math.round(t.share * 100)}%`)
          .join(" / ")}
      >
        {totals.map((t) => (
          <span
            key={t.id}
            className={phaseBarToneClass(t.id)}
            style={{ width: `${t.share * 100}%` }}
            title={`P${t.id}: ${formatMs(t.ms)} (${Math.round(t.share * 100)}%)`}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-2 gap-y-0.5" aria-label={m.logs.phaseTimeAria}>
        {totals.map((t) => (
          <li
            key={t.id}
            className="inline-flex items-baseline gap-1 whitespace-nowrap font-mono text-[12px] tabular-nums"
          >
            <span className={phaseTextToneClass(t.id)}>
              P{t.id}
            </span>
            <span className="text-foreground/80">{Math.round(t.share * 100)}%</span>
            <span className="text-muted-foreground">{formatMs(t.ms)}</span>
          </li>
        ))}
      </ul>
      {/* 2026-09-07 実機要望: 各フェーズに初めて到達するまでの累計戦闘時間。
          滞在時間 (どこで時間を使ったか) の下に、進捗の節目を並べる。 */}
      {firstReach.length > 0 && (
        <div className="mt-1 flex flex-col gap-0.5 border-t border-border/30 pt-1">
          <span
            className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground/70 uppercase"
            title={m.logs.phaseFirstReachHint}
          >
            {m.logs.phaseFirstReachTitle}
          </span>
          <ul
            className="flex flex-wrap gap-x-2 gap-y-0.5"
            aria-label={m.logs.phaseFirstReachAria}
          >
            {firstReach.map((r) => (
              <li
                key={r.id}
                className="inline-flex items-baseline gap-1 whitespace-nowrap font-mono text-[12px] tabular-nums"
                title={
                  // 2026-11-08: 手動の記録の日に初到達 / 手動の pull を含む。
                  r.manual === "first"
                    ? m.logsManual.milestoneFirstTitle(r.date ?? "")
                    : r.manual === "partial"
                      ? `${r.date ?? ""} / ${m.logsManual.milestonePartialTitle}`
                      : (r.date ?? undefined)
                }
              >
                <span className={phaseTextToneClass(r.id)}>
                  P{r.id}
                </span>
                <span className="text-foreground/80">
                  {r.manual === "first" ? "—" : formatMs(r.ms)}
                </span>
                {r.manual && (
                  <PencilLine className="h-2.5 w-2.5 shrink-0 self-center text-amber-200/80" aria-label={m.logsManual.badge} />
                )}
                <span className="text-muted-foreground/80">
                  ({m.logs.pulls(r.pulls)})
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {funnel && funnel.rows.length > 1 && <PhaseFunnelTable funnel={funnel} />}
    </div>
  );
}

/**
 * 直近 2 週の突破の表 (2026-12-16、調査 第 5 回)。滞在時間・初到達は全期間の
 * 集計なので、「今どこで止まっているか」をここで出す。数は pull 単位だけ
 * (個人は出さない)。いちばん多く終わったフェーズの「そこで終了」を目立たせる。
 *
 * 列は 4 つ (フェーズ / 到達 / そこで終了 / 次へ)。幅の狭い画面でも数字が
 * 短いので 1 行に収まる (375px の幅で測った)。
 */
function PhaseFunnelTable({ funnel }: { funnel: PhaseFunnel }) {
  const m = useMessages();
  const last = funnel.rows[funnel.rows.length - 1]?.id ?? null;
  const maxEnded = Math.max(...funnel.rows.map((r) => r.endedHere));
  return (
    <div className="mt-1 flex flex-col gap-0.5 border-t border-border/30 pt-1">
      <span
        className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground/70 uppercase"
        title={m.logs.phaseFunnelHint(funnel.from, funnel.to, funnel.pulls)}
      >
        {m.logs.phaseFunnelTitle}
      </span>
      <table
        className="w-full max-w-sm border-collapse font-mono text-[12px] tabular-nums"
        aria-label={m.logs.phaseFunnelAria}
      >
        <thead>
          <tr className="text-[11px] text-muted-foreground/70">
            <th scope="col" className="py-px pr-2 text-left font-normal">
              {m.logs.phaseFunnelPhase}
            </th>
            <th scope="col" className="py-px pr-2 text-right font-normal">
              {m.logs.phaseFunnelReached}
            </th>
            <th scope="col" className="py-px pr-2 text-right font-normal">
              {m.logs.phaseFunnelEnded}
            </th>
            <th scope="col" className="py-px text-right font-normal">
              {m.logs.phaseFunnelNext}
            </th>
          </tr>
        </thead>
        <tbody>
          {funnel.rows.map((r) => {
            const isLast = r.id === last;
            const stuck = maxEnded > 0 && r.endedHere === maxEnded;
            return (
              <tr key={r.id}>
                <th scope="row" className="py-px pr-2 text-left font-normal">
                  <span className={phaseTextToneClass(r.id)}>P{r.id}</span>
                </th>
                <td className="py-px pr-2 text-right text-foreground/80">
                  {r.reached}
                </td>
                <td
                  className={
                    "py-px pr-2 text-right " +
                    (stuck ? "text-amber-200" : "text-muted-foreground")
                  }
                >
                  {r.endedHere}
                </td>
                <td className="py-px text-right text-foreground/80">
                  {isLast
                    ? r.advanced > 0
                      ? m.logs.phaseFunnelKills(r.advanced)
                      : "—"
                    : `${Math.round((r.advanced / r.reached) * 100)}%`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
