"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/portal/confirm-dialog";
import { useMessages } from "@/lib/i18n/client";
import { useServerText } from "@/lib/i18n/use-server-text";
import { jstDateTimeString } from "@/lib/jst-date";
import {
  IMPORT_PART_ORDER,
  chunkRowsBySize,
  parseExportFile,
  type ImportDiffCounts,
  type ParsedImport,
} from "@/lib/data-import";
import {
  applyImportBatchAction,
  compareImportRowsAction,
} from "@/lib/server/data-import-actions";

/** 表ごとの確認の件数 (追加 / 上書きで中身が変わる / 中身が同じ)。 */
type Counts = Record<string, ImportDiffCounts>;
/** 表ごとの取り込みの結果。`unchanged` は、今と中身が同じで書かなかった行 (2026-12-15)。 */
type Results = Record<
  string,
  { written: number; unchanged: number; failedBatches: number; reason?: string }
>;

/**
 * 書き出したデータの取り込み直し (2026-10-05、監査 F-3 の残り)。admin のみ
 * (親の `DataExportSection` が admin 以外に出さない。Server Action も admin を
 * 確かめる)。
 *
 * ユーザー決定: **上書き** (主キーが同じ行は上書き、無い行は足す、ファイルに
 * 無い行は消さない) + **確認画面あり**。流れは「ファイルを選ぶ → 件数を確認
 * (追加 / 上書き。書き込まない) → 確認ダイアログ → 取り込み → 結果」。
 * 作りの理由は `src/lib/data-import.ts`。
 *
 * 2026-12-14 監査 RG-9: 確認は、上書きになる行のうち **中身が実際に変わる行**
 * と **今と同じ行** を分けて見せる (以前は主キーの重なりだけで、書き出した
 * 直後のファイルと、今の値を巻き戻す古いファイルの区別が付かなかった)。
 *
 * 2026-12-15: 取り込みは **今と同じ行を書かない** (結果に「同じなので書かない
 * N 行」と出す)。以前は同じ行も上書きし、更新時刻だけが新しくなっていた。
 */
