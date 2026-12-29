"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { HeartPulse, Loader2, Plus, Skull, Tag, X } from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/components/portal/confirm-dialog";
import {
  fetchPullDetailAction,
  type PullDetailDeath,
} from "@/lib/server/pull-detail-actions";
import {
  addPullNoteAction,
  deletePullNoteAction,
  fetchPullNotesAction,
} from "@/lib/server/pull-notes-actions";
import {
  PULL_NOTE_TAG_IDS,
  isDiscardTag,
  type PullNote,
  type PullNoteScope,
} from "@/lib/logs/pull-note-tags";
import { fetchDeathLeadUpAction } from "@/lib/server/death-leadup-actions";
import { MitigationDraftPanel } from "./mitigation-draft-panel";
import {
  formatLeadUpHp,
  leadUpHasDetail,
  splitLeadUpAuras,
  type LeadUpAura,
  type LeadUpDeath,
} from "@/lib/logs/death-leadup";
import {
  environmentDeathLabel,
  formatMs,
  jobAbbr,
  lastHitNote,
} from "@/lib/fflogs-fight-detail";
import { isIntermissionPhase, phaseName, phaseShortLabel } from "@/lib/fflogs-phase";
import { useServerText } from "@/lib/i18n/use-server-text";
import { useLocale, useMessages } from "@/lib/i18n/client";
import type { Messages } from "@/lib/i18n/messages";
import { safeAction } from "@/lib/safe-action";

/**
 * pull の構造化リキャップ (UI-14、2026-09-08)。
 *
 * 行の「詳細」を開いたときだけ出る展開パネル。行そのものは L-6 で
 * 1 行に収めたばかりなので、**行に足さずに下へ展開する**。
 *
 * ## 何を出すか
 *
 * 保存済みの死亡イベント (W-1) を 1 件 = 1 行で並べる:
 * `0:42 P2 WHM ← 技名 (+3s)`。自由記述のメモを「技 + フェーズ + ジョブ」に
 * 寄せると集計できる、というのが UI-14 の狙いなので、**並べる順と粒度を
 * 崩さない** (時刻昇順、ジョブは略称、技名は日本語優先)。
 *
 * ⚠ **プレイヤー名は出ない。** `death_events` の保存形が名前を持たない
 * (W-1 の設計)。「誰が落ちたか」ではなく「どのジョブが何で落ちたか」。
 *
 * ## 取得は開いたときだけ
 *
 * 死亡イベントを一覧の payload に載せると `check-fights-payload.mjs` の
 * gzip 予算 (300 KB / 20,000 pull) を超える。展開時に 1 行だけ引く
 * (`fetchPullDetailAction`) ので、一覧の重さは変わらない。
 *
 * 一度取った結果は state に持つので、閉じて開き直しても再取得しない。
 *
 * ## ミス注釈 (W-7、2026-09-08)
 *
 * 同じパネルの下半分に、人が付ける「なぜ崩れたか」のタグを置く。
 * 死亡イベント (= 何が起きたか) の真下に並ぶので、**見ながら付けられる**。
 *
 * ⚠ 帰属の既定は**チーム**。`自分` を選んだときだけ本人のタグになり、
 * 相手は server が呼び出し本人で埋める (他人に付ける経路が無い)。
 * 詳細は `lib/logs/pull-note-tags.ts` と `server/pull-notes-actions.ts`。
 *
 * ## 死亡の直前 (W-8、2026-09-08)
 *
 * 「HP はどれだけ残っていたか / 何がかかっていたか」を FFLogs から取る
 * ボタンを死亡一覧の下に置く。⚠ **押されたときだけ取る**
 * (`includeResources` は帯域が大きく、同期に載せると毎晩走って pull の
 * 取り込み自体を遅らせる)。**保存もしない** — 振り返りの最中に 1 回見る値で、
 * DB に持つと「個人の立ち回りの記録」になってしまう。
 */
