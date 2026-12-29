"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  History,
  Cloud,
  Loader2,
  Database,
  Camera,
  EyeOff,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { useConfirm } from "@/components/portal/confirm-dialog";
import {
  countStoredPastSessions,
  deleteStoredPastSession,
  importPastScheduleFromDiscord,
  listExcludedPastSessions,
  restoreExcludedPastSession,
  setDiscordScheduleChannelIdAction,
  snapshotScheduleNow,
  type ScheduleSnapshotResult,
} from "@/lib/server/categories-actions";
import { getDiscordScheduleChannelId } from "@/lib/schedule-url-store";
import { isSubmitEnter } from "@/lib/enter-key";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { useServerText } from "@/lib/i18n/use-server-text";
import { localizeDateLabel } from "@/lib/schedule/recurring-frames";
import { CollapsibleSection } from "./collapsible-section";
import { safeAction, safeActionOr } from "@/lib/safe-action";

// 一覧の結果をそのまま状態に入れる所で、通信の失敗を同じ形 (0 件) に直す。
const storedInfoFailure = (reason: string) => ({
  ok: false,
  reason,
  count: 0,
  recentRows: [],
});
const excludedInfoFailure = (reason: string) => ({
  ok: false,
  reason,
  rows: [],
});

// Inline copy of the Server Action result type — we can't re-export the
// type from a "use server" module on the client side, and the shape is
// stable.
type ScheduleHistoryImportResult = {
  ok: boolean;
  reason?: string;
  scanned: number;
  parsed: number;
  inserted: number;
  duplicates: number;
  /** Of `parsed`, how many were skipped because parsed_date is in the future. */
  skippedFuture?: number;
  /** Pre-existing future-dated rows deleted during this import as cleanup. */
  cleanedFuture?: number;
};

/**
 * TODO #66 (2026-05-02): settings-dialog.tsx 分割の一部。
 * Discord 通知チャンネル ID + 過去日程の取り込み / スナップショット /
 * 件数確認 / 個別削除を担当。
 *
 * 2026-12-08 監査 RC-8: チャンネル ID の保存をこの節の「保存」ボタンに移した。
 * 以前は親ダイアログのフッターの「保存」が保存していたが、フッターの
 * 保存・キャンセルがダイアログ全体に効くように見えて (実際はこの 1 欄だけ、
 * キャンセルは何も戻さない)、他の節の「節ごとの保存」とも揃っていなかった。
 * 取り込みは保存済みのチャンネルを読むので、保存済みの値で押せるかを決める。
 */
