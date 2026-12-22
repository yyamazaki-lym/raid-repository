/**
 * 練習ログ: 動画 URL / オフセット / 表示名の編集ダイアログ。
 *
 * 2026-09-07 に `logs-view.tsx` から切り出した (#20)。分割の経緯と依存の
 * 向きは `./README.md` を参照。
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/components/portal/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMessages } from "@/lib/i18n/client";
import {
  deleteReportVideoAction,
  fetchVideoTitleAction,
  setReportVideoAction,
  suggestVideoForReportAction,
} from "@/lib/server/fflogs-fights-actions";
import {
  clampOffsetSeconds,
  explainOffset,
  nudgeOffset,
  offsetFromRecordingStart,
  parseRecordingStartFromTitle,
  type VideoSyncAnchor,
} from "@/lib/video-sync";
import { formatClock } from "@/lib/fflogs-url";
import { APP_TIME_ZONE, APP_UTC_OFFSET_ISO } from "@/lib/app-timezone";
import { type OffsetTarget } from "./video-link";
import { OffsetNudge, VideoSyncPanel } from "./video-sync-panel";
import { safeAction } from "@/lib/safe-action";

export function OffsetDialog({
  target,
  anchors,
  firstPullStartMs,
  onChange,
  onSaved,
}: {
  target: OffsetTarget | null;
  /** 編集中のレポートの pull (W-11 の基準候補)。時刻の昇順。 */
  anchors: VideoSyncAnchor[];
  /** 編集中のレポートの最初の pull の戦闘開始 (オフセットの基準)。 */
  firstPullStartMs: number | null;
  onChange: (v: OffsetTarget | null) => void;
  onSaved: () => void;
}) {
  const m = useMessages();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!target) return;
    const offset = Number(target.offset);
    if (!Number.isFinite(offset)) {
      toast.error(m.logsOffset.errOffset);
      return;
    }
    setBusy(true);
    const result = await safeAction(setReportVideoAction({
      // id なし = このレポートに動画を 1 本追加 (2026-09-07)。
      id: target.id,
      reportCode: target.reportCode,
      videoUrl: target.videoUrl.trim() || null,
      offsetSeconds: Math.trunc(offset),
      label: target.label.trim() || null,
    }));
    setBusy(false);
    if (!result.ok) {
      toast.error(m.logs.saveFailed(result.reason));
      return;
    }
    toast.success(m.logsOffset.toastSaved);
    onSaved();
  };

  /** 紐づけを 1 本だけ外す。pull 側のログはそのまま残る。 */
  const remove = async () => {
    if (!target?.id) return;
    // 2026-10-01 監査 U-16: 紐づけ直しはできるが、開始位置の調整は消えるので
    // 確かめる。
    const ok = await confirm({
      title: m.logsOffset.deleteVideoConfirmTitle,
      description: m.logsOffset.deleteVideoConfirmDescription,
      confirmText: m.logsOffset.deleteVideo,
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    const result = await safeAction(deleteReportVideoAction(target.id));
    setBusy(false);
    if (!result.ok) {
      toast.error(m.logs.saveFailed(result.reason));
      return;
    }
    toast.success(m.logsOffset.toastDeleted);
    onSaved();
  };

  // 2026-12-09 監査 RE-4: 「候補を探す」「タイトルから」はサーバーを待つ。
  // 待つ前の `target` をそのまま書き戻すと、待っている間に打った内容が消え、
  // 閉じたダイアログは古い内容で開き直り、別の動画を開いていればそこへ
  // 入った。待ったあとは「いま開いているもの」を読み直し、同じ動画・同じ
  // URL のままのときだけ、いまの内容へ足す。
  const latestTarget = useRef(target);
  useEffect(() => {
    latestTarget.current = target;
  });
  const [looking, setLooking] = useState(false);
  /** 待つ前と同じ動画を同じ URL のまま開いていれば、いまの内容を返す。 */
  const stillEditing = (started: OffsetTarget): OffsetTarget | null => {
    const now = latestTarget.current;
    if (!now) return null;
    if (now.reportCode !== started.reportCode) return null;
    if (now.id !== started.id) return null;
    if (now.videoUrl !== started.videoUrl) return null;
    return now;
  };

  const autofill = async () => {
    if (!target || looking) return;
    const started = target;
    setLooking(true);
    let result: Awaited<ReturnType<typeof suggestVideoForReportAction>>;
    try {
      result = await safeAction(suggestVideoForReportAction(started.reportCode));
    } finally {
      setLooking(false);
    }
    const now = stillEditing(started);
    if (!now) return;
    if (!result.ok) {
      toast.error(result.reason);
      return;
    }
    if (!result.videoUrl) {
      toast.error(m.logsOffset.errNoVideo);
      return;
    }
    onChange({ ...now, videoUrl: result.videoUrl });
  };

  /**
   * 2026-10-02: 動画のタイトルが録画開始の時刻 (録画ソフトのファイル名) なら、
   * pull #1 の戦闘開始との差を秒数にする。pull #1 と最後の pull は画面と同じ
   * 定義 (`firstPullStartMs` / `anchors` = 層クラスタ内の pull)。入れるだけで、
   * 保存は人が押す (既存の秒数を勝手に書き換えない)。
   */
  const fromTitle = async () => {
    if (!target || looking) return;
    if (firstPullStartMs === null || anchors.length === 0) {
      toast.error(m.logsOffset.titleNoPulls);
      return;
    }
    const started = target;
    setLooking(true);
    let result: Awaited<ReturnType<typeof fetchVideoTitleAction>>;
    try {
      result = await safeAction(fetchVideoTitleAction(started.videoUrl));
    } finally {
      setLooking(false);
    }
    const now = stillEditing(started);
    if (!now) return;
    if (!result.ok) {
      toast.error(result.reason);
      return;
    }
    if (!result.title) {
      toast.error(m.logsOffset.titleNotFound);
      return;
    }
    const recordingStartMs = parseRecordingStartFromTitle(
      result.title,
      APP_UTC_OFFSET_ISO,
    );
    if (recordingStartMs === null) {
      toast.error(m.logsOffset.titleNoTime(result.title));
      return;
    }
    const lastPullStartMs = Math.max(...anchors.map((a) => a.startMs));
    const seconds = offsetFromRecordingStart(
      recordingStartMs,
      firstPullStartMs,
      lastPullStartMs,
    );
    if (seconds === null) {
      toast.error(m.logsOffset.titleTimeMismatch(result.title));
      return;
    }
    onChange({ ...now, offset: String(seconds) });
    toast.success(m.logsOffset.titlePicked(seconds));
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onChange(null);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {target?.id ? m.logsOffset.title : m.logsOffset.titleAdd}
          </DialogTitle>
          <DialogDescription>
            {m.logsOffset.descA}
            <strong>{m.logsOffset.descStrong}</strong>
            {m.logsOffset.descB}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="offset-video">{m.logsOffset.videoUrlLabel}</Label>
            <div className="flex gap-1.5">
              <Input
                id="offset-video"
                value={target?.videoUrl ?? ""}
                placeholder="https://www.youtube.com/watch?v=..."
                onChange={(e) =>
                  onChange(target ? { ...target, videoUrl: e.target.value } : null)
                }
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={autofill}
                disabled={looking}
                className="shrink-0 text-[11px]"
              >
                {m.logsOffset.autofill}
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="offset-seconds">{m.logsOffset.offsetLabel}</Label>
            <div className="flex gap-1.5">
              <Input
                id="offset-seconds"
                inputMode="numeric"
                value={target?.offset ?? "0"}
                placeholder={m.logsOffset.offsetPlaceholder}
                onChange={(e) =>
                  onChange(target ? { ...target, offset: e.target.value } : null)
                }
              />
              {/* ±1 秒 (2026-09-07 W-11)。動画で合わせたあと「開幕が
                  ちょっと早い/遅い」を数字を打ち直さずに詰められるように。 */}
              <OffsetNudge
                onNudge={(delta) => {
                  if (!target) return;
                  const base = clampOffsetSeconds(Number(target.offset));
                  onChange({ ...target, offset: String(nudgeOffset(base, delta)) });
                }}
              />
            </div>
            {/* 2026-10-02: タイトルが録画開始の時刻の動画は、そこから秒数を出す。 */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={fromTitle}
              disabled={looking || !target?.videoUrl.trim()}
              title={m.logsOffset.fromTitleHelp}
              className="self-start text-[11px]"
            >
              {m.logsOffset.fromTitle}
            </Button>
          </div>
          {/* 2026-09-07 実機: 数字だけでは正しいか判断できず、基準の pull を
              取り違えた 22 秒がそのまま保存されていた (その動画は最初の pull が
              映っておらず、0:22 で始まっていたのは 2 本目だった)。値の意味を
              実時刻で言い直して、取り違えをその場で見えるようにする。 */}
          {target && <OffsetExplain target={target} anchors={anchors} firstPullStartMs={firstPullStartMs} />}
          {/* W-11 動画で合わせる (2026-09-07)。YouTube 以外の URL では
              パネル内に「使えない理由」だけ出る。 */}
          {target && (
            <VideoSyncPanel
              videoUrl={target.videoUrl}
              anchors={anchors}
              firstPullStartMs={firstPullStartMs}
              offsetSeconds={clampOffsetSeconds(Number(target.offset))}
              onPick={(seconds) => {
                onChange({ ...target, offset: String(seconds) });
                toast.success(m.logsOffset.syncPicked(seconds));
              }}
            />
          )}
          {/* 2026-09-07: 複数動画を並べたとき「1 本目 / 2 本目」を人が
              決められるようにする (未入力なら UI が「動画 1」と振る)。 */}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="offset-label">{m.logsOffset.labelLabel}</Label>
            <Input
              id="offset-label"
              value={target?.label ?? ""}
              maxLength={40}
              placeholder={m.logsOffset.labelPlaceholder}
              onChange={(e) =>
                onChange(target ? { ...target, label: e.target.value } : null)
              }
            />
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {m.logsOffset.multiHint}
          </p>
        </div>
        <DialogFooter>
          {/* 動画の紐づけ解除。レポート自体を消す「ログ削除」とは別物なので、
              取り違えないようダイアログの中 (左端) に置く。 */}
          {target?.id && (
            <Button
              type="button"
              variant="ghost"
              onClick={remove}
              disabled={busy}
              className="mr-auto text-rose-300 hover:bg-rose-500/10 hover:text-rose-200"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              {m.logsOffset.deleteVideo}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            onClick={() => onChange(null)}
            disabled={busy}
          >
            {m.common.cancel}
          </Button>
          <Button type="button" onClick={save} disabled={busy}>
            {busy ? m.logs.savingDots : m.common.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * オフセットの値が「何を意味しているか」を実時刻で言い直す (2026-09-07)。
 *
 * 「オフセット 22」だけでは正しいか分からない。最初の pull の実時刻と、
 * 動画に最初に映る pull を出せば、基準の取り違え (実機で起きた) はその場で
 * 見える。判定は `@/lib/video-sync` の `explainOffset` (純関数)。
 */
function OffsetExplain({
  target,
  anchors,
  firstPullStartMs,
}: {
  target: OffsetTarget;
  anchors: VideoSyncAnchor[];
  firstPullStartMs: number | null;
}) {
  const m = useMessages();
  const info = explainOffset(
    clampOffsetSeconds(Number(target.offset)),
    anchors,
    firstPullStartMs,
  );
  if (!info) return null;
  const clock = (ms: number) =>
    new Date(ms).toLocaleTimeString("ja-JP", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: APP_TIME_ZONE,
    });
  const missing = info.firstPullVideoSeconds < 0;
  return (
    <div className="flex flex-col gap-1 rounded-sm border border-border/40 bg-secondary/20 px-2 py-1.5">
      <p
        className={
          "text-[11px] leading-relaxed " +
          (missing ? "text-amber-200/90" : "text-muted-foreground")
        }
      >
        {missing
          ? m.logsOffset.explainFirstMissing(
              clock(info.firstPullStartMs),
              formatClock(Math.abs(info.firstPullVideoSeconds)),
            )
          : m.logsOffset.explainFirst(
              clock(info.firstPullStartMs),
              formatClock(info.firstPullVideoSeconds),
            )}
      </p>
      <p className="text-[11px] leading-relaxed text-muted-foreground/85">
        {info.firstVisible
          ? m.logsOffset.explainVisible(
              info.firstVisible.index,
              clock(info.firstVisible.startMs),
              formatClock(info.firstVisible.videoSeconds),
            )
          : m.logsOffset.explainNoneVisible}
      </p>
    </div>
  );
}
