import { AlertTriangle } from "lucide-react";
import { Card } from "@/components/ui/card";
// Server component — `next/dynamic({ ssr: false })` は server 側で
// 動かないので、ここは static import のまま (client チャンクには
// `category-list.tsx` 経由の `category-form-dialog-lazy` 分割が効く)。
import { CategoryFormDialog } from "@/components/portal/category-form-dialog";
import { MaintenanceMenu } from "@/components/portal/maintenance-menu";
import { MainActionSlot } from "@/components/portal/action-slot";
import { fetchCategories } from "@/lib/supabase/categories";
import {
  fetchPracticeSecondsByCategory,
  fetchRecentImportCountsByCategory,
  fetchTimeToClearByCategory,
} from "@/lib/server/category-aggregates";
import { fetchProgressSparklinesByCategory } from "@/lib/server/category-progress";
import {
  getAuthorizedUserRoles,
  userIsAdmin,
} from "@/lib/server/auth";
import { CategoryList } from "./category-list";
import { getMessages } from "@/lib/i18n/server";

// TODO #54 part3 横展開: FFLogs 非依存ページなので Node runtime に切替 (cold start 短縮)。
// MaintenanceMenu の Server Action 群 (Discord 取込 / YouTube duration / posted_at backfill /
// クリア再計算) は Discord API / YouTube API / Supabase のみで FFLogs 未使用、
// Node Lambda IP でも 403 リスク無し。
export const runtime = "nodejs";

export async function generateMetadata() {
  const m = await getMessages();
  return { title: m.categoryList.pageTitle };
}

export default async function CategoryIndexPage() {
  const m = await getMessages();
  // 2.1 (2026-04-29) v6 revert: 一時的に lazy fetch (v5) 化していたが、
  // 累計時間バッジが遅れて表示される UX 劣化が気になるとユーザー指摘 →
  // SSR Promise.all に戻す。Server Action timeout 問題は import 並列化
  // (discord-import.ts) と 3-button 分割 (maintenance-menu.tsx) で別途
  // 解消済みなので、SSR が多少重くても支障は無いと判断。
  const [
    result,
    userRoles,
    recentCounts,
    practiceSeconds,
    timeToClear,
    // UI-2 (2026-09-08): カードの日別到達度スパークライン。DB 側 RPC が
    // 日 × カテゴリの数十行に縮約するので、他の集計と並列で足しても
    // /category の描画時間には効かない。RPC が無い DB では空が返る。
    progressSparks,
  ] = await Promise.all([
      fetchCategories(),
      getAuthorizedUserRoles(),
      fetchRecentImportCountsByCategory(7),
      fetchPracticeSecondsByCategory(),
      fetchTimeToClearByCategory(),
      fetchProgressSparklinesByCategory(),
    ]);
  // 2.0 (2026-04-29): /category index は管理ビューとして全件表示する。
  // 直前 PR (#3) ではここでもフィルタしていたが、ロール制限を付けた
  // カテゴリを後で undo するために編集ダイアログへ到達する経路が必要
  // なため、index ではフィルタを外す。代わりに category-list.tsx 側で
  // 自分が見えないカードに 🔒 + ロールバッジを出して視認性を確保。
  // MainTabs ドロップダウンと subpage 直アクセスは引き続きロール gate。
  // 2.1 (TODO #21): admin 限定編集。canEdit=false のときは「+追加」/
  // MaintenanceMenu / DnD / ⋮ メニュー / ステータス変更 を全て隠す。
  // env (`DISCORD_ADMIN_ROLE_IDS`) 未設定なら canEdit=false (fail-closed)。
  const canEdit = userIsAdmin(userRoles);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl text-foreground sm:text-2xl">
            Contents
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {m.categoryList.pageDescription}
          </p>
        </div>
        {/* TODO #58 part2 (2026-05-01): admin 限定の Maintenance + 追加ボタン
            を MainActionSlot で wrap。stuck (= header が画面外へスクロール)
            時のみ MainTabs 右端 portal target へ移動し、in-flow 時は元位置
            (page header 右端) に表示。MainActionSlot 内部に sentinel を持ち、
            scroll listener + hysteresis で stuck 判定する。 */}
        {canEdit && (
          <MainActionSlot>
            <div className="flex flex-wrap items-center gap-2">
              <MaintenanceMenu />
              {/* 2026-12-21: 既にある識別子を渡し、打っている途中で重複を知らせる。 */}
              <CategoryFormDialog
                existingSlugs={result.categories.map((c) => c.slug)}
              />
            </div>
          </MainActionSlot>
        )}
      </div>

      {!result.ok && (
        <Card className="glass flex items-start gap-3 border-destructive/40 p-4">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-destructive/40 bg-background/40 text-destructive">
            <AlertTriangle className="h-4 w-4" aria-hidden />
          </span>
          <div className="flex flex-col gap-1">
            <p className="font-display text-sm text-foreground">
              {m.categoryList.dbErrorTitle}
            </p>
            <p className="text-xs text-muted-foreground">
              <code className="font-mono">supabase/schema.sql</code>{" "}
              {m.categoryList.dbErrorHint}{" "}
              <span className="font-mono">{result.reason}</span>
            </p>
          </div>
        </Card>
      )}

      <CategoryList
        initialCategories={result.categories}
        userRoleIds={userRoles}
        canEdit={canEdit}
        recentImportCounts={recentCounts}
        practiceSecondsByCategory={practiceSeconds}
        timeToClearByCategory={timeToClear}
        progressSparksByCategory={progressSparks}
      />
    </div>
  );
}