export function PastSessionsSection({ open }: { open: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const m = useMessages();
  const locale = useLocale();
  // 2026-12-14: 日付の行 (`raw_date`) を画面に出すときだけ、曜日を表示言語に
  // 合わせる。Server Action に渡す値 (照合のキー) は元のまま。
  const shown = (rawDate: string): string => localizeDateLabel(rawDate, locale);
  // 画面の中に出す失敗理由 (結果の枠) を表示言語に訳す (2026-12-08 監査 RC-5)。
  const sr = useServerText();
  // 保存済みのチャンネル ID と、入力中の値。
  const [savedChannelId, setSavedChannelId] = useState("");
  const [channelDraft, setChannelDraft] = useState("");
  const [savingChannel, startSaveChannel] = useTransition();
  const channelDirty = channelDraft.trim() !== savedChannelId;
  const [importing, startImport] = useTransition();
  const [importResult, setImportResult] =
    useState<ScheduleHistoryImportResult | null>(null);
  const [counting, startCount] = useTransition();
  const [storedInfo, setStoredInfo] = useState<{
    ok: boolean;
    count: number;
    recentRows: {
      rawDate: string;
      parsedDate: string;
      source: string | null;
      /** 2.9 (2026-08-24): 過去ログから除外中なら timestamp、通常は null。 */
      excludedAt: string | null;
    }[];
    reason?: string;
  } | null>(null);
  const [deletingRow, startDeleteRow] = useTransition();
  // 2.9 (2026-08-24): 過去ログから除外中 (excluded_at) の日付一覧 + 解除。
  // 除外操作自体はトップの過去ログのゴミ箱アイコン
  // (`PastSessionRemoveButton`) 側で、ここは確認と解除だけを担当する。
  const [loadingExcluded, startLoadExcluded] = useTransition();
  const [restoring, startRestore] = useTransition();
  const [excludedInfo, setExcludedInfo] = useState<{
    ok: boolean;
    reason?: string;
    rows: {
      rawDate: string;
      parsedDate: string;
      source: string | null;
      excludedAt: string;
    }[];
  } | null>(null);
  const [snapshotting, startSnapshot] = useTransition();
  const [snapshotResult, setSnapshotResult] =
    useState<ScheduleSnapshotResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setImportResult(null);
  }, [open]);

  // 開いたときに保存済みのチャンネル ID を読む (入力欄の初期値にもする)。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getDiscordScheduleChannelId().then((current) => {
      if (cancelled) return;
      setSavedChannelId(current ?? "");
      setChannelDraft(current ?? "");
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const onSaveChannel = () => {
    if (savingChannel || !channelDirty) return;
    const value = channelDraft.trim();
    startSaveChannel(async () => {
      const r = await safeAction(setDiscordScheduleChannelIdAction(value));
      if (!r.ok) {
        toast.error(m.settingsDialog.toastChannelError(r.reason));
        return;
      }
      setSavedChannelId(value);
      setChannelDraft(value);
      toast.success(m.settingsDialog.toastSaved);
      router.refresh();
    });
  };

  const onImport = () => {
    setImportResult(null);
    startImport(async () => {
      // 結果をそのまま状態に入れるので、通信の失敗も同じ形 (件数 0) に直す。
      const r = await safeActionOr(importPastScheduleFromDiscord(), (reason) => ({
        ok: false,
        reason,
        scanned: 0,
        parsed: 0,
        inserted: 0,
        duplicates: 0,
      }));
      setImportResult(r);
      if (!r.ok) {
        toast.error(
          m.pastSessions.toastImportFailed(
            r.reason ?? m.pastSessions.unknownReason,
          ),
        );
        return;
      }
      toast.success(
        r.inserted > 0
          ? m.pastSessions.toastImported(r.inserted)
          : r.parsed > 0
            ? m.pastSessions.toastNoNew
            : m.pastSessions.toastNoMessages,
      );
      router.refresh();
    });
  };

  const onCount = () => {
    setStoredInfo(null);
    startCount(async () => {
      const r = await safeActionOr(countStoredPastSessions(), storedInfoFailure);
      setStoredInfo(r);
      if (!r.ok)
        toast.error(
          m.pastSessions.toastCountFailed(
            r.reason ?? m.pastSessions.unknownReason,
          ),
        );
    });
  };

  const onDeleteStoredRow = async (rawDate: string) => {
    if (
      !(await confirm({
        title: m.pastSessions.confirmDeleteTitle,
        description: m.pastSessions.confirmDeleteDescription(shown(rawDate)),
        confirmText: m.common.delete,
        destructive: true,
      }))
    ) {
      return;
    }
    startDeleteRow(async () => {
      const r = await safeAction(deleteStoredPastSession(rawDate));
      if (!r.ok) {
        toast.error(
          m.pastSessions.toastDeleteFailed(
            r.reason ?? m.pastSessions.unknownReason,
          ),
        );
        return;
      }
      toast.success(m.pastSessions.toastDeleted(shown(rawDate)));
      const refreshed = await safeActionOr(
        countStoredPastSessions(),
        storedInfoFailure,
      );
      setStoredInfo(refreshed);
      router.refresh();
    });
  };

  const onLoadExcluded = () => {
    setExcludedInfo(null);
    startLoadExcluded(async () => {
      const r = await safeActionOr(listExcludedPastSessions(), excludedInfoFailure);
      setExcludedInfo(r);
      if (!r.ok)
        toast.error(
          m.pastSessions.toastExcludedFailed(
            r.reason ?? m.pastSessions.unknownReason,
          ),
        );
      else if (r.rows.length === 0)
        toast.success(m.pastSessions.toastNoExcluded);
    });
  };

  const onRestoreExcluded = async (rawDate: string) => {
    if (
      !(await confirm({
        title: m.pastSessions.confirmRestoreTitle,
        description: m.pastSessions.confirmRestoreDescription(shown(rawDate)),
        confirmText: m.pastSessions.confirmRestoreButton,
      }))
    ) {
      return;
    }
    startRestore(async () => {
      const r = await safeAction(restoreExcludedPastSession(rawDate));
      if (!r.ok) {
        toast.error(
          m.pastSessions.toastRestoreFailed(
            r.reason ?? m.pastSessions.unknownReason,
          ),
        );
        return;
      }
      toast.success(m.pastSessions.toastRestored(shown(rawDate)));
      const refreshed = await safeActionOr(
        listExcludedPastSessions(),
        excludedInfoFailure,
      );
      setExcludedInfo(refreshed);
      router.refresh();
    });
  };

  const onSnapshot = () => {
    setSnapshotResult(null);
    startSnapshot(async () => {
      const r = await safeActionOr(snapshotScheduleNow(), (reason) => ({
        ok: false,
        reason,
        scanned: 0,
        inserted: 0,
        updated: 0,
        cleanedCandidates: 0,
      }));
      setSnapshotResult(r);
      if (!r.ok) {
        toast.error(
          m.pastSessions.toastSnapshotFailed(
            r.reason ?? m.pastSessions.unknownReason,
          ),
        );
        return;
      }
      const baseMsg =
        r.scanned > 0
          ? m.pastSessions.toastSnapshotSaved(r.scanned, r.inserted, r.updated)
          : m.pastSessions.toastSnapshotNone;
      toast.success(
        r.cleanedCandidates > 0
          ? m.pastSessions.toastSnapshotCleanup(baseMsg, r.cleanedCandidates)
          : baseMsg,
      );
      router.refresh();
    });
  };

  return (
    <CollapsibleSection
      id="past-sessions"
      icon={
        <History className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
      }
      title={m.pastSessions.title}
    >
      <div className="flex flex-col gap-2">
        <Label
          htmlFor="discord-schedule-channel"
          className="text-xs text-foreground/80"
        >
          {m.pastSessions.channelLabel}
        </Label>
        {/* 他の節 (Discord 通知のチャンネル ID など) と同じ「入力 + 節の保存」。 */}
        <div className="flex items-center gap-1.5">
          <Input
            id="discord-schedule-channel"
            inputMode="numeric"
            value={channelDraft}
            onChange={(e) => setChannelDraft(e.target.value)}
            onKeyDown={(e) => {
              if (!isSubmitEnter(e)) return;
              e.preventDefault();
              onSaveChannel();
            }}
            placeholder={m.pastSessions.channelPlaceholder}
            className="min-w-0 font-mono text-[12px]"
            spellCheck={false}
            autoComplete="off"
            disabled={savingChannel}
          />
          <Button
            type="button"
            size="sm"
            onClick={onSaveChannel}
            disabled={savingChannel || !channelDirty}
            className="shrink-0 gap-1.5 text-[11px] tracking-normal"
          >
            {savingChannel ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Save className="h-3.5 w-3.5" aria-hidden />
            )}
            {savingChannel ? m.common.saving : m.common.save}
          </Button>
        </div>
        <p className="text-muted-foreground text-[11px] leading-relaxed">
          {m.pastSessions.channelHelpBefore}
          <strong>{m.pastSessions.channelHelpStrong}</strong>
          {m.pastSessions.channelHelpAfter}
        </p>
        <p className="text-muted-foreground/80 text-[12px] leading-relaxed">
          {m.pastSessions.botAccessNote}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onImport}
            disabled={importing || !savedChannelId}
            className="gap-1.5 text-[11px] tracking-normal"
            title={
              !savedChannelId
                ? m.pastSessions.importTitleNeedChannel
                : m.pastSessions.importTitle
            }
          >
            {importing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Cloud className="h-3.5 w-3.5" aria-hidden />
            )}
            {importing ? m.pastSessions.importing : m.pastSessions.importButton}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSnapshot}
            disabled={snapshotting}
            className="gap-1.5 text-[11px] tracking-normal"
            title={m.pastSessions.snapshotTitle}
          >
            {snapshotting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Camera className="h-3.5 w-3.5" aria-hidden />
            )}
            {snapshotting
              ? m.pastSessions.snapshotting
              : m.pastSessions.snapshotButton}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onCount}
            disabled={counting}
            className="gap-1.5 text-[11px] tracking-normal"
            title={m.pastSessions.countTitle}
          >
            {counting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Database className="h-3.5 w-3.5" aria-hidden />
            )}
            {m.pastSessions.countButton}
          </Button>
          {/* 2.9 (2026-08-24): 過去ログのゴミ箱アイコンで「実施しなかった日」
              として外した日付の確認 / 解除。除外は行削除ではなくマーカーなので
              いつでも元に戻せる。 */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onLoadExcluded}
            disabled={loadingExcluded}
            className="gap-1.5 text-[11px] tracking-normal"
            title={m.pastSessions.excludedTitle}
          >
            {loadingExcluded ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <EyeOff className="h-3.5 w-3.5" aria-hidden />
            )}
            {m.pastSessions.excludedButton}
          </Button>
        </div>
        {importResult && (
          <div className="relative flex flex-col gap-0.5 rounded-sm border border-border/40 bg-secondary/20 px-2.5 py-1.5 pr-7 text-[11px] leading-relaxed">
            <button
              type="button"
              onClick={() => setImportResult(null)}
              aria-label={m.pastSessions.closeImportResultAria}
              className="tap-target absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
            {importResult.ok ? (
              <>
                <p>
                  {m.pastSessions.importSummary(importResult)}
                  {(importResult.skippedFuture ?? 0) > 0 &&
                    m.pastSessions.importSkippedFuture(
                      importResult.skippedFuture ?? 0,
                    )}
                  {(importResult.cleanedFuture ?? 0) > 0 &&
                    m.pastSessions.importCleanedFuture(
                      importResult.cleanedFuture ?? 0,
                    )}
                </p>
                <p className="text-muted-foreground text-[12px]">
                  {m.pastSessions.importNote}
                </p>
              </>
            ) : (
              <p className="text-rose-300">
                {m.pastSessions.errorPrefix(
                  sr(importResult.reason ?? m.pastSessions.unknownReason),
                )}
              </p>
            )}
          </div>
        )}
      </div>

      {snapshotResult && (
        <div className="relative flex flex-col gap-0.5 rounded-sm border border-border/40 bg-secondary/20 px-2.5 py-1.5 pr-7 text-[11px] leading-relaxed">
          <button
            type="button"
            onClick={() => setSnapshotResult(null)}
            aria-label={m.pastSessions.closeSnapshotResultAria}
            className="tap-target absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
          {snapshotResult.ok ? (
            <>
              <p>
                {m.pastSessions.snapshotTarget(snapshotResult.scanned)}{" "}
                <strong>{snapshotResult.inserted}</strong>{" "}
                {m.pastSessions.snapshotUpdated}{" "}
                <strong>{snapshotResult.updated}</strong>
                {snapshotResult.cleanedCandidates > 0 && (
                  <>
                    {" "}
                    {m.pastSessions.snapshotCleanup}{" "}
                    <strong>{snapshotResult.cleanedCandidates}</strong>
                  </>
                )}
              </p>
              {(snapshotResult.failedSheets ?? 0) > 0 && (
                <p className="text-amber-200/90">
                  {m.pastSessions.snapshotFailedSheets(snapshotResult.failedSheets ?? 0)}
                </p>
              )}
              {(snapshotResult.keptAttendances ?? 0) > 0 && (
                <p className="text-amber-200/90">
                  {m.pastSessions.snapshotKept(snapshotResult.keptAttendances ?? 0)}
                </p>
              )}
              <p className="text-muted-foreground text-[12px]">
                {m.pastSessions.snapshotNote}
              </p>
            </>
          ) : (
            <p className="text-rose-300">
              {m.pastSessions.errorPrefix(
                sr(snapshotResult.reason ?? m.pastSessions.unknownReason),
              )}
            </p>
          )}
        </div>
      )}
      {excludedInfo && (
        <div className="relative flex flex-col gap-0.5 rounded-sm border border-border/40 bg-secondary/20 px-2.5 py-1.5 pr-7 text-[11px] leading-relaxed">
          <button
            type="button"
            onClick={() => setExcludedInfo(null)}
            aria-label={m.pastSessions.closeExcludedAria}
            className="tap-target absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
          {excludedInfo.ok ? (
            <>
              <p>
                {m.pastSessions.excludedCountBefore}{" "}
                <strong>{excludedInfo.rows.length}</strong>{" "}
                {m.pastSessions.excludedCountAfter}
              </p>
              {excludedInfo.rows.length > 0 && (
                <ul className="font-mono text-[12px] text-muted-foreground">
                  {excludedInfo.rows.map((row) => (
                    // 行は 24px 間隔で並ぶので、tap-target の 40px が隣の行の
                    // ボタンに重なって別の日付を押さないよう、行ごとに
                    // overflow-hidden で切る (当たり判定は行の高さ × 右へ広がる)。
                    <li
                      key={row.rawDate}
                      className="flex items-center gap-1.5 overflow-hidden break-words py-1"
                    >
                      <button
                        type="button"
                        onClick={() => onRestoreExcluded(row.rawDate)}
                        disabled={restoring}
                        aria-label={m.pastSessions.restoreAria(shown(row.rawDate))}
                        title={m.pastSessions.restoreTitle}
                        className="tap-target relative inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-[var(--neon-cyan)]/20 hover:text-[var(--neon-cyan)] disabled:opacity-40"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden />
                      </button>
                      <span className="text-muted-foreground/70">
                        [{row.source ?? "?"}]
                      </span>
                      <span>{shown(row.rawDate)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-1 text-muted-foreground text-[12px]">
                {m.pastSessions.excludedNote}
              </p>
            </>
          ) : (
            <p className="text-rose-300">
              {m.pastSessions.errorPrefix(
                sr(excludedInfo.reason ?? m.pastSessions.unknownReason),
              )}
            </p>
          )}
        </div>
      )}
      {storedInfo && (
        <div className="relative flex flex-col gap-0.5 rounded-sm border border-border/40 bg-secondary/20 px-2.5 py-1.5 pr-7 text-[11px] leading-relaxed">
          <button
            type="button"
            onClick={() => setStoredInfo(null)}
            aria-label={m.pastSessions.closeCountAria}
            className="tap-target absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
          {storedInfo.ok ? (
            <>
              <p>
                {m.pastSessions.storedCount} <strong>{storedInfo.count}</strong>
              </p>
              {storedInfo.recentRows.length > 0 && (
                <ul className="font-mono text-[12px] text-muted-foreground">
                  <li className="mb-0.5">
                    {m.pastSessions.recentRows(storedInfo.recentRows.length)}
                  </li>
                  {storedInfo.recentRows.map((row, i) => (
                    // 除外中の一覧と同じく、拡大した当たり判定を行の中に収める。
                    <li
                      key={i}
                      className="flex items-center gap-1.5 overflow-hidden break-words py-1"
                    >
                      <button
                        type="button"
                        onClick={() => onDeleteStoredRow(row.rawDate)}
                        disabled={deletingRow}
                        aria-label={m.pastSessions.deleteRowAria(shown(row.rawDate))}
                        title={m.pastSessions.deleteRowTitle}
                        className="tap-target relative inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-40"
                      >
                        <X className="h-3 w-3" aria-hidden />
                      </button>
                      <span className="text-muted-foreground/70">
                        [{row.source ?? "?"}]
                      </span>
                      <span>{shown(row.rawDate)}</span>
                      {row.excludedAt && (
                        <span className="text-amber-300/80">
                          {m.pastSessions.excludedBadge}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-1 text-muted-foreground text-[12px]">
                {m.pastSessions.storedNote}
              </p>
            </>
          ) : (
            <p className="text-rose-300">
              {m.pastSessions.errorPrefix(
                sr(storedInfo.reason ?? m.pastSessions.unknownReason),
              )}
            </p>
          )}
        </div>
      )}
    </CollapsibleSection>
  );
}
