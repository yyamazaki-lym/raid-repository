"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Dice5,
  ShieldHalf,
  Save,
  AlertTriangle,
  ExternalLink,
  Copy,
  Loader2,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { updateCategory } from "@/lib/categories-client";
import { httpUrlError } from "@/lib/url-validation";
import { useServerText } from "@/lib/i18n/use-server-text";
import { useLocale, useMessages } from "@/lib/i18n/client";

type Kind = "mitigation" | "loot";

const KIND_ICON: Record<Kind, LucideIcon> = {
  mitigation: ShieldHalf,
  loot: Dice5,
};

const KIND_COLUMN: Record<Kind, "mitigation_sheet_url" | "loot_sheet_url"> = {
  mitigation: "mitigation_sheet_url",
  loot: "loot_sheet_url",
};

// 軽減表のテンプレート (lastagous 氏作成) — 自分の Google Drive に
// コピーして使う前提のシートと、使い方の解説 note 記事。
// loot 用は今のところ無い (none = guidance なし)。
const KIND_TEMPLATE: Record<
  Kind,
  { sourceUrl: string; guideUrl: string; author: string } | null
> = {
  mitigation: {
    sourceUrl:
      "https://docs.google.com/spreadsheets/d/1XyqgesLFTW8cPerwZWUgfdqQlhD9Pogyr2XG7Hs5IYU/edit",
    guideUrl: "https://note.com/lastagous/n/nbf3054a2be78",
    author: "lastagous",
  },
  loot: null,
};

/**
 * Inline URL register form shown on the mitigation / loot sub-tab when no
 * sheet URL is set on the parent category. Avoids forcing users to detour
 * through the category edit dialog.
 *
 * 2026-12-22: 登録できるのは管理者だけ (`updateCategory` は admin 限定)。
 * 以前は権限を見ずにフォームを出していたので、一般のメンバーや公開デモの
 * ゲストにも入力欄と「URL を登録」が出て、押すと断られていた。`canEdit` が
 * 無い人には「まだ登録されていません」の案内だけを出す。
 */
export function SheetUrlOnboarding({
  categoryId,
  categoryName,
  kind,
  canEdit,
}: {
  categoryId: string;
  categoryName: string;
  kind: Kind;
  canEdit: boolean;
}) {
  const router = useRouter();
  const sr = useServerText();
  const m = useMessages();
  const locale = useLocale();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // onBlur 即時バリデーション (TODO #51 P2-6)
  const [fieldError, setFieldError] = useState<string | null>(null);

  const Icon = KIND_ICON[kind];
  const label = m.sheet.kindLabel[kind];
  const template = KIND_TEMPLATE[kind];

  const onSave = async () => {
    setError(null);
    const trimmed = url.trim();
    if (!trimmed) return setError(m.sheetOnboarding.enterUrl);
    const err = httpUrlError(trimmed, locale);
    if (err) {
      setFieldError(err);
      return setError(err);
    }

    setBusy(true);
    const result = await updateCategory(categoryId, {
      [KIND_COLUMN[kind]]: trimmed,
    });
    setBusy(false);
    if (!result.ok) {
      setError(m.crud.saveFailed(sr(result.reason)));
      return;
    }
    toast.success(m.sheetOnboarding.registered(label));
    router.refresh();
  };

  if (!canEdit) {
    return (
      <Card className="glass flex flex-col gap-5 p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-border/50 bg-background/40 text-muted-foreground">
            <Icon className="h-4 w-4" aria-hidden />
          </span>
          <div className="flex flex-col gap-0.5">
            <h2 className="font-display text-base tracking-[0.16em] uppercase">
              {m.sheetOnboarding.notConfigured(label)}
            </h2>
            <p className="text-muted-foreground text-xs leading-relaxed">
              {m.sheetOnboarding.readOnly(categoryName, label)}
            </p>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card className="glass flex flex-col gap-5 p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[var(--neon-cyan)]/40 bg-background/40 text-[var(--neon-cyan)] shadow-[0_0_18px_-6px_var(--neon-cyan)]">
          <Icon className="h-4 w-4" aria-hidden />
        </span>
        <div className="flex flex-col gap-0.5">
          <h2 className="font-display text-base tracking-[0.16em] uppercase">
            {m.sheetOnboarding.notConfigured(label)}
          </h2>
          <p className="text-muted-foreground text-xs leading-relaxed">
            {m.sheetOnboarding.intro(categoryName, label)}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label
            htmlFor={`sheet-url-${kind}`}
            className="text-[11px] tracking-normal text-muted-foreground"
          >
            {m.sheetOnboarding.urlLabel(label)}
          </Label>
          <Input
            id={`sheet-url-${kind}`}
            type="url"
            inputMode="url"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              if (fieldError) setFieldError(null);
            }}
            onBlur={() => setFieldError(httpUrlError(url, locale))}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={
              (fieldError ? `sheet-url-${kind}-error ` : "") +
              `sheet-url-${kind}-help`
            }
            placeholder="https://docs.google.com/spreadsheets/d/.../pubhtml"
            className="font-mono text-[12px]"
            spellCheck={false}
            autoComplete="off"
            autoFocus
          />
          {fieldError && (
            <p
              id={`sheet-url-${kind}-error`}
              role="alert"
              className="text-destructive text-[11px] leading-relaxed"
            >
              {fieldError}
            </p>
          )}
          <p
            id={`sheet-url-${kind}-help`}
            className="text-muted-foreground text-[11px] leading-relaxed"
          >
            {m.sheetOnboarding.urlHelp}
          </p>
        </div>

        {template && (
          <div className="flex flex-col gap-2 rounded-md border border-[var(--neon-cyan)]/30 bg-[var(--neon-cyan)]/5 px-3 py-2.5">
            <p className="text-[11px] tracking-normal text-[var(--neon-cyan)]/85">
              {m.sheetOnboarding.templateHeading(template.author)}
            </p>
            <p className="text-foreground/85 text-[11px] leading-relaxed">
              {m.sheetOnboarding.templateBody}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <a
                href={template.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--neon-cyan)]/40 bg-background/40 px-2.5 py-1 text-[11px] tracking-normal text-[var(--neon-cyan)] transition-colors hover:border-[var(--neon-cyan)]/80 hover:bg-[var(--neon-cyan)]/10"
              >
                <Copy className="h-3 w-3" aria-hidden />
                {m.sheetOnboarding.templateSource}
              </a>
              <a
                href={template.guideUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/40 bg-background/40 px-2.5 py-1 text-[11px] tracking-normal text-amber-300 transition-colors hover:border-amber-300/80 hover:bg-amber-400/10"
              >
                <ExternalLink className="h-3 w-3" aria-hidden />
                {m.sheetOnboarding.templateGuide}
              </a>
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground/90">
            <AlertTriangle
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive"
              aria-hidden
            />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            onClick={onSave}
            disabled={busy}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Save className="h-3.5 w-3.5" aria-hidden />
            )}
            {busy ? m.common.saving : m.sheetOnboarding.register}
          </Button>
        </div>
      </div>
    </Card>
  );
}
