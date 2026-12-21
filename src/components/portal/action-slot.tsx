"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

// TODO #58: sub-nav stuck 時に各 page のアクションボタン群を SubTabs 右端へ
// portal で集約する基盤。Provider は category/[slug]/layout.tsx で SubTabs と
// children を包む。SubTabs が stuck 状態を push、各 page は <ActionSlot> で
// 子要素をラップ。stuck=false なら元位置に in-flow、stuck=true で createPortal。
//
// part2 (2026-05-01): /category 一覧用に MainActionSlot 一式を追加。MainTabs
// 右端 portal target + 内部 sentinel + scroll listener で stuck 判定する別系統
// (SubTabs 用 ActionSlot とは独立した context)。
// あわせて、macro page 用に MirrorActionSlot を追加。stuck 時のみ portal target
// に「複製ボタン」を render し、元位置の in-flow ボタンはそのまま残す形。
// macros は量が少なく中途半端なスクロール位置で元ボタンが見える状態が起こり得るため。

// 2026-12-15: portal の先 (target) を **state に持たない**。
//
// 以前は target の div に `ref={setTarget}` (useState の setter) を渡していた。
// React は、その div を含む Suspense の境界が fallback に切り替わる (中身を隠す)
// たびに ref を null で呼び、見せ直すたびに要素で呼ぶ。ref は commit の中で
// 呼ばれるので、そこからの setState は同期の更新になり、「隠す → null →
// 描き直し → 見せる → 要素 → 描き直し → 隠す …」が 50 回続くと React が
// 「Maximum update depth exceeded」(本番のビルドでは Minified React error #185)
// で止める。本番で 2026-12-15 に、ページを開いた直後のエラー画面として出た
// (スタックは「境界を隠す処理 → ref を外す → setState」。公開デモでも 12-10 に 1 回)。
// 何が境界を繰り返し隠したのかは特定できていないが、隠す・見せるのたびに
// state を書く作りをやめれば、この経路で更新が積み重なることは無くなる。
//
// target は ref に置き、stuck が変わって描き直すときに `getTarget()` で読む。
// stuck を true にするのは target が付いた後の effect だけ (SubTabs は target の
// 親で、子の effect が先に走る。MainTabs の target は一覧のページより先に付く) なので、
// 「stuck なのに target がまだ無い」描画は起きない。target の登録は passive effect
// で行う — Suspense が中身を隠すとき passive effect は片付けられないので、
// 隠れている間も target は残り、本当に外れた (unmount) ときだけ消える。
// 副次の効果: 読み込みの直後に context の値が変わらなくなったので、まだ届いて
// いない Suspense の境界に、その変更が流れ込むことも無くなった。
type ActionSlotCtx = {
  stuck: boolean;
  setStuck: (v: boolean) => void;
  /** stuck のときに portal する先 (無ければ null)。描画のたびに読む。 */
  getTarget: () => HTMLElement | null;
  /** target の div が付いた / 本当に外れたときに呼ぶ (state は動かさない)。 */
  registerTarget: (el: HTMLElement | null) => void;
};

function useActionSlotValue(): ActionSlotCtx {
  const [stuck, setStuck] = useState(false);
  const targetRef = useRef<HTMLElement | null>(null);
  const getTarget = useCallback(() => targetRef.current, []);
  const registerTarget = useCallback((el: HTMLElement | null) => {
    targetRef.current = el;
  }, []);
  return useMemo<ActionSlotCtx>(
    () => ({ stuck, setStuck, getTarget, registerTarget }),
    [stuck, getTarget, registerTarget],
  );
}

/** target の div。付いたら登録し、本当に外れたら消す (Suspense で隠れただけでは消さない)。 */
function SlotTarget({
  registerTarget,
  className,
}: {
  registerTarget: ActionSlotCtx["registerTarget"];
  className?: string;
}) {
  const elRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    registerTarget(elRef.current);
    return () => registerTarget(null);
  }, [registerTarget]);
  return <div ref={elRef} className={className} />;
}