export function DataImportPanel() {
  const m = useMessages();
  const t = m.dataImport;
  // 表ごとの結果に出す失敗理由を表示言語に訳す (2026-12-08 監査 RC-5)。
  // sr は null / undefined を "" にする。
  const sr = useServerText();
  const router = useRouter();
  const confirm = useConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedImport | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [results, setResults] = useState<Results | null>(null);
  const [busy, setBusy] = useState<null | "reading" | "checking" | "importing">(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const reset = () => {
    setParsed(null);
    setCounts(null);
    setResults(null);
    setProgress(null);
  };

  const onFile = async (file: File | undefined) => {
    reset();
    if (!file) return;
    setFileName(file.name);
    setBusy("reading");
    try {
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch {
        toast.error(t.invalidJson);
        return;
      }
      const r = parseExportFile(data);
      if (!r.ok) {
        toast.error(t.invalidFile(r.reason));
        return;
      }
      setParsed(r.value);
    } finally {
      setBusy(null);
    }
  };

  /**
   * 確認: 取り込みと同じ塊で行を送り、DB の今の行と中身を比べた件数を受け取る
   * (追加 / 上書きで中身が変わる / 中身が同じ)。書き込まない。
   */
  const onCheck = async () => {
    if (!parsed) return;
    setBusy("checking");
    setResults(null);
    // 前の確認の件数を先に消す (2026-12-14 の見直し)。確認をやり直して途中で
    // 失敗したとき、前の件数が出たまま残り、その古い件数のまま取り込みへ
    // 進めた。消しておけば、失敗した後は確認が済むまで取り込めない。
    setCounts(null);
    const next: Counts = {};
    const batches = parsed.tables.flatMap((tb) =>
      chunkRowsBySize(tb.rows).map((rows) => ({ tb, rows })),
    );
    setProgress({ done: 0, total: batches.length });
    try {
      for (const tb of parsed.tables) next[tb.table] = { added: 0, changed: 0, same: 0 };
      let done = 0;
      for (const { tb, rows } of batches) {
        let r: Awaited<ReturnType<typeof compareImportRowsAction>>;
        try {
          r = await compareImportRowsAction({ part: parsed.part, table: tb.table, rows });
        } catch (e) {
          // 塊が大きすぎて Server Action の上限で落ちた、通信が切れた、など。
          r = { ok: false, reason: e instanceof Error ? e.message : String(e) };
        }
        if (!r.ok) {
          toast.error(t.checkFailed(tb.table, sr(r.reason)));
          return;
        }
        const cur = next[tb.table]!;
        cur.added += r.added;
        cur.changed += r.changed;
        cur.same += r.same;
        done += 1;
        setProgress({ done, total: batches.length });
      }
      setCounts(next);
    } finally {
      setBusy(null);
    }
  };

  /** 取り込み: 確認ダイアログのあと、塊ごとに主キーで上書きする。 */
  const onImport = async () => {
    if (!parsed || !counts) return;
    const sum = (pick: (c: ImportDiffCounts) => number) =>
      Object.values(counts).reduce((n, c) => n + pick(c), 0);
    const ok = await confirm({
      title: t.confirmTitle,
      description: t.confirmDescription(
        m.dataExport.partLabel(parsed.part),
        sum((c) => c.added),
        sum((c) => c.changed),
        sum((c) => c.same),
      ),
      confirmText: t.confirmButton,
      destructive: true,
    });
    if (!ok) return;
    setBusy("importing");
    const out: Results = {};
    const batches = parsed.tables.flatMap((tb) =>
      chunkRowsBySize(tb.rows).map((rows) => ({ tb, rows })),
    );
    setProgress({ done: 0, total: batches.length });
    try {
      for (const tb of parsed.tables) out[tb.table] = { written: 0, unchanged: 0, failedBatches: 0 };
      let done = 0;
      for (const { tb, rows } of batches) {
        let r: Awaited<ReturnType<typeof applyImportBatchAction>>;
        try {
          r = await applyImportBatchAction({ part: parsed.part, table: tb.table, rows });
        } catch (e) {
          // 塊が大きすぎて Server Action の上限で落ちた、通信が切れた、など。
          r = { ok: false, reason: e instanceof Error ? e.message : String(e) };
        }
        const cur = out[tb.table]!;
        if (r.ok) {
          cur.written += r.written;
          cur.unchanged += r.unchanged;
        } else {
          cur.failedBatches += 1;
          cur.reason ??= r.reason;
        }
        done += 1;
        setProgress({ done, total: batches.length });
      }
      setResults(out);
      // 取り込んだ後の DB は、確認した時とは違う (追加だった行は、もう上書きに
      // なる)。確認の件数は消し、同じファイルをもう一度取り込むなら確認から
      // やり直してもらう (2026-12-14 の見直し)。
      setCounts(null);
      const failed = Object.values(out).some((x) => x.failedBatches > 0);
      if (failed) toast.error(t.importPartial);
      else toast.success(t.importDone);
      router.refresh();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-2 border-t border-border/30 pt-3">
      <p className="text-xs">{t.heading}</p>
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t.description}</p>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t.orderHint(IMPORT_PART_ORDER.map((id) => m.dataExport.partLabel(id)).join(" → "))}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            void onFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy !== null}
          onClick={() => inputRef.current?.click()}
          className="text-[11px]"
        >
          {busy === "reading" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <Upload className="h-3.5 w-3.5" aria-hidden />
          )}
          {t.chooseFile}
        </Button>
        {fileName && <span className="truncate font-mono text-[11px] text-muted-foreground">{fileName}</span>}
      </div>

      {parsed && (
        <div className="flex flex-col gap-1.5 rounded-sm border border-border/40 bg-secondary/20 px-2.5 py-2 text-[11px] leading-relaxed">
          <p>
            <strong>{m.dataExport.partLabel(parsed.part)}</strong>
            {parsed.exportedAt && Number.isFinite(Date.parse(parsed.exportedAt)) && (
              <span className="ml-1 text-muted-foreground">
                {t.exportedAt(jstDateTimeString(new Date(parsed.exportedAt)))}
              </span>
            )}
          </p>
          {parsed.exportErrors.length > 0 && (
            <p className="text-amber-300">{t.exportErrors(parsed.exportErrors.join(", "))}</p>
          )}
          {parsed.ignoredTables.length > 0 && (
            <p className="text-muted-foreground">{t.ignoredTables(parsed.ignoredTables.join(", "))}</p>
          )}
          <ul className="flex flex-col gap-0.5 font-mono">
            {parsed.tables.map((tb) => {
              const c = counts?.[tb.table];
              const res = results?.[tb.table];
              return (
                <li key={tb.table} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-foreground/90">{tb.table}</span>
                  <span className="text-muted-foreground">{t.rows(tb.rows.length)}</span>
                  {tb.skipped > 0 && <span className="text-amber-300">{t.skipped(tb.skipped)}</span>}
                  {c && (
                    <span className="text-cyan-300/90">
                      {t.counts(c.added, c.changed, c.same)}
                    </span>
                  )}
                  {res && (
                    <span className={res.failedBatches > 0 ? "text-rose-300" : "text-emerald-300"}>
                      {res.failedBatches > 0
                        ? t.resultFailed(res.written, res.unchanged, res.failedBatches, sr(res.reason))
                        : t.resultOk(res.written, res.unchanged)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {progress && busy !== null && busy !== "reading" && (
            <p className="text-muted-foreground">{t.progress(progress.done, progress.total)}</p>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void onCheck()}
              className="text-[11px]"
            >
              {busy === "checking" && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
              {t.checkButton}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy !== null || counts === null}
              onClick={() => void onImport()}
              title={counts === null ? t.importNeedsCheck : undefined}
              className="text-[11px]"
            >
              {busy === "importing" && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
              {t.importButton}
            </Button>
          </div>
        </div>
      )}
      <p className="text-[12px] leading-relaxed text-muted-foreground/80">{t.note}</p>
    </div>
  );
}
