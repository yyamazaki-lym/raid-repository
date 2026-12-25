import { notFound } from "next/navigation";
import { fetchCategoryPullNotes } from "@/lib/server/pull-notes-read";
import { findCategoryBySlug } from "@/lib/supabase/categories";
import { fetchAnalysisMemoOverview } from "@/lib/server/analysis-memos";
import { getCurrentUserCanEdit, requireDiscordRoles } from "@/lib/server/auth";
import {
  fetchCategoryFights,
  fetchFailedReportSyncs,
  fetchReportVideoLinks,
} from "@/lib/supabase/fflogs-fights";
import { resolveProgressModel } from "@/lib/content-model";
import {
  environmentDeathLabel,
  unknownAbilityLabel,
  wipeCauseCounts,
} from "@/lib/fflogs-fight-detail";
import { getLocale, getMessages } from "@/lib/i18n/server";
import { localizeWipeAbilities } from "@/lib/server/wipe-ability-names";
import { fetchCategoryManualDays } from "@/lib/supabase/practice-log-manual";
import { fetchMissingPracticeDays } from "@/lib/server/practice-log-missing-days";
import { AnalysisMemosCard } from "@/components/portal/logs/analysis-memos-card";
import { LogsView } from "./logs-view";

/**
 * 練習ログタブ (TODO #94 / A-1 + A-2)。
 *
 * FFLogs に溜まっている pull 単位のデータを「読み物」に変える場所。
 * データ取得自体は日次 cron (`/api/cron/fflogs-sync`) で materialize 済み
 * なので、このページは DB を読むだけ (**FFLogs API は叩かない** = 速い)。
 *
 * ⚠ 例外が 1 つある: L-7 (2026-09-08) でワイプ原因の技名を表示言語に
 * 揃えるため、**保存に足りない言語の名前だけ** XIVAPI (ゲームデータの
 * 公開ダンプ) に引きに行く。上限 100 ID / 締切 2.5 秒 / プロセス内 7 日
 * キャッシュで、失敗しても元の名前で描画は続く
 * (`server/wipe-ability-names.ts`)。FFLogs は今も叩かない。
 */
export const runtime = "nodejs";

/** 「AI の分析」を探す欄に出す技名の候補の数 (全滅の原因に多い順)。 */
const ABILITY_SUGGESTIONS = 40;

export async function generateMetadata() {
  const m = await getMessages();
  return { title: m.logs.title };
}

