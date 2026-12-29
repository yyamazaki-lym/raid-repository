"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { Check, ClipboardCopy } from "lucide-react";
import { toast } from "sonner";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { type RecruitmentTemplate } from "@/lib/recruitment-templates-client";
import { cn } from "@/lib/utils";
import type { CategoryOption } from "./recruitment-templates-popover-body";
import { useMessages } from "@/lib/i18n/client";
import { isSubmitEnter } from "@/lib/enter-key";
import {
  fillRecruitmentTemplate,
  needsManualInput,
  type RecruitmentPlaceholder,
} from "@/lib/recruitment-placeholders";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CodeBlock } from "@/components/portal/code-block";

/**
 * Header button on the schedule page that exposes saved PT-募集 text
 * templates. Always shows the popover (regardless of count) so the user
 * can always see context — fixes the previous UX where 1 template made
 * the whole button collapse to a direct copy.
 *
 * 2026-07-12 監査 C-1: popover の中身 (DnD 並び替え一式 = @dnd-kit の
 * TOP 経路唯一の静的 import 元) を `recruitment-templates-popover-body.tsx`
 * へ分離し、`next/dynamic({ ssr: false })` で「開いた時だけ」ロードする
 * 別 chunk にした。トリガーボタンは静的なまま常時描画される (レイアウト
 * シフトなし = todos/11.md の禁止事項に非抵触)。hover / focus で preload
 * するため、実際に開く頃には chunk 取得が完了しているのが通常ケース。
 *
 * 2026-07-12 監査 C-3: realtime 購読はここでは行わない。親
 * (schedule-page-body) が `useRealtimeRecruitmentTemplates` を 1 回だけ
 * 呼び、本ボタンと `RecruitmentTopCopyButton` へ live 値を props で配る
 * (従来は両者が同一テーブルを二重購読し、変更毎に全件 refetch が 2 回
 * 走っていた)。
 */

/** dynamic import 中の placeholder (表示言語に追従させるため component 化)。 */
function PopoverBodyLoading() {
  const m = useMessages();
  return (
    <div className="px-2 py-3 text-center text-[11px] text-muted-foreground">
      {m.common.loading}
    </div>
  );
}

const RecruitmentTemplatesPopoverBody = dynamic(
  () =>
    import("./recruitment-templates-popover-body").then((m) => ({
      default: m.RecruitmentTemplatesPopoverBody,
    })),
  {
    ssr: false,
    loading: PopoverBodyLoading,
  },
);

/** hover / focus 時に popover body chunk を先読みして開いた瞬間の待ちを消す。 */
function preloadPopoverBody() {
  void import("./recruitment-templates-popover-body");
}

type Props = {
  templates: RecruitmentTemplate[];
  /** Categories used to look up slugs for the per-category link icons. */
  categories: CategoryOption[];
  /** 管理者か (並べ替えのつかむ所を出すか)。 */
  canEdit: boolean;
};

