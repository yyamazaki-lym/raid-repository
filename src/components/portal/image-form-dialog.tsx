"use client";

import {
  LINK_DESCRIPTION_MAX,
  LINK_TITLE_MAX,
  LINK_URL_MAX,
} from "@/lib/text-limits";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import {
  AlertTriangle,
  ImagePlus,
  Loader2,
  Pencil,
  Save,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  createCategoryLink,
  createGphotoEntry,
  updateCategoryLink,
} from "@/lib/category-links-client";
import { createClient } from "@/lib/supabase/client";
import { removeUnusedStrategyImageAction } from "@/lib/server/unused-image-actions";
import { safeAction } from "@/lib/safe-action";
import { classifyGphotoInput } from "@/lib/google-photos-classify";
import type { CategoryLink } from "@/lib/supabase/types";
import { isSubmitEnter } from "@/lib/enter-key";
import { useServerText } from "@/lib/i18n/use-server-text";
import { useMessages } from "@/lib/i18n/client";

/**
 * Phase 15 (2.x, 2026-05-13): 攻略タブの「画像」エントリ追加/編集ダイアログ。
 *
 * `link-form-dialog.tsx` を model にしつつ、画像専用の UX:
 *   - 画像 URL を直接貼る経路と、ローカル画像を Supabase Storage
 *     (`category-strategy-images` バケット) にアップロードする経路の両対応。
 *   - タイトル / メモは任意。タイトル未記入は `"画像"` をデフォルト保存
 *     (DB の `title NOT NULL` を満たす)。
 *   - URL バリデーションは createCategoryLinkAction 側の isSafeUrl で再度
 *     行われるので、ここでは UX のための前段チェック (http(s) prefix) のみ。
 *
 * Phase 16 (2026-05-13): 新規追加時に URL を classifyGphotoInput で判定し、
 * Google フォト共有 URL / `lh3.googleusercontent.com` 直リンクは
 * `createGphotoEntry` 経路へ自動分岐 (= kind='gphoto' で保存)。アルバム URL
 * の場合は中身を全枚展開する。編集モードでは URL の種別を変えても
 * 既存 kind を保つだけ (再展開はしない)。
 */