export function PullDetailPanel({
  reportCode,
  fightId,
  categoryId,
  /** 直前の死亡から N ms 以内を「まとめて落ちた」と見なす閾値。 */
  clusterMs = 10_000,
}: {
  reportCode: string;
  fightId: number;
  /** ミス注釈をコンテンツ単位で集計するための非正規化キー。 */
  categoryId: string | null;
  clusterMs?: number;
}) {
  const sr = useServerText();
  const m = useMessages();
  const locale = useLocale();
  const confirm = useConfirm();
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "error"; reason: string }
    | { kind: "ready"; deaths: PullDetailDeath[]; missing: boolean }
  >({ kind: "loading" });

  const [notes, setNotes] = useState<{
    list: PullNote[];
    isAdmin: boolean;
  } | null>(null);
  const [busy, startTransition] = useTransition();
  // W-8: 死亡の直前 (押されたときだけ FFLogs から取る)。
  const [leadUp, setLeadUp] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "error"; reason: string }
    | { kind: "ready"; deaths: LeadUpDeath[] }
  >({ kind: "idle" });

  useEffect(() => {
    let alive = true;
    void safeAction(fetchPullDetailAction(reportCode, fightId)).then((r) => {
      if (!alive) return;
      if (!r.ok) setState({ kind: "error", reason: r.reason });
      else setState({ kind: "ready", deaths: r.deaths, missing: r.missing });
    });
    return () => {
      alive = false;
    };
  }, [reportCode, fightId]);

  const reloadNotes = useCallback(async () => {
    const r = await safeAction(fetchPullNotesAction(reportCode, fightId));
    if (r.ok) {
      setNotes({ list: r.notes, isAdmin: r.isAdmin });
    }
  }, [reportCode, fightId]);

  useEffect(() => {
    let alive = true;
    void safeAction(fetchPullNotesAction(reportCode, fightId)).then((r) => {
      if (!alive || !r.ok) return;
      setNotes({ list: r.notes, isAdmin: r.isAdmin });
    });
    return () => {
      alive = false;
    };
  }, [reportCode, fightId]);

  return (
    <div className="w-full border-t border-border/30 pt-1.5">
      {state.kind === "loading" ? (
        <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          {m.common.loading}
        </span>
      ) : state.kind === "error" ? (
        <span className="text-[11px] text-destructive-foreground/90">
          {sr(state.reason)}
        </span>
      ) : state.deaths.length === 0 ? (
        <span className="text-[11px] text-muted-foreground">
          {state.missing ? m.logs.pullDetailMissing : m.logs.pullDetailNoDeaths}
        </span>
      ) : (
        <ol className="flex flex-col gap-0.5">
          {state.deaths.map((d, i) => {
            // まとめて落ちた 2 件目以降は薄くする (1 件目の連鎖なのか、
            // 別の場面での死亡なのかを目で分けられるようにする)。
            const chained = d.sincePrev !== null && d.sincePrev <= clusterMs;
            return (
              <li
                key={`${d.t}:${i}`}
                className={
                  "flex flex-wrap items-baseline gap-x-2 font-mono text-[11px] tabular-nums " +
                  (chained ? "text-muted-foreground/70" : "text-foreground/90")
                }
              >
                <span className="w-10 shrink-0 text-right text-slate-400">
                  {formatMs(d.t)}
                </span>
                <span
                  className="w-8 shrink-0 text-center text-indigo-300/90"
                  title={isIntermissionPhase(d.phase) ? phaseName(d.phase!, locale) : undefined}
                >
                  {d.phase !== null ? phaseShortLabel(d.phase, locale) : ""}
                </span>
                <span className="w-10 shrink-0 text-cyan-300/85">
                  {jobAbbr(d.job)}
                </span>
                <span className="inline-flex min-w-0 items-center gap-1">
                  <Skull className="h-2.5 w-2.5 shrink-0 opacity-70" aria-hidden />
                  <span className="min-w-0">
                    {d.ability ??
                      (d.environment
                        ? environmentDeathLabel(locale)
                        : m.logs.pullDetailUnknownAbility)}
                    {/* 死因ではないので、色を分けて何秒前の被弾かも出す。 */}
                    {d.lastHit && (
                      <span className="text-muted-foreground" title={m.logs.lastHitHint}>
                        {lastHitNote(d.lastHit, locale)}
                        {m.logs.lastHitGap(Math.round(d.lastHit.gap / 100) / 10)}
                      </span>
                    )}
                  </span>
                </span>
                {chained && d.sincePrev !== null && (
                  <span className="text-muted-foreground/60">
                    {m.logs.pullDetailSincePrev(Math.round(d.sincePrev / 100) / 10)}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {/* W-8 / W-10 (2026-09-08): FFLogs から押したときだけ取る 2 つ。
          ⚠ **縦に積む器で包む。** 素の div に並べると inline-flex の
          ボタンと span が**同じ行に並んで**しまい (実測: 両方 top≈1520)、
          `mt-1` も効かない。 */}
      <div className="flex flex-col items-start gap-1">
      {/* W-8: 死亡の直前。死亡が 1 件も無い pull では出さない
          (取りに行っても空)。 */}
      {state.kind === "ready" && state.deaths.length > 0 && (
        <LeadUpBlock
          m={m}
          leadUp={leadUp}
          onLoad={() => {
            setLeadUp({ kind: "loading" });
            void safeAction(fetchDeathLeadUpAction(reportCode, fightId)).then((r) => {
              if (!r.ok) setLeadUp({ kind: "error", reason: sr(r.reason) });
              else setLeadUp({ kind: "ready", deaths: r.deaths });
            });
          }}
        />
      )}

      {/* W-10 (2026-09-08): 軽減表の雛形。押したときだけ FFLogs から取る。
          新層初週にしか使わないので、死亡が無い pull でも出す
          (討伐 pull の被弾こそ雛形の材料になる)。 */}
      {state.kind === "ready" && (
        <MitigationDraftPanel reportCode={reportCode} fightId={fightId} />
      )}
      </div>

      {/* W-7 (2026-09-08): ミス注釈。死亡イベントの真下に置くので、
          何が起きたかを見ながら「なぜ崩れたか」を付けられる。 */}
      <PullNotesBlock
        m={m}
        notes={notes}
        busy={busy}
        onAdd={(tag, scope, note) =>
          // 追加できたかを返す (2026-12-09 監査 RE-10)。入力欄は結果を見て
          // から畳む — 以前は押した瞬間に消していて、上限などで断られると
          // 打った一言が残らなかった。
          new Promise<boolean>((resolve) => {
            startTransition(async () => {
              let added = false;
              try {
                const r = await safeAction(addPullNoteAction({
                  reportCode,
                  fightId,
                  categoryId,
                  tag,
                  scope,
                  note,
                }));
                if (!r.ok) {
                  toast.error(r.reason);
                  return;
                }
                added = true;
                await reloadNotes();
              } finally {
                resolve(added);
              }
            });
          })
        }
        onDelete={async (id) => {
          // 2026-10-01 監査 U-16: 一言メモは消すと戻せないので確かめる
          // (ほかの削除 11 箇所と同じ useConfirm)。
          const ok = await confirm({
            title: m.logs.pullNoteDeleteConfirmTitle,
            description: m.logs.pullNoteDeleteConfirmDescription,
            confirmText: m.common.delete,
            destructive: true,
          });
          if (!ok) return;
          startTransition(async () => {
            const r = await safeAction(deletePullNoteAction(id));
            if (!r.ok) {
              toast.error(r.reason);
              return;
            }
            await reloadNotes();
          });
        }}
      />
    </div>
  );
}

/**
 * 死亡の直前 (W-8)。押すまで何も取らない。
 *
 * 出すのは「HP / シールド / かかっていた効果」で、**軽減率の計算はしない**
 * (パッチごとに変わる表を抱えないため。詳細は `lib/logs/death-leadup.ts`)。
 * ダメージダウンだけは ID が固定なので明示する。
 */
function LeadUpBlock({
  m,
  leadUp,
  onLoad,
}: {
  m: Messages;
  leadUp:
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "error"; reason: string }
    | { kind: "ready"; deaths: LeadUpDeath[] };
  onLoad: () => void;
}) {
  // 2026-12-17: 既定は軽減・防御と弱体だけ。攻撃用のバフ・食事などは数だけ出し、
  // 切り替えで全部を見られる (防御の一覧から漏れた効果も見えるように)。
  const [showAll, setShowAll] = useState(false);
  if (leadUp.kind === "idle") {
    return (
      <button
        type="button"
        onClick={onLoad}
        className="mt-1 inline-flex w-fit items-center gap-1 rounded-sm border border-rose-400/40 bg-rose-400/5 px-1.5 py-0.5 text-[11px] text-rose-200/90 transition-colors hover:bg-rose-400/15"
        title={m.logs.leadUpHint}
      >
        <HeartPulse className="h-2.5 w-2.5" aria-hidden />
        {m.logs.leadUpLoad}
      </button>
    );
  }
  if (leadUp.kind === "loading") {
    return (
      <span className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        {m.logs.leadUpLoading}
      </span>
    );
  }
  if (leadUp.kind === "error") {
    return (
      <span className="mt-1 text-[11px] text-destructive-foreground/90">
        {leadUp.reason}
      </span>
    );
  }
  if (leadUp.deaths.length === 0) {
    return (
      <span className="mt-1 text-[11px] text-muted-foreground">
        {m.logs.leadUpEmpty}
      </span>
    );
  }
  // 2026-12-15: 時刻しか返らなかったとき (本番の実データがこの形だった) は、
  // 「8:13 DEA」のような読めない行を並べず、取れなかったと伝える。
  if (!leadUpHasDetail(leadUp.deaths)) {
    return (
      <span className="mt-1 text-[11px] leading-snug text-muted-foreground">
        {m.logs.leadUpTimeOnly}
      </span>
    );
  }
  return (
    <ol className="mt-1 flex flex-col gap-0.5">
      {leadUp.deaths.map((d, i) => {
        const hp = formatLeadUpHp(d.hp, d.maxHp);
        return (
          <li
            key={`${d.t}:${i}`}
            className="flex items-baseline gap-x-2 text-[11px]"
          >
            <span className="w-10 shrink-0 text-right font-mono text-slate-400 tabular-nums">
              {formatMs(d.t)}
            </span>
            <span className="w-10 shrink-0 font-mono text-cyan-300/85">
              {jobAbbr(d.job)}
            </span>
            {/* 2026-12-16 (L-25): HP 以降は 1 つの列にまとめ、その中で折り返す。
                実データでは効果が 10 個を超えることがあり、行の中で折り返すと
                効果の並びが行頭 (時刻の列の下) まで回り込んで読みにくかった。 */}
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
              {hp && (
                <span className="font-mono text-foreground/85 tabular-nums">
                  {m.logs.leadUpHp(hp)}
                </span>
              )}
              {d.shield !== null && d.shield > 0 && (
                <span className="font-mono text-sky-200/85 tabular-nums">
                  {m.logs.leadUpShield(d.shield)}
                </span>
              )}
              {d.damageDown && (
                <span className="rounded-sm border border-rose-400/50 bg-rose-400/10 px-1 text-rose-200">
                  {m.logs.leadUpDamageDown}
                </span>
              )}
              {showAll ? (
                d.auras.length > 0 && (
                  <span className="min-w-0 break-words text-muted-foreground/85">
                    {m.logs.leadUpAuras(auraNames(d.auras))}
                  </span>
                )
              ) : (
                <LeadUpAuraGroups m={m} auras={d.auras} />
              )}
            </span>
          </li>
        );
      })}
      <li className="flex flex-wrap items-baseline gap-x-2 text-[11px] leading-snug text-muted-foreground/70">
        <span>{showAll ? m.logs.leadUpNoteAll : m.logs.leadUpNote}</span>
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          aria-pressed={showAll}
          className="rounded-sm text-sky-200/80 underline decoration-dotted underline-offset-2 hover:text-sky-100"
        >
          {showAll ? m.logs.leadUpShowDefense : m.logs.leadUpShowAll}
        </button>
      </li>
    </ol>
  );
}

function auraNames(auras: readonly LeadUpAura[]): string {
  return auras.map((a) => a.name ?? `#${a.id ?? "?"}`).join(" / ");
}

/**
 * 効果を「軽減・防御」「弱体」に分けて出し、ほか (攻撃用のバフ・食事など) は
 * 数だけにする (2026-12-17)。ほかの名前はマウスを載せると出る。
 */
function LeadUpAuraGroups({
  m,
  auras,
}: {
  m: Messages;
  auras: readonly LeadUpAura[];
}) {
  const { defense, debuffs, others } = splitLeadUpAuras(auras);
  return (
    <>
      {defense.length > 0 && (
        <span className="min-w-0 break-words text-emerald-200/85">
          {m.logs.leadUpDefense(auraNames(defense))}
        </span>
      )}
      {debuffs.length > 0 && (
        <span className="min-w-0 break-words text-rose-200/80">
          {m.logs.leadUpDebuffs(auraNames(debuffs))}
        </span>
      )}
      {defense.length === 0 && debuffs.length === 0 && (
        <span className="text-muted-foreground/70">{m.logs.leadUpNoDefense}</span>
      )}
      {others.length > 0 && (
        <span
          className="whitespace-nowrap text-muted-foreground/60"
          title={auraNames(others)}
        >
          {m.logs.leadUpOthers(others.length)}
        </span>
      )}
    </>
  );
}

/** タグ id → 表示ラベル (既知リスト外は id をそのまま出す)。 */
export function pullNoteTagLabel(m: Messages, tag: string): string {
  const dict = m.logs.pullNoteTags as Record<string, string | undefined>;
  return dict[tag] ?? tag;
}

/**
 * 注釈のチップ列 + 追加フォーム。
 *
 * 帰属の切替は「チーム / 自分」の 2 択で、**既定はチーム**。`自分` を
 * 選んでも相手は選べない (server が呼び出し本人で埋める) ので、
 * 他人に個人タグを付ける UI は存在しない。
 */
function PullNotesBlock({
  m,
  notes,
  busy,
  onAdd,
  onDelete,
}: {
  m: Messages;
  notes: { list: PullNote[]; isAdmin: boolean } | null;
  busy: boolean;
  /** 追加できたら true。false のときは入力を残す。 */
  onAdd: (
    tag: string,
    scope: PullNoteScope,
    note: string | null,
  ) => Promise<boolean>;
  onDelete: (id: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [tag, setTag] = useState<string>(PULL_NOTE_TAG_IDS[0]);
  const [scope, setScope] = useState<PullNoteScope>("team");
  const [text, setText] = useState("");

  if (!notes) return null;

  return (
    <div className="mt-1.5 flex flex-col gap-1 border-t border-border/20 pt-1.5">
      <div className="flex flex-wrap items-center gap-1">
        <Tag
          className="h-2.5 w-2.5 shrink-0 text-muted-foreground/70"
          aria-hidden
        />
        {notes.list.length === 0 && !adding && (
          <span className="text-[11px] text-muted-foreground/70">
            {m.logs.pullNoteEmpty}
          </span>
        )}
        {notes.list.map((n) => {
          // 「自分が付けたか」は server が決める (2026-12-08 RB-3、ID は受け取らない)。
          const canDelete = notes.isAdmin || n.mine;
          const isSelf = n.scope === "self";
          return (
            <span
              key={n.id}
              className={
                "inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[11px] " +
                (isSelf
                  ? "border-[var(--neon-violet)]/45 bg-[var(--neon-violet)]/10 text-[var(--neon-violet)]"
                  : "border-amber-400/40 bg-amber-400/10 text-amber-200")
              }
              title={
                (isSelf ? m.logs.pullNoteScopeSelf : m.logs.pullNoteScopeTeam) +
                (n.note ? ` / ${n.note}` : "")
              }
            >
              {isSelf && <span aria-hidden>{m.logs.pullNoteSelfMark}</span>}
              {pullNoteTagLabel(m, n.tag)}
              {n.note ? (
                <span className="max-w-[12rem] truncate opacity-80">
                  {n.note}
                </span>
              ) : null}
              {canDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(n.id)}
                  disabled={busy}
                  aria-label={m.logs.pullNoteDelete}
                  title={m.logs.pullNoteDelete}
                  className="opacity-60 transition-opacity hover:opacity-100"
                >
                  <X className="h-2.5 w-2.5" aria-hidden />
                </button>
              )}
            </span>
          );
        })}
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="inline-flex items-center gap-0.5 rounded-sm border border-border/40 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-amber-400/50 hover:text-amber-200"
          >
            <Plus className="h-2.5 w-2.5" aria-hidden />
            {m.logs.pullNoteAdd}
          </button>
        )}
      </div>

      {adding && (
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            value={tag}
            onChange={(e) => {
              setTag(e.target.value);
              // 2026-12-16: 「数えない」はチームの帰属だけ (集計から外す印)。
              if (isDiscardTag(e.target.value)) setScope("team");
            }}
            disabled={busy}
            aria-label={m.logs.pullNoteTagAria}
            className="h-6 rounded-sm border border-border/50 bg-background/60 px-1 text-[12px] text-foreground"
          >
            {PULL_NOTE_TAG_IDS.map((t) => (
              <option key={t} value={t}>
                {pullNoteTagLabel(m, t)}
              </option>
            ))}
          </select>
          <span className="inline-flex overflow-hidden rounded-sm border border-border/50">
            {(["team", "self"] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => setScope(sc)}
                disabled={busy || (sc === "self" && isDiscardTag(tag))}
                className={
                  "px-1.5 py-0.5 text-[11px] transition-colors " +
                  (scope === sc
                    ? "bg-[var(--neon-cyan)]/15 text-[var(--neon-cyan)]"
                    : sc === "self" && isDiscardTag(tag)
                      ? "cursor-not-allowed text-muted-foreground/40"
                      : "text-muted-foreground hover:text-foreground")
                }
              >
                {sc === "team"
                  ? m.logs.pullNoteScopeTeam
                  : m.logs.pullNoteScopeSelf}
              </button>
            ))}
          </span>
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={200}
            disabled={busy}
            placeholder={m.logs.pullNotePlaceholder}
            aria-label={m.logs.pullNotePlaceholder}
            className="h-6 min-w-0 flex-1 rounded-sm border border-border/50 bg-background/60 px-1.5 text-[12px] text-foreground placeholder:text-muted-foreground/60"
          />
          <button
            type="button"
            onClick={async () => {
              const added = await onAdd(tag, scope, text.trim() || null);
              if (!added) return;
              setAdding(false);
              setText("");
            }}
            disabled={busy}
            className="inline-flex items-center gap-0.5 rounded-sm border border-amber-400/50 bg-amber-400/10 px-1.5 py-0.5 text-[11px] text-amber-200 transition-colors hover:bg-amber-400/20"
          >
            {busy ? (
              <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden />
            ) : (
              <Plus className="h-2.5 w-2.5" aria-hidden />
            )}
            {m.common.add}
          </button>
          <button
            type="button"
            onClick={() => {
              setAdding(false);
              setText("");
            }}
            disabled={busy}
            className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {m.common.cancel}
          </button>
        </div>
      )}
    </div>
  );
}
