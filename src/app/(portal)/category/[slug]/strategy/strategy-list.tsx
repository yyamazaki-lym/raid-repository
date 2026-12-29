"use client";

import { useEffect, useMemo, useState } from "react";
import { ImageWithFallback } from "@/components/portal/image-with-fallback";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Image as ImageIcon,
  ImageOff,
  MessageCircle,
} from "lucide-react";
import { toast } from "sonner";
import { LinkSiteIcon } from "@/components/portal/link-site-icon";
import {
  detectFf14Resource,
  detectLinkSite,
  ff14ResourceLabel,
  isGoogleDocsSite,
  linkSiteLabel,
} from "@/lib/link-site";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { DndContext, closestCenter } from "@dnd-kit/core";
import {
  SortableContext,
  rectSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Card } from "@/components/ui/card";
// 1.9 (2026-04-28) TODO #11: lazy 化で初期 client bundle から外す
import { LinkFormDialog } from "@/components/portal/link-form-dialog-lazy";
import { LinkCardMenu } from "@/components/portal/link-card-menu-lazy";
import { ActionSlot } from "@/components/portal/action-slot";
import {
  setCategoryLinkOrder,
  useRealtimeCategoryLinks,
} from "@/lib/category-links-client";
import {
  applyOptimisticOrder,
  useReorderAccessibility,
  useReorderHandleAttributes,
  useSortableReorder,
} from "@/lib/use-sortable-reorder";
import { updateCategory } from "@/lib/categories-client";
import { safeHref } from "@/lib/url-safe";
import { useCollapsible } from "@/lib/use-collapsible";
import type { CategoryLink } from "@/lib/supabase/types";
import { LinkCardFooter } from "@/components/portal/link-card-footer";
import { linkMatchesTagFilter, linkTagToneClass, sameLinkTag } from "@/lib/link-tags";
import type { LinkReadMap } from "@/lib/supabase/category-link-reads";

type Props = {
  categoryId: string;
  initial: CategoryLink[];
  /**
   * カテゴリ側に保存された「攻略リンクのサムネイル表示」初期値
   * (Phase 14, 2026-05-13)。ON のとき thumbnail_url が入っている
   * リンクのカード上部に og:image / YouTube サムネイルを表示する。
   */
  initialShowThumbnails: boolean;
  /**
   * リンク ID → 既読状態 (W-27、2026-09-07)。server で集計済みで、
   * 「誰が読んだか」の生データは含まれない (未読メンバーの名前は admin のみ)。
   */
  linkReads: LinkReadMap;
  /** リンク ID → タグ (B-1、2026-09-07)。label 昇順。 */
  linkTags: Record<string, string[]>;
  /**
   * 管理者か。タグの付け外しと、追加・編集・削除・並べ替え・サムネの切り替えの可否
   * (2026-12-29。前はタグ以外が全員に出ていて、押すと断られた)。
   */
  canEdit: boolean;
};

