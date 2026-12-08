import type { KeyboardEvent } from "react";

/**
 * 1 行入力の Enter で送信してよいか (2026-12-08 監査 RC-7)。
 *
 * 日本語入力の変換確定の Enter は送信にしない。確定の keydown は
 * `isComposing` が true になる。Safari は確定の keydown で `isComposing` が
 * false のまま keyCode 229 を返すので、それも確定とみなす。
 * Shift / Ctrl / Alt / Meta つきの Enter も送信にしない (修飾つきは別の意味を
 * 持たせる余地を残す)。
 */
export function isSubmitEnter(e: KeyboardEvent): boolean {
  if (e.key !== "Enter") return false;
  if (e.nativeEvent.isComposing || e.keyCode === 229) return false;
  return !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
}

/**
 * ダイアログの中の入力欄で、Escape を「入力の取り消し」だけに使う
 * (2026-12-08 監査 Esc)。`onKeyDownCapture` に渡す。
 *
 * base-ui の Dialog は Escape を document の keydown (bubble 段) で聞いて
 * 閉じる。入力欄の `onKeyDown` で stopPropagation しても、React の listener も
 * 同じ document に付いているので同じ要素の別 listener は止まらず、設定の
 * ダイアログごと閉じていた。React の capture 段 (document の capture listener)
 * で伝播を止めれば、document の bubble 段まで届かないので Dialog は閉じない。
 * 変換中の Escape は変換の取り消しなので何もしない (base-ui も同じく無視する)。
 */
export function cancelOnEscapeCapture(
  onCancel: () => void,
): (e: KeyboardEvent) => void {
  return (e) => {
    if (e.key !== "Escape") return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.stopPropagation();
    onCancel();
  };
}
