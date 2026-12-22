import Link from "next/link";
import { SheetIframe } from "@/components/portal/sheet-iframe";
import { SheetCards } from "@/components/portal/sheet-cards";
import { SheetViewSwitch } from "@/components/portal/sheet-view-switch";
import { SheetUrlOnboarding } from "@/components/portal/sheet-url-onboarding";
import {
  fetchSheetFullGrid,
  fetchSheetTable,
  fetchSheetTabs,
} from "@/lib/server/sheet-table";
import {
  diagnoseSheetColumns,
  extractSheetGid,
  parseColumnLabelsSetting,
  findAbilityHeaderRows,
  buildAutoColumnLabels,
  parseSheetTabsSetting,
  sameColumnLayout,
  toSheetEmbedUrl,
} from "@/lib/sheet-csv";
import { MitigationColumnsDialog } from "@/components/portal/mitigation-columns-dialog";
import { MitigationSheetTabsDialog } from "@/components/portal/mitigation-sheet-tabs-dialog";
import { notFound } from "next/navigation";
import { findCategoryBySlug } from "@/lib/supabase/categories";
import { fetchMemberRoleByName } from "@/lib/supabase/member-roles";
import { fetchMyJobs, resolveMyJobsFor } from "@/lib/server/my-jobs";
import { buildColumnJobs } from "@/lib/jobs";
import { getCurrentUserCanEdit } from "@/lib/server/auth";
import { getMessages } from "@/lib/i18n/server";
import { fetchCategoryLinks } from "@/lib/supabase/category-links";
import { parseYouTubeId } from "@/lib/youtube";
import { buildSheetCardRows, parseTimelineSeconds } from "@/lib/sheet-csv";
import {
  MitigationPrep,
  type PrepTimelineItem,
  type PrepVideo,
} from "@/components/portal/mitigation-prep";

/** 予習モードの動画の選択肢の上限 (動画タブの並び順の先頭から)。 */
const PREP_VIDEOS_MAX = 100;
/** 予習モードの時刻の一覧の上限 (カードの上限 200 より少し多めに)。 */
const PREP_TIMELINE_MAX = 300;

// TODO #54 part3 横展開: FFLogs 非依存ページなので Node runtime に切替 (cold start 短縮)。
export const runtime = "nodejs";

export async function generateMetadata() {
  const m = await getMessages();
  return { title: m.categoryTab.titles.mitigation };
}

