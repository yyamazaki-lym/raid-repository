"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  MessageSquareText,
  Save,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  returnFocusOnKeyboardClose,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { updateNativeScheduleMemberCommentAction } from "@/lib/server/native-schedule-actions";
import { useServerText } from "@/lib/i18n/use-server-text";
import { useMessages } from "@/lib/i18n/client";
import { safeAction } from "@/lib/safe-action";

/**
 * 2.1 (2026-05-12) PR3-D + follow-ups: native スケジュールのメンバー全体コメント
 * (同期式準拠で 1 メンバー = 1 行) を表示・編集する popover。
 *
 * 同期式 (`comment-popover.tsx`) と同じ hover-open + grace period パターン:
 * - desktop (`hover: hover`): trigger hover で popover open、trigger ↔ popup 移動
 *   猶予 120ms、両方から離脱で close
 * - touch: hover handlers no-op、tap で open
 * - click も常に動作 (Popover の controlled open)
 *
 * 親 (UserHeaderCell) から `open` / `onOpenChange` を渡すと controlled mode に
 * なり、名前 cell の click でも popover を開けるようになる。省略時は uncontrolled。
 *
 * 入力中の誤 close を防ぐため、textarea が focus を持っている間 (`isFocused`) と
 * server action 走行中 (`busy`) は hover close を抑止する。
 *
 * 本人 (`isOwn=true`) は popover 内で textarea + 保存 + クリア button で編集可能、
 * 他人 (`isOwn=false`) は popover 内で read-only 表示。
 *
 * popover 構造は TODO #72 教訓 (controlled unmount) を踏襲。閉じたあとのフォーカスは、
 * hover で閉じたときは戻さず、キーボードで閉じたときだけ開いたボタンへ戻す
 * (2026-12-09 精査 RI-1 の残り。`finalFocus`)。
 */

type Props = {
  /** 現在のコメント (null / 空文字なら未入力)。 */
  currentComment: string | null;
  /** 表示名 (aria-label / popover header)。 */
  userName: string;
  /** true = 本人 cell (編集可能)、false = 他人 cell (read-only)。 */
  isOwn: boolean;
  /**
   * controlled mode の open 値。省略時は uncontrolled (内部 state)。親側で名前
   * cell click 等から popover を開きたいときに利用する。
   */
  open?: boolean;
  /** controlled mode の change handler。 */
  onOpenChange?: (open: boolean) => void;
};

