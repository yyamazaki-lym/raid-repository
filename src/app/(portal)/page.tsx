import { redirect } from "next/navigation";
import { ScheduleDisabledNotice } from "@/components/portal/schedule-disabled-notice";
import { ScheduleOnboarding } from "@/components/portal/schedule-onboarding";
import { SchedulePageBody } from "@/components/portal/schedule-page-body";
import { fetchJapaneseHolidays } from "@/lib/japanese-holidays";
import { fetchNativeSchedule } from "@/lib/schedule/native-fetch";
import {
  fetchSchedule,
  pickNextDecision,
  type NextSessionResult,
} from "@/lib/schedule/next-session";
import { getScheduleSourceMode } from "@/lib/schedule/source-mode";
import { getScheduleSourceUrl } from "@/lib/schedule/source-url";
import { SCHEDULE_TOP_TEXT_OVERRIDE_KEY } from "@/lib/schedule-top-text-keys";
import {
  fetchSessionLogsByDate,
  fetchNativeSessionLogsByDate,
} from "@/lib/server/fflogs";
import {
  ensureNativeMonthlyPlaceholders,
  NATIVE_DEFAULT_END_TIME_KEY,
  NATIVE_DEFAULT_START_TIME_KEY,
} from "@/lib/server/native-schedule-placeholders";
import { fetchScheduleMemosByDateBulk } from "@/lib/server/schedule-memos-fetch";
import { foldAliasedKeys } from "@/lib/schedule/past-session-dedup";
import { buildSessionVideoLinkMap } from "@/lib/server/session-video-link";
import { fetchPortalSettings } from "@/lib/supabase/app-settings";
import {
  MAINTENANCE_WINDOWS_KEY,
  parseMaintenanceWindows,
} from "@/lib/maintenance-schedule";
import { jstTodayStartMs } from "@/lib/schedule/jst-cutoff";
import { NATIVE_RECURRING_DOWS_KEY } from "@/lib/schedule/recurring-frames";
import { fetchCategories } from "@/lib/supabase/categories";
import { fetchRecruitmentTemplatesServer } from "@/lib/supabase/recruitment-templates";
import {
  getAuthorizedUserRoles,
  requireDiscordMember,
  userIsAdmin,
  type AuthorizedUser,
} from "@/lib/server/auth";
import { filterVisibleCategories } from "@/lib/category-visibility";
import { getMessages } from "@/lib/i18n/server";

export async function generateMetadata() {
  const m = await getMessages();
  return { title: m.nav.schedule };
}

/**
 * 2.9 (2026-06-11): Edge → Node runtime 化。経緯と判断根拠は
 * `(portal)/layout.tsx` の runtime コメントを参照 (cold start 対策。旧
 * Edge 維持の根拠だった「FFLogs scrape は Edge IP 必須」は cron の Node
 * scrape 成功実績で崩れた)。
 *
 * 描画パスの FFLogs 処理 `fetchSessionLogsByDate()` は Supabase SELECT
 * のみで外部 scrape を含まないため、runtime 変更の影響を受けない。
 */
export const runtime = "nodejs";

/**
 * 2.1 (2026-05-01) TODO #55 part2 — Suspense streaming で FCP 改善。
 * `(portal)/layout.tsx` の SiteHeader / MainTabs が data 完了直後に flush
 * されて FCP を計上するため、page 側の重い `Promise.all` を Suspense 境界
 * の向こう側に追い出す構成。h1 は SchedulePageBody 内で描画されるので
 * shell には重複させない。
 *
 * 2.9 (2026-06-11): その Suspense 境界を page 内の `<Suspense>` から
 * `(portal)/loading.tsx` (同じ遅延 fade-in "Now Loading" fallback) に移設。
 * loading.tsx は prefetch に含まれるため、タブ遷移で TOP に戻る時もサーバー
 * の RSC 応答を待たずに即 fallback が出る (旧構成は応答到着まで無反応 =
 * cold start 時の「無音 stuck」)。page 内に `<Suspense>` を残すと client
 * 遷移時に「loading.tsx fallback → page shell 到着で fallback 再マウント
 * (遅延 500ms ぶん一時消灯)」のチラつきが出るため、境界は loading.tsx の
 * 1 枚に集約する。
 */
