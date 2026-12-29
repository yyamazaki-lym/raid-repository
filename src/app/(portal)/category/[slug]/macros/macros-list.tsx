"use client";

import { useEffect, useMemo, useState } from "react";
import {
  CaseSensitive,
  ChevronDown,
  ClipboardCopy,
  ClipboardList,
  GripVertical,
  Pencil,
  Plus,
  Save,
  Star,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { DndContext, closestCenter } from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/portal/empty-state";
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
import { Textarea } from "@/components/ui/textarea";
import {
  createCategoryMacro,
  deleteCategoryMacro,
  setCategoryMacroOrder,
  setCategoryMacroCurrent,
  updateCategoryMacro,
  useRealtimeCategoryMacros,
  type CategoryMacro,
} from "@/lib/category-macros-client";
import {
  createRecruitmentTemplate,
  deleteRecruitmentTemplate,
  setRecruitmentTemplateOrder,
  updateRecruitmentTemplate,
  useRealtimeRecruitmentTemplates,
  type RecruitmentTemplate,
} from "@/lib/recruitment-templates-client";
import {
  applyOptimisticOrder,
  useReorderAccessibility,
  useReorderHandleAttributes,
  useSortableReorder,
} from "@/lib/use-sortable-reorder";
import { useConfirm } from "@/components/portal/confirm-dialog";
import { MirrorActionSlot } from "@/components/portal/action-slot";
import { WaymarksSection } from "./waymarks-section";
import type { CategoryWaymark } from "@/lib/category-waymarks-client";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { CodeBlock } from "@/components/portal/code-block";
import { diffMacroBodies, macroDiffSummary } from "@/lib/macro-diff";
import { MACRO_LINE_LIMIT } from "@/lib/macro-lines";
import type { Messages } from "@/lib/i18n/messages";

/**
 * Macro & template page for a single category. Two sections, both
 * fully CRUD via popup dialogs (no inline forms — keeps the eye
 * focused on the list while editing happens in a sheet).
 *
 *   1. マクロ — `category_macros` rows, drag-reorder + label + body
 *   2. 募集文テンプレート — `recruitment_templates` rows filtered to
 *      this category. Full add/edit/delete here too; drag reorder
 *      remains on the schedule page (the global one) since
 *      sort_order is shared across categories.
 */

type RecruitmentTemplateLite = {
  id: string;
  label: string;
  body: string;
  sortOrder: number;
};

type Props = {
  categoryId: string;
  categoryName: string;
  initialMacros: CategoryMacro[];
  initialTemplates: RecruitmentTemplateLite[];
  /** TODO #94 / A-5: 同タブに並べるウェイマーク (markercode) 一覧。 */
  initialWaymarks: CategoryWaymark[];
  /**
   * 管理者か (2026-12-29)。追加・編集・削除・並べ替え・「採用中」の切り替えは管理者にだけ
   * 出す。前は「UI では隠さず、失敗を知らせで返す」方針で全員に出していた。
   */
  canEdit: boolean;
};

function toHalfWidth(s: string): string {
  return s
    .replace(/[！-～]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) - 0xfee0),
    )
    .replace(/　/g, " ");
}

async function copyText(text: string, label: string, m: Messages) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(m.crud.copied(label));
  } catch (e) {
    console.warn("[macros] clipboard error:", e);
    toast.error(m.crud.copyFailed);
  }
}

export function MacrosList({
  categoryId,
  categoryName,
  initialMacros,
  initialTemplates,
  initialWaymarks,
  canEdit,
}: Props) {
  const macros = useRealtimeCategoryMacros(categoryId, initialMacros);

  return (
    <div className="flex flex-col gap-6">
      <MacrosSection
        categoryId={categoryId}
        categoryName={categoryName}
        macros={macros}
        canEdit={canEdit}
      />
      <TemplatesSection
        categoryId={categoryId}
        categoryName={categoryName}
        initialTemplates={initialTemplates}
        canEdit={canEdit}
      />
      {/* 2026-08-28 ユーザー指摘: ウェイマークは募集文テンプレより使用頻度が
          低いので末尾に置く。
          2026-08-30 (調査 第3回 C-6): ストラテジーボード共有コードは
          プラグイン不要でコンソール勢も取り込めるため、ウェイマークの
          1 つ上に置く。 */}
      <WaymarksSection
        categoryId={categoryId}
        categoryName={categoryName}
        initialWaymarks={initialWaymarks}
        kind="board"
        canEdit={canEdit}
      />
      <WaymarksSection
        categoryId={categoryId}
        categoryName={categoryName}
        initialWaymarks={initialWaymarks}
        kind="waymark"
        canEdit={canEdit}
      />
    </div>
  );
}

