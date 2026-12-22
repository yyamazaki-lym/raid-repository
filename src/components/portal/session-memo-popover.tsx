"use client";

import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  BarChart3,
  ExternalLink,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Save,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  createScheduleMemo,
  deleteScheduleMemo,
  getStoredAuthorName,
  MEMO_AUTHOR_NAME_MAX,
  MEMO_BODY_MAX,
  persistAuthorName,
  updateScheduleMemo,
  type ScheduleSessionMemo,
} from "@/lib/schedule-memos-client";
import {
  addSessionLogsUrl,
  deleteSessionLogsUrl,
} from "@/lib/server/categories-actions";
import type { SessionLogEntry } from "@/lib/schedule/session-logs";
import { fflogsLogDedupeKey, parseFflogsReportCode } from "@/lib/fflogs-url";
import {
  canDeleteMemo,
  canEditMemo,
  type MemoViewer,
} from "@/lib/memo-permissions";
import { useDismissablePopup } from "@/lib/use-dismissable-popup";
import { safeHref } from "@/lib/url-safe";
import { LOGS_URL_MAX } from "@/lib/text-limits";
import type { ScheduleSourceMode } from "@/lib/schedule/source-mode";
import { useConfirm } from "@/components/portal/confirm-dialog";
import { DeleteConfirmModal } from "./schedule/session-memo-delete-modal";
import { formatRelativeTime } from "@/lib/schedule/time-formatters";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { importRegisteredLogs } from "@/lib/logs-import-after-register";
import {
  MemoSeverityBadge,
  MemoSeverityPicker,
} from "@/components/portal/schedule/memo-severity-picker";
import {
  countMinor,
  filterMemoSeverity,
  sortByMemoSeverity,
  type MemoSeverity,
} from "@/lib/memo-severity";
import { safeAction } from "@/lib/safe-action";

const EMPTY_SESSION_LOGS: SessionLogEntry[] = [];

// FFLogs URL の事前チェック (2026-12-08 監査 RC-2)。server 側
// (`addSessionLogsUrl`) と native 側 (`native-fflogs-link-popover.tsx`) と同じ
// 条件。権威は server で、ここは楽観表示の行を出す前に弾くための UX 用。
const HTTP_RE = /^https?:\/\//i;
/**
 * Click-on-date popover that lets any viewer leave shared memos for a
 * specific session. The realtime fetch lives ONE LEVEL UP at the row
 * (so a single subscription per session row, not one per
 * popover instance), and the row passes `memos` in as a prop.
 *
 * Popover content is rendered through a Portal so the parent's
 * `overflow-hidden` (Card border-radius clipping) doesn't truncate
 * the popover. Position is fixed and computed from the trigger's
 * bounding-rect; it closes on scroll / resize so stale coordinates
 * don't drift away from the trigger.
 */

type Props = {
  /**
   * 見ている人の Discord ID (TODO #92、2026-09-09)。
   *
   * ⚠ **編集・削除ボタンの表示判定に使う。** 実際の可否は RLS
   * (`schedule_session_memos_owner_*`) が決めるので、ここを偽っても
   * 他人のメモは触れない。押せるのに失敗する状態を作らないための表示制御。
   * demo のゲストなど本人が分からない場合は null。
   */
  viewerId?: string | null;
  /** admin は代理で直せる (運用でメモを整える経路を残す)。 */
  viewerIsAdmin?: boolean;
  /**
   * スケジュールのモード (2026-12-08 監査 RC-1)。
   *
   * ⚠ **FFLogs URL 欄は `sync` の admin にだけ出す。** 欄の追加・削除は
   * 同期式の表 (`schedule_past_session_logs`) を操作する Server Action で、
   * 自前作成式 (`native`) では渡ってくる `sessionLogs` が別の表
   * (`native_schedule_session_logs`) の行になる。native で出すと削除は
   * 0 行一致のまま「削除しました」になり、追加は同期式の表を汚す。native の
   * 編集は同じ行の `NativeFflogsLinkPopover` が受け持つ。
   * 既定値を置かない (渡し忘れを型で止める)。
   */
  mode: ScheduleSourceMode;
  rawDate: string;
  /** What date label to show in the popover header. */
  displayDate: string;
  /** Realtime-tracked memo list for `rawDate`. */
  memos: ScheduleSessionMemo[];
  /**
   * Force-refresh callback exposed by `useRealtimeScheduleMemos`.
   * Called after each successful CUD so the UI updates instantly even
   * when the realtime DELETE event is missing `old.raw_date` (DBs that
   * lack `REPLICA IDENTITY FULL` on the table).
   */
  onRefresh?: () => Promise<void>;
  /**
   * Existing `schedule_past_session_logs` rows for this date. The
   * editor lists them with delete + open buttons so users can clean
   * up wrong auto-matches and remove stale manual entries inline.
   * TODO #64 (2.1, 2026-05-02 part5): replaces the legacy
   * `currentLogsUrl: string | null` prop.
   */
  sessionLogs?: SessionLogEntry[];
  /**
   * Session details for upserting the past_session row when manually
   * setting a logs URL for a session that hasn't been snapshotted yet.
   */
  sessionDetails?: {
    parsedDate: string;
    startTime: string;
    endTime: string;
    dayOfWeek: string;
  };
  children: React.ReactNode;
  /** React 19: ref を通常 prop で受け取る (旧 forwardRef を置換)。 */
  ref?: React.Ref<SessionMemoPopoverHandle>;
};

