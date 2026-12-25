/** 押すと画面が送られるキー。 */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/**
 * 飛んできた先に付けた枠を消すための、「人が次の操作をした」の受け口 (2026-12-25)。
 * ホイール・指での送り・画面を送るキーと、`isInside` の外を押したときに呼ぶ
 * (スクロールバーをつかんだときも、外を押したことになる)。戻り値は解除関数。
 *
 * `scroll` は見ない。その場所まで自動で送っている間や、画像が読み込まれて位置が
 * ずれたときにも起きるので、人が見る前に枠が消えていた。
 */
export function onUserMovesAway(
  isInside: (target: EventTarget | null) => boolean,
  handler: () => void,
  source: EventTarget = window,
): () => void {
  const onPointerDown = (e: Event) => {
    if (!isInside(e.target)) handler();
  };
  const onKeyDown = (e: Event) => {
    if (SCROLL_KEYS.has((e as KeyboardEvent).key)) handler();
  };
  const passive = { passive: true };
  source.addEventListener("wheel", handler, passive);
  source.addEventListener("touchmove", handler, passive);
  source.addEventListener("pointerdown", onPointerDown);
  source.addEventListener("keydown", onKeyDown);
  return () => {
    source.removeEventListener("wheel", handler);
    source.removeEventListener("touchmove", handler);
    source.removeEventListener("pointerdown", onPointerDown);
    source.removeEventListener("keydown", onKeyDown);
  };
}
