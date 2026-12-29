/**
 * 練習ログ: フェーズ滞在時間 + 各フェーズへの初到達カード
 * (2026-09-06 W-2 / 初到達は 2026-09-07)。絶でのみ表示する。
 *
 * 2026-09-07 に `logs-view.tsx` から切り出した (#20)。分割の経緯と依存の
 * 向きは `./README.md` を参照。
 *
 * 2026-12-17 (利用者の要望「2 行に折り返して美しくない」): 滞在時間の凡例と
 * 初到達の並びを、フェーズごとの 1 つの表 (滞在・割合・初到達まで) にまとめた。
 * 見出しの横の母数の文も、合計だけを残して下の 1 行へ移し、手動の記録の
 * pull 数 (フェーズが無いので数えない) を出すようにした。
 *
 * 2026-12-23: 滞在時間がまだ取れていないフェーズも、初到達が分かれば行を出す
 * (滞在・割合は「—」)。以前は滞在時間のある行だけで、到達しているフェーズが
 * 表から抜けていた。
 */
"use client";

import { type PhaseFirstReach, formatMs } from "@/lib/fflogs-fight-detail";
import { phaseCardIds, type PhaseFunnel } from "@/lib/fflogs-phase-totals";
import { phaseBarToneClass, phaseTextToneClass } from "@/lib/fflogs-progress";
import { isIntermissionPhase, phaseLabel, phaseName } from "@/lib/fflogs-phase";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { PencilLine } from "lucide-react";
import type { ManualMark } from "@/lib/practice-log-manual-merge";

/** 表の見出しのセル・本文のセルの共通の形 (直近 2 週の表とそろえる)。 */
const TH = "py-px pr-2 text-right font-normal";
const TD = "py-px pr-2 text-right";

/** 表のフェーズの欄。幕間は、どのフェーズの後かを hover に出す (2026-12-29)。 */
function PhaseCell({ phase }: { phase: number }) {
  const locale = useLocale();
  return (
    <span
      className={phaseTextToneClass(phase)}
      title={isIntermissionPhase(phase) ? phaseName(phase, locale) : undefined}
    >
      {phaseLabel(phase, locale)}
    </span>
  );
}

/**
 * フェーズ滞在時間カード (2026-09-06 W-2、絶のみ)。取得済み pull の各
 * フェーズ滞在時間を合計し、積み上げバー + 表で出す。「P3 に時間の
 * 何割を使っているか」がそのまま練習の重心になる。
 */
