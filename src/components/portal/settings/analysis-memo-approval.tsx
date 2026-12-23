"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ANALYSIS_MEMO_APPROVALS, type AnalysisMemoApproval } from "@/lib/analysis-memo";
import { useMessages } from "@/lib/i18n/client";
import { useServerText } from "@/lib/i18n/use-server-text";
import { safeAction } from "@/lib/safe-action";
import {
  fetchAnalysisMemoApprovalAction,
  setAnalysisMemoApprovalAction,
} from "@/lib/server/analysis-memo-actions";

/**
 * 外部の AI が送った分析メモを、届いたら公開するか、管理者の承認を待つか
 * (2026-12-23)。「外部連携」の節の中に置く。権限はサーバーが判定する。
 *
 * 読めなかったときは、既定の「自動」を選んだようには見せない (どちらも選ばず、
 * 読み直すまで押せない)。
 */
export function AnalysisMemoApprovalSetting({ open }: { open: boolean }) {
  const t = useMessages().externalIntegrations;
  const sr = useServerText();
  const name = useId();
  const [mode, setMode] = useState<AnalysisMemoApproval | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    if (!open || mode !== null || failed !== null) return;
    let cancelled = false;
    void safeAction(fetchAnalysisMemoApprovalAction()).then((r) => {
      if (cancelled) return;
      if (r.ok) setMode(r.mode);
      else setFailed(r.reason);
    });
    return () => {
      cancelled = true;
    };
  }, [open, mode, failed]);

  const choose = (next: AnalysisMemoApproval) => {
    const before = mode;
    setMode(next);
    startSaving(async () => {
      const r = await safeAction(setAnalysisMemoApprovalAction(next));
      if (r.ok) {
        toast.success(t.approvalSaved);
      } else {
        setMode(before);
        toast.error(sr(r.reason));
      }
    });
  };

  return (
    <fieldset className="my-1.5 flex flex-col gap-1.5 rounded-md border border-border/40 bg-secondary/10 px-3 py-2">
      {/* 枠の線の上に見出しが乗らないように、float で中に入れる。 */}
      <legend className="float-left w-full text-[12px] font-medium text-foreground/90">{t.approvalTitle}</legend>
      {failed !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-[12px] leading-relaxed text-rose-200/90">
            {sr(failed)}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setFailed(null)}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            <RefreshCw className="h-3 w-3" aria-hidden />
            {t.reload}
          </Button>
        </div>
      ) : null}
      {ANALYSIS_MEMO_APPROVALS.map((value) => (
        <label key={value} className="flex cursor-pointer items-start gap-2">
          <input
            type="radio"
            name={name}
            value={value}
            checked={mode === value}
            disabled={saving || mode === null}
            onChange={() => choose(value)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--neon-cyan)]"
          />
          <span className="flex min-w-0 flex-col">
            <span className="text-[12px] text-foreground/85">{t.approvalLabel(value)}</span>
            <span className="text-[11px] leading-relaxed text-muted-foreground">{t.approvalHint(value)}</span>
          </span>
        </label>
      ))}
      <p className="text-[11px] leading-relaxed text-muted-foreground/85">{t.approvalNote}</p>
    </fieldset>
  );
}
