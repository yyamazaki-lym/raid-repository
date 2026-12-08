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
