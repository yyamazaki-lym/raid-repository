/**
 * 練習ログ: 分析メモの管理者の操作 (承認・却下・取り下げ・完全な削除、2026-12-23)。
 *
 * 表示は `analysis-memos-card.tsx`。権限はサーバー (`analysis-memo-actions.ts`) が
 * 判定し、ここは入口を出すだけ。
 *
 * 直しかけの内容は保存しない。AI の送り直しと人の直しが混ざると、どちらの文か
 * 分からなくなるため (送り直されると承認は断られ、読み直すと新しい下書きが出る)。
 */
"use client";

import { useId, useState, useTransition } from "react";
import { Check, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/components/portal/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ANALYSIS_MEMO_LIMITS, memberNamesIn } from "@/lib/analysis-memo";
import { useMessages } from "@/lib/i18n/client";
import { safeAction } from "@/lib/safe-action";
import {
  approveAnalysisMemoAction,
  deleteAnalysisMemoAction,
  rejectAnalysisMemoAction,
  withdrawAnalysisMemoAction,
} from "@/lib/server/analysis-memo-actions";
import type { AnalysisMemoDetail, AnalysisMemoMeta } from "@/lib/server/analysis-memos";
import { cn } from "@/lib/utils";
import { FINDING_FRAME, FindingEvidence, FindingHeader, MemoBody } from "./analysis-memo-parts";

type ActionResult = { ok: true } | { ok: false; reason: string };

/** 操作 (`safeAction` に通したもの) の実行と通知。成功すると、画面はサーバーの再検証で新しくなる。 */
function useMemoAction() {
  const t = useMessages().logsAnalysis;
  const [busy, start] = useTransition();
  const run = (call: () => Promise<ActionResult>, done: string) =>
    start(async () => {
      const r = await call();
      if (r.ok) toast.success(done);
      else toast.error(t.actionFailed(r.reason));
    });
  return { busy, run };
}

/** 下書きを確かめて、承認か却下をする。 */
export function AnalysisMemoReview({
  memo,
  detail,
}: {
  memo: AnalysisMemoMeta;
  detail: AnalysisMemoDetail;
}) {
  const t = useMessages().logsAnalysis;
  const { busy, run } = useMemoAction();
  // 一覧の値 (`memo`) は使わない。画面を開いた後に送り直されていると、前の版のもの。
  const [title, setTitle] = useState(detail.title);
  const [summary, setSummary] = useState(detail.summary);
  const [items, setItems] = useState(() => detail.findings.map((f) => ({ adopt: true, text: f.text })));
  const [includeBody, setIncludeBody] = useState(detail.body !== null);
  const id = useId();

  const setItem = (index: number, patch: Partial<{ adopt: boolean; text: string }>) =>
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, ...patch } : it)));

  const adopted = items.flatMap((it, index) => (it.adopt ? [{ index, text: it.text }] : []));
  const blocked =
    adopted.length === 0 || !title.trim() || !summary.trim() || adopted.some((it) => !it.text.trim());
  // 直した後の文で見直す (外した項目・載せない長文の名前は数えない)。
  const names = memberNamesIn(
    {
      title,
      summary,
      findings: adopted.map(({ index, text }) => ({ ...detail.findings[index]!, text })),
      body: includeBody ? detail.body : null,
    },
    detail.memberNames ?? [],
  );
  // 出力元の名前は承認のときに直せないので、分けて知らせる。
  const namesInGenerator = memberNamesIn(
    { title: "", summary: "", findings: [], body: null },
    detail.memberNames ?? [],
    detail.generator,
  );
  const contentHash = detail.contentHash ?? "";

  return (
    <div className="flex flex-col gap-3">
      {detail.memberNames === null && <Notice>{t.namesUnchecked}</Notice>}
      {names.length > 0 && (
        <Notice>
          {t.namesFound(names.join(", "))}
          {includeBody ? ` ${t.namesInBody}` : ""}
        </Notice>
      )}
      {namesInGenerator.length > 0 && <Notice>{t.namesInGenerator(namesInGenerator.join(", "))}</Notice>}
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-title`} className="text-[11px] text-muted-foreground">
          {t.fieldTitle}
        </Label>
        <Input
          id={`${id}-title`}
          value={title}
          maxLength={ANALYSIS_MEMO_LIMITS.title}
          disabled={busy}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-summary`} className="text-[11px] text-muted-foreground">
          {t.fieldSummary}
        </Label>
        <Textarea
          id={`${id}-summary`}
          value={summary}
          maxLength={ANALYSIS_MEMO_LIMITS.summary}
          disabled={busy}
          onChange={(e) => setSummary(e.target.value)}
        />
      </div>
      <ul className="flex flex-col gap-3">
        {detail.findings.map((f, i) => {
          const item = items[i]!;
          return (
            <li key={i} className={cn("flex flex-col gap-1.5", FINDING_FRAME[f.type], !item.adopt && "opacity-60")}>
              <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                <label className="inline-flex items-center gap-1.5 text-[12px]">
                  <input
                    type="checkbox"
                    checked={item.adopt}
                    disabled={busy}
                    aria-label={t.adoptAria(i + 1)}
                    onChange={(e) => setItem(i, { adopt: e.target.checked })}
                    className="h-4 w-4 accent-[var(--neon-cyan)]"
                  />
                  {t.adopt}
                </label>
                <FindingHeader finding={f} />
              </div>
              <Textarea
                aria-label={t.findingText(i + 1)}
                value={item.text}
                maxLength={ANALYSIS_MEMO_LIMITS.findingText}
                disabled={busy || !item.adopt}
                onChange={(e) => setItem(i, { text: e.target.value })}
              />
              <FindingEvidence finding={f} videos={detail.videos} dates={detail.dates} />
            </li>
          );
        })}
      </ul>
      {detail.body !== null && (
        <div className="flex flex-col gap-1.5">
          <label className="inline-flex items-center gap-1.5 text-[12px]">
            <input
              type="checkbox"
              checked={includeBody}
              disabled={busy}
              onChange={(e) => setIncludeBody(e.target.checked)}
              className="h-4 w-4 accent-[var(--neon-cyan)]"
            />
            {t.includeBody}
          </label>
          <MemoBody body={detail.body} />
        </div>
      )}
      {blocked && <p className="text-[11px] text-amber-200/90">{t.approveBlocked}</p>}
      <div className="flex flex-wrap items-start gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || blocked}
          onClick={() =>
            run(
              () =>
                safeAction(
                  approveAnalysisMemoAction({
                    id: memo.id,
                    contentHash,
                    review: { title, summary, findings: adopted, includeBody },
                  }),
                ),
              t.toastApproved,
            )
          }
        >
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
          {t.approve}
        </Button>
        <ReasonForm
          label={t.reject}
          hint={t.rejectHint}
          busy={busy}
          onSubmit={(note) =>
            run(
              () => safeAction(rejectAnalysisMemoAction({ id: memo.id, contentHash, note })),
              t.toastRejected,
            )
          }
        />
        <DeleteMemoButton memo={memo} disabled={busy} />
      </div>
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed break-words text-amber-200/90">
      {children}
    </p>
  );
}

