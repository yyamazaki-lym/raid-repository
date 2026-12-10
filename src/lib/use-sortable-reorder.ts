"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useMessages } from "@/lib/i18n/client";
import {
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type Active,
  type DragEndEvent,
  type Over,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { toast } from "sonner";

export type ReorderResult = { ok: boolean; reason?: string };

/**
 * `list` を楽観順 `order` に並べ替えた配列を返す。`order` に無い id は末尾。
 * 各リスト component に散らばっていた idx-map ソートを共通化 (C-4)。
 */
export function applyOptimisticOrder<T extends { id: string }>(
  list: T[],
  order: string[] | null,
): T[] {
  if (!order) return list;
  const idx = new Map(order.map((id, i) => [id, i] as const));
  return [...list].sort((a, b) => {
    const ai = idx.get(a.id);
    const bi = idx.get(b.id);
    if (ai === undefined && bi === undefined) return 0;
    if (ai === undefined) return 1;
    if (bi === undefined) return -1;
    return ai - bi;
  });
}

/**
 * `<DndContext accessibility={…}>` に渡す、並べ替えのキーボード操作の説明と
 * 読み上げへの知らせ (2026-12-10 監査 RI-2)。
 *
 * 何も渡さないと dnd-kit の既定の英文 (「To pick up a draggable item, press
 * the space bar…」「Draggable item <uuid> was moved over droppable area
 * <uuid>」) が、日本語表示でも・項目の id のまま読まれる。位置 (何件中の
 * 何番目) で知らせる — 名前はハンドルの aria-label が読む。
 *
 * ⚠ 行の側の約束 (scripts/check-sortable-a11y.mjs が見る): `useSortable` の
 * `attributes` は **ハンドルの `<button>`** に付け、`setActivatorNodeRef` も
 * そこへ渡す。行 (`<li>`) に付けると、行全体が role="button" の tab 位置に
 * なり (中のリンクやボタンが読み上げから隠れる)、キーを受けるのはハンドル
 * だけなので、行にフォーカスがあっても何も起きなかった。
 */
export function useReorderAccessibility() {
  const m = useMessages();
  // つかんだ直後は、まだ動かしていないのに「自分の位置の上に来た」が 1 回
  // 届く。そのまま読むと「つかみました」が「1 番目へ動かしました」に上書き
  // される (2026-12-10 に実測)。一度よそへ動かすまでは、元の位置を読まない。
  // (描画のあとで書き換えるので、変数ではなく ref で持つ。)
  const moved = useRef(false);
  return useMemo(() => {
    const place = (x: Active | Over | null) => {
      const s = x?.data.current?.sortable as
        | { index: number; items: unknown[] }
        | undefined;
      return s ? { pos: s.index + 1, total: s.items.length } : null;
    };
    return {
      screenReaderInstructions: { draggable: m.common.reorderInstructions },
      announcements: {
        onDragStart({ active }: { active: Active }) {
          moved.current = false;
          const p = place(active);
          return p ? m.common.reorderPickedUp(p.pos, p.total) : undefined;
        },
        onDragOver({ active, over }: { active: Active; over: Over | null }) {
          if (over && over.id !== active.id) moved.current = true;
          if (!moved.current) return undefined;
          const p = place(over);
          return p ? m.common.reorderMoved(p.pos, p.total) : undefined;
        },
        onDragEnd({ over }: { over: Over | null }) {
          const p = place(over);
          return p ? m.common.reorderDropped(p.pos, p.total) : undefined;
        },
        onDragCancel() {
          return m.common.reorderCancelled;
        },
      },
    };
  }, [m]);
}

/**
 * `useSortable({ id, attributes: … })` に渡す、つかむ所の役割の読み
 * (`aria-roledescription`)。
 *
 * 何も渡さないと dnd-kit の既定の英語「sortable」が入り、日本語表示でも
 * 「〇〇 を並べ替え、sortable」と読まれる。役割の読みは「ボタン」の代わりに
 * 読まれるので、押せるものだと分かる語にする (scripts/check-sortable-a11y.mjs
 * が、10 か所とも渡しているかを見る)。
 */
export function useReorderHandleAttributes() {
  const m = useMessages();
  return useMemo(
    () => ({ roleDescription: m.common.reorderHandleRole }),
    [m],
  );
}

/**
 * DnD 並び替えの共通フック (総合レビュー C-1 / C-4)。
 *
 * - sensors (Mouse 距離 6 / Touch 長押し 200ms / Keyboard) を共通化。
 * - 楽観順 state を保持し、`commit` が「楽観反映 → 永続化 → 失敗時ロールバック」
 *   を担う。
 * - **C-1 修正**: 旧実装の `setTimeout(1500)` で無条件に楽観 state を捨てる方式
 *   (Realtime UPDATE が間に合わないと古い順へちらつき巻戻り、cleanup も無し) を
 *   廃止。代わりに `syncOnSettle` で「DB 確定順が楽観順に追いついたら畳む」値
 *   マッチ方式 (schedule-list.tsx の override 値マッチと同じ意味論) に統一する。
 *
 * 並べ替えの index 計算やグループ化はリスト側で異なるため、高レベルの
 * `handleDragEnd` (単純な 1 リスト用) と低レベルの `commit` (filtered↔global
 * マッピングやグループ並び替え用) の両方を公開する。
 */
export function useSortableReorder(opts: {
  persist: (orderedIds: string[]) => Promise<ReorderResult>;
  /** 失敗 toast の接頭辞。 */
  errorMessage?: string;
}) {
  const m = useMessages();
  const { persist, errorMessage = m.common.reorderFailed } = opts;
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 200, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  // 楽観順を反映 → 永続化。失敗時はロールバック + toast。成功時は即時
  // クリアせず値マッチ (`syncOnSettle`) に畳ませる (C-1)。
  const commit = useCallback(
    async (
      displayIds: string[],
      persistIds: string[] = displayIds,
    ): Promise<ReorderResult> => {
      setOptimisticOrder(displayIds);
      let result: ReorderResult;
      try {
        result = await persist(persistIds);
      } catch {
        // 通信が切れたなどで、action そのものが投げたとき (2026-12-10 に実測:
        // 以前はここで止まり、保存されていない並び順が画面に残って、通知も
        // 出なかった)。失敗として扱い、下で元の順へ戻す。
        result = { ok: false };
      }
      if (!result.ok) {
        toast.error(
          result.reason ? `${errorMessage}: ${result.reason}` : errorMessage,
        );
        setOptimisticOrder(null);
      }
      return result;
    },
    [persist, errorMessage],
  );

  // 単純 1 リスト用: 表示中リストの index を arrayMove して commit。
  // `toPersistIds` で表示順 → 永続順の変換 (例: DB が ASC で表示が DESC の
  // 動画リストは reverse) を吸収する。並べ替えなし (over 無し / 同一) なら no-op。
  const handleDragEnd = useCallback(
    async (
      event: DragEndEvent,
      displayed: ReadonlyArray<{ id: string }>,
      toPersistIds: (ids: string[]) => string[] = (ids) => ids,
    ): Promise<ReorderResult | undefined> => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const oldIndex = displayed.findIndex((d) => d.id === active.id);
      const newIndex = displayed.findIndex((d) => d.id === over.id);
      if (oldIndex < 0 || newIndex < 0) return;
      const next = arrayMove([...displayed], oldIndex, newIndex).map(
        (d) => d.id,
      );
      return commit(next, toPersistIds(next));
    },
    [commit],
  );

  // 値マッチ: DB 確定の表示順 (`confirmedOrder`) と楽観順で、双方に存在する
  // id の相対順序が一致したら楽観 state を畳んで Realtime 値に追従する。
  // 追いつくまでは保持してちらつき (古い順への巻戻り) を防ぐ。並行 add/delete
  // があっても交差集合で比較するので安定して畳める。Realtime 更新の度に呼ぶ。
  const syncOnSettle = useCallback((confirmedOrder: string[]) => {
    setOptimisticOrder((curr) => {
      if (!curr) return null;
      const confirmedSet = new Set(confirmedOrder);
      const optimisticSet = new Set(curr);
      const inConfirmed = confirmedOrder.filter((id) => optimisticSet.has(id));
      const inOptimistic = curr.filter((id) => confirmedSet.has(id));
      const matched =
        inConfirmed.length === inOptimistic.length &&
        inConfirmed.every((id, i) => id === inOptimistic[i]);
      return matched ? null : curr;
    });
  }, []);

  return {
    optimisticOrder,
    sensors,
    commit,
    handleDragEnd,
    syncOnSettle,
  };
}
