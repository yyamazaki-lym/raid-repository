import { Suspense } from "react";
import { SheetIframe } from "@/components/portal/sheet-iframe";
import { SheetCards } from "@/components/portal/sheet-cards";
import { SheetViewSwitch } from "@/components/portal/sheet-view-switch";
import { SheetUrlOnboarding } from "@/components/portal/sheet-url-onboarding";
import { fetchSheetTable } from "@/lib/server/sheet-table";
import { notFound } from "next/navigation";
import { findCategoryBySlug } from "@/lib/supabase/categories";
import {
  getCurrentUserCanEdit,
  requireDiscordMember,
} from "@/lib/server/auth";
import {
  fetchCategoryBisLinks,
  fetchCategoryBisSlots,
  fetchLootWeekly,
} from "@/lib/supabase/loot-extras";
import { LootWeeklyPanel } from "@/components/portal/loot-extras";
import { LootWantMatrix } from "@/components/portal/loot-want-matrix";
import { fetchAppSetting } from "@/lib/supabase/app-settings";
import {
  LOOT_WINDOW_WEEKS_KEY,
  parseLootWindowWeeks,
} from "@/lib/loot-window-keys";
import {
  openWeekStarts,
  formatUntilNextReset,
  formatWeekLabel,
} from "@/lib/week-jst";
import { getLocale, getMessages } from "@/lib/i18n/server";

// TODO #54 part3 横展開: FFLogs 非依存ページなので Node runtime に切替 (cold start 短縮)。
export const runtime = "nodejs";

export async function generateMetadata() {
  const m = await getMessages();
  return { title: m.categoryTab.titles.loot };
}

