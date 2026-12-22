import type { Metadata } from "next";
import { NotFoundCard } from "@/components/portal/not-found-card";

/**
 * 存在しない URL の画面 (2026-12-22)。ルートのレイアウトの中に描かれるので、
 * アプリの色・背景・表示言語はそのまま効く (ポータルのヘッダーは付かない)。
 * 中身は `NotFoundCard`。
 */
export const metadata: Metadata = { title: "404" };

export default function NotFound() {
  return (
    <main className="flex flex-1 items-center">
      <NotFoundCard />
    </main>
  );
}
