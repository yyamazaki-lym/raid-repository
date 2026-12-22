"use client";

import { useState, useTransition } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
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
import {
  initializeAllDataAction,
  type DataInitResult,
} from "@/lib/server/admin-actions";
import { useMessages } from "@/lib/i18n/client";
import { safeAction } from "@/lib/safe-action";

const CONFIRM_KEYWORD = "INITIALIZE";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete?: (result: DataInitResult) => void;
};

/**
 * TODO #23 (2.1): 全データ初期化の 2 段階確認ダイアログ。
 *   step1 (warn): 削除対象を明示して「次へ」/「キャンセル」
 *   step2 (type): `INITIALIZE` をテキスト入力で求め、一致時のみ実行可
 *
 * 既存の destructive UI (`window.confirm`) は 1 段階のみで誤クリック耐性
 * が低いため、本機能専用に新規実装。
 */
export function DataInitConfirmDialog({
  open,
  onOpenChange,
  onComplete,
}: Props) {
  const m = useMessages();
  const [step, setStep] = useState<"warn" | "type">("warn");
  const [typed, setTyped] = useState("");
  // 2026-12-15 (監査 RG-4 + RH-3 の決定): 消す範囲を 2 つ選べる。既定は今までと
  // 同じ (設定は消す・除外したレポートと出席の突合は消さない)。
  const [deleteSettings, setDeleteSettings] = useState(true);
  const [deleteLogExtras, setDeleteLogExtras] = useState(false);
  const [running, startRun] = useTransition();

  const reset = () => {
    setStep("warn");
    setTyped("");
    setDeleteSettings(true);
    setDeleteLogExtras(false);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const canExecute =
    step === "type" && typed === CONFIRM_KEYWORD && !running;

  const onExecute = () => {
    startRun(async () => {
      const result = await safeAction(initializeAllDataAction({
        deleteSettings,
        deleteLogExtras,
      }));
      if (result.ok) {
        const total = Object.values(result.counts).reduce((a, b) => a + b, 0);
        toast.success(m.dataInit.toastDone(total));
      } else {
        toast.error(m.dataInit.toastFailed(result.reason));
      }
      onComplete?.(result);
      reset();
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-rose-300">
            <AlertTriangle className="h-5 w-5" aria-hidden />
            {m.dataInit.title}
          </DialogTitle>
          <DialogDescription className="text-[12px]">
            {m.dataInit.description}
          </DialogDescription>
        </DialogHeader>

        {step === "warn" ? (
          <div className="flex flex-col gap-3 px-1 text-[12px] leading-relaxed">
            <p className="text-[11px] tracking-normal text-rose-300/90">
              {m.dataInit.targetsLabel}
            </p>
            <ul className="ml-4 list-disc text-foreground/85 [&>li]:leading-snug">
              <li>{m.dataInit.target1}</li>
              <li>{m.dataInit.target2}</li>
              <li>{m.dataInit.target3}</li>
            </ul>
            <fieldset className="flex flex-col gap-2 rounded-md border border-rose-400/25 bg-rose-400/5 px-2.5 py-2">
              <legend className="px-1 text-[11px] tracking-normal text-rose-300/90">
                {m.dataInit.optionsLabel}
              </legend>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-rose-400"
                  checked={deleteSettings}
                  onChange={(e) => setDeleteSettings(e.target.checked)}
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-foreground/90">
                    {m.dataInit.optionSettings}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {m.dataInit.optionSettingsHint}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-rose-400"
                  checked={deleteLogExtras}
                  onChange={(e) => setDeleteLogExtras(e.target.checked)}
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-foreground/90">
                    {m.dataInit.optionLogExtras}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {m.dataInit.optionLogExtrasHint}
                  </span>
                </span>
              </label>
            </fieldset>
            <p className="text-muted-foreground">
              {m.dataInit.keepNote}
            </p>
            <p className="font-bold text-rose-200">
              {m.dataInit.finalQuestion}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3 px-1 text-[12px]">
            {/* 選んだ範囲を、実行の直前にもう一度見せる (前の画面へ戻らずに確かめられる)。 */}
            <ul className="ml-4 list-disc text-[11px] text-muted-foreground [&>li]:leading-snug">
              <li>
                {deleteSettings
                  ? m.dataInit.summarySettingsDelete
                  : m.dataInit.summarySettingsKeep}
              </li>
              <li>
                {deleteLogExtras
                  ? m.dataInit.summaryLogExtrasDelete
                  : m.dataInit.summaryLogExtrasKeep}
              </li>
            </ul>
            <p className="leading-relaxed">
              {m.dataInit.typeBefore}{" "}
              <code className="rounded-sm border border-rose-400/30 bg-rose-400/10 px-1 py-0.5 font-mono font-bold text-rose-200">
                {CONFIRM_KEYWORD}
              </code>{" "}
              {m.dataInit.typeAfter}
            </p>
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="data-init-confirm-input"
                className="text-[11px] tracking-normal text-muted-foreground"
              >
                {m.dataInit.inputLabel}
              </Label>
              <Input
                id="data-init-confirm-input"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoFocus
                spellCheck={false}
                autoComplete="off"
                placeholder={CONFIRM_KEYWORD}
                disabled={running}
                className="font-mono"
              />
            </div>
          </div>
        )}

        <DialogFooter className="flex-row items-center justify-end gap-2">
          {step === "warn" ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleOpenChange(false)}
                className="text-[11px] tracking-normal"
              >
                {m.common.cancel}
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => setStep("type")}
                className="gap-1.5 border border-rose-400/40 bg-rose-500/15 text-[11px] tracking-normal text-rose-100 hover:bg-rose-500/25"
              >
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
                {m.dataInit.next}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleOpenChange(false)}
                disabled={running}
                className="text-[11px] tracking-normal"
              >
                {m.common.cancel}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!canExecute}
                onClick={onExecute}
                className="gap-1.5 border border-rose-400/60 bg-rose-500/30 text-[11px] tracking-normal text-rose-50 hover:bg-rose-500/40 disabled:opacity-50"
              >
                {running ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    {m.dataInit.running}
                  </>
                ) : (
                  <>
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
                    {m.dataInit.execute}
                  </>
                )}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
