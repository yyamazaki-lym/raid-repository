/**
 * 練習ログ: 技ごとのワイプの推移のカード (2026-12-24)。
 *
 * ワイプ原因のカード (`wipe-causes-card.tsx`、全期間の合計) のすぐ下に置き、
 * 同じ数え方を練習の週 (火〜月) ごとに並べる。どの技を越えて、今どの技で
 * 止まっているかを見るためのもの。数え方と並びは `@/lib/wipe-cause-weeks`。
 *
 * ## 見せ方
 *
 * - **行 = 技・列 = 週の表**にし、マスの濃さ (1 色) で割合、数字で回数を出す。
 *   折れ線にしないのは、技が 8 本になると線の色で見分けられないため。表なら
 *   色を読めなくても数字だけで同じことが分かる。
 * - 層 / フェーズごとに合計の行を置き、技はその下に字下げする。載せていない技と
 *   技名の分からない wipe も合計には入るので、技の行だけでは見えない流れが分かる。
 *   区間の無いコンテンツは合計の行を出さず、「その他」「不明」の行を足す。
 * - 新しい週が右。週が増えて横に入りきらないときは枠の中だけで横に動かし、
 *   最初から右端 (最近の週) を見せる。
 * - 直近 2 週で 0 回の技は名前を薄くする。「越えた」とは書かない — その場面まで
 *   行っていないだけのこともあるので、事実 (0 回) だけを出す。
 * - 誰が落ちたかは出さない (ワイプ原因のカードと同じ)。
 */
"use client";

import { Fragment, useEffect, useRef } from "react";
import { unknownAbilityLabel } from "@/lib/fflogs-fight-detail";
import { useLocale, useMessages } from "@/lib/i18n/client";
import {
  wipeShareLevel,
  type WipeCauseWeekRow,
  type WipeCauseWeeks,
} from "@/lib/wipe-cause-weeks";

/** 濃さ 0〜6 (`wipeShareLevel`)。文字の読みやすさのため 60% より濃くしない。 */
const LEVEL_BG = [
  "",
  "bg-rose-400/10",
  "bg-rose-400/18",
  "bg-rose-400/28",
  "bg-rose-400/38",
  "bg-rose-400/48",
  "bg-rose-400/60",
] as const;

/** 左の技名の欄の地の色。横に動くマスが透けないよう、カードと同じ色を不透明で塗る。 */
const STICKY_BG = "bg-[color-mix(in_oklab,var(--secondary)_15%,var(--background))]";
const STICKY = "sticky left-0 z-10 pr-2 text-left font-normal " + STICKY_BG;
const CELL = "h-6 min-w-8 rounded-sm px-1 text-center sm:min-w-9";

