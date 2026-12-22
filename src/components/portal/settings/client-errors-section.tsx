"use client";

import { useEffect, useState, useTransition } from "react";
import { Bug, Copy, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  clearClientErrorsAction,
  getClientErrorsAction,
} from "@/lib/server/client-error-actions";
import {
  formatClientErrorEntries,
  isBuildSkewed,
  type ClientErrorEntry,
} from "@/lib/client-error-report";
import { jstDateTimeString } from "@/lib/jst-date";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/portal/confirm-dialog";
import { useMessages } from "@/lib/i18n/client";
import { CollapsibleSection, SectionBadge } from "./collapsible-section";
import { safeAction } from "@/lib/safe-action";

/**
 * 画面のエラーの記録 (2026-12-14)。admin のみ。
 *
 * エラー画面 (`(portal)/error.tsx`) が出たときにブラウザが送った内容を、
 * 新しい順に出す。見た人のコンソールを開いていなくても、どのページで・
 * 何が・どの順にページを渡ってきて起きたかが残る (なぜ足したかは
 * `src/lib/client-error-report.ts`)。
 *
 * 読み込みは cron-status-section と同じ形: 失敗しても節を無言で固めず、
 * 理由はトーストで出し、「読み直す」を残す。
 */
export function ClientErrorsSection({
  open,
  canEdit,
}: {
  open: boolean;
  canEdit: boolean;
}) {
  const m = useMessages();
  const t = m.clientErrors;
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [entries, setEntries] = useState<ClientErrorEntry[]>([]);

  useEffect(() => {
    if (!open || !canEdit || loaded) return;
    let cancelled = false;
    void getClientErrorsAction()
      .then((r) => {
        if (cancelled) return;
        setLoaded(true);
        if (!r.ok) {
          setLoadFailed(true);
          toast.error(r.reason);
          return;
        }
        setLoadFailed(false);
        setEntries(r.entries);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setLoaded(true);
        setLoadFailed(true);
        toast.error(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [open, canEdit, loaded]);

  if (!canEdit) return null;

  const fmt = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : jstDateTimeString(d);
  };

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatClientErrorEntries(entries));
      toast.success(t.toastCopied);
    } catch {
      toast.error(t.toastCopyFailed);
    }
  };

  const onClear = async () => {
    if (
      !(await confirm({
        title: t.clearConfirmTitle,
        description: t.clearConfirmDescription(entries.length),
        confirmText: t.clearConfirmButton,
        destructive: true,
      }))
    )
      return;
    startTransition(async () => {
      const r = await safeAction(clearClientErrorsAction());
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      setEntries([]);
      toast.success(t.toastCleared);
    });
  };

  return (
    <CollapsibleSection
      id="client-errors"
      icon={<Bug className="h-3.5 w-3.5 text-[var(--neon-cyan)]" aria-hidden />}
      title={t.title}
      badge={
        <SectionBadge state={!loaded ? "loading" : entries.length > 0 ? "on" : "off"}>
          {!loaded ? "…" : entries.length > 0 ? t.badgeCount(entries.length) : t.badgeEmpty}
        </SectionBadge>
      }
    >
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t.description}</p>

      {loadFailed ? (
        <div className="flex flex-col gap-2 rounded-md border border-rose-400/40 bg-rose-400/5 px-3 py-2">
          <p className="text-[12px] leading-relaxed text-rose-100/90">{t.loadFailed}</p>
        </div>
      ) : null}

      {loaded && !loadFailed && entries.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">{t.empty}</p>
      ) : null}

      <ul className="flex flex-col gap-1.5">
        {entries.map((e, i) => (
          <li
            key={`${e.at}-${i}`}
            className="flex flex-col gap-0.5 rounded-md border border-border/40 bg-secondary/15 px-3 py-2"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-mono text-[12px] break-all text-foreground/90">{e.path}</span>
              <span className="text-[11px] text-muted-foreground tabular-nums">{fmt(e.at)}</span>
            </div>
            <span className="text-[12px] leading-relaxed break-words text-rose-200/90">
              {e.message}
            </span>
            {e.trail.length > 0 ? (
              <span className="text-[11px] leading-relaxed break-all text-muted-foreground">
                {t.trail(e.trail.join(" → "))}
              </span>
            ) : null}
            <span className="text-[11px] text-muted-foreground/85">
              {t.build(e.build ?? "-", e.serverBuild ?? "-")}
              {e.digest ? ` · digest ${e.digest}` : ""}
            </span>
            {isBuildSkewed(e) ? (
              <span className="text-[12px] text-amber-300">{t.skewed}</span>
            ) : null}
            {e.stack ? (
              <details>
                <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">
                  {t.stack}
                </summary>
                <pre className="mt-1 max-h-60 overflow-auto rounded-sm bg-background/40 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-foreground/85">
                  {e.stack}
                </pre>
              </details>
            ) : null}
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending || !loaded}
          onClick={() => {
            setLoadFailed(false);
            setLoaded(false);
          }}
          className="gap-1.5 text-[11px] tracking-normal"
        >
          <RefreshCw className="h-3 w-3" aria-hidden />
          {t.reload}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending || entries.length === 0}
          onClick={() => void onCopy()}
          className="gap-1.5 text-[11px] tracking-normal"
        >
          <Copy className="h-3 w-3" aria-hidden />
          {t.copy}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending || entries.length === 0}
          onClick={() => void onClear()}
          className="gap-1.5 text-[11px] tracking-normal"
        >
          <Trash2 className="h-3 w-3" aria-hidden />
          {t.clear}
        </Button>
      </div>
    </CollapsibleSection>
  );
}