export default async function LootPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [category, canEdit, viewer, m, locale] = await Promise.all([
    findCategoryBySlug(slug),
    getCurrentUserCanEdit(),
    // 本人判定は server 側で済ませ、client には Discord ID を渡さない
    // (presence key の設計と同じ方針、`auth.ts` の注記参照)。
    requireDiscordMember(),
    getMessages(),
    getLocale(),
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
  if (category.tabConfig?.["loot"]?.enabled === false) notFound();

  // TODO #94 / A-4: 週制限の消化チェックは Sheets URL の有無にかかわらず
  // 使えるので、シート未設定 (onboarding) の画面でも上に出す。
  // 2026-08-30: BiS リンクは攻略情報タブ (LINKS の上) へ移動 (ユーザー要望)。
  // W-33 ② (2026-09-07): 開いている週は 1 週 (既定 / 7.x) か 2 週 (8.0 の
  // トームストーン 2 週管理)。設定値で切り替える (コードに日付を焼かない)。
  // ⚠ 2026-09-09: ここは 4 段の直列だった (設定値 → 週ごとの消化 →
  // BiS リンク → BiS の取得済)。3 段目は `category.id` しか要らないのに
  // 1・2 段目の完了を待たされていたので、依存だけを見て 2 段に畳んだ
  // (Supabase の RTT が 2 本ぶん減る)。
  const [windowWeeksRaw, bisLinks] = await Promise.all([
    fetchAppSetting(LOOT_WINDOW_WEEKS_KEY),
    // W-24 + W-25 (2026-09-08): 「欲しい人」行列。BiS の「取得済」だけを根拠に
    // 部位 × メンバーで並べ、取得済の少ない人を先に提案する (確定はしない)。
    // BiS リンクが 0 本の固定では行列そのものを出さない。
    fetchCategoryBisLinks(category.id),
  ]);
  const windowWeeks = parseLootWindowWeeks(windowWeeksRaw);
  // 2026-10-01 監査 F-8: 週制限の消化チェックを出さないコンテンツでは
  // 週ごとの読み込みもしない。
  const weeklyEnabled = category.tabConfig?.["loot"]?.weekly !== false;
  const weeks = weeklyEnabled ? openWeekStarts(new Date(), windowWeeks) : [];
  const [weeklyRowsByWeek, bisSlots] = await Promise.all([
    Promise.all(weeks.map((w) => fetchLootWeekly(category.id, w, viewer.discordId))),
    fetchCategoryBisSlots(bisLinks.map((l) => l.id)),
  ]);
  const wantMembers = bisLinks.map((l) => ({
    bisLinkId: l.id,
    // 列見出しは「誰の BiS か」が分かる方を優先する (owner_name が正)。
    label: l.ownerName?.trim() || l.label,
    job: l.job,
    obtainedSlots: bisSlots[l.id] ?? [],
  }));

  const extras = (
    <div className="flex flex-col gap-3 px-3 md:px-0">
      {/* L-15 (2026-09-09): 「欲しい人」行列を出すかはコンテンツ設定
          (`tabConfig.loot.wantMatrix`)。零式と絶で取得する装備が違うため、
          使わないコンテンツでは固定全員に対して出さない。既定は出す。
          読む人が一時的に畳むのは行列側 (localStorage に覚える)。 */}
      {category.tabConfig?.["loot"]?.wantMatrix !== false && (
        <LootWantMatrix members={wantMembers} storageKey={category.slug} />
      )}
      {/* 2026-10-01 監査 F-8: 週制限の消化チェックもコンテンツ設定
          (`tabConfig.loot.weekly`) で出し分ける。既定は出す。出さない
          コンテンツでは `weeks` が空なので、ここは何も描かない。 */}
      {weeks.map((week, i) => (
        <LootWeeklyPanel
          key={week}
          categoryId={category.id}
          weekStart={week}
          weekLabel={formatWeekLabel(week, locale)}
          untilReset={formatUntilNextReset(new Date(), locale)}
          rows={weeklyRowsByWeek[i] ?? []}
          // 先頭 (i=0) が今週。2 週目以降は「遡り取得できる前週」なので、
          // 見出しと折りたたみキーを分けて今週と混同させない。
          carryOver={i > 0}
        />
      ))}
    </div>
  );

  if (!category.lootSheetUrl) {
    return (
      <div className="flex flex-col gap-4">
        {extras}
        <SheetUrlOnboarding
          categoryId={category.id}
          categoryName={category.name}
          kind="loot"
          canEdit={canEdit}
        />
      </div>
    );
  }

  // 2026-09-04: シート取得 (外部 = 遅い) を Suspense の内側に閉じ込め、
  // 週制限チェック (DB = 速い) を先に描画する。開催直前にスマホで一番見たい
  // のは消化チェックの方なので、Google の応答を待たせない。
  return (
    <div className="flex flex-col gap-4">
      {extras}
      <Suspense
        fallback={<SheetSectionSkeleton label={m.categoryTab.sheetLoadingAria} />}
      >
        <LootSheetSection
          sheetUrl={category.lootSheetUrl}
          categoryId={category.id}
          canEdit={canEdit}
        />
      </Suspense>
    </div>
  );
}

/**
 * シート由来の表示 (カード / iframe)。外部 fetch を含むので Suspense の
 * 内側に置く。
 *
 * TODO #94 / A-3: Sheets を編集の正としたまま、モバイルでは CSV 由来の
 * 読み取り専用カードを出す。取得に失敗したら従来どおり iframe だけを描く
 * (= 機能後退しない fallback)。
 */
async function LootSheetSection({
  sheetUrl,
  categoryId,
  canEdit,
}: {
  sheetUrl: string;
  categoryId: string;
  canEdit: boolean;
}) {
  const [table, m] = await Promise.all([
    fetchSheetTable(sheetUrl),
    getMessages(),
  ]);
  const title = m.categoryTab.titles.loot;
  const iframe = (
    <SheetIframe
      url={sheetUrl}
      title={title}
      emptyHint=""
      categoryId={categoryId}
      kind="loot"
      canEdit={canEdit}
    />
  );
  if (!table.ok) return iframe;
  // TODO #94: モバイルはカード固定、PC はボタンでシート ⇄ カードを切替。
  return (
    <SheetViewSwitch
      storageKey="raid-repo:sheet-card-mode:loot"
      cards={
        <SheetCards table={table.table} sheetUrl={sheetUrl} title={title} />
      }
      iframe={iframe}
    />
  );
}

/** シート読み込み中のプレースホルダ (CSS のみ / client bundle に影響なし)。 */
function SheetSectionSkeleton({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="flex flex-col gap-2 px-3 md:px-0"
    >
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="h-16 animate-pulse rounded-md border border-border/30 bg-secondary/20"
        />
      ))}
    </div>
  );
}
