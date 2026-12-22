"use client";

import { useId, useMemo, useRef, useState, useTransition } from "react";
import { Plus, Swords, X } from "lucide-react";
import { JOBS, jobLabel, rolesOfJobs } from "@/lib/jobs";
import { setMyJobsAction } from "@/lib/server/my-profile-actions";
import { useServerText } from "@/lib/i18n/use-server-text";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { safeAction } from "@/lib/safe-action";

/**
 * 本人のジョブを選ぶ (L-8 2026-09-08 / L-10 2026-09-09)。
 *
 * 実機報告 L-8「ロール設定が非常に分かりにくい」への対応。ロールは
 * **設定ダイアログ → メンバー一覧**の奥にしか無く、しかも admin でないと
 * 触れなかった。ここでは:
 *
 * - **使う場所に置く** (軽減表タブの絞り込みの隣、と `/me`)
 * - **本人が保存できる** (`setMyJobsAction` は自分の行だけを更新する)
 * - **ロールは選ばせない** — ジョブから決まる (`rolesOfJobs`)
 *
 * ## L-10: 複数指定
 *
 * 実機報告「ロールは複数変わることもある」。1 つの `<select>` を
 * 「追加」専用にして、選んだジョブは**チップ**で並べ、× で外す。
 *
 * ⚠ **22 ジョブをトグルのチップで並べない。** 常時 22 個のボタンが出ると
 * 軽減表の絞り込みの隣に置けない (この UI が置かれる場所が狭いことが
 * L-8 の出発点だった)。「追加の select + 選んだぶんだけチップ」なら
 * 未設定時の高さが 1 行で済む。
 *
 * ⚠ この部品が編集するのは **1 つの範囲だけ** (既定、または 1 コンテンツ)。
 * 範囲の切り替えと一覧は `MyJobScopes` (/me 用) と軽減表タブ側が持つ。
 *
 * ## キーボードでは「選ぶ」と「追加」を分ける (2026-12-14、監査 RI-11)
 *
 * 閉じたままの `<select>` は、矢印キーや頭文字を打つだけで値が変わり
 * `change` が出る (Windows の Chrome など)。以前は `change` = 追加 = 保存
 * だったので、**選択肢を動かしただけで、通りすがりのジョブが保存された**。
 *
 * - **マウス・タッチで選んだとき**: 今までどおり、選んだ瞬間に追加する
 *   (一覧を開いて 1 つ選ぶ操作なので、選ぶ = 決める)
 * - **キーボードで値が変わったとき**: 追加せず、選んだ値を select に残す。
 *   Enter か、隣に出る「追加」ボタンで追加する。Esc で選び直しに戻す
 *
 * どちらで変わったかは、直前の入力 (keydown / pointerdown) で見分ける。
 */