export function RecruitmentTemplatesButton({ templates, categories, canEdit }: Props) {
  const m = useMessages();
  return (
    <Popover>
      <PopoverTrigger
        aria-label={m.recruitment.pickAria(templates.length)}
        title={m.recruitment.pickTitle(templates.length)}
        onMouseEnter={preloadPopoverBody}
        onFocus={preloadPopoverBody}
        className={cn(
          "inline-flex h-8 w-8 items-center justify-center rounded-md border transition-colors",
          // Muted base — keeps the header palette quiet. Hover / open
          // states tint cyan so the active state is unambiguous.
          "border-border/60 text-muted-foreground",
          "hover:border-[var(--neon-cyan)]/60 hover:text-foreground",
          "data-[popup-open]:border-[var(--neon-cyan)]/60 data-[popup-open]:bg-[var(--neon-cyan)]/12 data-[popup-open]:text-[var(--neon-cyan)]",
        )}
      >
        <ClipboardCopy className="h-4 w-4" aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={4}
        className="glass-popup w-[max(20rem,min(calc(100vw-1rem),32rem))] gap-1 p-1.5"
      >
        <RecruitmentTemplatesPopoverBody
          templates={templates}
          categories={categories}
          canEdit={canEdit}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * Lightweight quick-copy button suitable for embedding inline (e.g.
 * the next-session card). Copies the topmost template directly on
 * click; hovering reveals a floating preview of the body so the user
 * can confirm what they're about to copy without firing first.
 *
 * Mobile (no hover) falls through gracefully — the click still copies
 * and the preview never shows. The button's `title` attribute carries
 * the label as a fallback for keyboard / a11y.
 */
export function RecruitmentTopCopyButton({
  templates,
  autoValues = {},
}: {
  templates: RecruitmentTemplate[];
  /**
   * W-28 (2026-09-07): portal が知っている値 (コンテンツ名 / 難易度 /
   * 次回開催の日時 / URL)。本文中の対応する変数を自動で埋める。
   * 知りようがない値 (フェーズ / 武器 / DC) は本文が使っていればコピー時に
   * 聞く (前回入力をブラウザに覚えさせる)。
   */
  autoValues?: Partial<Record<RecruitmentPlaceholder, string | null>>;
}) {
  const m = useMessages();
  const [hovered, setHovered] = useState(false);
  // 手入力が必要なテンプレのときだけ開くダイアログ。
  const [asking, setAsking] = useState<RecruitmentPlaceholder[] | null>(null);
  const [manual, setManual] = useState<Record<string, string>>({});
  // Brief "just copied" state — flips the button to emerald + Check
  // icon for ~1.5s as visual confirmation. Toast is also fired but
  // disappears quickly; the button color change is in the user's
  // direct line of sight.
  const [justCopied, setJustCopied] = useState(false);
  if (templates.length === 0) return null;
  const top = templates[0]!;

  // Display label without the category prefix — the schedule page
  // shows the recruitment button in context of "this is the next
  // session's recruitment text", so the category name is implicit
  // and adding it makes the tooltip / toast feel redundant.
  const subLabel = top.label || m.recruitment.defaultLabel;

  /** 前回の手入力を覚えておくキー (DC は固定、フェーズも数週間は同じ)。 */
  const storageKey = (name: string) => `raid-repo:recruit-placeholder:${name}`;

  const writeClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(m.recruitment.copied(subLabel));
      setJustCopied(true);
      window.setTimeout(() => setJustCopied(false), 1500);
    } catch {
      toast.error(m.recruitment.copyFailed);
    }
  };

  const copy = async () => {
    // W-28: 本文が手入力の変数を使っていればダイアログで聞く。使って
    // いなければ従来どおり 1 クリックでコピーする (既存の体験を壊さない)。
    const needed = needsManualInput(top.body);
    if (needed.length > 0) {
      const remembered: Record<string, string> = {};
      for (const name of needed) {
        try {
          remembered[name] = window.localStorage.getItem(storageKey(name)) ?? "";
        } catch {
          // localStorage が使えない環境 (プライベートウィンドウ等) では
          // 空欄から始める。コピー自体は動く。
          remembered[name] = "";
        }
      }
      setManual(remembered);
      setAsking(needed);
      return;
    }
    await writeClipboard(fillRecruitmentTemplate(top.body, autoValues));
  };

  const copyWithManual = async () => {
    for (const [name, value] of Object.entries(manual)) {
      try {
        window.localStorage.setItem(storageKey(name), value);
      } catch {
        // best-effort
      }
    }
    setAsking(null);
    await writeClipboard(
      fillRecruitmentTemplate(top.body, { ...autoValues, ...manual }),
    );
  };

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        onClick={copy}
        aria-label={m.recruitment.copyAria(subLabel)}
        title={m.recruitment.copyTitle(subLabel)}
        className={
          "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] tracking-normal transition-colors " +
          (justCopied
            ? "border-emerald-400/60 bg-emerald-400/15 text-emerald-300 shadow-[0_0_10px_-4px_color-mix(in_oklch,oklch(0.78_0.18_155)_50%,transparent)]"
            : "border-[var(--neon-cyan)]/40 bg-[var(--neon-cyan)]/10 text-[var(--neon-cyan)] hover:border-[var(--neon-cyan)]/60 hover:bg-[var(--neon-cyan)]/15")
        }
      >
        {justCopied ? (
          <Check className="h-3.5 w-3.5" aria-hidden />
        ) : (
          <ClipboardCopy className="h-3.5 w-3.5" aria-hidden />
        )}
        {justCopied ? m.recruitment.copiedButton : m.recruitment.button}
      </button>
      {/* W-28: 手入力が必要なテンプレのときだけ開く。使われている変数の
          欄だけを出す (`{phase}` を使わないテンプレでフェーズを聞かない)。 */}
      <Dialog
        open={asking !== null}
        onOpenChange={(o) => {
          if (!o) setAsking(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{m.recruitment.fillTitle}</DialogTitle>
            <DialogDescription>{m.recruitment.fillDescription}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            {(asking ?? []).map((name) => (
              <div key={name} className="flex flex-col gap-1.5">
                <Label htmlFor={`recruit-ph-${name}`}>
                  {m.recruitment.placeholderLabel(name)}
                </Label>
                <Input
                  id={`recruit-ph-${name}`}
                  value={manual[name] ?? ""}
                  placeholder={m.recruitment.placeholderExample(name)}
                  onChange={(e) =>
                    setManual((cur) => ({ ...cur, [name]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    // 変換確定の Enter ではコピーしない (2026-12-08 監査 RC-7)
                    if (isSubmitEnter(e)) {
                      e.preventDefault();
                      void copyWithManual();
                    }
                  }}
                />
              </div>
            ))}
            {/* 貼る前に完成形を見せる。未入力の変数は {name} のまま残るので
                「入れ忘れ」がここで分かる。 */}
            <div className="flex flex-col gap-1">
              <span className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase">
                {m.recruitment.fillPreview}
              </span>
              {/* break-words: 本文に貼った長い URL で枠が横に伸びないように (RC-10) */}
              <p className="max-h-40 overflow-y-auto rounded-sm border border-border/40 bg-secondary/20 px-2 py-1.5 text-[11px] leading-relaxed whitespace-pre-wrap break-words">
                {fillRecruitmentTemplate(top.body, { ...autoValues, ...manual })}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setAsking(null)}>
              {m.common.cancel}
            </Button>
            <Button type="button" onClick={copyWithManual}>
              {m.recruitment.button}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {hovered && (
        <div
          role="tooltip"
          className="glass-popup pointer-events-none absolute right-0 top-full z-50 mt-1 w-[min(28rem,calc(100vw-2rem))] rounded-md border border-[var(--neon-cyan)]/30 p-2 shadow-[0_8px_24px_-12px_var(--neon-cyan)]"
        >
          {/* Sub-label only — category name is implicit (this is the
              top template; the user picked it as default). */}
          <p className="mb-1 text-[11px] tracking-normal text-[var(--neon-cyan)]">
            ★ {subLabel}
          </p>
          {/* W-28: 自動で埋まる変数はプレビューでも埋めて見せる
              (貼る文面と一致させる)。手入力分は {name} のまま残る。
              UI-6 (2026-09-07): コードフェンス風 12px に揃える。 */}
          <CodeBlock
            text={fillRecruitmentTemplate(top.body, autoValues)}
            label={m.codeBlock.labelTemplate}
            maxHeightClass="max-h-[14rem]"
          />
        </div>
      )}
    </span>
  );
}