export function StrategyList({
  categoryId,
  initial,
  initialShowThumbnails,
  linkReads,
  linkTags,
  canEdit,
}: Props) {
  const m = useMessages();
  const live = useRealtimeCategoryLinks(categoryId, "strategy", initial);
  const [editTarget, setEditTarget] = useState<CategoryLink | null>(null);
  // DnD 並び替えの共通フック (C-1/C-4)。
  const { optimisticOrder, sensors, handleDragEnd, syncOnSettle } =
    useSortableReorder({ persist: setCategoryLinkOrder });
  const dndAccessibility = useReorderAccessibility();
  // Phase 14: サムネイル表示 ON/OFF。カテゴリ単位の共有設定 (DB) を
  // local mirror して optimistic に反映。toggle 失敗時に元に戻す。
  // initial が変わった時 (router.refresh 等) は state を再同期。
  const [showThumbnails, setShowThumbnails] = useState(initialShowThumbnails);
  const [togglingThumbs, setTogglingThumbs] = useState(false);
  useEffect(() => {
    setShowThumbnails(initialShowThumbnails);
  }, [initialShowThumbnails]);

  const links = useMemo(
    () => applyOptimisticOrder(live, optimisticOrder),
    [live, optimisticOrder],
  );
  // DB 確定順が楽観順に追いついたら畳む (値マッチ)。
  useEffect(() => {
    syncOnSettle(live.map((l) => l.id));
  }, [live, syncOnSettle]);

  // B-1 (2026-09-07): タグ絞り込み。AND (「P3 の 散開図」を出すのが用途)。
  // URL には持たせず画面内 state だけ — 絞り込みは一時的な操作で、共有
  // したいのはリンク自体だから。
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const toggleTagFilter = (label: string) =>
    setTagFilter((prev) =>
      prev.some((t) => sameLinkTag(t, label))
        ? prev.filter((t) => !sameLinkTag(t, label))
        : [...prev, label],
    );
  // 絞り込みチップに出す候補 = いまカテゴリのリンクに付いている全タグ。
  const allTags = useMemo(() => {
    const seen = new Map<string, string>();
    for (const link of links) {
      for (const label of linkTags[link.id] ?? []) {
        const key = label.trim().toLowerCase();
        if (!seen.has(key)) seen.set(key, label);
      }
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }, [links, linkTags]);
  const visibleLinks = useMemo(
    () =>
      tagFilter.length === 0
        ? links
        : links.filter((l) => linkMatchesTagFilter(linkTags[l.id] ?? [], tagFilter)),
    [links, linkTags, tagFilter],
  );

  // DnD の並び替え対象は「絞り込み後に見えているカード」。絞り込み中に
  // 並び替えると見えていない行の順序が壊れるので、その間は DnD を止める
  // (SortableContext に渡す ids も visible に揃える)。
  const dndEnabled = tagFilter.length === 0;
  const ids = useMemo(() => visibleLinks.map((l) => l.id), [visibleLinks]);

  // Phase 14: サムネイル表示 ON/OFF を server に反映。ボタンは管理者にだけ出すが、
  // 開いている間に権限が外れると updateCategory が断る → 元に戻す。
  const onToggleThumbnails = async () => {
    const next = !showThumbnails;
    setShowThumbnails(next);
    setTogglingThumbs(true);
    const result = await updateCategory(categoryId, {
      show_strategy_thumbnails: next,
    });
    setTogglingThumbs(false);
    if (!result.ok) {
      setShowThumbnails(!next);
      // updateCategoryAction は admin 不可時 reason="not_admin" を返すので
      // ユーザー向けに日本語へ翻訳。それ以外は DB エラー文をそのまま表示。
      const msg =
        result.reason === "not_admin"
          ? m.strategy.adminRequired
          : result.reason;
      toast.error(m.strategy.toggleThumbsFailed(msg));
    }
  };

  // Phase 17: セクション折りたたみ。ユーザー / デバイス単位で localStorage 保持。
  // カテゴリを跨いでも同じ初期状態にしたい (毎回開きたい / 毎回畳みたい) と
  // 想定し、key にカテゴリ id は含めない。
  const [collapsed, setCollapsed] = useCollapsible(
    "raid-repo:strategy-section-collapsed:links",
    false,
  );

  return (
    <div className="flex flex-col gap-3">
      {/* TODO #7 (2026-06-10): モバイル幅 (375px) で右側ボタン群が flex 圧縮
          されラベルが折返し spill していたため、行を flex-wrap 化 + 各ボタンを
          whitespace-nowrap 化。ドラッグヒントは sm 未満では非表示にして横幅を
          確保 (タッチでは長押し DnD でヒント文の有用性も低い)。 */}
      <div className="flex flex-wrap items-center justify-between gap-y-1.5">
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          aria-expanded={!collapsed}
          aria-controls="strategy-links-body"
          className="inline-flex items-center gap-1 font-mono text-[11px] tracking-[0.2em] whitespace-nowrap text-muted-foreground uppercase transition-colors hover:text-foreground"
        >
          {collapsed ? (
            <ChevronRight className="h-3 w-3" aria-hidden />
          ) : (
            <ChevronDown className="h-3 w-3" aria-hidden />
          )}
          <span>
            Links · {links.length} link{links.length === 1 ? "" : "s"}
          </span>
          {canEdit && !collapsed && links.length > 1 && (
            <span className="ml-2 hidden text-muted-foreground/60 sm:inline">
              {m.crud.dragToReorderBullet}
            </span>
          )}
        </button>
        {/* TODO #58: stuck 時のみ SubTabs 右端へ portal、それ以外は元位置 in-flow。 */}
        {canEdit && (
          <ActionSlot>
            <div className="flex items-center gap-1.5">
              {/* Phase 14: サムネイル表示 ON/OFF。
                  videos-list の favoritesOnly ボタンに揃えた style。
                  全員に共通の設定なので、リンクの追加と同じく管理者にだけ出す。 */}
              <button
                type="button"
                onClick={onToggleThumbnails}
                disabled={togglingThumbs}
                aria-pressed={showThumbnails}
                title={
                  showThumbnails ? m.strategy.thumbsOff : m.strategy.thumbsOn
                }
                className={
                  "inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] tracking-normal whitespace-nowrap transition-colors disabled:opacity-50 " +
                  (showThumbnails
                    ? "border-[var(--neon-cyan)]/60 bg-[var(--neon-cyan)]/12 text-[var(--neon-cyan)]"
                    : "border-border/40 bg-background/30 text-muted-foreground hover:text-foreground")
                }
              >
                {showThumbnails ? (
                  <ImageIcon className="h-3 w-3" aria-hidden />
                ) : (
                  <ImageOff className="h-3 w-3" aria-hidden />
                )}
                {m.strategy.thumbs}
              </button>
              <LinkFormDialog categoryId={categoryId} kind="strategy" />
            </div>
          </ActionSlot>
        )}
      </div>

      {/* B-1: タグ絞り込みのチップ行。タグが 1 つも無いカテゴリでは出さない。 */}
      {!collapsed && allTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="font-mono text-[11px] tracking-[0.14em] text-muted-foreground uppercase">
            {m.linkCard.tagFilterLabel}
          </span>
          {allTags.map((label) => {
            const active = tagFilter.some((t) => sameLinkTag(t, label));
            return (
              <button
                key={label}
                type="button"
                onClick={() => toggleTagFilter(label)}
                aria-pressed={active}
                title={m.linkCard.filterByTagTitle(label)}
                className={
                  "rounded-sm border px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap transition-opacity hover:opacity-80 " +
                  linkTagToneClass(label) +
                  (active ? " ring-1 ring-[var(--neon-cyan)]/70" : " opacity-60")
                }
              >
                {label}
              </button>
            );
          })}
          {tagFilter.length > 0 && (
            <button
              type="button"
              onClick={() => setTagFilter([])}
              className="rounded px-1 font-mono text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              {m.linkCard.tagFilterClear}
            </button>
          )}
        </div>
      )}

      {!collapsed && (
        <div id="strategy-links-body">
          {links.length === 0 ? (
            <Card className="glass flex flex-col items-center gap-3 p-10 text-center">
              <span className="grid h-10 w-10 place-items-center rounded-md border border-[var(--neon-magenta)]/40 bg-background/40 text-[var(--neon-magenta)]">
                <BookOpen className="h-4 w-4" aria-hidden />
              </span>
              <p className="font-display text-foreground text-sm">
                {m.strategy.emptyTitle}
              </p>
              {canEdit && (
                <p className="text-muted-foreground max-w-md text-xs leading-relaxed">
                  {m.strategy.emptyBody}
                </p>
              )}
            </Card>
          ) : (
            <DndContext
              // dnd-kit の採番 (`DndDescribedBy-<n>`) は SSR とクライアントで
              // ずれて hydration mismatch になるため id を明示する
              // (category-list.tsx の詳しい注記を参照)。
              id="dnd-strategy-links"
              sensors={sensors}
              accessibility={dndAccessibility}
              collisionDetection={closestCenter}
              onDragEnd={canEdit ? (e) => handleDragEnd(e, visibleLinks) : undefined}
            >
              <SortableContext items={ids} strategy={rectSortingStrategy}>
                {visibleLinks.length === 0 ? (
                  <p className="rounded-md border border-border/40 bg-secondary/15 px-3 py-4 text-center text-xs text-muted-foreground">
                    {m.linkCard.tagFilterEmpty(links.length)}
                  </p>
                ) : (
                  <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {visibleLinks.map((link) => (
                      <SortableStrategyCard
                        key={link.id}
                        link={link}
                        showThumbnail={showThumbnails}
                        onEdit={() => setEditTarget(link)}
                        tags={linkTags[link.id] ?? []}
                        readState={linkReads[link.id] ?? null}
                        canEdit={canEdit}
                        selectedTags={tagFilter}
                        onToggleTagFilter={toggleTagFilter}
                        dragEnabled={dndEnabled}
                      />
                    ))}
                  </ul>
                )}
              </SortableContext>
            </DndContext>
          )}
        </div>
      )}

      {canEdit && (
        <LinkFormDialog
          categoryId={categoryId}
          kind="strategy"
          link={editTarget ?? undefined}
          open={editTarget !== null}
          onOpenChange={(o) => {
            if (!o) setEditTarget(null);
          }}
        />
      )}
    </div>
  );
}