export function MyJobPicker({
  jobs,
  categoryId = null,
  registered,
  label,
  onChanged,
}: {
  /** この範囲に今入っているジョブ。 */
  jobs: string[];
  /** null = 既定 (どのコンテンツでも)。 */
  categoryId?: string | null;
  /** メンバー一覧に本人の行があるか (無いと保存できない)。 */
  registered: boolean;
  /** 見出し (既定なら「自分のジョブ」)。 */
  label?: string;
  onChanged?: (jobs: string[]) => void;
}) {
  const sr = useServerText();
  const m = useMessages();
  const locale = useLocale();
  const hintId = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // 保存に失敗したら元へ戻すので、表示は draft を優先する。
  const [draft, setDraft] = useState<string[] | null>(null);
  const current = draft ?? jobs;

  const roles = useMemo(() => rolesOfJobs(current), [current]);

  const save = (next: string[]) => {
    const before = current;
    setError(null);
    setSaved(false);
    setDraft(next);
    startTransition(async () => {
      const res = await safeAction(setMyJobsAction({ categoryId, jobs: next }));
      if (!res.ok) {
        setDraft(before);
        setError(sr(res.reason));
        return;
      }
      onChanged?.(next);
      setSaved(true);
    });
  };

  // キーボードで選んだだけで、まだ追加していないジョブ (RI-11)。
  const [choice, setChoice] = useState("");
  // 直前の入力がキーボードだったか。`change` がどちらで起きたかを見分ける。
  const viaKeyboard = useRef(false);
  const selectRef = useRef<HTMLSelectElement>(null);
  // 既に入っているジョブは選択肢に無いので、choice が残っていても出さない。
  const pendingChoice = choice && !current.includes(choice) ? choice : "";

  const add = (key: string) => {
    setChoice("");
    if (!key || current.includes(key)) return;
    save([...current, key]);
  };
  // チップの × のボタン (ジョブの key → 要素)。外した後のフォーカスの行き先に使う。
  const removeButtons = useRef(new Map<string, HTMLButtonElement>());
  const remove = (key: string) => {
    if (pending) return;
    const rest = current.filter((j) => j !== key);
    // 押した × は、外すとチップごと消える。そのままだとフォーカスがページの
    // 先頭へ落ちて、続けて外す・足す操作を Tab でやり直すことになる。
    // 同じ位置に来るチップ (無ければ 1 つ前) の × へ移し、チップが 1 つも
    // 残らないときは追加の select へ移す (2026-12-14)。
    const i = current.indexOf(key);
    const neighbor = rest[i] ?? rest[i - 1];
    const target = neighbor
      ? removeButtons.current.get(neighbor)
      : selectRef.current;
    target?.focus();
    save(rest);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Swords className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {label ?? m.myJob.label}
        </span>

        {current.length === 0 ? (
          <span className="text-[12px] text-muted-foreground/85">
            {m.myJob.none}
          </span>
        ) : (
          <ul className="flex flex-wrap items-center gap-1">
            {current.map((key) => (
              <li key={key}>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border border-border/50 bg-secondary/40 py-0.5 pr-1 pl-2 text-[11px] text-foreground",
                    pending && "opacity-70",
                  )}
                >
                  {jobLabel(key, locale) ?? key}
                  {/* 保存中も `disabled` にはしない (下の select と同じ理由) —
                      無効にすると、外した後に移したフォーカスがすぐ外れる。
                      保存中の操作は `remove` の先頭で無視する。 */}
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) removeButtons.current.set(key, el);
                      else removeButtons.current.delete(key);
                    }}
                    onClick={() => remove(key)}
                    aria-disabled={pending || undefined}
                    aria-label={m.myJob.remove(jobLabel(key, locale) ?? key)}
                    className="rounded-full p-0.5 text-muted-foreground transition-colors hover:text-rose-300"
                  >
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}

        {/* 追加専用の select。マウス・タッチでは「選ぶ = 追加」(value は空に
            戻る)。キーボードでは選んだ値を残し、Enter か隣のボタンで追加する
            (RI-11。理由は上の docstring)。
            保存中も `disabled` にはしない — 無効にするとフォーカスが外れ、
            キーボードで続けて追加できない。保存中の操作は handler で無視する
            (値は React が元に戻す)。 */}
        <select
          ref={selectRef}
          value={pendingChoice}
          aria-disabled={pending || undefined}
          onPointerDown={() => {
            viaKeyboard.current = false;
          }}
          onKeyDown={(e) => {
            viaKeyboard.current = true;
            if (pending || !pendingChoice) return;
            if (e.key === "Enter") {
              // 選んだ値があるときの Enter は「追加」。一覧を開かせない。
              e.preventDefault();
              add(pendingChoice);
            } else if (e.key === "Escape") {
              // 親のダイアログを閉じる前に、まず選びかけを取り消す。
              e.preventDefault();
              e.stopPropagation();
              setChoice("");
            }
          }}
          onChange={(e) => {
            if (pending) return;
            const key = e.target.value;
            if (viaKeyboard.current) setChoice(key);
            else add(key);
          }}
          aria-label={m.myJob.add}
          aria-describedby={pendingChoice ? hintId : undefined}
          className={cn(
            "h-8 rounded-md border border-border/60 bg-background/60 px-2 text-[12px] text-foreground",
            pending && "opacity-70",
          )}
        >
          <option value="">{m.myJob.add}</option>
          {(["tank", "healer", "dps"] as const).map((r) => (
            <optgroup key={r} label={m.roles[r]}>
              {JOBS.filter((j) => j.role === r && !current.includes(j.key)).map(
                (j) => (
                  <option key={j.key} value={j.key}>
                    {jobLabel(j.key, locale)} ({j.abbr})
                  </option>
                ),
              )}
            </optgroup>
          ))}
        </select>
        {pendingChoice && (
          <>
            <button
              type="button"
              onClick={() => {
                add(pendingChoice);
                // このボタンは追加すると消える。フォーカスを select に戻す
                // (消えた要素に残すと、続けて選べない)。
                selectRef.current?.focus();
              }}
              disabled={pending}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--neon-cyan)]/50 bg-[var(--neon-cyan)]/10 px-2 text-[12px] text-foreground transition-colors hover:bg-[var(--neon-cyan)]/20 disabled:opacity-50"
            >
              <Plus className="h-3 w-3 shrink-0" aria-hidden />
              {m.myJob.addChosen(jobLabel(pendingChoice, locale) ?? pendingChoice)}
            </button>
            <span id={hintId} className="sr-only">
              {m.myJob.addChosenHint}
            </span>
          </>
        )}

        {roles.length > 0 && (
          <span className="font-mono text-[11px] tracking-[0.08em] text-muted-foreground">
            {m.myJob.rolesAre(
              roles.map((r) => m.roles[r]).join(" / "),
            )}
          </span>
        )}
        {saved && !pending && (
          <span role="status" className="text-[11px] text-emerald-300/85">
            {m.myJob.saved}
          </span>
        )}
      </div>
      {!registered && (
        <p className="text-[11px] leading-snug text-muted-foreground/85">
          {m.myJob.notRegistered}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[11px] leading-snug text-rose-300/90">
          {error}
        </p>
      )}
    </div>
  );
}
