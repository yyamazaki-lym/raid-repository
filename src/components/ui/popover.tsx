"use client"

import * as React from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"

import { cn } from "@/lib/utils"

function Popover({ ...props }: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  align = "center",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            "z-50 flex w-72 origin-(--transform-origin) flex-col gap-2.5 rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
            className
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: PopoverPrimitive.Description.Props) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  )
}

/**
 * `<PopoverContent finalFocus={returnFocusOnKeyboardClose}>` 用 (2026-12-09 監査 RI-1)。
 *
 * キーボードで閉じたとき (Esc・Enter で押した保存など) だけ、開いたボタンへ
 * フォーカスを戻す。`finalFocus={false}` だと、キーボードの利用者は閉じたあと
 * フォーカスがページの先頭へ飛び、表の中の元の場所を見失う。マウス・タッチで
 * 閉じたときに戻すと、ボタンに `:focus-visible` の枠線が残る (TODO #72) ので
 * 戻さない。
 */
function returnFocusOnKeyboardClose(closeType: string): boolean {
  if (closeType === "keyboard") return true
  // 保存のあとにこちらで `setOpen(false)` したときは、Base UI は閉じた理由を
  // 知らない (`closeType` が空で来る)。直前の入力がキーボードだったかで決める。
  return closeType === "" && lastInputWasKeyboard
}

/**
 * 直前の入力がキーボード (または読み上げソフトの仮想クリック) だったか。
 * 上の `returnFocusOnKeyboardClose` が、こちらで閉じたときの判断に使う。
 */
let lastInputWasKeyboard = false
if (typeof document !== "undefined") {
  document.addEventListener(
    "keydown",
    (e) => {
      // 修飾キーだけの押下は入力の切り替えに数えない (Ctrl を押しながらのクリックなど)。
      if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return
      lastInputWasKeyboard = true
    },
    true,
  )
  document.addEventListener(
    "pointerdown",
    () => {
      lastInputWasKeyboard = false
    },
    true,
  )
  document.addEventListener(
    "click",
    (e) => {
      // ポインターを伴わない click (detail が 0) は、キーボードか読み上げソフトの操作。
      if (e.detail === 0) lastInputWasKeyboard = true
    },
    true,
  )
}

export {
  returnFocusOnKeyboardClose,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
}