export function NativeMemberCommentPopover({
  currentComment,
  userName,
  isOwn,
  open: openProp,
  onOpenChange,
}: Props) {
  const sr = useServerText();
  const m = useMessages();
  const router = useRouter();
  const [openInner, setOpenInner] = useState(false);
  const open = openProp ?? openInner;
  // hover が外れてこちらで閉じたか。閉じたあとのフォーカスの戻し方を決めるのに使う
  // (下の `finalFocus`)。開くたびに戻す。
  const closedByHover = useRef(false);
  // マウスを載せて開いたか。載せただけで開いたときは、フォーカスを小窓へ移さない
  // (下の `initialFocus`)。ボタンを押す・キーボード・名前のセルから開いたときは false。
  const [openedByHover, setOpenedByHover] = useState(false);
  // hover で開いている間に、フォーカスが小窓の中へ入ったか (入力欄を押した・Tab で入った)。
  const focusInside = useRef(false);
  // ここへ来る「開く」は、ボタンを押した・キーボードで開いたとき (Base UI から)。
  const setOpen = (next: boolean) => {
    if (next) {
      closedByHover.current = false;
      setOpenedByHover(false);
    }
    if (openProp === undefined) setOpenInner(next);
    onOpenChange?.(next);
  };

  const [hoverEnabled, setHoverEnabled] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [draft, setDraft] = useState<string>(currentComment ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  // 入力中 (textarea focus 中) は hover の自動 close を抑止する。
  const [isFocused, setIsFocused] = useState(false);

  // 2026-12-08 監査 RC-4: 旧実装は開くたびに draft を保存済みの値へ戻して
  // いたので、書きかけで外側をタップ (= 閉じる) すると下書きが消えていた。
  // 下書きは閉じても残し、戻すのは次の 2 つだけにする (どちらも描画中の
  // 「前回値との比較」で行う。effect で setState すると 1 フレーム古い値が出る):
  //   - 保存済みの値が変わったとき (保存 → router.refresh 後など)
  //   - 開いたときに下書きが空のとき (クリアだけして閉じた = 失う入力が無い)
  const [prevComment, setPrevComment] = useState(currentComment);
  if (currentComment !== prevComment) {
    setPrevComment(currentComment);
    setDraft(currentComment ?? "");
  }
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setError(null);
      if (draft.trim() === "") setDraft(currentComment ?? "");
    } else if (openedByHover) {
      // 閉じたら開き方の印を戻す。名前のセルから開くとき (親が `open` を直接変える) は
      // 上の `setOpen` を通らないので、ここで戻さないと前回の hover の印が残る。
      // 閉じるときの `finalFocus` は、開いていたときの描画の値 (= 戻す前) を見る。
      setOpenedByHover(false);
    }
  }

  useEffect(() => {
    if (typeof window === "undefined") return;
    setHoverEnabled(window.matchMedia("(hover: hover)").matches);
  }, []);

  useEffect(() => {
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, []);

  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const scheduleClose = () => {
    // textarea focus 中 / server action 走行中は自動 close しない。
    if (isFocused || busy) return;
    cancelClose();
    closeTimer.current = setTimeout(() => {
      closedByHover.current = true;
      setOpen(false);
    }, 120);
  };

  // hover handlers (desktop のみ)。tap デバイスでは Popover の click open で動く。
  const hoverProps = hoverEnabled
    ? {
        onMouseEnter: () => {
          cancelClose();
          // もう開いているとき (押して開いた後にマウスが戻ってきた) は、開き方を変えない。
          if (open) return;
          closedByHover.current = false;
          focusInside.current = false;
          setOpenedByHover(true);
          if (openProp === undefined) setOpenInner(true);
          onOpenChange?.(true);
        },
        onMouseLeave: scheduleClose,
      }
    : {};

  const onSave = () => {
    setError(null);
    const trimmed = draft.trim();
    if (trimmed.length > 500) {
      setError(m.comment.errLength);
      return;
    }
    startTransition(async () => {
      const result = await safeAction(updateNativeScheduleMemberCommentAction({
        comment: trimmed || null,
      }));
      if (!result.ok) {
        setError(sr(result.reason));
        return;
      }
      toast.success(trimmed ? m.comment.toastSaved : m.comment.toastDeleted);
      setOpen(false);
      router.refresh();
    });
  };

  const onClear = () => {
    setDraft("");
  };

  const hasComment = !!currentComment && currentComment.trim().length > 0;

  // 同期式の CommentPopover と同じ trigger デザイン (cyan / 5×5 / MessageSquareText icon)。
  // 本人 cell でコメントなしのときだけ「outline-only」風に薄く出して「追加できる」hint。
  // 2026-12-08 監査: 見た目は 20px のまま、tap-target でタッチ端末の当たり判定を 40px に。
  const triggerClass = hasComment
    ? "inline-flex tap-target relative h-5 w-5 items-center justify-center rounded-sm border border-[var(--neon-cyan)]/40 bg-[var(--neon-cyan)]/8 text-[var(--neon-cyan)] transition-all hover:bg-[var(--neon-cyan)]/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--neon-cyan)]/60 active:scale-95"
    : "inline-flex tap-target relative h-5 w-5 items-center justify-center rounded-sm border border-border/40 bg-transparent text-muted-foreground/50 transition-all hover:bg-secondary/40 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--neon-cyan)]/60 active:scale-95";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        {...hoverProps}
        className={triggerClass}
        aria-label={
          isOwn
            ? m.schedule.commentEdit(userName)
            : m.schedule.commentView(userName)
        }
        title={
          hasComment
            ? m.comment.ofUser(userName)
            : isOwn
              ? m.comment.add
              : undefined
        }
      >
        <MessageSquareText className="h-2.5 w-2.5" aria-hidden />
      </PopoverTrigger>
      {open && (
        <PopoverContent
          side="bottom"
          align="center"
          sideOffset={6}
          className="glass-popup w-72 max-w-[80vw] p-0"
          // 2026-12-09 精査 RI-1 の残り: 前は `finalFocus={false}` で、どの閉じ方でも
          // 開いたボタンへ戻さなかった (キーボードで保存・Esc のあと、フォーカスが
          // ページの先頭へ飛ぶ)。hover が外れて閉じたときだけ戻さず (戻すとボタンに
          // 白い枠が残る = TODO #72)、ほかは `returnFocusOnKeyboardClose` に任せる。
          // 同期式の `comment-popover.tsx` と同じ作り (理由はそちらのコメント)。
          //
          // 2026-12-10: マウスを載せて開いただけのときは、フォーカスを動かさない
          // (`initialFocus={false}`)。実測 (2026-12-10、直す前): 本人の小窓は、載せただけで
          // 入力欄にフォーカスが入り、別の欄で打っていた続きの字が下書きに入り、マウスを
          // 離しても閉じなかった (入力中は閉じない作りのため)。入力欄を押せば、そこからは
          // これまでどおり書ける (離しても閉じない)。
          initialFocus={!openedByHover}
          onFocus={() => {
            focusInside.current = true;
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) focusInside.current = false;
          }}
          finalFocus={(closeType) => {
            if (closedByHover.current) {
              closedByHover.current = false;
              return false;
            }
            if (openedByHover && !focusInside.current) return false;
            return returnFocusOnKeyboardClose(closeType);
          }}
          onMouseEnter={hoverEnabled ? cancelClose : undefined}
          onMouseLeave={hoverEnabled ? scheduleClose : undefined}
        >
          <div className="flex flex-col gap-1 p-3 text-left">
            <div className="flex items-center gap-1.5 border-b border-border/50 pb-1.5">
              <MessageSquareText
                className="h-3 w-3 text-[var(--neon-cyan)]"
                aria-hidden
              />
              <span
                className="min-w-0 truncate text-[11px] font-medium tracking-normal text-muted-foreground"
                title={userName}
              >
                {m.comment.ofUser(userName)}
              </span>
            </div>

            {isOwn ? (
              <>
                <Textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onFocus={() => setIsFocused(true)}
                  onBlur={() => setIsFocused(false)}
                  placeholder={m.comment.placeholder}
                  aria-label={m.comment.ofUser(userName)}
                  rows={3}
                  className="mt-1 text-xs"
                  spellCheck={false}
                  maxLength={500}
                  disabled={busy}
                />

                {error && (
                  <div
                    role="alert"
                    className="mt-1 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive-foreground/90"
                  >
                    <AlertTriangle
                      className="mt-0.5 h-3 w-3 shrink-0 text-destructive"
                      aria-hidden
                    />
                    <span>{error}</span>
                  </div>
                )}

                <div className="mt-2 flex items-center justify-end gap-1.5 border-t border-border/40 pt-2">
                  {hasComment && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={onClear}
                      disabled={busy || !draft}
                      className="gap-1 text-[11px] tracking-normal"
                      title={m.comment.clearTitle}
                    >
                      <Trash2 className="h-3 w-3" aria-hidden />
                      {m.common.clear}
                    </Button>
                  )}
                  <div className="flex-1" />
                  <Button
                    type="button"
                    size="sm"
                    onClick={onSave}
                    disabled={busy}
                    className="gap-1 text-[11px] tracking-normal"
                  >
                    <Save className="h-3 w-3" aria-hidden />
                    {busy ? m.common.saving : m.common.save}
                  </Button>
                </div>
              </>
            ) : (
              <p className="pt-1 text-[11px] leading-relaxed text-foreground/95 whitespace-pre-wrap break-words">
                {hasComment ? currentComment : "—"}
              </p>
            )}
          </div>
        </PopoverContent>
      )}
    </Popover>
  );
}
