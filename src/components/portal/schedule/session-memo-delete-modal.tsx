"use client";

import { useEffect, useRef } from "react";
import { Trash2, X } from "lucide-react";
import type { ScheduleSessionMemo } from "@/lib/schedule-memos-client";
import { useMessages } from "@/lib/i18n/client";

/**
 * Centered modal asking the user to confirm a memo deletion. Esc to
 * cancel, click-on-backdrop to cancel. Stops mousedown propagation on
 * the panel itself so the parent popover's outside-click handler
 * doesn't close the popover behind the modal.
 *
 * 親の日付メモ popover も、この確認を出している間は `locked` で外側
 * クリック / Escape を無視する (2026-12-08 監査 RC-4。二重の保護)。
 *
 * (session-memo-popover.tsx から分離、C-5)
 */
export function DeleteConfirmModal({
  memo,
  busy,
  onCancel,
  onConfirm,
}: {
  memo: ScheduleSessionMemo;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const m = useMessages();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // マウント時に破壊的操作の安全側 (キャンセル) へフォーカスを移し、閉じる時に
  // 元のトリガー要素へ戻す。aria-modal='true' を名乗る以上、フォーカスを内側へ
  // 導入しないと SR/キーボード利用者に存在が伝わらず背後を操作できてしまう。
  useEffect(() => {
    const prevActive = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    return () => prevActive?.focus?.();
  }, []);

  // 2026-12-08 監査 RC-4: Escape は「この確認だけ」を閉じる。旧実装は document
  // で聞いて伝播を止めておらず、同じ document で Escape を聞く親の日付メモ
  // popover (use-dismissable-popup) まで閉じていた (375px の実測で再現)。
  // 同じ document に付いた listener 同士は stopPropagation では止まらないので、
  // window の capture 段で先に受けて document へ届かせない。親側も確認中は
  // lock する (session-memo-popover.tsx の `locked`) ので二重の保護。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCancel();
        return;
      }
      // 単純なフォーカストラップ: Tab をモーダル内の操作ボタンに閉じ込める。
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>("button:not([disabled])"),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKey, { capture: true });
  }, [onCancel]);

  // Truncate the memo body for the prompt — long memos shouldn't blow
  // out the modal, but a short preview confirms which one is being
  // deleted. 120 chars is enough for context without dominating.
  const preview =
    memo.body.length > 120 ? memo.body.slice(0, 120) + "…" : memo.body;

  return (
    // Transparent click-catcher — keeps the rest of the page fully
    // visible (no dim / blur), but still allows click-outside to
    // cancel and prevents accidental interaction with content
    // underneath while the dialog is up.
    <div
      role="dialog"
      aria-modal="true"
      aria-label={m.memo.deleteDialogAria}
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div
        ref={panelRef}
        onMouseDown={(e) => e.stopPropagation()}
        className="glass-popup w-full max-w-sm rounded-lg border border-rose-400/55 shadow-[0_16px_48px_-12px_rgba(244,63,94,0.4),0_4px_16px_-4px_rgba(0,0,0,0.5)]"
      >
        <header className="flex items-center gap-2 rounded-t-lg border-b border-rose-400/25 bg-rose-500/10 px-4 py-2.5">
          <Trash2 className="h-3.5 w-3.5 text-rose-300" aria-hidden />
          <p className="text-[11px] tracking-normal text-rose-200">
            {m.memo.deleteTitle}
          </p>
        </header>
        <div className="px-4 py-3">
          <p className="mb-2.5 rounded-md border border-border/40 bg-secondary/20 px-2.5 py-2 text-[12px] leading-relaxed whitespace-pre-wrap break-words text-foreground/85">
            {preview || (
              <span className="text-muted-foreground/70">{m.memo.noBody}</span>
            )}
          </p>
          <p className="mb-3 flex items-center gap-1 text-[12px] text-muted-foreground">
            <span
              aria-hidden
              className="inline-block h-1 w-1 rounded-full bg-rose-400/70"
            />
            {m.memo.irreversible}
          </p>
          <div className="flex justify-end gap-1.5">
            <button
              ref={cancelRef}
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-md border border-border/50 px-3 py-1.5 text-[11px] tracking-normal text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground disabled:opacity-50"
            >
              <X className="h-3 w-3" aria-hidden />
              {m.common.cancel}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-md border border-rose-400/55 bg-rose-500/15 px-3 py-1.5 text-[11px] tracking-normal text-rose-100 transition-colors hover:border-rose-400/80 hover:bg-rose-500/25 disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" aria-hidden />
              {m.common.delete}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