const Ctx = createContext<ActionSlotCtx | null>(null);

export function ActionSlotProvider({ children }: { children: ReactNode }) {
  const value = useActionSlotValue();
  return <Ctx value={value}>{children}</Ctx>;
}

export function useActionSlotContext() {
  return useContext(Ctx);
}

export function ActionSlotTarget({ className }: { className?: string }) {
  const ctx = useContext(Ctx);
  if (!ctx) return null;
  return (
    <SlotTarget registerTarget={ctx.registerTarget} className={className} />
  );
}

/**
 * 2026-12-21 (L-26): children を target へ移している間、元の場所の親の高さを保つ。
 *
 * 前は移した瞬間に元の場所が空になって親が縮み、下の中身が跳ねた (スマホの幅の
 * 動画のページで、貼り付いた瞬間に 79px 上へ・外れた瞬間に 79px 下へ。利用者の
 * 「サブバーが小さくなる時に若干挙動が気になる」)。移していない間に親の高さを
 * ResizeObserver で覚えておき、移すときは描く前 (layout effect) に親の
 * min-height へ入れる。戻したら外す。
 *
 * 返す ref は元の場所に常に置く印 (表示しない要素) に付ける。その親を「元の場所の親」とする。
 */
function useHoldParentHeight<T extends HTMLElement>(
  moved: boolean,
): RefObject<T | null> {
  const markerRef = useRef<T | null>(null);
  // 元の場所の親と、移していない間の親の高さ。どちらも描画には使わない (effect だけで読む)。
  const parentRef = useRef<HTMLElement | null>(null);
  const lastHeight = useRef(0);
  useEffect(() => {
    if (moved) return;
    const parent = markerRef.current?.parentElement ?? null;
    parentRef.current = parent;
    if (!parent) return;
    const read = () => {
      lastHeight.current = parent.getBoundingClientRect().height;
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [moved]);
  useLayoutEffect(() => {
    const el = parentRef.current;
    if (!el || !moved || lastHeight.current <= 0) return;
    el.style.setProperty("min-height", `${lastHeight.current}px`);
    return () => {
      el.style.removeProperty("min-height");
    };
  }, [moved]);
  return markerRef;
}

export function ActionSlot({ children }: { children: ReactNode }) {
  const ctx = useContext(Ctx);
  const target = ctx?.stuck ? ctx.getTarget() : null;
  const markerRef = useHoldParentHeight<HTMLSpanElement>(target !== null);
  if (!ctx) return <>{children}</>;
  return (
    <>
      <span ref={markerRef} hidden aria-hidden />
      {target ? createPortal(<>{children}</>, target) : children}
    </>
  );
}

/**
 * stuck 時のみ portal target に children を render。in-flow に何も出さない。
 * 元位置の in-flow ボタンを別途並べた上で、stuck 時に同じハンドラの
 * 「複製ボタン」を上部 nav へ追加表示するのに使う (macro page 用)。
 */
export function MirrorActionSlot({ children }: { children: ReactNode }) {
  const ctx = useContext(Ctx);
  const target = ctx?.stuck ? ctx.getTarget() : null;
  if (!target) return null;
  return createPortal(<>{children}</>, target);
}

// ---------- MainActionSlot (TODO #58 part2: /category 一覧用) ---------------

const MainCtx = createContext<ActionSlotCtx | null>(null);

export function MainActionSlotProvider({ children }: { children: ReactNode }) {
  const value = useActionSlotValue();
  return <MainCtx value={value}>{children}</MainCtx>;
}

export function MainActionSlotTarget({ className }: { className?: string }) {
  const ctx = useContext(MainCtx);
  if (!ctx) return null;
  return (
    <SlotTarget registerTarget={ctx.registerTarget} className={className} />
  );
}

/**
 * /category 一覧の Maintenance + 追加ボタンを MainTabs 右端へ追従表示する。
 * 内部に sentinel を持ち、scroll listener + hysteresis で MainTabs bottom 通過時に
 * stuck=true を context に push、stuck 時は createPortal で children を MainTabs
 * 右端 target へ移送、それ以外は in-flow render。
 *
 * stuck 閾値は MainTabs bottom (= --header-h + --nav-h) を getComputedStyle で
 * 算出し、breakpoint (sm で header 64) を resize で再計算する (F-3 / 監査 P3-k)。
 * SubTabs ActionSlot と同じ hysteresis パターン (UNSTICK = STICK + 16px) で振動を抑止。
 */
export function MainActionSlot({ children }: { children: ReactNode }) {
  const ctx = useContext(MainCtx);
  // 2026-12-21 (L-26): 移している間は元の場所の親の高さを保つ (印は sentinel)。
  const moved = ctx?.stuck ? ctx.getTarget() !== null : false;
  const sentinelRef = useHoldParentHeight<HTMLDivElement>(moved);
  const stuckRef = useRef(false);
  const setStuck = ctx?.setStuck;

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !setStuck) return;
    // F-3 / 監査 P3-k: MainTabs bottom (= --header-h + --nav-h) を globals.css の
    // CSS 変数から算出し、breakpoint (sm で header 64) を resize で再計算する。
    // 旧来の magic number (92 / 108) は header 高変更で無言ズレし、desktop では
    // 実通過位置 (110px) より早発火していた。CSS 変数が読めない環境は従来値に fallback。
    let STICK_AT = 102; // header 56 + nav 46
    let UNSTICK_AT = 118; // +16px buffer
    const recomputeThresholds = () => {
      const cs = getComputedStyle(document.documentElement);
      const px = (v: string) => parseFloat(cs.getPropertyValue(v)) * 16; // rem→px
      const h = px("--header-h") + px("--nav-h");
      if (Number.isFinite(h) && h > 0) {
        STICK_AT = h;
        UNSTICK_AT = h + 16;
      }
    };
    recomputeThresholds();
    let raf = 0;
    const apply = (next: boolean) => {
      if (stuckRef.current === next) return;
      stuckRef.current = next;
      setStuck(next);
    };
    const check = () => {
      raf = 0;
      // 隠れている (display: none。Suspense が中身を隠した間など) ときは位置が
      // 取れず、top が 0 で返る。それを「上へ抜けた」と読むと stuck が立つので、
      // 見えていない間は判定しない (2026-12-15)。
      if (sentinel.getClientRects().length === 0) return;
      const top = sentinel.getBoundingClientRect().top;
      if (!stuckRef.current && top < STICK_AT) apply(true);
      else if (stuckRef.current && top > UNSTICK_AT) apply(false);
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(check);
    };
    const onResize = () => {
      recomputeThresholds(); // breakpoint 跨ぎで header 高が変わるため再算出
      onScroll();
    };
    check();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      if (raf) cancelAnimationFrame(raf);
    };
    // sentinelRef は変わらない ref (useHoldParentHeight が返す)。依存に入れても再実行されない
  }, [sentinelRef, setStuck]);

  // unmount 時に stuck=false にリセット (ページ遷移で MainActionSlot を使わない
  // ページに移った時、portal target に残骸が残らないようにする)
  useEffect(() => {
    return () => {
      stuckRef.current = false;
      setStuck?.(false);
    };
  }, [setStuck]);

  if (!ctx) {
    return (
      <>
        <div ref={sentinelRef} aria-hidden className="h-px" />
        {children}
      </>
    );
  }
  const target = ctx.stuck ? ctx.getTarget() : null;
  return (
    <>
      <div ref={sentinelRef} aria-hidden className="h-px" />
      {target ? createPortal(<>{children}</>, target) : children}
    </>
  );
}