export function PhaseTimeCard({
  totals,
  firstReach,
  truncated,
  allPulls,
  totalPulls,
  manualPulls = 0,
  funnel = null,
  funnelManualPulls = 0,
}: {
  totals: Array<{ id: number; ms: number; share: number }>;
  /** 各フェーズへの初到達 (2026-09-07)。空なら列を「—」にする。 */
  firstReach: Array<PhaseFirstReach & { manual?: ManualMark }>;
  truncated: boolean;
  /** 全件集計のときの母数 (pull 数)。null なら表示中の明細からの集計。 */
  allPulls: number | null;
  /** カテゴリの全 pull 数 (手動の記録の pull を含む)。 */
  totalPulls: number;
  /** 手動の記録の pull 数 (2026-12-17)。フェーズが無いので集計に入らない。 */
  manualPulls?: number;
  /** 直近 2 週の突破の表 (2026-12-16)。null かフェーズが 1 つなら節ごと出さない。 */
  funnel?: PhaseFunnel | null;
  /** 直近 2 週の範囲にある手動の記録の pull 数 (2026-12-17)。 */
  funnelManualPulls?: number;
}) {
  const m = useMessages();
  const locale = useLocale();
  const totalMs = totals.reduce((acc, t) => acc + t.ms, 0);
  // 2026-09-07: フェーズ遷移は 2026-09-06 以降に取得した pull にしか無く、
  // 古い pull は同期の取り直し (1 回 40 レポート) で順に埋まる。手動の記録の
  // pull にもフェーズは無い。どちらも数えていないことが分かる表記にする。
  const missing =
    allPulls !== null ? Math.max(0, totalPulls - manualPulls - allPulls) : 0;
  const reachById = new Map(firstReach.map((r) => [r.id, r]));
  const totalById = new Map(totals.map((t) => [t.id, t]));
  return (
    <div className="flex h-full flex-col gap-1 rounded-md border border-border/40 bg-secondary/15 px-3 py-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase">
          {m.logs.phaseTimeTitle}
        </span>
        <span className="font-mono text-[11px] tracking-[0.12em] whitespace-nowrap text-muted-foreground/70 tabular-nums">
          {m.logs.phaseTimeTotal(formatMs(totalMs))}
        </span>
      </div>
      <p
        className="font-mono text-[11px] leading-snug text-muted-foreground/70"
        title={missing > 0 ? m.logs.phaseTimePartialTitle : undefined}
      >
        {allPulls !== null
          ? m.logs.phaseTimeCoverage(allPulls, manualPulls, missing)
          : truncated
            ? m.logs.shownOnly.trim()
            : null}
      </p>
      <div
        className="flex h-2 w-full overflow-hidden rounded-sm bg-secondary/50"
        role="img"
        aria-label={totals
          .map((t) => `${phaseLabel(t.id, locale)} ${Math.round(t.share * 100)}%`)
          .join(" / ")}
      >
        {totals.map((t) => (
          <span
            key={t.id}
            className={phaseBarToneClass(t.id)}
            style={{ width: `${t.share * 100}%` }}
            title={`${phaseName(t.id, locale)}: ${formatMs(t.ms)} (${Math.round(t.share * 100)}%)`}
          />
        ))}
      </div>
      <table
        className="w-full border-collapse font-mono text-[12px] tabular-nums"
        aria-label={m.logs.phaseTimeAria}
      >
        <thead>
          <tr className="text-[11px] text-muted-foreground/70">
            <th scope="col" className="py-px pr-2 text-left font-normal">
              {m.logs.phaseFunnelPhase}
            </th>
            <th scope="col" className={TH}>
              {m.logs.phaseTimeStay}
            </th>
            <th scope="col" className={TH}>
              {m.logs.phaseTimeShare}
            </th>
            <th scope="col" className={TH + " pr-0"} title={m.logs.phaseFirstReachHint}>
              {m.logs.phaseFirstReachTitle}
            </th>
          </tr>
        </thead>
        <tbody>
          {phaseCardIds(totals, firstReach).map((id) => {
            const t = totalById.get(id) ?? null;
            const r = reachById.get(id) ?? null;
            return (
              <tr key={id}>
                <th scope="row" className="py-px pr-2 text-left font-normal">
                  <PhaseCell phase={id} />
                </th>
                <td
                  className={TD + (t ? " text-foreground/80" : " text-muted-foreground/60")}
                  title={t ? undefined : m.logs.phaseTimeUnknownTitle}
                >
                  {t ? formatMs(t.ms) : "—"}
                </td>
                <td className={TD + (t ? " text-muted-foreground" : " text-muted-foreground/60")}>
                  {t ? `${Math.round(t.share * 100)}%` : "—"}
                </td>
                <td
                  className={TD + " pr-0 whitespace-nowrap"}
                  title={
                    r === null
                      ? undefined
                      : // 2026-11-08: 手動の記録の日に初到達 / 手動の pull を含む。
                        r.manual === "first"
                        ? m.logsManual.milestoneFirstTitle(r.date ?? "")
                        : r.manual === "partial"
                          ? `${r.date ?? ""} / ${m.logsManual.milestonePartialTitle}`
                          : (r.date ?? undefined)
                  }
                >
                  {r === null ? (
                    <span className="text-muted-foreground/60">—</span>
                  ) : (
                    <span className="inline-flex items-baseline justify-end gap-1">
                      <span className="text-foreground/80">
                        {r.manual === "first" ? "—" : formatMs(r.ms)}
                      </span>
                      {r.manual && (
                        <PencilLine
                          className="h-2.5 w-2.5 shrink-0 self-center text-amber-200/80"
                          aria-label={m.logsManual.badge}
                        />
                      )}
                      <span className="text-muted-foreground/80">
                        ({m.logs.pulls(r.pulls)})
                      </span>
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {funnel && funnel.rows.length > 1 && (
        <PhaseFunnelTable funnel={funnel} manualPulls={funnelManualPulls} />
      )}
    </div>
  );
}

/**
 * 直近 2 週の突破の表 (2026-12-16、調査 第 5 回)。滞在時間・初到達は全期間の
 * 集計なので、「今どこで止まっているか」をここで出す。数は pull 単位だけ
 * (個人は出さない)。いちばん多く終わったフェーズの「ここで全滅」を目立たせる。
 *
 * 列は 4 つ (フェーズ / 到達 / ここで全滅 / 突破率)。2026-12-17 に、列の名前を
 * 「そこで終了 / 次へ」から直し (利用者の要望「直感的でない」)、範囲と pull 数を
 * マウスを載せなくても見える形にした。
 */
function PhaseFunnelTable({
  funnel,
  manualPulls,
}: {
  funnel: PhaseFunnel;
  manualPulls: number;
}) {
  const m = useMessages();
  const last = funnel.rows[funnel.rows.length - 1]?.id ?? null;
  const maxEnded = Math.max(...funnel.rows.map((r) => r.endedHere));
  return (
    // `mt-auto`: 隣のワイプ原因のカードの方が高いとき、空きを表の間に置き、
    // 下端の表の位置を左右でそろえる (2026-12-17)。
    <div className="mt-auto flex flex-col gap-0.5 border-t border-border/30 pt-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span
          className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground/70 uppercase"
          title={m.logs.phaseFunnelHint}
        >
          {m.logs.phaseFunnelTitle}
        </span>
        <span className="font-mono text-[11px] whitespace-nowrap text-muted-foreground/70 tabular-nums">
          {m.logs.phaseFunnelRange(
            funnel.from.slice(5),
            funnel.to.slice(5),
            funnel.pulls,
          )}
        </span>
      </div>
      {manualPulls > 0 && (
        <p className="font-mono text-[11px] leading-snug text-muted-foreground/70">
          {m.logs.manualPullsExcluded(manualPulls)}
        </p>
      )}
      <table
        className="w-full border-collapse font-mono text-[12px] tabular-nums"
        aria-label={m.logs.phaseFunnelAria}
        title={m.logs.phaseFunnelHint}
      >
        <thead>
          <tr className="text-[11px] text-muted-foreground/70">
            <th scope="col" className="py-px pr-2 text-left font-normal">
              {m.logs.phaseFunnelPhase}
            </th>
            <th scope="col" className={TH}>
              {m.logs.phaseFunnelReached}
            </th>
            <th scope="col" className={TH}>
              {m.logs.phaseFunnelEnded}
            </th>
            <th scope="col" className={TH + " pr-0"}>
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
                  <PhaseCell phase={r.id} />
                </th>
                <td className={TD + " text-foreground/80"}>{r.reached}</td>
                <td className={TD + " " + (stuck ? "text-amber-200" : "text-muted-foreground")}>
                  {r.endedHere}
                </td>
                <td className={TD + " pr-0 text-foreground/80"}>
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