type Props = {
  categoryId: string;
  /** Provide an existing link to edit; omit for create mode. */
  link?: CategoryLink;
  /** Custom trigger element. Defaults to a primary "画像追加" button. */
  trigger?: React.ReactNode;
  /** Controlled-mode open state — list 側で編集対象 link を保持する経路。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function ImageFormDialog({
  categoryId,
  link,
  trigger,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
}: Props) {
  const sr = useServerText();
  const m = useMessages();
  const DEFAULT_TITLE = m.imageForm.defaultTitle;
  const isEdit = !!link;
  const isControlled = controlledOpen !== undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  // 監査 P3-n: このダイアログ内でアップロード済みだが「最終的に保存へ採用され
  // なかった」画像 (キャンセル / 別 URL で保存 / 重複アップロードで上書き) の
  // Storage 残骸を後始末するため、直近アップロードの path / publicUrl を保持する。
  const uploadedRef = useRef<{ path: string; publicUrl: string } | null>(null);
  // 孤児オブジェクトを Storage から削除 (best-effort。残っても実害は緩慢な容量増
  // のみ)。2026-12-23: ブラウザからは消えない (読み取りのポリシーが無い) ので、
  // サーバーで消す。使われている画像はサーバー側で除く。
  const removeOrphanUpload = (path: string) => {
    void safeAction(removeUnusedStrategyImageAction(path));
  };
  const open = isControlled ? controlledOpen! : internalOpen;
  const setOpen = (next: boolean) => {
    // 保存に採用されなかったアップロード残骸を、閉じる時に掃除する。
    if (!next && uploadedRef.current) {
      removeOrphanUpload(uploadedRef.current.path);
      uploadedRef.current = null;
    }
    if (isControlled) controlledOnOpenChange?.(next);
    else setInternalOpen(next);
  };

  const [title, setTitle] = useState(link?.title ?? "");
  const [url, setUrl] = useState(link?.url ?? "");
  const [description, setDescription] = useState(link?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 2026-12-09 監査 RE-7: アップロードを待ったあとに「まだ開いているか」を
  // 読み直すための写し (`onFileChange` を参照)。
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });

  // 連続オープン時に前回値が残るのを避けて open 毎に form を初期化。
  useEffect(() => {
    if (open) {
      setTitle(link?.title ?? "");
      setUrl(link?.url ?? "");
      setDescription(link?.description ?? "");
      setError(null);
    }
  }, [open, link]);

  const onPickFile = () => fileInputRef.current?.click();

  // category-form-dialog.tsx の onBackgroundFileChange を踏襲。バケットと
  // path 規則だけ画像エントリ用に差し替え (`<categoryId>/<ts>-<rand>.<ext>`)。
  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setError(m.upload.selectImageFile);
      return;
    }
    const MAX_BYTES = 5 * 1024 * 1024;
    if (file.size > MAX_BYTES) {
      setError(m.upload.maxSize);
      return;
    }

    setError(null);
    setUploading(true);
    try {
      const supabase = createClient();
      const ext =
        (file.name.split(".").pop() || "bin")
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "")
          .slice(0, 8) || "bin";
      const path = `${categoryId}/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from("category-strategy-images")
        .upload(path, file, {
          cacheControl: "3600",
          upsert: false,
          contentType: file.type,
        });
      if (upErr) {
        setError(m.upload.failed(upErr.message));
        return;
      }
      // アップロードを待つ間に閉じたなら、このファイルはどこからも使われ
      // ない。閉じるときの掃除 (`setOpen`) はもう済んでいるので、ここで消す
      // (以前は次に開いて閉じるまで残り、開かなければ残り続けた)。
      if (!openRef.current) {
        removeOrphanUpload(path);
        return;
      }
      const { data } = supabase.storage
        .from("category-strategy-images")
        .getPublicUrl(path);
      // 監査 P3-n: 同一セッションで再アップロードしたら直前の残骸を削除し、最新
      // アップロードだけを保持する (保存採用判定は onSubmit / setOpen で行う)。
      if (uploadedRef.current && uploadedRef.current.path !== path) {
        removeOrphanUpload(uploadedRef.current.path);
      }
      uploadedRef.current = { path, publicUrl: data.publicUrl };
      setUrl(data.publicUrl);
      toast.success(m.upload.done);
    } finally {
      setUploading(false);
    }
  };

  const onSubmit = async () => {
    setError(null);
    const u = url.trim();
    if (!u) return setError(m.imageForm.enterUrlOrUpload);
    if (!/^https?:\/\//i.test(u)) return setError(m.crud.urlScheme);
    try {
      new URL(u);
    } catch {
      return setError(m.crud.invalidUrl);
    }

    const t = title.trim() || DEFAULT_TITLE;
    const desc = description.trim() ? description.trim() : null;

    // Phase 16: 新規追加時のみ Google フォト URL を自動判定し、専用 action
    // (createGphotoEntry) で展開する。共有 URL → アルバム展開、直リンク →
    // 単独 gphoto 行 1 件。編集モードでは経路分岐しない (URL を Google フォト
    // 系に変えても、既存 kind を保ったまま update する)。
    if (!isEdit) {
      const classified = classifyGphotoInput(u);
      if (classified.kind !== "invalid") {
        setBusy(true);
        const gphotoResult = await createGphotoEntry({
          categoryId,
          rawUrl: u,
        });
        setBusy(false);
        if (!gphotoResult.ok) {
          setError(m.crud.saveFailed(sr(gphotoResult.reason)));
          return;
        }
        if (gphotoResult.kind === "album") {
          const titleSuffix = gphotoResult.title
            ? ` (${gphotoResult.title})`
            : "";
          toast.success(
            m.imageForm.expanded(gphotoResult.imageCount, titleSuffix),
          );
        } else {
          toast.success(m.imageForm.imageAdded);
        }
        setOpen(false);
        return;
      }
    }

    setBusy(true);
    const result = isEdit
      ? await updateCategoryLink(link!.id, {
          title: t,
          url: u,
          description: desc,
        })
      : await createCategoryLink({
          categoryId,
          kind: "image",
          title: t,
          url: u,
          description: desc ?? undefined,
        });
    setBusy(false);

    if (!result.ok) {
      setError(m.crud.saveFailed(sr(result.reason)));
      return;
    }

    // 監査 P3-n: アップロード画像が最終 URL として採用されたら残骸扱いしない
    // (採用されなかった場合は uploadedRef を残し、下の setOpen(false) で削除)。
    if (uploadedRef.current && uploadedRef.current.publicUrl === u) {
      uploadedRef.current = null;
    }
    toast.success(isEdit ? m.crud.updated : m.imageForm.imageAdded);
    setOpen(false);
  };

  const defaultTrigger = (
    <DialogTrigger className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border/60 bg-background/30 px-3 py-1.5 text-[11px] tracking-normal whitespace-nowrap text-muted-foreground transition-colors hover:border-[var(--neon-cyan)]/60 hover:text-foreground">
      <ImagePlus className="h-3.5 w-3.5" aria-hidden />
      {m.imageForm.addTrigger}
    </DialogTrigger>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!isControlled &&
        (trigger ? (
          <DialogTrigger render={trigger as React.ReactElement} />
        ) : (
          defaultTrigger
        ))}

      {/* 2026-12-23: 全体に「画面の下端まで」の上限を置き、本文だけを縮める
          (設定のダイアログと同じ。以前は低い画面で保存のボタンが外に出た)。 */}
      <DialogContent className="glass top-[8svh] flex max-h-[calc(92svh-0.75rem)] max-w-[calc(100%-1.5rem)] translate-y-0 flex-col gap-0 p-0 sm:top-20 sm:max-h-[calc(100svh-6rem)] sm:max-w-lg">
        <DialogHeader className="shrink-0 flex-row items-start gap-3 border-b border-border/40 p-5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[var(--neon-cyan)]/40 bg-background/40 text-[var(--neon-cyan)] shadow-[0_0_18px_-6px_var(--neon-cyan)]">
            {isEdit ? (
              <Pencil className="h-4 w-4" aria-hidden />
            ) : (
              <ImagePlus className="h-4 w-4" aria-hidden />
            )}
          </span>
          <div className="flex flex-col gap-0.5">
            <DialogTitle className="font-display text-base tracking-[0.16em] uppercase">
              {isEdit ? "Edit" : "Add"} Image
            </DialogTitle>
            <DialogDescription className="text-xs">
              {m.imageForm.desc}
            </DialogDescription>
          </div>
        </DialogHeader>

        <div
          className="flex max-h-[70svh] min-h-0 flex-col gap-4 overflow-y-auto p-5"
          onKeyDown={(e) => {
            // 2026-12-08 監査 RC-7: 1 行の入力欄 (URL / タイトル) の Enter で
            // 保存する。メモの Textarea は改行に使うので対象外。保存ボタンと
            // 同じく保存中・アップロード中は送らない。
            if (!(e.target instanceof HTMLInputElement) || !isSubmitEnter(e)) {
              return;
            }
            e.preventDefault();
            if (!busy && !uploading) void onSubmit();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="image-url" className="text-xs text-foreground/80">
              {m.imageForm.urlLabel}
            </Label>
            <div className="flex gap-1.5">
              <Input
                id="image-url"
                type="url"
                inputMode="url"
                value={url}
                maxLength={LINK_URL_MAX}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={m.imageForm.urlPlaceholder}
                className="font-mono text-[12px]"
                autoComplete="off"
                spellCheck={false}
                disabled={uploading}
                autoFocus
              />
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={onFileChange}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onPickFile}
                disabled={uploading || busy}
                className="shrink-0 gap-1.5 text-[11px] tracking-normal"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Upload className="h-3.5 w-3.5" aria-hidden />
                )}
                {uploading ? m.upload.sending : m.upload.button}
              </Button>
            </div>
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.imageForm.help}
            </p>
            {url.trim() &&
              /^https?:\/\//i.test(url.trim()) &&
              classifyGphotoInput(url.trim()).kind !== "share" && (
              <div
                aria-hidden
                className="relative mt-1 h-32 w-full overflow-hidden rounded-md border border-border/40 bg-secondary/30"
              >
                <Image
                  src={url.trim()}
                  alt=""
                  fill
                  sizes="(min-width: 640px) 32rem, 100vw"
                  className="object-contain object-center"
                  unoptimized
                />
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="image-title" className="text-xs text-foreground/80">
              {m.imageForm.titleLabel}
            </Label>
            <Input
              id="image-title"
              value={title}
              maxLength={LINK_TITLE_MAX}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={m.imageForm.titlePlaceholder(DEFAULT_TITLE)}
              spellCheck={false}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="image-desc" className="text-xs text-foreground/80">
              {m.imageForm.memoLabel}
            </Label>
            <Textarea
              id="image-desc"
              value={description}
              maxLength={LINK_DESCRIPTION_MAX}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={m.imageForm.memoPlaceholder}
              rows={3}
              className="text-[13px] leading-relaxed"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground/90"
            >
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive"
                aria-hidden
              />
              <span>{error}</span>
            </div>
          )}
        </div>

        <DialogFooter className="-mx-0 -mb-0 mt-0 shrink-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t border-border/40 bg-secondary/30 p-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
            disabled={busy}
            className="text-[11px] tracking-normal"
          >
            {m.common.cancel}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={onSubmit}
            disabled={busy || uploading}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Save className="h-3.5 w-3.5" aria-hidden />
            )}
            {busy ? m.common.saving : isEdit ? m.crud.update : m.common.add}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
