import { notFound } from "next/navigation";
import { findCategoryBySlug } from "@/lib/supabase/categories";
import { fetchCategoryLinks } from "@/lib/supabase/category-links";
import { fetchCategoryGphotoAlbums } from "@/lib/supabase/category-gphoto-albums";
import {
  fetchCategoryLinkReads,
  fetchCategoryLinkTags,
} from "@/lib/supabase/category-link-reads";
import {
  fetchCategoryBisLinks,
  fetchCategoryBisSlots,
} from "@/lib/supabase/loot-extras";
import { BisLinksPanel } from "@/components/portal/loot-extras";
import { OnboardingPathCard } from "@/components/portal/onboarding-path-card";
import { fetchOnboardingState } from "@/lib/server/onboarding-state";
import { fetchCategoryMacros } from "@/lib/supabase/category-macros";
import { fetchCategoryWaymarks } from "@/lib/supabase/category-waymarks";
import { getCurrentUserCanEdit } from "@/lib/server/auth";
import { StrategyList } from "./strategy-list";
import { StrategyImagesList } from "./strategy-images-list";
import { getMessages } from "@/lib/i18n/server";

// TODO #54 part3 横展開: FFLogs 非依存ページなので Node runtime に切替 (cold start 短縮)。
export const runtime = "nodejs";

export async function generateMetadata() {
  const m = await getMessages();
  return { title: m.categoryTab.titles.strategy };
}

export default async function StrategyPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [category, m] = await Promise.all([
    findCategoryBySlug(slug),
    getMessages(),
  ]);

  if (!category) {
    return (
      <p className="text-muted-foreground p-6 text-center text-sm">
        {m.categoryTab.notFound}
      </p>
    );
  }

  // 監査 P3-m: enabled=false のタブはナビから除外されるが直 URL では描画される。
  // ナビ非表示と到達性を一致させるため無効タブは 404 にする。
  if (category.tabConfig?.["strategy"]?.enabled === false) notFound();

  // Phase 15 / 16 (2026-05-13): リンク / 画像 / Google フォト系を並行プリフェッチ。
  // fetchCategoryLinks は React.cache 済だが kind 違いは別キー扱いで
  // SELECT が分かれる。Promise.all で直列化を避ける。
  // 2026-08-30: BiS はロット管理から攻略情報 (LINKS の上) へ移動
  // (ユーザー要望「BiS は攻略情報に移したい。LINKS の上で良い」)。
  const [links, images, gphotos, albums, bisLinks, canEdit] = await Promise.all([
    fetchCategoryLinks(category.id, "strategy"),
    fetchCategoryLinks(category.id, "image"),
    fetchCategoryLinks(category.id, "gphoto"),
    fetchCategoryGphotoAlbums(category.id),
    fetchCategoryBisLinks(category.id),
    getCurrentUserCanEdit(),
  ]);
  // W-27 既読 / B-1 タグ (2026-09-07)。リンクの ID が要るので links の後。
  // 既読は canEdit で「未読メンバーの名前を含めるか」が変わるため、
  // canEdit を解決してから呼ぶ (だからこの Promise.all には入れられない)。
  const linkIds = links.map((l) => l.id);
  const [
    linkReads,
    linkTags,
    bisSlots,
    videoLinks,
    macros,
    waymarks,
    onboardingState,
  ] =
    await Promise.all([
      fetchCategoryLinkReads(linkIds, canEdit),
      fetchCategoryLinkTags(linkIds),
      // W-23 (2026-09-07): BiS 行ごとの取得済み部位。
      fetchCategoryBisSlots(bisLinks.map((l) => l.id)),
      // B-3 (2026-09-08): 学習パスの「中身があるか」の判定。中身が無い手順は
      // 促さない (押しても空の画面になるので)。件数だけ要る。
      fetchCategoryLinks(category.id, "video"),
      fetchCategoryMacros(category.id),
      fetchCategoryWaymarks(category.id),
      // B-3 / perf (2026-09-09): 学習パスの初期値はここで読む。以前はカードが
      // mount 後に Server Action を呼んでいたので、タブを開くたびに往復 1 本
      // 余計に走っていた。
      fetchOnboardingState(category.id),
    ]);
  return (
    <div className="flex flex-col gap-6">
      {/* B-3 (2026-09-08): 新規メンバーの学習パス。攻略情報タブに置くのは、
          「このコンテンツをどう覚えるか」を探しに来る場所だから。
          全部済んだ人には 1 行に縮む (カード自身が畳む)。 */}
      <OnboardingPathCard
        initial={onboardingState.ok ? onboardingState : null}
        categoryId={category.id}
        categorySlug={category.slug}
        availability={{
          video: videoLinks.length > 0 || albums.length > 0,
          waymark: waymarks.length > 0,
          macro: macros.length > 0,
          mitigation: Boolean(category.mitigationSheetUrl),
        }}
      />
      <BisLinksPanel
        categoryId={category.id}
        links={bisLinks}
        canEdit={canEdit}
        slotsByLink={bisSlots}
      />
      <StrategyList
        categoryId={category.id}
        initial={links}
        initialShowThumbnails={category.showStrategyThumbnails}
        linkReads={linkReads}
        linkTags={linkTags}
        canEdit={canEdit}
      />
      <StrategyImagesList
        categoryId={category.id}
        initialImages={images}
        initialGphotos={gphotos}
        initialAlbums={albums}
        canEdit={canEdit}
      />
    </div>
  );
}