/**
 * Imperative handle exposed via the `ref` prop (React 19 では `forwardRef`
 * 不要) so siblings (e.g. the memo-count dot rendered outside this
 * component's wrapper) can open the popover without lifting state into the
 * parent. Keeps the popover self-contained while still allowing remote
 * triggers.
 */
export type SessionMemoPopoverHandle = {
  open: () => void;
  close: () => void;
  toggle: () => void;
};

export function SessionMemoPopover({
  viewerId = null,
  viewerIsAdmin = false,
  mode,
  rawDate,
  displayDate,
  memos,
  onRefresh,
  sessionLogs = EMPTY_SESSION_LOGS,
  sessionDetails,
  children,
  ref,
}: Props) {
  const msg = useMessages();
  const [open, setOpen] = useState(false);
  // 書きかけ・編集中・確認中は外側タップ / Escape で閉じない (2026-12-08
  // 監査 RC-4)。値は MemoList が持つ下書きの状態から決まるので、MemoList
  // から通知してもらう。閉じると MemoList ごと外れ、cleanup で false に戻る。
  const [locked, setLocked] = useState(false);
  useImperativeHandle(
    ref,
    () => ({
      open: () => setOpen(true),
      close: () => setOpen(false),
      toggle: () => setOpen((v) => !v),
    }),
    [],
  );
  const popupRef = useRef<HTMLDivElement | null>(null);
  const wrapperRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  // フォーカス管理用の遷移トラッキング (非モーダル dialog)。
  const focusedForOpenRef = useRef(false);
  // top / bottom はどちらか一方のみ設定される (下側配置 = top、上側
  // 配置 = bottom アンカーで上方向に伸びる)。maxHeight は配置側で
  // 使える実高さ (px)。
  const [coords, setCoords] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    maxHeight: number;
  } | null>(null);

  // Compute the popup's fixed-position coordinates whenever it
  // opens. On scroll/resize, REPOSITION (track the trigger) instead
  // of closing — the previous "close on scroll" behavior was hostile
  // when users wanted to scroll within the popup (long memo lists)
  // or just shift the page slightly while reading.
  useEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    const place = () => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect) return;
      // Default: below trigger, left-aligned. Clamp horizontally so
      // the popup never escapes the viewport on small screens.
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const popupWidth = Math.min(448, viewportWidth - 32);
      const left = Math.max(
        16,
        Math.min(rect.left, viewportWidth - popupWidth - 16),
      );
      // トリガーの上下それぞれで使える高さ (4px = トリガーとの隙間、
      // 16px = viewport 端とのマージン)。
      const spaceBelow = viewportHeight - rect.bottom - 4 - 16;
      const spaceAbove = rect.top - 4 - 16;
      // ページ下部の行では下側配置だとヘッダーしか見えない高さまで
      // 潰れて読めない (2026-06-12 報告)。下側に最低限の高さが確保
      // できず、かつ上側のほうが広い場合はトリガーの上に反転配置する。
      const MIN_POPUP_HEIGHT = 320;
      if (spaceBelow < MIN_POPUP_HEIGHT && spaceAbove > spaceBelow) {
        setCoords({
          bottom: viewportHeight - rect.top + 4,
          left,
          maxHeight: spaceAbove,
        });
      } else {
        setCoords({ top: rect.bottom + 4, left, maxHeight: spaceBelow });
      }
    };
    place();
    const onResize = () => place();
    const onScroll = () => place();
    // Capture phase so we hear scrolls on inner scrollable elements
    // too (e.g. the page's own scroll container in some layouts).
    // The popup's own internal scroll fires its own scroll event,
    // but capture-phase callbacks won't reposition it incorrectly
    // because the trigger (wrapperRef) hasn't moved.
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [open]);

  // 開閉の共通処理 (2026-08-30 Tier3-10: use-dismissable-popup へ集約)。
  // メモドットはこの wrapper の外に描かれる (行の読み上げ順を
  // 日付 → アイコン → ドット に保つため) ので、`insideSelector` で
  // 「内側」に含める。含めないとドット再クリックで閉じられない
  // (mousedown で閉じ → click のトグルで開き直す) 既知パターンになる。
  useDismissablePopup({
    open,
    onClose: () => setOpen(false),
    popupRef,
    // 「内側」判定はラッパー (トリガーボタンを内包)、フォーカス復帰先は
    // ボタン本体 (span はフォーカスできない)。
    triggerRef: wrapperRef,
    focusRef: triggerRef,
    insideSelector: "[data-memo-dot-trigger]",
    // legend.tsx の `locked: editing` と同じ保護。スマホで本文を書いている
    // 途中に外側を触ると、下書きごと消えていた (RC-4)。× ボタンでは閉じられる。
    locked,
  });

  // フォーカス導入: 開いたらパネル本体 (role=dialog) へフォーカスを移す。
  // このパネルは document.body へ portal されるため、トリガーから Tab して
  // も DOM 順では届かない。coords が確定 = パネルが mount 済みなので、その
  // タイミングで 1 度だけフォーカスする (スクロール/リサイズでの coords 更新
  // では再フォーカスしない)。トラップは張らない (非モーダル)。
  useEffect(() => {
    if (!open) {
      focusedForOpenRef.current = false;
      return;
    }
    if (focusedForOpenRef.current || !coords) return;
    focusedForOpenRef.current = true;
    popupRef.current?.focus();
  }, [open, coords]);

  return (
    <span ref={wrapperRef} className="inline-flex">
      <button
        ref={triggerRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className="inline-flex cursor-pointer items-center"
        aria-expanded={open}
        aria-label={msg.memo.openAria(displayDate)}
      >
        {children}
      </button>
      {open &&
        coords &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popupRef}
            role="dialog"
            aria-label={msg.memo.dialogAria(displayDate)}
            tabIndex={-1}
            style={{
              position: "fixed",
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              width: "min(28rem,calc(100vw - 2rem))",
              // Cap height so the popup never extends past the
              // edge of the viewport. Inner sections handle their
              // own scrolling, and the popup body itself can also
              // scroll when content (form + lots of memos) exceeds
              // this cap.
              maxHeight: coords.maxHeight,
            }}
            className="glass-popup z-50 flex flex-col overflow-hidden rounded-lg border border-[var(--neon-violet)]/35 shadow-[0_12px_40px_-16px_rgba(167,139,250,0.45),0_2px_8px_-2px_rgba(0,0,0,0.4)]"
          >
            {/* Header strip — subtle violet wash that anchors the
                popup with a clear "what is this" affordance, plus
                close X. The thin glow strip below the header (via
                border-b + bg) gives the panel a definite "title bar
                / body" split without a heavy divider. */}
            <header className="flex items-center justify-between gap-2 border-b border-[var(--neon-violet)]/25 bg-[var(--neon-violet)]/8 px-3 py-2">
              <div className="flex items-center gap-2">
                <MessageSquare
                  className="h-3 w-3 text-[var(--neon-violet)]"
                  aria-hidden
                />
                <p className="font-mono text-[11px] tracking-[0.22em] text-[var(--neon-violet)] uppercase">
                  {displayDate}
                </p>
                <span
                  aria-hidden
                  className="font-mono text-[11px] tracking-[0.18em] text-[var(--neon-violet)]/55 uppercase"
                >
                  · memo
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={msg.common.close}
                className="inline-flex tap-target relative h-5 w-5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-[var(--neon-violet)]/15 hover:text-foreground"
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </header>
            <div className="flex-1 overflow-y-auto px-3 py-3">
              <MemoList
                viewerId={viewerId}
                viewerIsAdmin={viewerIsAdmin}
                // RC-1 / RC-2: 同期式の admin だけ。native は表が違い
                // (Props の mode を参照)、server は ADMIN を要求する。
                logsEditable={mode === "sync" && viewerIsAdmin}
                onLockedChange={setLocked}
                rawDate={rawDate}
                memos={memos}
                onRefresh={onRefresh}
                sessionLogs={sessionLogs}
                sessionDetails={sessionDetails}
              />
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
}

// SessionMemoDot は C-5 で `@/components/portal/schedule/session-memo-dot` に移動。

function MemoList({
  viewerId,
  viewerIsAdmin,
  logsEditable,
  onLockedChange,
  rawDate,
  memos,
  onRefresh,
  sessionLogs,
  sessionDetails,
}: {
  /** TODO #92: 編集・削除ボタンの表示判定 (可否は RLS が決める)。 */
  viewerId: string | null;
  viewerIsAdmin: boolean;
  /**
   * FFLogs URL 欄を出すか (= 同期式の admin)。2026-12-08 監査 RC-1 / RC-2。
   * 判定は親 (`SessionMemoPopover` の mode / viewerIsAdmin) が持つ。
   */
  logsEditable: boolean;
  /** 書きかけ・編集中・確認中の間 true を通知する (RC-4、外側タップで閉じない)。 */
  onLockedChange: (locked: boolean) => void;
  rawDate: string;
  memos: ScheduleSessionMemo[];
  onRefresh?: () => Promise<void>;
  sessionLogs: SessionLogEntry[];
  sessionDetails?: {
    parsedDate: string;
    startTime: string;
    endTime: string;
    dayOfWeek: string;
  };
}) {
  const msg = useMessages();
  const locale = useLocale();
  // 判定は `memo-permissions.ts` の純関数に渡すだけにする (RLS 7a-2 と
  // 同じ規則を UI に 2 重実装しない)。
  const viewer: MemoViewer = useMemo(
    () => ({ id: viewerId, isAdmin: viewerIsAdmin }),
    [viewerId, viewerIsAdmin],
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [editingAuthor, setEditingAuthor] = useState("");
  // UI-3 (2026-09-07): 重要度。編集中の値と「参考を隠す」トグル。
  const [editingSeverity, setEditingSeverity] = useState<MemoSeverity>("none");
  const [hideMinor, setHideMinor] = useState(false);
  const [busy, setBusy] = useState(false);
  // Holds the memo currently pending delete-confirmation. `null` =
  // nothing pending. Replaces `window.confirm` (which renders at the
  // top of the viewport in some browsers) with a Portal-rendered
  // overlay centered on screen.
  const [pendingDelete, setPendingDelete] =
    useState<ScheduleSessionMemo | null>(null);
  // TODO #64 (2.1, 2026-05-02 part5): simplified FFLogs editor —
  // existing rows render with delete + open buttons (read-only URL),
  // and a single input + 追加 button appends a new manual entry.
  // Replaces the legacy "single URL with edit-in-place" UI.
  const [newLogsInput, setNewLogsInput] = useState("");
  const [logsBusy, setLogsBusy] = useState(false);
  // RC-2: URL の削除は確認してから (native-fflogs-link-popover と同じ
  // useConfirm)。確認ダイアログはこの popover の外に出るので、開いている間は
  // 外側タップで popover が閉じないよう lock に含める。
  const confirm = useConfirm();
  const [confirmingLogs, setConfirmingLogs] = useState(false);

  // TODO #65 (2.1, 2026-05-02 part6): optimistic state. Add / delete
  // surface immediately while the server action runs; reconcile when
  // the parent prop refreshes via `revalidatePath('/')`. The original
  // implementation waited for full RSC re-render (1〜3s on no-store
  // character-sheets fetch), making the popover feel sluggish.
  const [optimisticAdds, setOptimisticAdds] = useState<SessionLogEntry[]>([]);
  const [pendingDeletes, setPendingDeletes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  // Reconcile against the authoritative `sessionLogs` prop whenever it
  // changes: drop optimistic adds whose URL is now in the canonical
  // list, and drop pending deletes whose id is no longer present
  // (= the server side has confirmed the delete).
  useEffect(() => {
    setOptimisticAdds((prev) =>
      prev.filter((entry) => !sessionLogs.some((s) => s.url === entry.url)),
    );
    setPendingDeletes((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        if (sessionLogs.some((s) => s.id === id)) next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [sessionLogs]);

  const displayedLogs = useMemo(
    () => [
      ...sessionLogs.filter((s) => !pendingDeletes.has(s.id)),
      ...optimisticAdds,
    ],
    [sessionLogs, optimisticAdds, pendingDeletes],
  );

  const handleAddLogs = async () => {
    const value = newLogsInput.trim();
    if (!value) return;
    // RC-2: 形の事前チェック (server も同じ条件で弾く。楽観表示の行を
    // 出してから取り消す動きを避ける)。
    if (!HTTP_RE.test(value)) {
      toast.error(msg.fflogsLink.errHttp);
      return;
    }
    // 2026-12-09 監査 RF-3: レポートの URL かどうかは `parseFflogsReportCode`
    // で見る (native 側の `native-fflogs-link-popover.tsx` と同じ)。
    if (parseFflogsReportCode(value) === null) {
      toast.error(msg.fflogsLink.errNotReport);
      return;
    }
    // Duplicate guard up-front so we don't show an optimistic row that
    // we know the server will reject. 2026-08-30: 文字列一致ではなく
    // レポートコード単位で比較 (#fight 等の表記揺れも同一レポート扱い、
    // server 側 addSessionLogsUrl のガードと同基準)。
    const valueKey = fflogsLogDedupeKey(value) ?? value;
    if (
      sessionLogs.some((s) => (fflogsLogDedupeKey(s.url) ?? s.url) === valueKey) ||
      optimisticAdds.some((e) => (fflogsLogDedupeKey(e.url) ?? e.url) === valueKey)
    ) {
      toast.error(msg.fflogsLink.errDuplicate);
      return;
    }
    const tempId = `__optimistic-${Date.now()}-${Math.random()}`;
    const tempEntry: SessionLogEntry = {
      id: tempId,
      url: value,
      source: "manual",
    };
    setOptimisticAdds((prev) => [...prev, tempEntry]);
    setNewLogsInput("");
    setLogsBusy(true);
    const r = await safeAction(addSessionLogsUrl(rawDate, value, sessionDetails));
    setLogsBusy(false);
    if (!r.ok) {
      // Rollback: remove the optimistic row and restore the input so
      // the user can edit and retry.
      setOptimisticAdds((prev) => prev.filter((e) => e.id !== tempId));
      setNewLogsInput(value);
      toast.error(msg.fflogsLink.errAddFailed(r.reason));
      return;
    }
    // 2026-07-12: 同日の動画へ橋渡しされた件数を toast に出す (動画カード
    // の FFLogs バッジに即反映されることを実機で確認しやすくする)。
    toast.success(
      r.bridgedVideos
        ? msg.fflogsLink.toastAddedBridged(r.bridgedVideos)
        : msg.fflogsLink.toastAdded,
    );
    if (r.logsAutoSync) void importRegisteredLogs(value, msg.fflogsLink);
    // Reconciliation happens when `sessionLogs` prop updates from the
    // server's `revalidatePath('/')` re-render — the useEffect above
    // drops the matching optimistic row.
  };

  const handleDeleteLogs = async (id: string) => {
    // Optimistic-only row (still pending insert): just remove locally.
    if (id.startsWith("__optimistic-")) {
      setOptimisticAdds((prev) => prev.filter((e) => e.id !== id));
      return;
    }
    // RC-2: 旧実装は × で即削除していた。
    setConfirmingLogs(true);
    const ok = await confirm({
      title: msg.fflogsLink.confirmDeleteTitle,
      confirmText: msg.common.delete,
      cancelText: msg.common.cancel,
      destructive: true,
    });
    setConfirmingLogs(false);
    if (!ok) return;
    setPendingDeletes((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setLogsBusy(true);
    const r = await safeAction(deleteSessionLogsUrl(id));
    setLogsBusy(false);
    if (!r.ok) {
      setPendingDeletes((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      toast.error(msg.fflogsLink.errDeleteFailed(r.reason));
      return;
    }
    toast.success(
      r.unbridgedVideos
        ? msg.fflogsLink.toastDeletedUnbridged(r.unbridgedVideos)
        : msg.fflogsLink.toastDeleted,
    );
  };

  // Compose state for adding a new memo. Author name initialized
  // from localStorage so returning users don't retype their name.
  const [draftBody, setDraftBody] = useState("");
  const [draftAuthor, setDraftAuthor] = useState("");
  const [draftSeverity, setDraftSeverity] = useState<MemoSeverity>("none");
  useEffect(() => {
    setDraftAuthor(getStoredAuthorName());
  }, []);

  const submitDraft = async () => {
    const body = draftBody.trim();
    const authorName = draftAuthor.trim();
    if (!body) {
      toast.error(msg.memo.errBodyRequired);
      return;
    }
    setBusy(true);
    const result = await createScheduleMemo(
      { rawDate, body, authorName, severity: draftSeverity },
      locale,
    );
    setBusy(false);
    if (!result.ok) {
      toast.error(msg.memo.errAddFailed(result.reason));
      return;
    }
    persistAuthorName(authorName);
    setDraftBody("");
    setDraftSeverity("none");
    toast.success(msg.memo.toastAdded);
    // Defense-in-depth: realtime should also fire, but force-refresh
    // immediately so the UI is correct even when realtime delivery
    // fails / is delayed.
    if (onRefresh) void onRefresh();
  };

  const startEdit = (m: ScheduleSessionMemo) => {
    setEditingId(m.id);
    setEditingBody(m.body);
    setEditingAuthor(m.authorName);
    setEditingSeverity(m.severity);
  };
  const cancelEdit = () => {
    setEditingId(null);
    setEditingBody("");
    setEditingAuthor("");
    setEditingSeverity("none");
  };
  const saveEdit = async (id: string) => {
    const body = editingBody.trim();
    const authorName = editingAuthor.trim();
    if (!body) {
      toast.error(msg.memo.errBodyRequiredEdit);
      return;
    }
    setBusy(true);
    const result = await updateScheduleMemo(
      id,
      { body, authorName, severity: editingSeverity },
      locale,
    );
    setBusy(false);
    if (!result.ok) {
      toast.error(msg.memo.errUpdateFailed(result.reason));
      return;
    }
    cancelEdit();
    toast.success(msg.memo.toastUpdated);
    if (onRefresh) void onRefresh();
  };
  const requestDelete = (m: ScheduleSessionMemo) => setPendingDelete(m);
  const cancelDelete = () => setPendingDelete(null);
  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const m = pendingDelete;
    setBusy(true);
    const result = await deleteScheduleMemo(m.id, locale);
    setBusy(false);
    setPendingDelete(null);
    if (!result.ok) {
      toast.error(msg.memo.errDeleteFailed(result.reason));
      return;
    }
    toast.success(msg.memo.toastDeleted);
    // Critical for DELETE — realtime DELETE events may be missing
    // `old.raw_date` if the table lacks REPLICA IDENTITY FULL, which
    // means the realtime handler can't tell the deletion was for our
    // date. Force-refresh guarantees the UI updates regardless.
    if (onRefresh) void onRefresh();
  };

  // RC-4 (2026-12-08): 失うと困る入力がある間は popover を外側タップ /
  // Escape で閉じない。名前欄は localStorage の既定値が入るので数えない。
  // メモの削除確認 (DeleteConfirmModal) と URL の削除確認 (useConfirm) は
  // どちらも popover の外に描かれるため、開いている間も lock する。
  const locked =
    editingId !== null ||
    draftBody.trim().length > 0 ||
    newLogsInput.trim().length > 0 ||
    pendingDelete !== null ||
    confirmingLogs;
  useEffect(() => {
    onLockedChange(locked);
  }, [locked, onLockedChange]);
  // 閉じて外れたら親の lock を戻す (次に開いたとき lock が残らないように)。
  useEffect(() => () => onLockedChange(false), [onLockedChange]);

  // Shared input styling — consistent focus ring + neutral border so
  // every input/textarea looks like one control family.
  const inputClass =
    "rounded-md border border-input/70 bg-background/40 px-2.5 py-1.5 text-[12px] leading-relaxed transition-colors focus:border-[var(--neon-violet)]/60 focus:outline-none focus:ring-2 focus:ring-[var(--neon-violet)]/30";

  return (
    <div className="flex flex-col gap-2.5">
      {memos.length === 0 ? (
        <p className="flex items-center justify-center gap-1.5 rounded-md border border-dashed border-border/40 bg-secondary/10 px-3 py-3 text-center text-[11px] text-muted-foreground">
          <MessageSquare className="h-3 w-3 opacity-60" aria-hidden />
          {msg.memo.empty}
        </p>
      ) : (
        <>
          {/* UI-3: 「参考」を畳めるようにする。件数を出して、隠していることが
              分かるようにする (黙って消すと「書いたのに無い」になる)。 */}
          {countMinor(memos) > 0 && (
            <button
              type="button"
              onClick={() => setHideMinor((v) => !v)}
              className="mb-1 self-start text-[11px] tracking-normal text-muted-foreground/80 underline decoration-dotted underline-offset-2 transition-colors hover:text-foreground/90"
            >
              {hideMinor
                ? msg.memoSeverity.showMinor(countMinor(memos))
                : msg.memoSeverity.hideMinor(countMinor(memos))}
            </button>
          )}
        <ul className="flex flex-col gap-1.5 pr-0.5">
          {sortByMemoSeverity(filterMemoSeverity(memos, hideMinor)).map((m) => (
            <li
              key={m.id}
              className="group rounded-md border border-border/40 bg-secondary/15 px-2.5 py-2 transition-colors hover:border-[var(--neon-violet)]/30 hover:bg-secondary/25"
            >
              {editingId === m.id ? (
                <div className="flex flex-col gap-2">
                  <input
                    value={editingAuthor}
                    onChange={(e) => setEditingAuthor(e.target.value)}
                    placeholder={msg.memo.authorPlaceholder}
                    aria-label={msg.memo.authorAria}
                    spellCheck={false}
                    maxLength={MEMO_AUTHOR_NAME_MAX}
                    className={inputClass}
                  />
                  <textarea
                    value={editingBody}
                    onChange={(e) => setEditingBody(e.target.value)}
                    rows={3}
                    aria-label={msg.memo.bodyAria}
                    spellCheck={false}
                    maxLength={MEMO_BODY_MAX}
                    className={inputClass}
                  />
                  <MemoSeverityPicker
                    value={editingSeverity}
                    onChange={setEditingSeverity}
                    disabled={busy}
                  />
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={cancelEdit}
                      disabled={busy}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] whitespace-nowrap tracking-normal text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground disabled:opacity-50"
                    >
                      <X className="h-3 w-3" aria-hidden />
                      {msg.common.cancel}
                    </button>
                    <button
                      type="button"
                      onClick={() => saveEdit(m.id)}
                      disabled={busy}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--neon-cyan)]/45 bg-[var(--neon-cyan)]/10 px-2.5 py-1.5 text-[11px] whitespace-nowrap tracking-normal text-[var(--neon-cyan)] transition-colors hover:border-[var(--neon-cyan)]/70 hover:bg-[var(--neon-cyan)]/18 disabled:opacity-50"
                    >
                      <Save className="h-3 w-3" aria-hidden />
                      {msg.common.save}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-baseline gap-1.5">
                      <span className="truncate text-[11px] font-medium text-foreground/85">
                        {m.authorName || (
                          <span className="text-muted-foreground/70">
                            {msg.memo.anonymous}
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[11px] tracking-wide text-muted-foreground/65">
                        {formatRelativeTime(m.createdAt, locale)}
                      </span>
                      <MemoSeverityBadge severity={m.severity} />
                    </div>
                    {/* TODO #92 (2026-09-09) + L-18 (2026-09-09): 規則は
                        `memo-permissions.ts` に集約 (RLS 7a-2 と同じ規則)。
                        編集 = 自分のメモ or admin。削除も同じ (2026-10-02 に
                        所有者不明の行の削除開放を閉じた。S-10)。押せるのに
                        RLS で失敗する状態を作らないため、ボタンを 1 つずつ
                        分けて出す。 */}
                    {(canEditMemo(m, viewer) || canDeleteMemo(m, viewer)) && (
                    // 2026-12-08 監査: 20px のボタンに tap-target (タッチ端末で
                    // 当たり判定 40px)。gap-0.5 のままだと広げた範囲がほぼ重なり、
                    // 編集を押したつもりで後ろの削除に当たるので gap-3 に広げる。
                    <span className="flex shrink-0 items-center gap-3 opacity-60 transition-opacity group-hover:opacity-100">
                      {canEditMemo(m, viewer) && (
                      <button
                        type="button"
                        onClick={() => startEdit(m)}
                        aria-label={msg.common.edit}
                        title={msg.common.edit}
                        className="inline-flex tap-target relative h-5 w-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-foreground"
                      >
                        <Pencil className="h-3 w-3" aria-hidden />
                      </button>
                      )}
                      {canDeleteMemo(m, viewer) && (
                      <button
                        type="button"
                        onClick={() => requestDelete(m)}
                        aria-label={msg.common.delete}
                        title={
                          canEditMemo(m, viewer)
                            ? msg.common.delete
                            : msg.memo.deleteOrphanTitle
                        }
                        className="inline-flex tap-target relative h-5 w-5 items-center justify-center rounded text-rose-300/80 transition-colors hover:bg-rose-500/15 hover:text-rose-200"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden />
                      </button>
                      )}
                    </span>
                    )}
                  </div>
                  <p className="text-[12px] leading-relaxed whitespace-pre-wrap break-words text-foreground/90">
                    {m.body}
                  </p>
                </>
              )}
            </li>
          ))}
        </ul>
        </>
      )}

      <div className="flex flex-col gap-1.5 border-t border-border/40 pt-2.5">
        <div className="flex items-center gap-1.5 text-[11px] tracking-normal text-muted-foreground">
          <MessageSquarePlus
            className="h-3 w-3 text-[var(--neon-violet)]/80"
            aria-hidden
          />
          {msg.memo.newMemo}
        </div>
        <input
          value={draftAuthor}
          onChange={(e) => setDraftAuthor(e.target.value)}
          placeholder={msg.memo.authorPlaceholderNew}
          aria-label={msg.memo.authorAria}
          spellCheck={false}
          maxLength={MEMO_AUTHOR_NAME_MAX}
          className={inputClass}
        />
        <textarea
          value={draftBody}
          onChange={(e) => setDraftBody(e.target.value)}
          rows={3}
          placeholder={msg.memo.bodyPlaceholder}
          aria-label={msg.memo.bodyAria}
          spellCheck={false}
          maxLength={MEMO_BODY_MAX}
          className={inputClass}
        />
        <MemoSeverityPicker
          value={draftSeverity}
          onChange={setDraftSeverity}
          disabled={busy}
        />
        <div className="flex justify-end">
          <button
            type="button"
            onClick={submitDraft}
            disabled={busy || draftBody.trim().length === 0}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--neon-violet)]/50 bg-[var(--neon-violet)]/10 px-3 py-1.5 text-[11px] whitespace-nowrap tracking-normal text-[var(--neon-violet)] transition-colors hover:border-[var(--neon-violet)]/70 hover:bg-[var(--neon-violet)]/18 disabled:opacity-50"
          >
            <Send className="h-3 w-3" aria-hidden />
            {msg.memo.post}
          </button>
        </div>
      </div>

      {/* FFLogs URL editor — placed at the bottom of the popover so it
          doesn't compete with memo reading. TODO #64 (2.1, 2026-05-02
          part5): now backed by the `schedule_past_session_logs` child
          table so each date can hold multiple URLs. Existing rows are
          listed with open + × buttons (delete only, no edit-in-place),
          and a single input + 追加 button appends new manual entries.
          2026-12-08 監査 RC-1 / RC-2: 同期式の admin にだけ出す
          (`logsEditable`)。native の行は別の表で、編集は同じ行の
          NativeFflogsLinkPopover が受け持つ。非 admin は server が ADMIN を
          要求するので押しても失敗するだけ (URL は行のアイコンから開ける)。 */}
      {logsEditable && (
      <div className="flex flex-col gap-1.5 border-t border-border/40 pt-2.5">
        <div className="flex items-center gap-1.5 font-mono text-[11px] tracking-[0.22em] text-muted-foreground uppercase">
          <BarChart3
            className="h-3 w-3 text-amber-300/85"
            aria-hidden
          />
          FFLogs URL
          {displayedLogs.length > 0 && (
            <span
              aria-hidden
              className="font-mono text-[11px] tracking-[0.18em] text-amber-300/70"
            >
              {msg.fflogsLink.count(displayedLogs.length)}
            </span>
          )}
        </div>
        {displayedLogs.length > 0 && (
          <ul className="flex flex-col gap-1">
            {displayedLogs.map((entry) => {
              const safe = safeHref(entry.url);
              return (
                <li
                  key={entry.id}
                  className="flex items-center gap-1 rounded border border-border/40 bg-background/30 px-2 py-1"
                >
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground/85"
                    title={entry.url}
                  >
                    {entry.url}
                  </span>
                  <span
                    aria-hidden
                    className="font-mono text-[11px] tracking-[0.18em] text-muted-foreground/70 uppercase"
                  >
                    {entry.source}
                  </span>
                  {safe && (
                    <a
                      href={safe}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex tap-target relative h-5 items-center gap-1 rounded px-1.5 text-[11px] text-amber-300/85 transition-colors hover:bg-amber-400/15 hover:text-amber-200"
                      title={msg.common.openInNewTab}
                    >
                      <ExternalLink className="h-2.5 w-2.5" aria-hidden />
                      {msg.common.open}
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDeleteLogs(entry.id)}
                    disabled={logsBusy}
                    aria-label={msg.fflogsLink.deleteAria}
                    title={msg.common.delete}
                    className="inline-flex tap-target relative h-5 w-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-rose-400/15 hover:text-rose-200 disabled:opacity-50"
                  >
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex items-center gap-1.5">
          <input
            value={newLogsInput}
            onChange={(e) => setNewLogsInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              // IME の変換確定の Enter では追加しない (isComposing。Safari は
              // 確定の keydown で isComposing が false になり keyCode 229 を出す)。
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              if (!logsBusy) void handleAddLogs();
            }}
            placeholder="https://www.fflogs.com/reports/abc123..."
            maxLength={LOGS_URL_MAX}
            aria-label="FFLogs URL"
            type="url"
            inputMode="url"
            spellCheck={false}
            autoComplete="off"
            className={inputClass + " flex-1"}
          />
          <button
            type="button"
            onClick={() => void handleAddLogs()}
            disabled={logsBusy || newLogsInput.trim().length === 0}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-amber-400/45 bg-amber-400/10 px-3 py-1.5 text-[11px] whitespace-nowrap tracking-normal text-amber-200 transition-colors hover:border-amber-400/70 hover:bg-amber-400/18 disabled:opacity-50"
          >
            <Save className="h-3 w-3" aria-hidden />
            {msg.common.add}
          </button>
        </div>
      </div>
      )}
      {/* Centered delete-confirmation modal. Portal'd to document.body
          so the parent popover's clipping / coordinate frame doesn't
          affect placement. `inset-0` + flex center → reliably centered
          regardless of scroll position. Replaces `window.confirm`
          which renders at the top of the viewport in some browsers. */}
      {pendingDelete &&
        typeof document !== "undefined" &&
        createPortal(
          <DeleteConfirmModal
            memo={pendingDelete}
            busy={busy}
            onCancel={cancelDelete}
            onConfirm={confirmDelete}
          />,
          document.body,
        )}
    </div>
  );
}

// DeleteConfirmModal は C-5 で
// `@/components/portal/schedule/session-memo-delete-modal` に、
// formatRelativeTime は `@/lib/schedule/time-formatters` に移動。