// ---------- Macros section -------------------------------------------------

function MacrosSection({
  categoryId,
  categoryName,
  macros,
  canEdit,
}: {
  categoryId: string;
  categoryName: string;
  macros: CategoryMacro[];
  canEdit: boolean;
}) {
  const m = useMessages();
  const locale = useLocale();
  const [editing, setEditing] = useState<{
    id?: string;
    label: string;
    body: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  // DnD 並び替えの共通フック (C-1/C-4)。
  const { optimisticOrder, sensors, handleDragEnd, syncOnSettle } =
    useSortableReorder({ persist: setCategoryMacroOrder });
  const dndAccessibility = useReorderAccessibility();
  const confirm = useConfirm();

  const ordered = useMemo(
    () => applyOptimisticOrder(macros, optimisticOrder),
    [macros, optimisticOrder],
  );
  // DB 確定順が楽観順に追いついたら畳む (値マッチ)。
  useEffect(() => {
    syncOnSettle(macros.map((m) => m.id));
  }, [macros, syncOnSettle]);

  // UI-7 (2026-09-08): 採用中のマクロ (無ければ null)。差分の基準に使う。
  const currentMacro = useMemo(
    () => macros.find((x) => x.isCurrent) ?? null,
    [macros],
  );

  /**
   * 採用中を切り替える。既に採用中のものを押したら解除 (null)。
   *
   * ⚠ 書き込みは admin ゲート。編集 / 削除と同じく、ボタンは管理者にだけ出す
   * (2026-12-29。前は全員に出して、失敗を知らせで返していた)。
   */
  const onSetCurrent = async (target: CategoryMacro) => {
    setBusy(true);
    const r = await setCategoryMacroCurrent({
      categoryId,
      macroId: target.isCurrent ? null : target.id,
    });
    setBusy(false);
    if (!r.ok) {
      toast.error(r.reason);
      return;
    }
    toast.success(
      target.isCurrent
        ? m.macros.currentCleared
        : m.macros.currentSet(target.label || m.macros.macroFallback),
    );
  };


  const startNew = () => setEditing({ label: "", body: "" });
  const startEdit = (m: CategoryMacro) =>
    setEditing({ id: m.id, label: m.label, body: m.body });

  const onSave = async () => {
    if (!editing) return;
    const label = editing.label.trim();
    const body = editing.body.trim();
    if (!body) {
      toast.error(m.macros.enterBody);
      return;
    }
    setBusy(true);
    const result = editing.id
      ? await updateCategoryMacro(editing.id, { label, body }, locale)
      : await createCategoryMacro({ categoryId, label, body }, locale);
    setBusy(false);
    if (!result.ok) {
      toast.error(m.crud.saveFailed(result.reason));
      return;
    }
    toast.success(editing.id ? m.crud.updated : m.crud.added);
    setEditing(null);
  };

  const onDelete = async (macro: CategoryMacro) => {
    const ok = await confirm({
      title: m.crud.deleteConfirmTitle(macro.label || m.crud.unnamed),
      confirmText: m.common.delete,
      destructive: true,
    });
    if (!ok) return;
    const result = await deleteCategoryMacro(macro.id);
    if (!result.ok) {
      toast.error(m.crud.deleteFailed(result.reason));
      return;
    }
    toast.success(m.crud.deleted);
  };

  const ids = useMemo(() => ordered.map((x) => x.id), [ordered]);

  return (
    <section className="flex flex-col gap-3">
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-[var(--neon-violet)]" aria-hidden />
          <h2 className="font-display text-base">{m.macros.title}</h2>
          <span className="font-mono text-[11px] tracking-[0.18em] text-muted-foreground">
            {m.crud.count(ordered.length)}
          </span>
        </div>
        {/* TODO #58 part2 (2026-05-01): macros は量が少なく中途半端なスクロール
            位置で元位置のボタンが見える状態が起こり得るため、stuck 時に元位置から
            消す (移動) のではなく、元位置はそのまま + 上部 SubTabs 右端に同じ
            アクションの「複製ボタン」を追加表示する形に変更。両ボタンとも startNew
            を発火するため state は親の `editing` で一元管理される。 */}
        {canEdit && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={startNew}
              className="gap-1.5 text-[11px] tracking-normal"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              {m.macros.addMacro}
            </Button>
            <MirrorActionSlot>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={startNew}
                className="gap-1.5 text-[11px] tracking-normal"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden />
                {m.macros.addMacro}
              </Button>
            </MirrorActionSlot>
          </>
        )}
      </header>

      {ordered.length === 0 ? (
        <EmptyState
          icon={Terminal}
          title={m.macros.emptyTitle}
          description={canEdit ? m.macros.emptyBody : undefined}
        />
      ) : (
        <DndContext
          // dnd-kit の採番 (`DndDescribedBy-<n>`) は SSR とクライアントで
          // ずれて hydration mismatch になるため id を明示する
          // (category-list.tsx の詳しい注記を参照)。
          id="dnd-macros"
          sensors={sensors}
          accessibility={dndAccessibility}
          collisionDetection={closestCenter}
          onDragEnd={canEdit ? (e) => handleDragEnd(e, ordered) : undefined}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ul className="flex flex-col gap-2">
              {ordered.map((macro) => (
                <SortableMacroRow
                  key={macro.id}
                  macro={macro}
                  // UI-7 (2026-09-08): 採用中との差分を出すため、基準の
                  // 本文を渡す (自分が採用中なら null)。
                  currentBody={
                    currentMacro && currentMacro.id !== macro.id
                      ? currentMacro.body
                      : null
                  }
                  canEdit={canEdit}
                  onSetCurrent={() => onSetCurrent(macro)}
                  onEdit={() => startEdit(macro)}
                  onDelete={() => onDelete(macro)}
                  onCopy={() =>
                    copyText(
                      macro.body,
                      macro.label || m.macros.categoryMacro(categoryName),
                      m,
                    )
                  }
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}

      {canEdit && (
        <EditDialog
          kind="macro"
          value={editing}
          onChange={setEditing}
          onSave={onSave}
          busy={busy}
        />
      )}
    </section>
  );
}

function SortableMacroRow({
  macro,
  currentBody,
  canEdit,
  onSetCurrent,
  onEdit,
  onDelete,
  onCopy,
}: {
  macro: CategoryMacro;
  /**
   * UI-7 (2026-09-08): 差分の基準になる「採用中」の本文。
   * 自分が採用中のとき / 採用中が無いときは null。
   */
  currentBody: string | null;
  canEdit: boolean;
  /** 押すとこのマクロを採用中にする (もう一度押すと解除)。 */
  onSetCurrent: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onCopy: () => void;
}) {
  const m = useMessages();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: macro.id,
    attributes: useReorderHandleAttributes(),
  });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 10 : "auto",
  };
  // Collapsed by default — body is only revealed when the user
  // explicitly opens the row. Reduces vertical scroll when many
  // macros are registered.
  const [expanded, setExpanded] = useState(false);
  const name = macro.label || m.macros.macroFallback;
  // UI-7: 採用中との差分。基準が無い (自分が採用中 / 採用中未設定) なら出さない。
  const diff = currentBody === null ? null : macroDiffSummary(diffMacroBodies(currentBody, macro.body));
  const diffDetail =
    currentBody === null ? null : diffMacroBodies(currentBody, macro.body);
  const diffTitle =
    diffDetail === null
      ? undefined
      : m.macros.diffTitle(
          diffDetail.onlyInOther.slice(0, 3).join(" / ") || "-",
          diffDetail.onlyInBase.slice(0, 3).join(" / ") || "-",
        );
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={
        "rounded-md border bg-secondary/20 transition-colors " +
        // UI-7: 採用中は ring で強調する。「うちが使っているのはどれか」が
        // 一覧のまま分かる必要があるので、開かなくても見える形にする。
        (macro.isCurrent
          ? "border-[var(--neon-cyan)]/60 ring-1 ring-[var(--neon-cyan)]/40"
          : "border-border/40 hover:border-border/80")
      }
    >
      <div
        className={
          "flex items-center justify-between gap-2 px-2 py-2 " +
          (expanded ? "border-b border-border/30" : "")
        }
      >
        {/* ハンドルは開閉ボタンの外に置く (2026-12-10 監査 RI-2)。以前は開閉
            ボタンの中の <span> で、フォーカスが載らないのでキーボードでは
            並べ替えられなかった (ボタンの中にボタンは入れられない)。 */}
        {canEdit && (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={m.crud.dragHandleAria(name)}
            title={m.crud.dragToReorder}
            className="inline-flex tap-target relative h-6 w-6 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-secondary/60 hover:text-foreground active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-label={m.macros.toggleBodyAria(name, expanded)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded px-1 text-left hover:bg-secondary/40"
        >
          <ChevronDown
            className={
              "h-3 w-3 shrink-0 text-muted-foreground transition-transform " +
              (expanded ? "rotate-0" : "-rotate-90")
            }
            aria-hidden
          />
          <p className="truncate font-display text-sm">
            {macro.label || (
              <span className="text-muted-foreground/80">{m.crud.noLabel}</span>
            )}
          </p>
          {/* UI-7 (2026-09-08): 採用中の印と、採用中との差分の要点。
              色だけに頼らないよう文字で「採用中」と出す。 */}
          {macro.isCurrent ? (
            <span className="shrink-0 rounded-sm border border-[var(--neon-cyan)]/50 bg-[var(--neon-cyan)]/10 px-1 py-[0.5px] text-[11px] whitespace-nowrap text-[var(--neon-cyan)]">
              {m.macros.currentBadge}
            </span>
          ) : diff ? (
            <span
              className="shrink-0 text-[11px] whitespace-nowrap text-muted-foreground/80"
              title={diffTitle}
            >
              {diff.identical
                ? m.macros.diffSame
                : m.macros.diffCount(diff.added, diff.removed)}
            </span>
          ) : null}
        </button>
        <div className="flex items-center gap-1">
          {canEdit && (
            <button
              type="button"
              onClick={onSetCurrent}
              aria-pressed={macro.isCurrent}
              aria-label={m.macros.setCurrentAria(name, macro.isCurrent)}
              title={m.macros.setCurrentAria(name, macro.isCurrent)}
              className={
                "inline-flex tap-target relative h-7 w-7 items-center justify-center rounded " +
                (macro.isCurrent
                  ? "text-[var(--neon-cyan)] hover:bg-[var(--neon-cyan)]/15"
                  : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground")
              }
            >
              <Star
                className={"h-3.5 w-3.5 " + (macro.isCurrent ? "fill-current" : "")}
                aria-hidden
              />
            </button>
          )}
          <button
            type="button"
            onClick={onCopy}
            aria-label={m.macros.copyBodyAria(name)}
            title={m.macros.copyBodyTitle}
            className="inline-flex tap-target relative h-7 w-7 items-center justify-center rounded text-[var(--neon-cyan)] hover:bg-[var(--neon-cyan)]/15"
          >
            <ClipboardCopy className="h-3.5 w-3.5" aria-hidden />
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                onClick={onEdit}
                aria-label={m.crud.editAria(name)}
                title={m.common.edit}
                className="inline-flex tap-target relative h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
              </button>
              <button
                type="button"
                onClick={onDelete}
                aria-label={m.crud.deleteAria(name)}
                title={m.common.delete}
                className="inline-flex tap-target relative h-7 w-7 items-center justify-center rounded text-rose-300 hover:bg-rose-500/15 hover:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            </>
          )}
        </div>
      </div>
      {expanded && (
        <div className="px-3 pb-2">
          {/* UI-6 (2026-09-07): 素の <pre> 11px からコードフェンス風 12px へ。
              マクロは 15 行までなので行数も出す (貼れないマクロに気付ける)。 */}
          <CodeBlock
            text={macro.body}
            label={m.codeBlock.labelMacro}
            lineLimit={MACRO_LINE_LIMIT}
          />
        </div>
      )}
    </li>
  );
}

// ---------- Templates section (now editable too) --------------------------

function TemplatesSection({
  categoryId,
  categoryName,
  initialTemplates,
  canEdit,
}: {
  categoryId: string;
  categoryName: string;
  initialTemplates: RecruitmentTemplateLite[];
  canEdit: boolean;
}) {
  const m = useMessages();
  const locale = useLocale();
  // Hydrate from initial server-fetched data, then live-track via the
  // realtime hook (which gets ALL templates) and filter back down to
  // this category. Keeps the per-page list in sync with edits made
  // on the schedule page's global manager.
  //
  // Bug fix: `initialAll` MUST be memoized. The realtime hook uses
  // reference equality to detect when `initial` was replaced by the
  // parent (e.g. after router.refresh) — without useMemo a fresh
  // array on every render kept overwriting the live-tracked state
  // with the original server payload, so additions made from this
  // page didn't appear until a hard reload.
  const initialAll = useMemo<RecruitmentTemplate[]>(
    () =>
      initialTemplates.map((t) => ({
        id: t.id,
        label: t.label,
        body: t.body,
        sortOrder: t.sortOrder,
        categoryId,
        categoryName,
      })),
    [initialTemplates, categoryId, categoryName],
  );
  const allLive = useRealtimeRecruitmentTemplates(initialAll);
  const templates = useMemo(
    () => allLive.filter((t) => t.categoryId === categoryId),
    [allLive, categoryId],
  );

  const [editing, setEditing] = useState<{
    id?: string;
    label: string;
    body: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  // DnD 並び替えの共通フック (C-1/C-4)。
  const {
    optimisticOrder,
    sensors: dndSensors,
    handleDragEnd,
    syncOnSettle,
  } = useSortableReorder({ persist: setRecruitmentTemplateOrder });
  const dndAccessibility = useReorderAccessibility();
  const confirm = useConfirm();

  const orderedTemplates = useMemo(
    () => applyOptimisticOrder(templates, optimisticOrder),
    [templates, optimisticOrder],
  );
  // DB 確定順 (templates) が楽観順に追いついたら畳む (値マッチ)。
  useEffect(() => {
    syncOnSettle(templates.map((t) => t.id));
  }, [templates, syncOnSettle]);

  /**
   * このカテゴリ内のドラッグを「グローバル sort_order」に反映する変換。
   * macro page はカテゴリ filter 後のテンプレしか表示しないが
   * `recruitment_templates.sort_order` はグローバル連番。`allLive` を頭から
   * 走査し、このカテゴリ要素を新順 (`filteredIds`) の対応位置の id に置換、
   * 他カテゴリ要素は据え置き → このカテゴリの slot 内でのみ順序が入れ替わる。
   * トップ「募集」ボタンはグローバル先頭をコピー対象にするため、この slot 内
   * 並び替えがグローバル先頭に波及し得る。handleDragEnd の toPersistIds に渡す。
   */
  const toGlobalOrder = (filteredIds: string[]) => {
    let cursor = 0;
    return allLive.map((t) =>
      t.categoryId === categoryId ? filteredIds[cursor++]! : t.id,
    );
  };

  // Top (グローバル先頭) のテンプレ id — トップページの「募集」ボタンが
  // コピー対象にしているテンプレ。このカテゴリにあれば badge を出して
  // 「これがトップ表示と連動」と分かるようにする
  const globalTopId = allLive[0]?.id ?? null;

  const startNew = () => setEditing({ label: "", body: "" });
  const startEdit = (t: RecruitmentTemplate) =>
    setEditing({ id: t.id, label: t.label, body: t.body });

  const onSave = async () => {
    if (!editing) return;
    const label = editing.label.trim();
    const body = editing.body.trim();
    if (!body) {
      toast.error(m.macros.enterBody);
      return;
    }
    setBusy(true);
    const result = editing.id
      ? await updateRecruitmentTemplate(editing.id, { label, body }, locale)
      : await createRecruitmentTemplate({ categoryId, label, body }, locale);
    setBusy(false);
    if (!result.ok) {
      toast.error(m.crud.saveFailed(result.reason));
      return;
    }
    toast.success(editing.id ? m.crud.updated : m.crud.added);
    setEditing(null);
  };

  const onDelete = async (t: RecruitmentTemplate) => {
    const ok = await confirm({
      title: m.crud.deleteConfirmTitle(t.label || m.recruitment.defaultLabel),
      confirmText: m.common.delete,
      destructive: true,
    });
    if (!ok) return;
    const result = await deleteRecruitmentTemplate(t.id);
    if (!result.ok) {
      toast.error(m.crud.deleteFailed(result.reason));
      return;
    }
    toast.success(m.crud.deleted);
  };

  return (
    <section className="flex flex-col gap-3">
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-4 w-4 text-[var(--neon-cyan)]" aria-hidden />
          <h2 className="font-display text-base">{m.macros.templatesTitle}</h2>
          <span className="font-mono text-[11px] tracking-[0.18em] text-muted-foreground">
            {m.crud.count(templates.length)}
          </span>
        </div>
        {/* TODO #58 part2: 元位置 in-flow + stuck 時 SubTabs 右端に複製ボタン。
            macros section と同方針 (元位置のボタンは常時表示 / 複製を上部に追加)。 */}
        {canEdit && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={startNew}
              className="gap-1.5 text-[11px] tracking-normal"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              {m.macros.addTemplate}
            </Button>
            <MirrorActionSlot>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={startNew}
                className="gap-1.5 text-[11px] tracking-normal"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden />
                {m.macros.addTemplate}
              </Button>
            </MirrorActionSlot>
          </>
        )}
      </header>

      {orderedTemplates.length === 0 ? (
        <EmptyState
          description={
            <>
              {m.macros.templatesEmpty1}
              {canEdit && (
                <>
                  <br />
                  {m.macros.templatesEmpty2}
                </>
              )}
            </>
          }
        />
      ) : (
        <DndContext
          // dnd-kit の採番 (`DndDescribedBy-<n>`) は SSR とクライアントで
          // ずれて hydration mismatch になるため id を明示する
          // (category-list.tsx の詳しい注記を参照)。
          id="dnd-macro-templates"
          sensors={dndSensors}
          accessibility={dndAccessibility}
          collisionDetection={closestCenter}
          onDragEnd={canEdit ? (e) => handleDragEnd(e, orderedTemplates, toGlobalOrder) : undefined}
        >
          <SortableContext
            items={orderedTemplates.map((t) => t.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="flex flex-col gap-2">
              {orderedTemplates.map((t) => (
                <SortableTemplateRow
                  key={t.id}
                  template={t}
                  fallbackLabel={categoryName}
                  isGlobalTop={t.id === globalTopId}
                  canEdit={canEdit}
                  onCopy={() => copyText(t.body, t.label || categoryName, m)}
                  onEdit={() => startEdit(t)}
                  onDelete={() => onDelete(t)}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}

      {canEdit && (
        <EditDialog
          kind="template"
          value={editing}
          onChange={setEditing}
          onSave={onSave}
          busy={busy}
        />
      )}
    </section>
  );
}

function SortableTemplateRow({
  template,
  fallbackLabel,
  isGlobalTop,
  canEdit,
  onCopy,
  onEdit,
  onDelete,
}: {
  template: RecruitmentTemplate;
  fallbackLabel: string;
  /** `recruitment_templates` グローバル先頭 (sort_order 最小) のテンプレ
      で、トップページの「募集」ボタンがコピー対象にしているもの */
  isGlobalTop: boolean;
  canEdit: boolean;
  onCopy: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const m = useMessages();
  // Templates default to expanded — bodies are typically one-line PT
  // 募集 text, short enough that hiding them costs more than it saves.
  // Macros stay collapsed-by-default (multi-line `/p` payloads).
  const [expanded, setExpanded] = useState(true);
  const heading = template.label || m.recruitment.defaultLabel;

  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: template.id,
    attributes: useReorderHandleAttributes(),
  });
  const dragStyle: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 10 : "auto",
  };

  return (
    <li
      ref={setNodeRef}
      style={dragStyle}
      className={
        "rounded-md border bg-secondary/20 transition-colors " +
        (isGlobalTop
          ? "border-[var(--neon-cyan)]/50 ring-1 ring-inset ring-[var(--neon-cyan)]/30"
          : "border-border/40 hover:border-border/80")
      }
    >
      <div
        className={
          "flex items-center justify-between gap-2 px-2 py-2 " +
          (expanded ? "border-b border-border/30" : "")
        }
      >
        {/* Drag handle — クリックターゲットを expand toggle と分離 */}
        {canEdit && (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={m.crud.dragHandleAria(heading)}
            title={m.macros.templateHandleTitle}
            className="inline-flex tap-target relative h-6 w-6 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-secondary/60 hover:text-foreground active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-label={m.macros.toggleBodyAria(heading, expanded)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded px-1 text-left hover:bg-secondary/40"
        >
          <ChevronDown
            className={
              "h-3 w-3 shrink-0 text-muted-foreground transition-transform " +
              (expanded ? "rotate-0" : "-rotate-90")
            }
            aria-hidden
          />
          {/* Plain body font for the sub-label — `font-display` was
              rendering ASCII lowercase letters in a stylized form that
              read as uppercase. Body font preserves user-typed casing. */}
          <p className="truncate text-sm">
            {template.label || (
              <span className="text-muted-foreground/80">
                {m.recruitment.defaultLabel}
              </span>
            )}
            {isGlobalTop && (
              <span
                className="ml-1.5 font-mono text-[11px] tracking-[0.18em] text-[var(--neon-cyan)] uppercase"
                title={m.macros.topTitle}
              >
                ★ Top
              </span>
            )}
          </p>
        </button>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onCopy}
            aria-label={m.macros.copyBodyAria(template.label || fallbackLabel)}
            title={m.macros.copyBodyTitle}
            className="inline-flex tap-target relative h-7 w-7 items-center justify-center rounded text-[var(--neon-cyan)] hover:bg-[var(--neon-cyan)]/15"
          >
            <ClipboardCopy className="h-3.5 w-3.5" aria-hidden />
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                onClick={onEdit}
                aria-label={m.crud.editAria(heading)}
                title={m.common.edit}
                className="inline-flex tap-target relative h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
              </button>
              <button
                type="button"
                onClick={onDelete}
                aria-label={m.crud.deleteAria(heading)}
                title={m.common.delete}
                className="inline-flex tap-target relative h-7 w-7 items-center justify-center rounded text-rose-300 hover:bg-rose-500/15 hover:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            </>
          )}
        </div>
      </div>
      {expanded && (
        <div className="px-3 pb-2">
          <CodeBlock
            text={template.body}
            label={m.codeBlock.labelTemplate}
            maxHeightClass="max-h-[10rem]"
          />
        </div>
      )}
    </li>
  );
}

// ---------- Shared edit dialog --------------------------------------------

/**
 * Modal edit form used for both macros and recruitment templates.
 * Open state is driven by `value !== null`; closing the dialog calls
 * onChange(null) so the same handler manages both cases.
 */
function EditDialog({
  kind,
  value,
  onChange,
  onSave,
  busy,
}: {
  kind: "macro" | "template";
  value: { id?: string; label: string; body: string } | null;
  onChange: (
    next: { id?: string; label: string; body: string } | null,
  ) => void;
  onSave: () => void;
  busy: boolean;
}) {
  const m = useMessages();
  const open = value !== null;
  const setOpen = (next: boolean) => {
    if (!next) onChange(null);
  };
  const isEdit = !!value?.id;
  const titleText =
    kind === "macro"
      ? isEdit
        ? m.macros.dialogMacroEdit
        : m.macros.dialogMacroNew
      : isEdit
        ? m.macros.dialogTemplateEdit
        : m.macros.dialogTemplateNew;
  const accentClass =
    kind === "macro"
      ? "border-[var(--neon-violet)]/40 text-[var(--neon-violet)] shadow-[0_0_18px_-6px_var(--neon-violet)]"
      : "border-[var(--neon-cyan)]/40 text-[var(--neon-cyan)] shadow-[0_0_18px_-6px_var(--neon-cyan)]";

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* 2026-12-23: 全体に「画面の下端まで」の上限を置き、本文だけを縮める
          (設定のダイアログと同じ。以前は低い画面で保存のボタンが外に出た)。 */}
      <DialogContent className="glass top-[8svh] flex max-h-[calc(92svh-0.75rem)] max-w-[calc(100%-1.5rem)] translate-y-0 flex-col gap-0 p-0 sm:top-20 sm:max-h-[calc(100svh-6rem)] sm:max-w-2xl">
        <DialogHeader className="shrink-0 flex-row items-start gap-3 border-b border-border/40 p-5">
          <span
            className={
              "grid h-9 w-9 shrink-0 place-items-center rounded-md border bg-background/40 " +
              accentClass
            }
          >
            {kind === "macro" ? (
              <Terminal className="h-4 w-4" aria-hidden />
            ) : (
              <ClipboardList className="h-4 w-4" aria-hidden />
            )}
          </span>
          <div className="flex flex-col gap-0.5">
            <DialogTitle className="font-display text-base tracking-[0.16em] uppercase">
              {titleText}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {kind === "macro" ? m.macros.descMacro : m.macros.descTemplate}
            </DialogDescription>
          </div>
        </DialogHeader>

        <div className="flex max-h-[70svh] min-h-0 flex-col gap-4 overflow-y-auto p-5">
          {value && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="edit-label" className="text-xs text-foreground/80">
                  {kind === "macro"
                    ? m.macros.labelOptional
                    : m.macros.subLabelOptional}
                </Label>
                <Input
                  id="edit-label"
                  value={value.label}
                  onChange={(e) => onChange({ ...value, label: e.target.value })}
                  spellCheck={false}
                  autoFocus
                />
                {kind === "template" && (
                  <p className="text-[12px] text-muted-foreground leading-relaxed">
                    {m.macros.subLabelHelp}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="edit-body" className="text-xs text-foreground/80">
                    {m.macros.body}
                  </Label>
                  {/* 全角→半角 button only useful for PT-募集 text where
                      Japanese-IME 全角 chars sneak in. Macros are
                      typically mostly Japanese so the button just
                      adds noise — hidden for kind="macro". */}
                  {kind === "template" && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = toHalfWidth(value.body);
                        if (next === value.body) {
                          toast.info(m.macros.noFullWidth);
                          return;
                        }
                        onChange({ ...value, body: next });
                        toast.success(m.macros.convertedHalfWidth);
                      }}
                      className="inline-flex items-center gap-1 rounded-sm border border-[var(--neon-cyan)]/40 bg-[var(--neon-cyan)]/8 px-2 py-0.5 text-[11px] tracking-normal text-[var(--neon-cyan)] transition-colors hover:bg-[var(--neon-cyan)]/15"
                      title={m.macros.toHalfWidth}
                    >
                      <CaseSensitive className="h-3 w-3" aria-hidden />
                      {m.macros.toHalfWidth}
                    </button>
                  )}
                </div>
                <Textarea
                  id="edit-body"
                  value={value.body}
                  onChange={(e) => onChange({ ...value, body: e.target.value })}
                  rows={kind === "macro" ? 8 : 6}
                  className="text-[12px] leading-relaxed font-mono"
                  spellCheck={false}
                />
              </div>
            </>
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
            <X className="h-3.5 w-3.5 mr-1" aria-hidden />
            {m.common.cancel}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={onSave}
            disabled={busy}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            <Save className="h-3.5 w-3.5" aria-hidden />
            {busy ? m.common.saving : isEdit ? m.crud.update : m.common.add}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
