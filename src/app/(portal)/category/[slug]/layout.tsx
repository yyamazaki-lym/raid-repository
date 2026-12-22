import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { SubTabs } from "@/components/portal/sub-tabs";
import { ActionSlotProvider } from "@/components/portal/action-slot";
import { StatusBadge } from "@/components/portal/status-badge";
import { findCategoryBySlug } from "@/lib/supabase/categories";
import { requireDiscordRoles } from "@/lib/server/auth";

export default async function CategoryDetailLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}>) {
  const { slug } = await params;

  const decoded = decodeURIComponent(slug);
  const category = await findCategoryBySlug(slug);
  // TODO #19: defense-in-depth role check. The MainTabs already hide
  // role-restricted categories from the dropdown, but a user with the
  // bookmarked URL would otherwise still load the page. `requireDiscordRoles`
  // redirects to /auth/denied?reason=missing_role when the intersection is
  // empty. Empty `requiredRoleIds` (the default) bypasses the check.
  if (category) {
    await requireDiscordRoles(category.requiredRoleIds);
  }
  const display = category?.name ?? decoded;

  return (
    <div className="flex flex-col gap-2">
      <div className="-mt-2 flex flex-wrap items-center gap-3">
        <Link
          href="/category"
          // tap-target: 文字の高さは 17px しか無いので、タッチ端末でだけ当たり判定を
          // 上下に広げる (2026-12-22。見た目と PC の当たり判定は変えない)。
          className="tap-target text-muted-foreground hover:text-foreground relative inline-flex items-center gap-1 font-mono text-[11px] tracking-[0.18em] uppercase transition-colors"
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
          Contents
        </Link>
        <span className="text-muted-foreground/50">/</span>
        {/* min-w-0 + truncate: 長いカテゴリ名でも行を突き破らず省略表示。 */}
        <span
          className="min-w-0 max-w-full truncate font-display text-foreground text-sm"
          title={display}
        >
          {display}
        </span>
        {/* Status here is read-only — editing happens in /category list
            view only, so the per-page status edit doesn't drift across
            multiple sources of truth. */}
        {category && (
          <StatusBadge
            status={category.status}
            readOnly
            className="ml-1"
          />
        )}
      </div>

      {/* TODO #26 (2.1, 2026-04-29): 自由記述の説明文。空欄なら描画しない。
          whitespace-pre-line で改行を維持。break-words: 長い URL を貼っても
          375px 幅でページが横にはみ出さないように折る (2026-12-08 監査 RC-10)。 */}
      {category?.description && (
        <p className="text-muted-foreground text-xs leading-relaxed whitespace-pre-line break-words">
          {category.description}
        </p>
      )}

      {/* TODO #58: SubTabs と children を ActionSlotProvider 配下に置き、
          stuck 時に各 page のアクションボタンを SubTabs 右端へ portal 集約。
          Phase 17: 各カテゴリの tab_config を渡して、ON/OFF とラベル上書きを反映。 */}
      <ActionSlotProvider>
        <SubTabs
          baseHref={`/category/${slug}`}
          tabConfig={category?.tabConfig}
        />

        <div>{children}</div>
      </ActionSlotProvider>
    </div>
  );
}