export default async function LogsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  // UI-5 (2026-09-08): 区間の絞り込みを URL に載せる (`?floor=4b` /
  // `?phase=2`)。Next 16 では params / searchParams はどちらも Promise なので
  // await して読む。値の検証は client 側 (`logs-filter-url.ts`) — 実在する
  // 層 / フェーズの一覧が明細から決まるので、そこでしか照合できない。
  searchParams: Promise<{ floor?: string | string[]; phase?: string | string[] }>;
}) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  // `?floor=a&floor=b` のように複数回書かれたら先頭だけ見る。
  const firstParam = (v: string | string[] | undefined): string | null =>
    Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
  const [category, canEdit, m] = await Promise.all([
    findCategoryBySlug(slug),
    getCurrentUserCanEdit(),
    getMessages(),
  ]);

  if (!category) {
    return (
      <p className="text-muted-foreground p-6 text-center text-sm">
        {m.logs.notFound}
      </p>
    );
  }

  // 監査 P3-m: enabled=false のタブはナビから除外されるが直 URL では描画される。
  if (category.tabConfig?.["logs"]?.enabled === false) notFound();
  // 分析メモは service role で読むので、ロール限定のコンテンツかをここでも確かめる
  // (レイアウトの確かめは、ページの読み取りと並んで走る)。
  const viewer = await requireDiscordRoles(category.requiredRoleIds);

  // W-33 ① (2026-09-07): カテゴリの明示指定を優先し、'auto' のときだけ
  // 名前から推測する。8.0 の新難易度は名称未発表なので、名前の辞書に
  // 頼りきらず人が指定できる経路を残す。
  const ultimate =
    resolveProgressModel(category.progressModel, category.name) === "phases";
  // フェーズ滞在時間の全件集計は **明細と同じ行から** 出す (2026-09-09)。
  // ⚠ 以前は `fetchCategoryPhaseTotals` を並列に呼んでいたが、あちらは同じ
  // category_id / 同じ並び / 同じページングで `fflogs_fights` をもう一度
  // フルスキャンしていた (集計が使う列は明細側の列に完全に含まれる)。
  // 実機の絶竜詩 1047 pull で 4 クエリ / 約 2,100 行の転送になっていた。
  // 2026-11-08: 手動の記録 (ACT が使えなかった日の分) とログが欠けている日は、
  // 明細と並列に読む (どちらも明細に依存しない)。
  const [
    {
      fights,
      totalPulls,
      totalClears,
      truncated,
      phaseTotals: phaseTotalsAll,
    },
    manualDays,
    missingDays,
    analysisMemos,
  ] = await Promise.all([
    fetchCategoryFights(category.id, {
      // フェーズ滞在区間は絶 (フェーズ管理コンテンツ) だけ表示に使う。
      includePhases: ultimate,
      includePhaseTotals: ultimate,
      ultimate,
    }),
    fetchCategoryManualDays(category.id),
    fetchMissingPracticeDays(category.id),
    // 公開デモのゲストは全員同じ ID なので、新着の印を出さない。
    fetchAnalysisMemoOverview(category.id, canEdit, viewer.isDemoGuest ? null : viewer.discordId),
  ]);
  const codes = Array.from(new Set(fights.map((f) => f.reportCode)));
  const locale = await getLocale();
  const [videoLinks, failedSyncs, pullNotes] = await Promise.all([
    fetchReportVideoLinks(codes),
    fetchFailedReportSyncs(category.id),
    // perf (2026-09-09): 注釈の初期値はここで読む。以前はカードが mount 後に
    // Server Action を呼んでいたので、注釈が 0 件の固定でも練習ログを開く
    // たびに往復 1 本が余計に走っていた。
    fetchCategoryPullNotes(category.id),
    // L-7: 同期より前に取り込んだ pull は技名がクライアント言語のままなので、
    // 足りているものは触らず、欠けている ID だけ表示言語で埋める (in place)。
    localizeWipeAbilities(
      fights.map((f) => f.wipe),
      locale,
    ),
  ]);
  const abilityNames = wipeCauseCounts(fights.map((f) => f.wipe), ABILITY_SUGGESTIONS, locale)
    .map((c) => c.ability)
    .filter((name) => name !== unknownAbilityLabel(locale) && name !== environmentDeathLabel(locale));

  // 練習日の行から、その日の日次の分析へ飛ぶリンク。カードに配った分 (新しい 30 件) に付く。
  const dailyAnalyses = Object.fromEntries(
    (analysisMemos.ok ? analysisMemos.approved.daily.memos : [])
      .filter((x) => x.kind === "session-review")
      .map((x) => [x.subject, { id: x.id, title: x.title }]),
  );

  return (
    <>
      {/* empty:hidden: 出すメモが無いときに余白だけ残さない。 */}
      <div className="px-3 pt-3 empty:hidden">
        <AnalysisMemosCard
          categoryId={category.id}
          overview={analysisMemos}
          abilityNames={abilityNames}
          isAdmin={canEdit}
        />
      </div>
      <LogsView
        categoryId={category.id}
        minDifficulty={category.fflogsMinDifficulty}
        categoryName={category.name}
        fights={fights}
        totalPulls={totalPulls}
        totalClears={totalClears}
        truncated={truncated}
        initialPullNotes={pullNotes.ok ? pullNotes : null}
        progressModel={category.progressModel}
        difficultyLabel={category.difficultyLabel}
        initialFloorParam={firstParam(sp.floor)}
        initialPhaseParam={firstParam(sp.phase)}
        phaseTotalsAll={phaseTotalsAll}
        videoLinks={videoLinks}
        failedSyncs={failedSyncs}
        canEdit={canEdit}
        manualDays={manualDays}
        missingDays={missingDays}
        dailyAnalyses={dailyAnalyses}
      />
    </>
  );
}