export default async function MitigationPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  // 2026-08-30: 層タブ切替 (?gid=<ワークシート gid>)。
  searchParams: Promise<{ gid?: string }>;
}) {
  const [{ slug }, { gid: rawGid }] = await Promise.all([params, searchParams]);
  const [category, canEdit, m, memberRoles, myJobs] = await Promise.all([
    findCategoryBySlug(slug),
    getCurrentUserCanEdit(),
    getMessages(),
    // UI-4 (2026-09-08): 表示名 → ロール。ロール未設定の固定では空 →
    // カード側で「自分のロールだけ」のトグルが出ない。
    fetchMemberRoleByName(),
    // L-8 (2026-09-08): 自分のジョブ。軽減表の列は**ジョブ名**で担当を
    // 書くので、列に当てるキーはこれ (表示名では当たらない)。
    // L-10 (2026-09-09): 既定 + コンテンツ別の上書きを両方引く。
    fetchMyJobs(),
  ]);
  const title = m.categoryTab.titles.mitigation;

  if (!category) {
    return (
      <p className="text-muted-foreground p-6 text-center text-sm">
        {m.categoryTab.notFound}
      </p>
    );
  }

  // 監査 P3-m: enabled=false のタブはナビ (sub-tabs / カード / 切替メニュー) から
  // 除外されるが、直 URL / ブックマークでは page が描画されてしまう。ナビ非表示と
  // 到達性を一致させるため無効タブは 404 にする (role gate は別途 layout で維持)。
  if (category.tabConfig?.["mitigation"]?.enabled === false) notFound();

  if (!category.mitigationSheetUrl) {
    return (
      <SheetUrlOnboarding
        categoryId={category.id}
        categoryName={category.name}
        kind="mitigation"
        canEdit={canEdit}
      />
    );
  }

  // TODO #94 / A-3: Sheets を編集の正としたまま、モバイルでは CSV 由来の
  // 読み取り専用カードを出す。取得に失敗したら従来どおり iframe だけを描く
  // (= 機能後退しない fallback)。
  // 2026-08-30: シート内のワークシート (層) 一覧を取得し、?gid= で切替
  // できるタブを出す (ユーザー要望「シートに存在する各層を切り替えたい」)。
  // タブ一覧が取れないシートは従来どおり単一表示。
  // 2026-08-30 実機報告「シートが一番最初のものしか参照されていない」:
  // pubhtml / htmlview からの自動検出は公開設定と Google のマークアップに
  // 依存して当てにならなかった。**手動登録があればそれを正**とし、
  // 無いときだけ自動検出にフォールバックする。
  const manualTabs = parseSheetTabsSetting(category.mitigationSheetTabs);
  // 2026-09-04: タブ一覧 → シート本体の **直列待ち** を解消する (実機報告
  // 「外部サービスの読み込みにラグを感じる」)。旧実装はタブを取ってから
  // gid を決めて本体を取っていたので、外部への往復が 2 回直列に並んでいた。
  //
  // 実際にはタブ一覧が要るのは「?gid も URL の gid も無い」ときだけなので、
  // 先に決まる gid (?gid → URL の gid) で本体の取得を **同時に** 走らせる。
  // 通常のシートは URL に gid を持つので、これで往復は 1 回分の時間になる。
  //
  // ⚠ 先読みに使う gid は **登録済みの層に限る**。`?gid=` は閲覧者が自由に
  // 付けられるクエリなので、数字でありさえすれば取りに行く形にすると
  // 「未知の gid で外向き fetch を誘発できる」経路になる (旧実装はタブ一覧と
  // 突き合わせてから取得していたので、その性質を落とさない)。手動登録が
  // あればタブ一覧を待たずに突き合わせられるので、先読みはそのときだけ。
  const urlGid = extractSheetGid(category.mitigationSheetUrl);
  const preValidatedGid =
    rawGid && /^\d+$/.test(rawGid) && manualTabs.some((t) => t.gid === rawGid)
      ? rawGid
      : null;
  const provisionalGid = preValidatedGid ?? urlGid;
  const [tabs, provisionalTable, videoLinks] = await Promise.all([
    manualTabs.length > 0
      ? Promise.resolve(manualTabs)
      : fetchSheetTabs(category.mitigationSheetUrl),
    fetchSheetTable(category.mitigationSheetUrl, provisionalGid),
    // 2026-12-16: 予習モードの動画の選択肢 (動画タブと同じ一覧。DB への読み取り 1 本)。
    fetchCategoryLinks(category.id, "video"),
  ]);
  const requestedGid =
    rawGid && /^\d+$/.test(rawGid) && tabs.some((t) => t.gid === rawGid)
      ? rawGid
      : null;
  const defaultGid = urlGid ?? tabs[0]?.gid ?? null;
  const activeGid = requestedGid ?? defaultGid;
  // 先読みした gid と最終的な gid が食い違うのは「URL に gid が無く、タブ
  // 一覧の先頭に落ちた」場合だけ。そのときだけ取り直す (同一 gid なら
  // React cache が効くので二重取得にはならない)。
  const table =
    activeGid === provisionalGid
      ? provisionalTable
      : await fetchSheetTable(category.mitigationSheetUrl, activeGid);

  // 2026-08-30: 列の判定結果 + チェック列の名前登録 (実機報告
  // 「Type や軽減率は出ているがそれ以外は情報なし」の切り分け導線)。
  const manualLabels = parseColumnLabelsSetting(
    category.mitigationColumnLabels,
    activeGid,
  );

  // 2026-08-31 (実物の xlsx を解析): 軽減表テンプレートは列ごとに
  // 「ジョブ名 / アビリティ名 / 対象種別」の 3 行を持ち、アイコンはその
  // アビリティ名で引かれているだけだった。つまり**名前は CSV に出ている**。
  // 画像から逆算する必要はなく、この行を読めば手入力なしで名前が付く。
  const grid = table.ok
    ? [table.table.headers, ...table.table.rows]
    : ([] as string[][]);
  const firstPass = table.ok ? diagnoseSheetColumns(table.table) : [];
  const checkColumns = firstPass.filter((c) => c.role === "check").map((c) => c.index);
  const headerRows = table.ok ? findAbilityHeaderRows(grid, checkColumns) : null;
  // 2026-11-25 (L-8): 見出し行 (ジョブ名・アビリティ名) をシートで隠していると、
  // 表示中の表 (gviz の CSV) からは落ちて見つからない (本番の実物で自動ラベル 0)。
  // そのときだけ隠した行も含む全行の表 (export) を取り、**列の並びが表示中の表と
  // 揃っているときだけ**そこから見出しを読む。カードに出す行は変えない。
  let labelSource: { grid: string[][]; rows: NonNullable<typeof headerRows> } | null =
    headerRows ? { grid, rows: headerRows } : null;
  if (table.ok && !headerRows && checkColumns.length > 0) {
    const full = await fetchSheetFullGrid(category.mitigationSheetUrl, activeGid);
    if (full && sameColumnLayout(table.table, full)) {
      const rows = findAbilityHeaderRows(full, checkColumns);
      if (rows) labelSource = { grid: full, rows };
    }
  }
  // 見出し 3 行はデータではない。判定にもカードにも混ぜない。
  const ignoreRows = new Set<number>();
  if (headerRows) {
    for (const r of [
      headerRows.jobRow,
      headerRows.abilityRow,
      headerRows.targetRow,
    ]) {
      // grid は headers を 0 行目とするので table.rows へは -1 で写す。
      if (r !== null && r >= 1) ignoreRows.add(r - 1);
    }
  }
  const autoLabels = labelSource
    ? buildAutoColumnLabels(labelSource.grid, labelSource.rows)
    : {};
  // 手動登録は自動判定より優先する (シート側の名前が実態と違うこともある)。
  const columnLabels: Record<number, string> = {};
  for (const [k, v] of Object.entries(autoLabels)) {
    columnLabels[Number(k)] = v.job ? `${v.name} (${v.job})` : v.name;
  }
  for (const [k, v] of Object.entries(manualLabels)) {
    columnLabels[Number(k)] = v;
  }
  // L-8 (2026-09-08): 列番号 → ジョブ。`アドル (赤魔道士)` の括弧の中を見る。
  // ⚠ 手動登録を含めた**最終的なラベル**から引く (自動判定の job 欄だけを
  //   見ると、admin が名前を直した列で当たらなくなる)。
  const columnJobs = buildColumnJobs(columnLabels);

  // L-10 (2026-09-09): このコンテンツで使う自分のジョブを解決する。
  // ⚠ **上書きがあれば既定と合併しない** (`jobsForCategory`)。編集 UI が
  // どちらの範囲に効くかを画面に出すため、上書きかどうかも渡す。
  const myJobsHere = resolveMyJobsFor(myJobs, category.id).jobs;
  const myJobsAreOverride = (myJobs.byCategory[category.id]?.length ?? 0) > 0;

  const columnsEditor =
    canEdit && table.ok ? (
      <MitigationColumnsDialog
        // 2026-12-09 監査 RE-1: 層 (シートのタブ) ごとに作り直す。この
        // ダイアログは入力中の列名を state に持ち、props からは最初の 1 回
        // しか写さない。key が無いと、層を切り替えても前の層の列名が残り、
        // 保存すると別の層へ書き込んだ。
        key={activeGid ?? ""}
        categoryId={category.id}
        gid={activeGid ?? ""}
        // 見出し行が無ければ firstPass と同じ結果になるので再スキャンしない
        // (表は数百行 × 数十列になることがある)。
        columns={
          ignoreRows.size > 0
            ? diagnoseSheetColumns(table.table, ignoreRows)
            : firstPass
        }
        initialLabels={manualLabels}
        autoLabels={autoLabels}
      />
    ) : null;

  const tabsEditor = canEdit ? (
    <MitigationSheetTabsDialog
      categoryId={category.id}
      sheetUrl={category.mitigationSheetUrl}
      initialTabs={manualTabs}
      autoDetectedCount={manualTabs.length === 0 ? tabs.length : 0}
    />
  ) : null;

  const floorTabs =
    tabs.length > 1 ? (
      <nav
        aria-label={m.categoryTab.floorTabsAria}
        className="flex flex-wrap items-center gap-1"
      >
        {tabs.map((t) => {
          const active = t.gid === activeGid;
          return (
            <Link
              key={t.gid}
              href={t.gid === defaultGid ? "?" : `?gid=${t.gid}`}
              prefetch={false}
              scroll={false}
              aria-current={active ? "page" : undefined}
              className={
                "rounded-md border px-2.5 py-1 font-mono text-[11px] tracking-normal transition-colors " +
                (active
                  ? "border-[var(--neon-cyan)]/60 bg-[var(--neon-cyan)]/12 text-[var(--neon-cyan)]"
                  : "border-border/50 text-muted-foreground hover:border-border hover:text-foreground")
              }
            >
              {t.name}
            </Link>
          );
        })}
        {tabsEditor}
        {columnsEditor}
      </nav>
    ) : (
      <div className="flex flex-wrap items-center gap-1">
        {tabsEditor}
        {columnsEditor}
      </div>
    );

  // UI-5 (2026-09-08、第 2 回 UI 監査の残課題 4): iframe 側も選ばれた層を
  // 開く。埋め込み URL の gid を差し替えないと、タブを押しても iframe は
  // 最初のワークシートを表示したままになる (`toSheetEmbedUrl` の docstring)。
  const embedUrl = toSheetEmbedUrl(category.mitigationSheetUrl, activeGid);

  // 2026-12-16 (調査 第 5 回): 予習モード。動画タブの YouTube 動画と、時刻の
  // 読める行 (カードと同じ作り方。全部の列で作るので絞り込みに左右されない)。
  // どちらかが空なら枠は出ない (`MitigationPrep`)。
  const prepVideos: PrepVideo[] = videoLinks
    .map((v) => ({ id: v.id, title: v.title, videoId: parseYouTubeId(v.url) }))
    .filter((v): v is PrepVideo => v.videoId !== null)
    .slice(0, PREP_VIDEOS_MAX);
  const prepTimeline: PrepTimelineItem[] = table.ok
    ? buildSheetCardRows(
        table.table,
        table.table.headers.map((_, i) => i),
        { mitigation: true, columnLabels, ignoreRows },
      )
        .filter((r) => r.seconds !== null)
        .map((r) => ({
          rowIndex: r.rowIndex,
          seconds: r.seconds as number,
          // 一覧は時刻を別の列で出すので、見出しの中の同じ時刻は外す。
          heading: r.heading
            .split(" ")
            .filter((p) => parseTimelineSeconds(p) !== r.seconds)
            .join(" "),
        }))
        .sort((a, b) => a.seconds - b.seconds || a.rowIndex - b.rowIndex)
        .slice(0, PREP_TIMELINE_MAX)
    : [];

  return (
    <div className="flex flex-col gap-4">
      {/* UI-5 (2026-09-08): 層タブは **表示形式の外**に置く。2026-08-30 の
          導入時は card ビューの中にしか無く、シート (iframe) 表示に切り替えた
          瞬間にタブが消えていた (第 2 回 UI 監査の残課題 4)。どちらの表示でも
          同じ位置に出す。 */}
      {floorTabs}
      {/* TODO #94: モバイルはカード固定、PC はボタンでシート ⇄ カードを切替。 */}
      {table.ok ? (
        // 2026-12-16: 予習モードの枠 (折りたたみ) をカードの上に置き、カードは
        // いまの時刻のものを目立たせる (`useMitigationPrepSeconds`)。
        <MitigationPrep
          categoryId={category.id}
          videos={prepVideos}
          timeline={prepTimeline}
        >
        <SheetViewSwitch
          storageKey="raid-repo:sheet-card-mode:mitigation"
          cards={
            <SheetCards
              table={table.table}
              sheetUrl={category.mitigationSheetUrl}
              title={title}
              variant="mitigation"
              columnLabels={columnLabels}
              ignoreRows={ignoreRows}
              // UI-4 (2026-09-08): 表示名 → ロール。空なら「自分のロール
              // だけ」のトグルは出ない (native スケジュールを使っていない
              // 固定 / ロール未設定はこれまでどおり)。
              memberRoles={memberRoles}
              // L-8 (2026-09-08): ジョブで列に当てる + この画面でジョブを
              // 設定できるようにする (設定ダイアログの奥だと見つからない)。
              columnJobs={columnJobs}
              // L-10 (2026-09-09): このコンテンツで使うジョブに解決済み。
              // 上書きがあればそれだけ、無ければ既定 (合併しない)。
              myJobs={myJobsHere}
              myJobsAreOverride={myJobsAreOverride}
              categoryId={category.id}
              myRegistered={myJobs.registered}
            />
          }
          iframe={
            <SheetIframe
              url={embedUrl}
              title={title}
              emptyHint=""
              categoryId={category.id}
              kind="mitigation"
              canEdit={canEdit}
            />
          }
        />
        </MitigationPrep>
      ) : (
        <SheetIframe
          url={embedUrl}
          title={title}
          emptyHint=""
          categoryId={category.id}
          kind="mitigation"
          canEdit={canEdit}
        />
      )}
    </div>
  );
}