/** 承認済みを取り下げる (理由つき)。 */
export function WithdrawMemoForm({ id }: { id: string }) {
  const t = useMessages().logsAnalysis;
  const { busy, run } = useMemoAction();
  return (
    <ReasonForm
      label={t.withdraw}
      hint={t.withdrawHint}
      busy={busy}
      onSubmit={(note) => run(() => safeAction(withdrawAnalysisMemoAction({ id, note })), t.toastWithdrawn)}
    />
  );
}

/** 理由の欄を開いてから実行する (1 回目の押下では実行しない)。 */
function ReasonForm({
  label,
  hint,
  busy,
  onSubmit,
}: {
  label: string;
  hint: string;
  busy: boolean;
  onSubmit: (note: string) => void;
}) {
  const m = useMessages();
  const t = m.logsAnalysis;
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const id = useId();
  if (!open) {
    return (
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  }
  return (
    <div className="flex w-full flex-col gap-1.5 rounded-md border border-border/50 px-2.5 py-2">
      <p className="text-[11px] leading-relaxed text-muted-foreground">{hint}</p>
      <Label htmlFor={id} className="text-[11px] text-muted-foreground">
        {t.reasonLabel}
      </Label>
      <Textarea
        id={id}
        autoFocus
        value={note}
        placeholder={t.reasonPlaceholder}
        maxLength={ANALYSIS_MEMO_LIMITS.reviewNote}
        disabled={busy}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => onSubmit(note)}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          {label}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          {m.common.cancel}
        </Button>
      </div>
    </div>
  );
}

export function DeleteMemoButton({ memo, disabled = false }: { memo: AnalysisMemoMeta; disabled?: boolean }) {
  const t = useMessages().logsAnalysis;
  const confirm = useConfirm();
  const { busy, run } = useMemoAction();
  const onClick = async () => {
    const ok = await confirm({
      title: t.deleteConfirmTitle,
      description: memo.erased
        ? t.deleteErasedConfirm
        : memo.archivedReason === "replaced"
          ? t.deleteReplacedConfirm
          : t.deleteConfirm,
      confirmText: t.delete,
      destructive: true,
    });
    if (ok) run(() => safeAction(deleteAnalysisMemoAction(memo.id)), t.toastDeleted);
  };
  return (
    <Button type="button" size="sm" variant="ghost" disabled={busy || disabled} onClick={onClick}>
      {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
      {t.delete}
    </Button>
  );
}