/** FF14 リソース種別バッジの配色 (link-site.ts の Ff14ResourceKind と対応)。 */
const FF14_RESOURCE_TONE: Record<
  NonNullable<ReturnType<typeof detectFf14Resource>>,
  string
> = {
  guide: "border-sky-400/40 bg-sky-400/10 text-sky-200",
  meta: "border-amber-400/40 bg-amber-400/10 text-amber-200",
  logs: "border-emerald-400/40 bg-emerald-400/10 text-emerald-200",
  gear: "border-violet-400/40 bg-violet-400/10 text-violet-200",
  sim: "border-teal-400/40 bg-teal-400/10 text-teal-200",
  plan: "border-rose-400/40 bg-rose-400/10 text-rose-200",
  recruit: "border-orange-400/40 bg-orange-400/10 text-orange-200",
};

function SortableStrategyCard({
  link,
  showThumbnail,
  onEdit,
  tags,
  readState,
  canEdit,
  selectedTags,
  onToggleTagFilter,
  dragEnabled,
}: {
  link: CategoryLink;
  showThumbnail: boolean;
  onEdit: () => void;
  /** B-1: このリンクのタグ。 */
  tags: ReadonlyArray<string>;
  /** W-27: 既読状態 (取得できなければ null)。 */
  readState: LinkReadMap[string] | null;
  canEdit: boolean;
  selectedTags: ReadonlyArray<string>;
  onToggleTagFilter: (label: string) => void;
  /**
   * ドラッグハンドルを有効にするか。タグで絞り込んでいる間は false —
   * 見えていないカードを含む並びを、見えている分だけで書き換えてしまうため。
   */
  dragEnabled: boolean;
}) {
  const m = useMessages();
  const locale = useLocale();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: link.id,
    attributes: useReorderHandleAttributes(),
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 10 : "auto",
  };

  // Phase 14: showThumbnail=true かつ DB に保存された thumbnail_url が
  // 安全な http(s) 絶対 URL のときだけサムネイル表示。新規追加分でしか
  // og:image を取りに行かないので、既存リンクや og:image 未設定サイトは
  // NULL → ここで undefined → 描画しない (= 従来のテキストカードのまま)。
  const thumbHref = showThumbnail ? safeHref(link.thumbnailUrl) : undefined;
  // L-21 (2026-09-09 実機報告「スプシなどが取り込まれた場合、このような画像に
  // なる」): Google ドキュメント系は **og:image を当てにしない**。返ってくる
  // のは `lh7-*.googleusercontent.com/docs/<署名>` で、**時間が経つと 404**
  // になる (公開シートで実測)。登録直後だけ映って、後から白い箱になる。
  // サムネの代わりに「何のファイルか」を出す方が読める。
  const docsSite = detectLinkSite(link.url);
  const isDocs = isGoogleDocsSite(docsSite);
  // 外部リンクの href も render 時多層防御として safeHref を通す (videos-list と
  // 同方針)。書込側 (isSafeUrl / Discord import) が http(s) を強制しているが、
  // 万一 javascript:/data: 等が混入しても安全側 (undefined=非リンク化) に倒す。
  const linkHref = safeHref(link.url);

  return (
    <li ref={setNodeRef} style={style}>
      <Card className="glass neon-edge group flex items-stretch gap-0 p-0 transition-transform hover:-translate-y-0.5">
        {canEdit && (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...(dragEnabled ? attributes : {})}
            {...(dragEnabled ? listeners : {})}
            disabled={!dragEnabled}
            aria-label={m.crud.sortHandleAria(link.title)}
            className={
              "flex shrink-0 items-center justify-center border-r border-border/40 bg-secondary/30 px-2 text-muted-foreground transition-colors " +
              (dragEnabled
                ? "cursor-grab hover:bg-secondary/60 hover:text-foreground active:cursor-grabbing"
                : "cursor-not-allowed opacity-40")
            }
          >
            <GripVertical className="h-4 w-4" aria-hidden />
          </button>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          {showThumbnail && isDocs ? (
            // L-21: 種別カード。サムネは出さず、アイコン + 種類名を出す。
            // `thumbnail_url` の有無に関わらず出す (新規登録では Google
            // ドキュメント系の og:image を保存しないようにしたため)。
            <a
              href={linkHref}
              target="_blank"
              rel="noopener noreferrer"
              className="relative flex aspect-video items-center justify-center gap-2 overflow-hidden bg-secondary/30 transition-colors hover:bg-secondary/45"
              aria-label={m.linkCard.openNewTabAria(link.title)}
            >
              <LinkSiteIcon url={link.url} variant="fine" className="h-6 w-6" />
              <span className="text-xs text-muted-foreground">
                {linkSiteLabel(docsSite, locale)}
              </span>
            </a>
          ) : (
            thumbHref && (
              // next/image unoptimized: og:image は任意 host なので Vercel
              // Image Optimization を通さず素通し。aspect-video で枠を確保し
              // CLS を抑える。クリックで外部リンクへ。
              // L-19: 取れなくなった og:image は壊れた img ではなく代替表示に
              // 落とす (og:image は外部の都合でいつでも消える)。
              <a
                href={linkHref}
                target="_blank"
                rel="noopener noreferrer"
                className="relative block aspect-video overflow-hidden bg-secondary/30"
                aria-label={m.linkCard.openNewTabAria(link.title)}
              >
                <ImageWithFallback
                  src={thumbHref}
                  alt=""
                  sizes="(min-width: 640px) 50vw, 100vw"
                  className="object-cover"
                  loading="lazy"
                  unoptimized
                />
              </a>
            )
          )}
          <div className="flex items-start gap-2 px-3 pt-3 pb-1">
            {/* 2026-10-07: min-w-0 が無いと、空白の無い長い題名 (スプレッド
                シートの URL など) の幅までリンクが広がり、右の「⋮」(編集・
                削除) をカードの外へ押し出していた (実機報告)。break-words は
                最小幅の計算に効かないので、flex の子に min-w-0 が要る (動画
                カードと同じ)。 */}
            <a
              href={linkHref}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-w-0 flex-1 items-start gap-2"
            >
              <LinkSiteIcon
                url={link.url}
                variant="coarse"
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
              />
              <span className="min-w-0 flex-1 break-words font-display text-sm text-foreground group-hover:text-[var(--neon-cyan)]">
                {link.title}
                {/* 2026-08-30: 既知の FF14 リソースは種別バッジを 1 個だけ
                    出す (攻略 / 野良主流 / ログ / 装備 / シム / 作図)。
                    タイトル末尾の inline 表示なので行は増えない。 */}
                {(() => {
                  const kind = detectFf14Resource(link.url);
                  if (!kind) return null;
                  return (
                    <span
                      className={
                        "ml-1.5 inline-block shrink-0 rounded-sm border px-1 py-px align-middle font-mono text-[11px] tracking-[0.1em] whitespace-nowrap " +
                        FF14_RESOURCE_TONE[kind]
                      }
                    >
                      {ff14ResourceLabel(kind, locale)}
                    </span>
                  );
                })()}
              </span>
            </a>
            {link.source === "discord" && (
              <span
                title={m.linkCard.discordTitle}
                aria-label={m.linkCard.discordAria}
                className="grid h-5 w-5 shrink-0 place-items-center rounded-sm border border-indigo-400/40 bg-indigo-400/10 text-indigo-300"
              >
                <MessageCircle className="h-2.5 w-2.5" aria-hidden />
              </span>
            )}
            {canEdit && <LinkCardMenu link={link} onEdit={onEdit} />}
          </div>
          {link.description && (
            // break-words: メモに貼った長い URL でカードが横に伸びないように (RC-10)
            <p className="px-3 text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap break-words">
              {link.description}
            </p>
          )}
          <p className="px-3 pt-1 pb-1.5 font-mono text-[12px] break-all text-muted-foreground/70">
            {link.url}
          </p>
          {/* W-27 既読 + B-1 タグ (2026-09-07)。 */}
          <LinkCardFooter
            linkId={link.id}
            title={link.title}
            url={link.url}
            tags={tags}
            readState={readState}
            canEdit={canEdit}
            selectedTags={selectedTags}
            onToggleTagFilter={onToggleTagFilter}
          />
        </div>
      </Card>
    </li>
  );
}