/** `YYYY-MM-DD` → `M/D`。 */
function monthDay(ymd: string): string {
  return `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;
}

export type SegmentTag = { label: string; className: string };

export function WipeWeeksCard({
  data,
  segmentTag,
  truncated,
}: {
  data: WipeCauseWeeks;
  /** 層 / フェーズの短い名前と識別色。区間の無いコンテンツは null。 */
  segmentTag: (segment: number | null) => SegmentTag | null;
  truncated: boolean;
}) {
  const m = useMessages();
  const locale = useLocale();
  const { weeks, groups, others, unknown, recent } = data;
  const grouped = groups.some((g) => g.segment !== null);
  const quiet = groups.flatMap((g) => g.rows).filter((r) => r.quiet);
  // 区間の無いコンテンツだけ、残りを 2 行に分けて出す (足すと下の wipe の数と合う)。
  const rest = grouped
    ? []
    : [
        { label: m.logs.wipeWeeksOthers, title: m.logs.wipeWeeksOthersTitle, counts: others },
        {
          label: unknownAbilityLabel(locale),
          title: m.logs.wipeWeeksUnknownTitle,
          counts: unknown,
        },
      ];
  const scroller = useRef<HTMLDivElement>(null);
  // 週が入りきらない幅では、最近の週 (右端) から見せる。
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [weeks.length]);

  /** 文の中の技名 (区間の名札つき)。 */
  const named = (r: WipeCauseWeekRow) => {
    const tag = segmentTag(r.segment);
    return (
      <>
        {tag && <span className={"font-mono " + tag.className}>{tag.label} </span>}
        {r.ability}
      </>
    );
  };
  /** 週ごとの回数のマス。 */
  const cells = (name: string, counts: number[], strong = false) =>
    counts.map((n, i) => {
      const w = weeks[i]!;
      return (
        <td
          key={w.start}
          title={m.logs.wipeWeeksCell(
            name,
            monthDay(w.start),
            monthDay(w.end),
            n,
            w.wipes,
            Math.round((n / Math.max(1, w.wipes)) * 100),
          )}
          className={
            CELL +
            " " +
            LEVEL_BG[wipeShareLevel(n, w.wipes)] +
            (n > 0 ? " text-foreground" : " text-muted-foreground/75") +
            (strong ? " font-semibold" : "")
          }
        >
          {n}
        </td>
      );
    });

  return (
    <section className="flex flex-col gap-1.5 rounded-md border border-border/40 bg-secondary/15 px-3 py-2">
      <header className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <h3 className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase">
          {m.logs.wipeWeeksTitle}
        </h3>
        <span
          className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground/70"
          title={m.logs.wipeCausesHint}
        >
          {m.logs.wipeWeeksSub}
          {truncated ? m.logs.shownOnly : ""}
        </span>
      </header>

      {recent.top.length > 0 && (
        <p className="text-[12px] leading-snug text-foreground/85">
          <span className="text-muted-foreground">
            {m.logs.wipeWeeksRecent(monthDay(recent.start), recent.wipes)}
          </span>{" "}
          {recent.top.map(({ row, count }, i) => (
            <Fragment key={`${row.segment}/${row.ability}`}>
              {i > 0 && m.logs.wipeWeeksJoin}
              {named(row)}{" "}
              <span className="text-muted-foreground">{m.logs.wipeWeeksTimes(count)}</span>
            </Fragment>
          ))}
        </p>
      )}
      {quiet.length > 0 && (
        <p className="text-[12px] leading-snug text-muted-foreground">
          {m.logs.wipeWeeksQuiet}{" "}
          <span className="text-foreground/75">
            {quiet.map((r, i) => (
              <Fragment key={`${r.segment}/${r.ability}`}>
                {i > 0 && m.logs.wipeWeeksJoin}
                {named(r)}
              </Fragment>
            ))}
          </span>
        </p>
      )}

      <div
        ref={scroller}
        // 横に動く枠はキーボードでも動かせるようにする。
        tabIndex={0}
        role="region"
        aria-label={m.logs.wipeWeeksAria}
        className="relative overflow-x-auto rounded-sm focus-visible:outline-2 focus-visible:outline-[var(--neon-cyan)]"
      >
        <table className="border-separate border-spacing-0.5 font-mono text-[12px] tabular-nums">
          <thead>
            <tr className="text-[11px] text-muted-foreground/80">
              <th scope="col" className={STICKY}>
                {m.logs.wipeWeeksAbility}
              </th>
              {weeks.map((w) => (
                <th
                  key={w.start}
                  scope="col"
                  className="min-w-8 px-1 text-center font-normal sm:min-w-9"
                  title={m.logs.wipeWeeksRange(w.start, w.end)}
                >
                  {monthDay(w.start)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const tag = segmentTag(g.segment);
              const label = tag?.label ?? unknownAbilityLabel(locale);
              return (
                <Fragment key={g.segment ?? "none"}>
                  {grouped && (
                    <tr>
                      <th
                        scope="row"
                        title={m.logs.wipeWeeksRowTitle(label, g.total)}
                        className={
                          STICKY +
                          " font-semibold " +
                          (tag?.className ?? "text-muted-foreground")
                        }
                      >
                        {label}
                      </th>
                      {cells(label, g.counts, true)}
                    </tr>
                  )}
                  {g.rows.map((r) => (
                    <tr key={r.ability}>
                      <th
                        scope="row"
                        title={m.logs.wipeWeeksRowTitle(r.ability, r.total)}
                        // 幅は技名の長さに合わせ、狭い画面では折り返して週の列を残す。
                        className={
                          STICKY +
                          " w-[8.5rem] min-w-[8.5rem] font-sans leading-tight sm:w-auto sm:min-w-0 sm:whitespace-nowrap" +
                          (grouped ? " pl-3" : "") +
                          (r.quiet ? " text-muted-foreground" : " text-foreground/90")
                        }
                      >
                        {r.ability}
                      </th>
                      {cells(r.ability, r.counts)}
                    </tr>
                  ))}
                </Fragment>
              );
            })}
            {rest.map(
              ({ label, title, counts }) =>
                counts && (
                  <tr key={label} className="text-muted-foreground">
                    <th scope="row" title={title} className={STICKY + " font-sans"}>
                      {label}
                    </th>
                    {counts.map((n, i) => (
                      <td key={weeks[i]!.start} className={CELL}>
                        {n}
                      </td>
                    ))}
                  </tr>
                ),
            )}
          </tbody>
          <tfoot>
            <tr className="text-foreground/80">
              <th
                scope="row"
                className={STICKY + " border-t border-border/40 pt-0.5 font-sans"}
              >
                {m.logs.wipeWeeksTotal}
              </th>
              {weeks.map((w) => (
                <td
                  key={w.start}
                  className="border-t border-border/40 px-1 pt-0.5 text-center"
                >
                  {w.wipes}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>

      {/* 濃さの凡例。数字と濃さが別のもの (回数と割合) なので、画面に書く。 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-snug text-muted-foreground/85">
        <span>
          {m.logs.wipeWeeksLegend}
          {grouped ? m.logs.wipeWeeksLegendGroups : ""}
        </span>
        <ul className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono">
          {m.logs.wipeWeeksLevels.map((label, i) => (
            <li key={label} className="inline-flex items-center gap-1">
              <span className={"h-3 w-3 rounded-[3px] " + LEVEL_BG[i + 1]} aria-hidden />
              {label}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