/**
 * メモの編集・削除ボタンの表示判定に渡す「見ている人の ID」。
 *
 * demo のゲストは `discordId` を持つ (`public-demo-mode-guest`) が anon key
 * で動くので RLS には必ず弾かれる。そのまま渡すと「押せるのに失敗する」
 * ボタンが出る (2026-10-02 までは所有者不明のメモを誰でも消せる規則
 * だったので特に目立った。今は自分のメモ / admin だけだが、ゲストが
 * 自分名義に見える行を作れない前提を保つため null のままにする)。
 * `category-link-reads.ts` の `me` と同じ正規化。
 */
function memoViewerId(member: AuthorizedUser): string | null {
  return member.isDemoGuest ? null : member.discordId;
}

export default async function SchedulePage() {
  // TODO #2 phase 1 (2026-05-07): スケジュールソースモードで分岐。
  // - sync     → 既存の character-sheets fetch + parse path
  // - native   → 自前テーブル fetch (phase 1 では空 skeleton)
  // - disabled → 機能停止 notice のみ
  const mode = await getScheduleSourceMode();
  // 2026-10-01 監査 U-14: 「今」の判定 (本日 / 明日・挑戦中・過去の境界) は
  // この 1 回だけ読んだ時刻を client に渡し、サーバー描画と hydration で
  // 同じ値を使う。client の描画中に Date.now() を読むと 0:00 や開始時刻を
  // またいだ瞬間に文言が食い違い、hydration エラーになる。
  // eslint-disable-next-line react-hooks/purity -- server component はリクエストごとに 1 回だけ描画され、この値を client に渡して固定するのが目的
  const renderedAtMs = Date.now();

  if (mode === "disabled") {
    // TODO #79: スケジュール機能 OFF の portal ではコンテンツページを実質の
    // ホームにする。非 admin は `/category` に server redirect、admin だけは
    // 従来通り disabled notice を見せ、SiteHeader の設定 dialog 経由で
    // sync/native に戻せる導線を残す。
    const userRoles = await getAuthorizedUserRoles();
    if (!userIsAdmin(userRoles)) {
      redirect("/category");
    }
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-xl text-foreground sm:text-2xl">
          Schedule
        </h1>
        <ScheduleDisabledNotice />
      </div>
    );
  }

  if (mode === "sync") {
    const url = await getScheduleSourceUrl();

    // No URL yet — render an onboarding card that lets the user register
    // one inline (same shape as the settings dialog body, but not behind
    // a gear).
    if (!url) {
      return (
        <div className="flex flex-col gap-4">
          <h1 className="font-display text-xl text-foreground sm:text-2xl">
            Schedule
          </h1>
          <ScheduleOnboarding canEdit={userIsAdmin(await getAuthorizedUserRoles())} />
        </div>
      );
    }

    // 2.9 (2026-06-11): buildSessionVideoLinkMap は fetchSchedule の結果に
    // しか依存しないので、Promise.all 完了後の直列 await (= 最遅 fetch を
    // 待ってからさらに Supabase SELECT) ではなく fetchSchedule にチェーン
    // して他の fetch と並走させる。
    const schedulePromise = fetchSchedule();
    const [
      result,
      holidays,
      recruitmentTemplates,
      categoriesResult,
      member,
      rawSessionLogsByDate,
      appSettings,
      rawInitialMemosByDate,
      sessionVideoLinks,
    ] = await Promise.all([
      schedulePromise,
      fetchJapaneseHolidays(),
      fetchRecruitmentTemplatesServer(),
      fetchCategories(),
      // L-18 (2026-09-09): roles だけでなく **本人の Discord ID** も要る
      // (メモの編集・削除ボタンの表示判定)。`requireDiscordMember` は
      // React cache() でリクエスト単位 dedupe されるので、
      // `getAuthorizedUserRoles()` から差し替えても往復は増えない。
      requireDiscordMember(),
      fetchSessionLogsByDate(),
      // A-2 (2026-07-12): mode / url / top_text は fetchPortalSettings() の
      // 一括 SELECT を共有 — このリクエストでは getScheduleSourceMode 解決時に
      // 取得済みなので実質キャッシュヒット。
      fetchPortalSettings(),
      fetchScheduleMemosByDateBulk(),
      schedulePromise.then((r) =>
        r.ok ? buildSessionVideoLinkMap(r.data.sessions) : {},
      ),
    ]);
    const userRoles = member.roles;
    // 2026-10-05: 同じ日の同じ開催をまとめた rawDate (時刻違いの重複) に付いて
    // いた Logs・メモを、残した行に寄せる (`past-session-dedup.ts`)。動画は
    // まとめた後の行から日付で引くので寄せなくてよい。
    const aliases = result.ok ? (result.data.rawDateAliases ?? {}) : {};
    const sessionLogsByDate = foldAliasedKeys(rawSessionLogsByDate, aliases, (e) => e.url);
    const initialMemosByDate = foldAliasedKeys(rawInitialMemosByDate, aliases, (m) => m.id);
    const topTextOverride = appSettings[SCHEDULE_TOP_TEXT_OVERRIDE_KEY] ?? null;
    const visibleCategories = categoriesResult.ok
      ? filterVisibleCategories(categoriesResult.categories, userRoles)
      : [];
    const recruitmentCategoryOptions = visibleCategories.map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
    }));
    const hasUltimateClear = visibleCategories.some(
      (c) => c.name.startsWith("絶") && c.status === "クリア済",
    );
    const nextResult: NextSessionResult = result.ok
      ? { ok: true, session: pickNextDecision(result.data.sessions) }
      : { ok: false, reason: result.reason };

    return (
      <SchedulePageBody
        result={result}
        nextResult={nextResult}
        scheduleUrl={url}
        mode="sync"
        holidays={holidays}
        recruitmentTemplates={recruitmentTemplates}
        recruitmentCategories={recruitmentCategoryOptions}
        sessionVideoLinks={sessionVideoLinks}
        sessionLogsByDate={sessionLogsByDate}
        hasUltimateClear={hasUltimateClear}
        topTextOverride={topTextOverride}
        // W-30 (2026-09-07): メンテ衝突警告用。fetchPortalSettings の
        // 一括読みに相乗りしているので追加の RTT は無い。
        maintenanceWindows={parseMaintenanceWindows(
          appSettings[MAINTENANCE_WINDOWS_KEY],
        )}
        renderedAtMs={renderedAtMs}
        initialMemosByDate={initialMemosByDate}
        // L-18 (2026-09-09): sync mode でも本人 ID を渡す。TODO #92 で
        // メモの編集・削除を所有者ベースにしたとき native 分岐にしか
        // 渡しておらず、**既定モード (sync) では誰も自分のメモを編集
        // できない** 状態になっていた。
        currentDiscordId={memoViewerId(member)}
        // 2.9 (2026-08-24): sync mode でも admin 判定を渡す。過去詳細表の
        // 「実施しなかった日を消す」ゴミ箱アイコンの表示判定に使う
        // (schedule-list の他の isAdmin 用途はすべて mode === "native"
        // ガード付きなので sync の挙動は変わらない)。
        isAdmin={userIsAdmin(userRoles)}
      />
    );
  }

  // mode === "native": phase 2-A 以降の native_schedule_* 取得 + 認証情報配線。
  // TODO #77 (2.1, 2026-05-12): UI を sync 同等のフラット表に統一したので、
  // sync 経路と同じく memos / topTextOverride も fetch して同等の体験にする。
  //
  // TODO #73 (2.5, 2026-06-10): FFLogs 連携 native 拡張。
  // `fetchNativeSessionLogsByDate()` で native 用 Logs map を取得し、sync と
  // 同じ shape (`rawDate → SessionLogEntry[]`) で SchedulePageBody に渡す。
  //
  // TODO #81 (2.1, 2026-05-12 part5): native では「Discord 通知のたびに候補日を
  // 都度追加」する運用が現実的に存在するため、当月分が 0 件のままだと「予定なし」
  // 表示になり日付一覧がそもそも視認できない。
  // 2026-07-12 監査 A-3: placeholder 敷設 (service role write) は日次 cron
  // (/api/cron/snapshot-schedule の native 分岐) へ移設し、GET 描画の通常経路を
  // 読み取り専用化 (SELECT 1 本 + 条件付き INSERT を毎リクエスト行っていた)。
  // ここでは「JST 今日以降の行が 1 件も無い」ときだけ従来どおり
  // ensureNativeMonthlyPlaceholders → 再 read で自己修復する (cron 未設定の
  // fork / 月初に cron が落ちた場合のフォールバック)。TODO #81 の
  // 「INSERT → read は順次必須 (並列だと初回 read が空配列になる race)」は
  // このフォールバック内の await 順で維持される。
  // 2.9 follow-up (2026-06-12) の「placeholder INSERT は requireDiscordMember()
  // の解決後にのみ走らせる」順序保証も Promise.all の待ち合わせで維持。
  const appSettingsPromise = fetchPortalSettings();
  const memberPromise = requireDiscordMember();
  const nativeResultPromise = Promise.all([
    appSettingsPromise,
    memberPromise,
  ]).then(async ([settings]) => {
    // 2.1 (2026-05-12): native_schedule_sessions.start_time / end_time が NULL の
    // row は default に追従させたいので、placeholder 敷設と read の両方に同じ
    // default を渡して COALESCE する。
    const defaults = {
      startTime: settings[NATIVE_DEFAULT_START_TIME_KEY],
      endTime: settings[NATIVE_DEFAULT_END_TIME_KEY],
      // W-15 (2026-09-08): 定期枠が設定されていればその曜日だけ敷設する。
      recurringDows: settings[NATIVE_RECURRING_DOWS_KEY],
    };
    let result = await fetchNativeSchedule(defaults);
    const hasUpcoming =
      result.ok &&
      result.data.sessions.some((s) => s.date.getTime() >= jstTodayStartMs());
    if (result.ok && !hasUpcoming) {
      // 稀経路 (未セットアップ / cron 欠落月) のみ書き込み → 再 read。
      // 全日 CANCELLED の月もここに入るが、ensure 側の既存日付 dedup が
      // CANCELLED 行も見るため重複投入はされず、追加 SELECT 1 本で済む。
      await ensureNativeMonthlyPlaceholders(defaults);
      result = await fetchNativeSchedule(defaults);
    }
    return result;
  });
  const [
    appSettings,
    holidays,
    recruitmentTemplates,
    categoriesResult,
    userRoles,
    member,
    initialMemosByDate,
    nativeSessionLogsByDate,
    nativeResult,
    sessionVideoLinks,
  ] = await Promise.all([
    appSettingsPromise,
    fetchJapaneseHolidays(),
    fetchRecruitmentTemplatesServer(),
    fetchCategories(),
    getAuthorizedUserRoles(),
    memberPromise,
    fetchScheduleMemosByDateBulk(),
    fetchNativeSessionLogsByDate(),
    nativeResultPromise,
    nativeResultPromise.then((r) =>
      r.ok ? buildSessionVideoLinkMap(r.data.sessions) : {},
    ),
  ]);
  const topTextOverride = appSettings[SCHEDULE_TOP_TEXT_OVERRIDE_KEY] ?? null;
  const visibleCategories = categoriesResult.ok
    ? filterVisibleCategories(categoriesResult.categories, userRoles)
    : [];
  const recruitmentCategoryOptions = visibleCategories.map((c) => ({
    id: c.id,
    name: c.name,
    slug: c.slug,
  }));
  const hasUltimateClear = visibleCategories.some(
    (c) => c.name.startsWith("絶") && c.status === "クリア済",
  );
  const nextResult: NextSessionResult = nativeResult.ok
    ? { ok: true, session: pickNextDecision(nativeResult.data.sessions) }
    : { ok: false, reason: nativeResult.reason };
  const isAdmin = userIsAdmin(userRoles);

  return (
    <SchedulePageBody
      result={nativeResult}
      nextResult={nextResult}
      scheduleUrl={null}
      mode="native"
      holidays={holidays}
      recruitmentTemplates={recruitmentTemplates}
      recruitmentCategories={recruitmentCategoryOptions}
      sessionVideoLinks={sessionVideoLinks}
      sessionLogsByDate={nativeSessionLogsByDate}
      hasUltimateClear={hasUltimateClear}
      topTextOverride={topTextOverride}
      // W-30 (2026-09-07): メンテ衝突警告用。fetchPortalSettings の
      // 一括読みに相乗りしているので追加の RTT は無い。
      maintenanceWindows={parseMaintenanceWindows(
        appSettings[MAINTENANCE_WINDOWS_KEY],
      )}
      renderedAtMs={renderedAtMs}
      initialMemosByDate={initialMemosByDate}
      currentDiscordId={memoViewerId(member)}
      isAdmin={isAdmin}
      nativeDefaultStartTime={appSettings[NATIVE_DEFAULT_START_TIME_KEY]}
      nativeDefaultEndTime={appSettings[NATIVE_DEFAULT_END_TIME_KEY]}
      // W-15 (2026-09-08): 定期枠の曜日。予定表の「臨時 / 今回だけ」
      // バッジと、候補日ダイアログの既定選択に使う。
      nativeRecurringDows={appSettings[NATIVE_RECURRING_DOWS_KEY]}
    />
  );
}
