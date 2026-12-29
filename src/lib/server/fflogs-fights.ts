import "server-only";
import {
  createClient,
  createSupabaseServiceRoleClient,
} from "@/lib/supabase/server";
import { getValidFflogsOAuthToken } from "./fflogs-oauth";
import {
  jstYmdKey,
  resolveVideoJstYmd,
  toJstYmd,
} from "@/lib/video-jst-date";
import { buildFflogsReportUrl } from "@/lib/fflogs-url";
import { getSecretValue } from "./secret-store";
import { chunk, fetchAllPages } from "@/lib/fetch-all-pages";
import { buildFflogsXhrHeaders } from "./fflogs-scrape-request";
import { fetchErrorReason } from "@/lib/fetch-error-reason";
import { parseFflogsReportCode } from "@/lib/fflogs-url";
import {
  detailsLedgerReason,
  detailsMissingReason,
  isArchivedReportError,
  needsPullListFill,
  needsLastHitRefetch,
  nextRefetchFailedReason,
  parseDetailsMissing,
  shouldRetryMissingDetails,
  VIA_FALLBACK_MARK,
} from "@/lib/fflogs-detail-retry";
import { asIntermissions, storedLastPhase } from "@/lib/fflogs-phase";
import { notifyLogsEvents } from "./logs-notify";
import { realignPullNoteCategories } from "./pull-note-category-sync";
import {
  fetchFflogsGuildReports,
  fetchFflogsRecentOwnReports,
} from "./fflogs";
import { fetchAppSettings } from "@/lib/supabase/app-settings";
import { FFLOGS_GUILD_ID_KEY } from "@/lib/fflogs-guild-keys";
import {
  AUTO_DISCOVERY_LIMIT,
  autoDiscoveryLimitPerRoute,
  FFLOGS_REPORT_SOURCE_KEY,
  parseFflogsReportSource,
  reportSourceReadiness,
  sortDiscoveredReports,
  usesAutoDiscovery,
  type FflogsAutoRoute,
} from "@/lib/fflogs-report-source";
import { jstYmdString } from "@/lib/jst-date";
import { normalizeSessionDate } from "@/lib/session-date";
import { FFLOGS_FIGHTS_LEASE_KEY, withSyncLease } from "./sync-lease-db";
import {
  reportLimitForBudget,
  remainingRatio,
  type RateLimitBudget,
} from "@/lib/fflogs-rate-budget";
import { resolveSyncDeadline } from "@/lib/fflogs-sync-budget";
import {
  type CategoryRef,
  consensusCategory,
  resolveCategory,
  resolveFightCategory,
} from "@/lib/fflogs-category";
import {
  CONFIRMED_PRIVATE_REASON,
  PULL_SAVE_FAILED_REASON,
  isPermanentSyncFailure,
  PERMISSION_CHAIN_PREFIX,
  PERMISSION_ERROR_RE,
  V1_PRIVATE_ERROR_RE,
} from "@/lib/fflogs-sync-reason";
import {
  attachLastHits,
  deathAbilities,
  describeDeathTable,
  extractDeathEvents,
  extractPlayerNames,
  isEnvironmentDeath,
  keepAbilityNames,
  keepLastHits,
  normalizePhaseTransitions,
  type LastHitPull,
  type LastHitStats,
  type StoredDeathEvent,
  type StoredPhaseTransition,
} from "@/lib/fflogs-fight-detail";
import { collectLookupIds } from "@/lib/xivapi-actions";
import { attachBothAbilityNames } from "./xivapi-action-names";
import { APP_UTC_OFFSET_ISO } from "@/lib/app-timezone";
import { readCategoryPullStarts } from "./category-pull-starts";
import {
  offsetFromRecordingStart,
  parseRecordingStartFromTitle,
} from "@/lib/video-sync";
import {
  recordAttendanceActuals,
  type ReportParticipants,
} from "./attendance-actuals";

/**
 * FFLogs の pull 単位データ (fights) を portal に materialize する
 * (TODO #94 / A-1 + A-2)。
 *
 * **狙い**: FFLogs には pull 単位で全部入っているのに、portal 側は report
 * URL を動画に紐づけて終わっていた (調査ノート §2 空白 01)。
 * `reportData.report.fights` を取り込んでおけば
 *   - 到達フェーズ / 残 HP% / pull 数の推移 (A-1)
 *   - 日付 → pull 一覧 → 該当 fight / 動画時刻へのジャンプ (A-2)
 * が portal 内で完結する。
 *
 * **マッチングは新規に作らない**。report ↔ カテゴリ / 日付の対応は既存資産
 * だけを使う:
 *   1. `category_links.logs_url` (kind='video')      → category_id
 *   2. `categories.expected_fflogs_zone_ids`         → category_id (1 件に定まる時のみ)
 *   3. レポートの zone 名 / タイトルを `CONTENT_GROUPS` で分類し、カテゴリ名
 *      (+ `fflogs_match_keywords`) と同じグループなら紐づけ。動画リンクも
 *      zone ID も無い固定でログが 1 つも出ない、という取りこぼしを防ぐ。
 *      これは FFLogs 自動リンク (`fflogs.ts`) が既に使っている分類器の再利用で、
 *      新しいマッチングロジックではない
 *   4. `schedule_past_session_logs` / `native_schedule_session_logs` → session_date
 *
 * **個人 DPS は保存しない**。fights 本体のクエリは fight のメタ情報だけで、
 * ランキングや個人成績は 1 度も触らない (調査ノート §1-F の設計原則:
 * 個人の火力を序列化して表示しない)。2026-09-03 に追加した Summary table
 * の取得 (`fetchFightDetails`) も、PT 全員分を **合計した DPS と死亡数**
 * だけを計算して保存し、個人ごとの値はメモリ上で捨てる。
 */

// v2 の user エンドポイント。OAuth トークンで自分の Private / Unlisted
// レポートにも到達できる (`fflogs.ts` と同じ宛先)。
const FFLOGS_GRAPHQL_URL = "https://www.fflogs.com/api/v2/user";

/** 1 回の同期で取りに行く report 数の上限 (実行時間を bound するため)。 */
const DEFAULT_REPORT_LIMIT = 40;
/**
 * レポート取得の並列度 (2026-09-04)。取得はほぼネットワーク待ちなので
 * 直列だと 1 件ごとのタイムアウトが素直に積み上がる。FFLogs への
 * バーストを避けるため小さめに固定する。
 */
const REPORT_CONCURRENCY = 3;
/** これより新しいセッションの report は「まだ増える」とみなして再取得する。 */
const REFRESH_WINDOW_DAYS = 14;
/**
 * 死亡イベントの保存形が変わった時刻 (2026-09-06: 致命技の action ID と
 * 日本語名を持つようになった)。これより前に同期したレポートは 1 回だけ
 * 取り直して、練習ログの「ワイプ原因」を英語から日本語へ置き換える。
 * synced_at は同期ごとに更新されるので、取り直した後は対象から外れる
 * (件数が枠を超える場合も数回の同期で自然に消化される)。
 */
const DEATH_DETAIL_FORMAT_SINCE_MS = Date.parse("2026-09-06T03:00:00Z");
/**
 * 2026-09-07: v1 経路でもフェーズ遷移を読むようになった。それより前に同期
 * したレポート (v1 経路で取ってフェーズ無しのまま synced_at が更新されたもの)
 * をもう 1 回だけ取り直す。上と同じく synced_at 基準なので自然に消化される。
 */
const DETAIL_REFETCH_SINCE_MS = Date.parse("2026-09-07T00:00:00Z");
/**
 * 2026-12-15: 死亡の時刻の読み方を直した (`deathTimeToFightRelativeMs`)。
 * それより前に同期したレポートは、1 本目の pull の死亡の時刻が pull の開始までの
 * 秒数ぶん早く保存されている。上の 2 つと同じく 1 回だけ取り直す
 * (254 レポートほどあり、1 回 40 件の枠の後ろ側で数日かけて消化される)。
 * 値は、この修正を配った後の時刻にしてある (配る前の版で同期した分を取りこぼさない。
 * 配ってからこの時刻までに同期した分は、もう 1 回だけ取り直すことになる)。
 */
const DEATH_TIME_FIX_SINCE_MS = Date.parse("2026-12-15T12:00:00Z");
/**
 * 2026-12-24: 敵の技でない死亡に「最後に受けた技」を付けるようになった (#640)。
 * それより前に同期したレポートを 1 回だけ取り直して足す (オーナーの了承済み)。
 *
 * ⚠ 上の 3 つと違い、足すのは死亡の記録だけにする (`lastHitsOnly`)。同じ形で
 * 取り直すと、URL 取り込みで選んだコンテンツが自動の判定に戻り、通知の記録が無い
 * 古いコンテンツの討伐が「初討伐」と投稿され、古い日の出席の突合までやり直される。
 * 値は #640 を配った後 (本番の配信は 07:08:44Z) の時刻。
 */
const LAST_HIT_SINCE_MS = Date.parse("2026-12-24T07:10:00Z");
/**
 * 2026-12-29: pull ごとに「そのフェーズのボスの残り HP」(`boss_percentage`) も取るように
 * なった。それより前に同期したレポートを 1 回だけ取り直して足す (オーナーの依頼)。
 *
 * 足すのは一覧から読める欄だけにする (`listOnly`)。pull の一覧を 1 回読むだけで、死亡の記録・
 * 分類・日付・出席・通知には触らない。直近 14 日のレポートは普通の取り直しで入るので、
 * この時刻は配る前でよい (それより古いレポートを、配るまでの間に古い版で同期しない)。
 *
 * 同じ日に、幕間の印 (`last_phase_intermission`・`phase_intermissions`) も足す欄に入れて、
 * 時刻を進めた。次に pull の一覧から欄を足すときも、`fillPullList` に欄を足して時刻を
 * 進めればよい。
 */
const LIST_FILL_SINCE_MS = Date.parse("2026-12-29T08:25:00Z");
/**
 * 1 回の同期で、一覧の欄だけを足すレポートの数。普通の取り込みの枠
 * (`DEFAULT_REPORT_LIMIT`) とは別に数える — 1 レポートにつき問い合わせ 1 回と軽い。
 */
const LIST_FILL_REPORT_LIMIT = 120;
/** 同じく、1 レポートの pull を並べて書く数。 */
const LIST_FILL_UPDATE_BATCH = 10;
const FETCH_TIMEOUT_MS = 20_000;
/** 同期全体の時間予算 (cron の maxDuration=300s に対する余裕込み)。 */
const TIME_BUDGET_MS = 120_000;

export type FflogsFightsSyncResult =
  | {
      ok: true;
      reportsKnown: number;
      reportsFetched: number;
      fightsUpserted: number;
      failed: number;
      truncated: boolean;
      /**
       * 今回の枠 (件数上限 / 時間予算) に入らず次回に持ち越した report 数
       * (2026-09-07)。保存形の更新に伴う取り直し (フェーズ遷移 / 死亡イベント
       * の後追い) が溜まっているときに「あと何回同期を押せば追いつくか」を
       * 画面で示すため。
       */
      remaining: number;
      /**
       * 2026-10-01 監査 C-7: FFLogs のレート制限 (429) に当たって今回の同期を
       * 打ち切った。残りは台帳に未取得のまま残り、次回の同期が続ける。
       */
      rateLimited?: boolean;
      /** 同期の開始時点の FFLogs ポイントの残り割合 (0〜1、取れなければ null)。 */
      pointsRemainingRatio?: number | null;
      /** v2 (OAuth) で読めたレポート数 = フェーズ遷移 / 死亡イベントが取れた分。 */
      fetchedViaV2: number;
      /** v1 / cookie の代替経路で読めたレポート数 (fights の骨格のみ)。 */
      fetchedViaFallback: number;
      /** 保存済み zone 名から後追いでカテゴリが決まった report 数。 */
      reattributed: number;
      /**
       * 今回の実行で取得に失敗した report とその理由 (最大 10 件)。
       * 「どのコンテンツのページに失敗が表示されるか分からない」問題への
       * 対応 (2026-08-28) — 同期を実行したその場で理由を見せる。
       */
      failures: Array<{ reportCode: string; reason: string }>;
      /** 取り込んだレポートから同日動画へ橋渡しした logs_url の本数。 */
      videosBridged: number;
      /** W-35 (2026-09-07): Discord に投稿した通知の数 (既定 OFF なので通常 0)。 */
      notified: number;
      /**
       * 動画が紐づいている report のうち、動画オフセット行を新規作成した数
       * (2026-08-30)。秒数は 0 のままなので、あとは人が秒だけ直せばよい。
       */
      videoOffsetsSeeded: number;
      /**
       * W-5 (2026-09-07): 自動発見でこの回に新しく見つかった report 数
       * (`fflogs_report_source` に経路が入っているときだけ 0 以外)。
       * 「設定したのに増えない」を画面で切り分けられるようにするため、
       * 発見できなかった理由は `discoveryNote` に入れる。
       */
      discovered: number;
      /** 自動発見が動かなかった / 失敗した理由 (動いたときは null)。 */
      discoveryNote: string | null;
      /**
       * W-6 (2026-09-08): 出席の自動突合。ログの参加者名をメンバーに解決
       * できた (レポート × 人) の行数と、解決できなかった名前。
       *
       * 画面に出す理由: 参加者名が Summary table のどの項目に入るかは
       * **実データでしか確かめられない**ため、0 件のまま黙って動かない状態を
       * 見分けられる必要がある (0 / 0 なら対応表ではなく取得側の問題)。
       */
      attendanceMatched: number;
      attendanceUnresolved: number;
      /** 対応表に無かった名前 (最大 12 件、admin にそのまま見せる)。 */
      attendanceUnresolvedNames: string[];
      /**
       * 2026-10-06: 詳細は取れたのに参加者名を 1 人も読めなかったレポートの数。
       * 上の 2 つが 0 / 0 でも「取り直したレポートが無い」のか「名前を
       * 読めていない」のかを画面で分ける (後者は対応表では直らない)。
       */
      attendanceNoNameReports: number;
      /**
       * 2026-10-05: 詳細 (PT DPS・死亡数・ワイプ原因) を取れなかった pull の数。
       * そのレポートは台帳に印を付け、次の同期で日付に関係なく取り直す
       * (`fflogs-detail-retry.ts`、最大 3 回)。
       */
      detailsMissing: number;
      /**
       * 2026-10-06: FFLogs が保管扱い (archive) にしていて詳細を取れなかった
       * pull の数。取り直しても変わらないので印を分け、取り直さない。
       */
      detailsArchived: number;
      /**
       * 2026-12-23: 読めたのに、pull を DB に保存できなかったレポートの数。台帳は
       * 失敗のままにして次の同期で取り直す。cron の記録はこれがあれば「一部」。
       */
      saveFailed: number;
    }
  | { ok: false; reason: string };

/**
 * 自動発見の経路の表示名 (同期結果のトースト用)。
 *
 * 画面の設定 UI 側は i18n 辞書 (`logsNotify.routeLabels`) を使う。ここは
 * 同期の結果文を組む場所で、辞書を import できない (server 側 / locale を
 * 持たない) ため別に持つ。**表記は辞書の ja 側と揃えること。**
 */
const AUTO_ROUTE_LABEL: Record<FflogsAutoRoute, string> = {
  guild: "guild から自動",
  user: "自分のアカウントから自動",
};

type ReportRef = {
  code: string;
  categoryId: string | null;
  sessionDate: string | null;
};

type FightPayload = {
  id: number;
  name?: string | null;
  kill?: boolean | null;
  difficulty?: number | null;
  encounterID?: number | null;
  /** 戦闘全体の残り (%)。絶ではフェーズのボスの残り HP ではない。 */
  fightPercentage?: number | null;
  /**
   * そのフェーズのボスの残り HP (%、2026-12-29)。`undefined` = クエリに含めなかった
   * (fallback クエリ) か、代替経路の応答に無かった。
   */
  bossPercentage?: number | null;
  /** ⚠ 幕間で終わった pull では、幕間だけの通し番号 (`storedLastPhase` で直す)。 */
  lastPhase?: number | null;
  /** 幕間で終わったか (2026-12-29)。`undefined` = クエリに含めなかった。 */
  lastPhaseIsIntermission?: boolean | null;
  /** 幕間も数えた通し番号 (0 始まり)。 */
  lastPhaseAsAbsoluteIndex?: number | null;
  /** この戦闘の幕間の通し番号 (1 始まり)。レポートのフェーズの一覧から付ける。 */
  intermissions?: number[] | null;
  startTime: number;
  endTime: number;
  /**
   * フェーズ遷移 (2026-09-06 W-2)。`undefined` = クエリに含めなかった
   * (fallback クエリで取得した) ので保存列を触らない。`null` = 含めたが
   * FFLogs がこのエンカウンタにフェーズ定義を持たない。
   */
  phaseTransitions?: Array<{ id: number; startTime: number }> | null;
};

/**
 * pull ごとの PT 指標 (2026-09-03)。Summary table から **PT 合計** だけを
 * 取り出したもの。個人の内訳は持たない。
 */
export type FightDetail = {
  /** PT 合計 DPS (damageDone 合計 ÷ 戦闘時間)。算出できなければ null。 */
  partyDps: number | null;
  /** PT の死亡数 (deathEvents の件数)。取得できなければ null。 */
  deaths: number | null;
  /**
   * 死亡イベント (2026-09-06 W-1)。pull 開始からの相対 ms + ジョブ + 致命技。
   * プレイヤー名は含めない。deathEvents が無ければ null。
   */
  deathEvents: StoredDeathEvent[] | null;
  /**
   * W-6 (2026-09-08): この pull に映っていたプレイヤー名。
   *
   * ⚠ **DB には保存しない。** 同期処理のメモリ内で対応表に解決し、
   * `(JST 暦日, メンバーキー, pull 数)` にしてから
   * `fflogs_attendance_actuals` へ書く (名前を pull 行の隣に置くと
   * `death_events` と結合して「誰が落ちたか」を復元できてしまう。
   * 詳細は schema.sql 6b-9 節)。
   *
   * 取れなかった場合は null。`baseRow` / `detailedRows` の payload に
   * この項目を**足さないこと**。
   */
  players: string[] | null;
};

/**
 * Summary table を 1 リクエストにまとめる fight 数。table クエリは fights
 * 本体より重い (レスポンスも数十 KB/fight) ので、GraphQL alias で束ねつつ
 * 1 回のレスポンスが大きすぎないところで区切る。
 */
const DETAIL_BATCH_SIZE = 8;

/**
 * Deaths の表を 1 回で引く pull の数 (2026-12-24)。`fightIDs` に並べると 1 つの表に
 * まとめて返るので alias では束ねない。1 件に被弾と回復の内訳が付いて重いので、
 * 応答が大きくなりすぎないところで区切る。
 */
const LAST_HIT_BATCH_SIZE = 16;

/**
 * pull 取り込み (下の `syncFflogsFightsUnlocked`) を、同時に 2 本走らないよう
 * ロックを取ってから実行する (2026-10-01 監査 C-5、`sync-lease-db.ts`)。
 *
 * 日付に Logs を登録した直後の 1 件取り込み (`onlyCodes`) はロックを取らない
 * — 利用者の操作を、裏で走っている日次同期の終わりまで待たせないため
 * (対象のレポートが決まっていて軽い)。
 */
export async function syncFflogsFights(
  opts?: Parameters<typeof syncFflogsFightsUnlocked>[0],
): Promise<FflogsFightsSyncResult> {
  if (opts?.onlyCodes) return syncFflogsFightsUnlocked(opts);
  const client = opts?.useServiceRole
    ? createSupabaseServiceRoleClient()
    : await createClient();
  return withSyncLease(
    client,
    FFLOGS_FIGHTS_LEASE_KEY,
    () => syncFflogsFightsUnlocked(opts),
    () => ({
      ok: false,
      reason: "別の FFLogs 同期が実行中です — 数分後にもう一度実行してください",
    }),
  );
}

async function syncFflogsFightsUnlocked(opts?: {
  useServiceRole?: boolean;
  limit?: number;
  /**
   * true で恒久失敗 (private レポート等) も再試行する。session cookie を
   * 登録し直した後に admin が手動同期で使う想定。cron (毎日) では false —
   * 結果の変わらない失敗が 40 件の取得枠を毎晩食い潰すのを防ぐ。
   */
  retryPermanentFailures?: boolean;
  /**
   * 指定 code のみを取得する (URL 貼り付けインポート、2026-08-28)。
   * 一覧 API に出ない unlisted レポートの「発見」を人間側で補う導線 —
   * fflogs.com のレポート一覧を見ているユーザーが URL を貼れば、portal が
   * 知らなかった code もここから入る。指定時は台帳の恒久失敗スキップも
   * 適用しない (明示指定 = 再試行の意思とみなす)。
   */
  onlyCodes?: string[];
  /**
   * URL 取り込みを実行したコンテンツ (2026-09-07)。動画リンクでも fight 名でも
   * カテゴリが決まらないレポートは、貼った人の意図 = このコンテンツとして
   * 取り込む (実機: Ultimates (Legacy) の絶オメガが未分類のまま残った)。
   */
  importCategoryId?: string | null;
  /**
   * 2026-10-06: 取り込み済みのレポートの分類と日付を変えずに取り直す
   * (出席の突合のための取り直し `refetchUnmatchedAttendanceAction` 用)。
   *
   * 取り直しの狙いは参加者名 (突合) と詳細だけ。通常の取り直しはカテゴリと
   * 日付を作り直すので、URL 取り込みで選んだコンテンツや手動の割り当て
   * (`assignFflogsReportsToCategoryAction`) で入っていた古い pull が未分類に
   * 落ちて練習ログから消え得た (マージ前レビューの指摘)。このモードでは:
   *   - 保存済みの pull のカテゴリはそのまま (新しく出た pull だけ分類する)
   *   - 日付と台帳のカテゴリは台帳の値を優先する
   *   - 取得に失敗しても、ok だった台帳を失敗で上書きしない (一時的な
   *     失敗で以後の取り直しから外れないように)
   */
  preserveExisting?: boolean;
  /**
   * 呼び出し側 (cron route) が切った「新しい外部取得を始めてよい期限」。
   * 前段のリンク処理と共有する (2026-10-01 監査 C-1)。省略時は
   * この関数の予算 (120s) だけで動く。
   */
  deadlineAtMs?: number;
}): Promise<FflogsFightsSyncResult> {
  const token = await getValidFflogsOAuthToken();
  if (!token) {
    return {
      ok: false,
      reason:
        "FFLogs OAuth が未接続です — 設定ダイアログから接続すると pull 単位のログを取り込めます",
    };
  }

  const db = opts?.useServiceRole
    ? createSupabaseServiceRoleClient()
    : await createClient();
  // C-1 (2026-10-01): route から共有期限が来ていれば早い方を使う。
  const deadlineAtMs = resolveSyncDeadline(
    Date.now(),
    TIME_BUDGET_MS,
    opts?.deadlineAtMs,
  );

  const [refsRes, categories, sessionCookie] = await Promise.all([
    collectReportRefs(db),
    loadCategories(db),
    // private レポートの fallback 用 (fflogs.ts の scrape と同じ保管場所)。
    getSecretValue("fflogs_session_cookie").catch(() => null),
  ]);
  // RD-4 (2026-12-08 監査): 候補 (動画リンク・日付ログ・除外リスト) を読めない
  // まま進むと、除外したレポートが復活したり、動画リンク由来のカテゴリが
  // 付かずに未分類で取り込まれたりする。読めなければ今回は取り込まない。
  if (refsRes.error) {
    console.warn("[fflogs-fights] report refs read failed:", refsRes.error);
    return {
      ok: false,
      reason: "取り込み候補 (動画リンク・日付ログ・除外リスト) を読めませんでした — 時間をおいてもう一度試してください",
    };
  }
  const refs = refsRes.refs;
  // 自動発見 (W-5, 2026-09-07 / 経路ごとの ON/OFF は L-4, 2026-09-08)。
  // URL が貼られるまで portal がレポートを知れなかった状態を、guild と
  // 接続アカウントのレポート一覧で埋める。どこを見るかは固定の運用で
  // 変わるので設定で選ぶ (`src/lib/fflogs-report-source.ts`)。
  // 経路が 1 本も ON でなければ何もしない (= 従来の「貼られた URL のみ」)。
  //
  // 2026-10-06: コード指定 (URL 取り込み・出席の突合の取り直し) では発見しない。
  // 取りに行くのは指定のコードだけで、発見した分は使わず結果も画面に出ないのに、
  // 一覧 API (経路 1 本あたり最大 20 秒) が同期の時間予算とポイントを使っていた。
  let discovered = 0;
  let discoveryNote: string | null = null;
  if (!(opts?.onlyCodes && opts.onlyCodes.length > 0)) {
    const settings = await fetchAppSettings([
      FFLOGS_REPORT_SOURCE_KEY,
      FFLOGS_GUILD_ID_KEY,
    ]);
    const routes = parseFflogsReportSource(settings[FFLOGS_REPORT_SOURCE_KEY]);
    if (usesAutoDiscovery(routes)) {
      const guildId = (settings[FFLOGS_GUILD_ID_KEY] ?? "").trim();
      // ここまで来ている = token があるので OAuth は接続済み。
      const { usable, blocked } = reportSourceReadiness({
        routes,
        guildId,
        oauthConnected: true,
      });
      // 経路ごとの結果を 1 本の文にまとめる (呼び出し側はトースト 1 個で
      // 出すため)。どの経路が詰まっているかを名指しできないと、両方 ON の
      // ときに「どちらの設定を直せばいいか」が画面から分からない。
      const notes: string[] = [];
      for (const b of blocked) {
        notes.push(
          `${AUTO_ROUTE_LABEL[b.route]}: ` +
            (b.missing === "guildId"
              ? "guild ID が未設定です"
              : "FFLogs OAuth が未接続です"),
        );
      }
      if (usable.length > 0) {
        // 1 回の発見枠を経路で分け合う。片方の一覧だけで枠を埋めると、
        // もう片方が毎回 0 件になる。
        const perRoute = autoDiscoveryLimitPerRoute(usable.length);
        // 除外したレポートを再び入れない。collectReportRefs は自前で
        // blocklist を見ているので、発見側でも同じ表を引く (小さい表で、
        // ここを省くと「誤取り込みで消したのに毎回復活する」になる)。
        // 経路ごとには引かない — 同じ表を 2 回読む意味が無い。
        const { data: blockedRows, error: blockedErr } = await db
          .from("fflogs_report_blocklist")
          .select("report_code");
        const blockedCodes = new Set(
          ((blockedRows ?? []) as Array<{ report_code: string }>).map(
            (r) => r.report_code,
          ),
        );
        // RD-4 (2026-12-08 監査): 除外リストが読めないまま発見すると、除外した
        // レポートを「新しい」として入れてしまう。今回の発見は見送る。
        if (blockedErr) {
          console.warn("[fflogs-fights] blocklist read failed:", blockedErr.message);
          notes.push("除外リストを読めなかったため、今回の発見は見送りました");
        }
        for (const route of blockedErr ? [] : usable) {
          if (discovered >= AUTO_DISCOVERY_LIMIT) {
            notes.push(
              `${AUTO_ROUTE_LABEL[route]}: 今回の発見枠が埋まったので次回に回します`,
            );
            continue;
          }
          const found =
            route === "guild"
              ? await fetchFflogsGuildReports(token, guildId, perRoute)
              : await fetchFflogsRecentOwnReports(token, perRoute);
          if (!found.ok) {
            notes.push(`${AUTO_ROUTE_LABEL[route]}: ${found.reason}`);
            continue;
          }
          // 2026-10-06: 台帳 (取り込み済み) にあるものは「新しい」と数えない。
          // 以前は動画・日程に紐づいていないだけで数え、取り込み済みのレポートを
          // 同期のたびに「新しいレポート N 件」と出していた (本番: 毎回 12 件)。
          // 台帳は後で全件読むが、ここでは一覧に出たコードだけを引く (最大 25 件)。
          const foundCodes = found.reports
            .map((r) => r.id)
            .filter((id): id is string => typeof id === "string" && id !== "");
          const ledgerCodes = new Set<string>();
          if (foundCodes.length > 0) {
            const { data: known, error: knownError } = await db
              .from("fflogs_report_syncs")
              .select("report_code")
              .in("report_code", foundCodes);
            if (knownError) {
              // 読めなければ従来どおり全部を新しいと数える (取り込みは止めない)。
              console.warn(
                "[fflogs-fights] discovery ledger lookup failed:",
                knownError.message,
              );
            } else {
              for (const k of (known ?? []) as Array<{ report_code: string }>) {
                ledgerCodes.add(k.report_code);
              }
            }
          }
          // 経路をまたいだ重複はここで落ちる: guild で見つけた分は
          // 既に refs に入っているので user 側では弾かれる。
          const sorted = sortDiscoveredReports({
            foundCodes,
            refCodes: new Set(refs.keys()),
            blockedCodes,
            ledgerCodes,
            freshBudget: AUTO_DISCOVERY_LIMIT - discovered,
          });
          for (const code of sorted.add) {
            // カテゴリと日付は付けない。zone / encounter からの振り分けは
            // 既存の取り込み処理が行う (URL 貼り付けと同じ扱い)。
            refs.set(code, { code, categoryId: null, sessionDate: null });
          }
          discovered += sorted.fresh.length;
        }
      }
      // 「0 件」は他に言うことが無いときだけ出す。詰まっている経路がある
      // なら、そちらを直すのが先なので前に出す。
      if (discovered === 0 && notes.length === 0) {
        notes.push("新しいレポートはありませんでした");
      }
      discoveryNote = notes.length > 0 ? notes.join(" / ") : null;
    }
  }

  // カテゴリごとの取り込み難易度の下限 (2026-08-30)。
  const { data: catRows } = await db
    .from("categories")
    .select("id, fflogs_min_difficulty")
    .not("fflogs_min_difficulty", "is", null);
  const minDifficultyByCategory = new Map<string, number>();
  for (const c of (catRows ?? []) as Array<{
    id: string;
    fflogs_min_difficulty: number | null;
  }>) {
    if (typeof c.fflogs_min_difficulty === "number") {
      minDifficultyByCategory.set(c.id, c.fflogs_min_difficulty);
    }
  }

  // 既存の同期台帳を読み、再取得が要るものだけに絞る。
  // C-2 (2026-10-01 監査): 台帳は 1 レポート 1 行で増え続ける。1000 行の
  // 上限で切れると古いレポートが「未同期」に見え、毎回の取得枠を食う。
  // report_code (主キー) 順でページを繰って取り切る。読めなかった分は
  // 従来どおり未同期扱い (取り直しは upsert なので壊れない)。
  const ledgerRes = await fetchAllPages(async (from, to) => {
    const { data, error } = await db
      .from("fflogs_report_syncs")
      .select(
        "report_code, ok, synced_at, session_date, category_id, zone_name, reason, fight_count",
      )
      .order("report_code", { ascending: true })
      .range(from, to);
    return { data, error };
  });
  if (ledgerRes.error) {
    console.warn("[fflogs-fights] ledger fetch failed:", ledgerRes.error.message);
    // 2026-10-06: 「既存を保つ」取り直しは台帳が読めないと保てない (前回の
    // 分類・日付・取り込み済みかが分からない) ので、取りに行かずにやめる。
    if (opts?.preserveExisting) {
      return {
        ok: false,
        reason: "同期台帳を読めなかったため取り直しを中止しました — 時間をおいてもう一度押してください",
      };
    }
  }
  const ledger = ledgerRes.rows;
  const ledgerMap = new Map<
    string,
    {
      ok: boolean;
      syncedAt: string | null;
      sessionDate: string | null;
      categoryId: string | null;
      zoneName: string | null;
      reason: string | null;
      /** 前回の取り込みで FFLogs が返した fight の数 (「新しいレポート」の判定)。 */
      fightCount: number | null;
    }
  >();
  for (const row of ledger ?? []) {
    ledgerMap.set(row.report_code as string, {
      ok: (row.ok as boolean) ?? false,
      syncedAt: (row.synced_at as string | null) ?? null,
      // 2026-10-05: 書き換え前の台帳の rawDate も `YYYY-MM-DD` として読む
      // (取り直しの判定 `isRecent` が日付を読めず、毎回取り直していた)。
      sessionDate: normalizeSessionDate(row.session_date as string | null),
      categoryId: (row.category_id as string | null) ?? null,
      zoneName: (row.zone_name as string | null) ?? null,
      reason: (row.reason as string | null) ?? null,
      fightCount:
        typeof row.fight_count === "number" ? (row.fight_count as number) : null,
    });
  }

  // 2026-09-07: 取得順の優先度。1 回の枠 (40 件 / 120 秒) を何に使うか。
  //   0 = 通常 (未同期 / 直近 / カテゴリ未確定の取り直し / URL 指定)
  //   1 = 保存形更新の後追い (フェーズ遷移・死亡イベントを持たない旧レポート)
  //   2 = 恒久失敗 (private) の再試行 — 手動同期のときだけ対象。ほぼ同じ結果に
  //       なるので最後に回す (実機: これが枠を食って後追いが進まなかった)。
  type Target = ReportRef & {
    effectiveDate: string | null;
    priority: 0 | 1 | 2;
    /** 「最後に受けた技」だけを足す取り直し (`LAST_HIT_SINCE_MS`)。 */
    lastHitsOnly?: boolean;
    /** pull の一覧の欄 (ボスの残り HP・幕間の印) だけを足す取り直し (`LIST_FILL_SINCE_MS`)。 */
    listOnly?: boolean;
    /**
     * 動画・日付ログに無く、台帳から拾った取り直し (2026-12-29)。保存済みの分類と日付を
     * 保ち、失敗の回数を必ず数える (毎晩自動で選ぶので、終わりが無いと枠を使い続ける)。
     */
    fromLedger?: boolean;
  };
  const targets: Target[] = [];
  if (opts?.onlyCodes && opts.onlyCodes.length > 0) {
    // code 指定インポート: 既知の ref (動画リンク等) があれば流用し、
    // 未知の code は素の ref として追加する (カテゴリは zone 名で解決)。
    for (const code of opts.onlyCodes) {
      const ref = refs.get(code) ?? {
        code,
        categoryId: null,
        sessionDate: null,
      };
      const prev = ledgerMap.get(code);
      targets.push({
        ...ref,
        // 貼ったコンテンツを既定のカテゴリにする (動画リンク由来があればそれを優先、
        // fight 名で別コンテンツと分かる pull は processReport 側でそちらへ)。
        // ⚠ 台帳のカテゴリ (多数決) を既定にしないこと。分類できない pull が
        // 多数派のコンテンツへ流れ込む (2026-10-06 マージ前レビュー)。取り直しで
        // 分類を保つのは `preserveExisting` の pull 単位の読み直しで行う。
        categoryId: ref.categoryId ?? opts?.importCategoryId ?? null,
        effectiveDate: ref.sessionDate ?? prev?.sessionDate ?? null,
        priority: 0,
      });
    }
  } else {
  for (const ref of refs.values()) {
    const prev = ledgerMap.get(ref.code);
    // 初回同期まで日付が分からない report もあるので、台帳の日付で補う。
    const effectiveDate = ref.sessionDate ?? prev?.sessionDate ?? null;
    const withDate = { ...ref, effectiveDate, priority: 0 as const };
    if (!prev) {
      targets.push(withDate);
      continue;
    }
    if (!prev.ok) {
      // 恒久失敗 (private) は再試行しても結果が変わらないので、明示指定が
      // 無い限りスキップして取得枠を新規レポートに回す。明示指定のときも
      // 優先度は最後 (他の取り直しを塞がない)。
      if (!isPermanentSyncFailure(prev.reason)) targets.push(withDate);
      else if (opts?.retryPermanentFailures)
        targets.push({ ...withDate, priority: 2 });
      continue;
    }
    // カテゴリ未確定の report は取り直す。ただし zone 名が既に台帳にあれば
    // 下の「オフライン再解決」で API を叩かずに埋められるので対象外にする
    // (再取得が毎回同じ report で埋まって新しい report に届かなくなるのを防ぐ)。
    if (prev.categoryId === null && (ref.categoryId !== null || !prev.zoneName)) {
      targets.push(withDate);
      continue;
    }
    // 保存形の更新前に同期したレポートは 1 回だけ取り直す (上の定数を参照)。
    if (
      prev.syncedAt !== null &&
      Date.parse(prev.syncedAt) <
        Math.max(
          DEATH_DETAIL_FORMAT_SINCE_MS,
          DETAIL_REFETCH_SINCE_MS,
          DEATH_TIME_FIX_SINCE_MS,
        )
    ) {
      targets.push({ ...withDate, priority: 1 });
      continue;
    }
    // 2026-10-05: 詳細が取れなかったレポートは、日付に関係なく取り直す
    // (上限の回数まで)。以前は 14 日を過ぎると二度と取り直さず、死亡数・
    // ワイプ原因が空のまま残った。
    if (shouldRetryMissingDetails(prev.reason)) {
      targets.push({ ...withDate, priority: 1 });
      continue;
    }
    // 直近のセッションはまだ pull が増えるので取り直す。
    if (isRecent(effectiveDate)) {
      targets.push(withDate);
      continue;
    }
    if (needsLastHitRefetch(prev, LAST_HIT_SINCE_MS)) {
      targets.push({ ...withDate, priority: 1, lastHitsOnly: true });
    } else if (needsPullListFill(prev, LIST_FILL_SINCE_MS)) {
      targets.push({ ...withDate, priority: 1, listOnly: true });
    }
  }
  // URL から取り込んだだけのレポートは候補 (動画・日付ログ) に無いので、台帳から拾う。
  for (const [code, prev] of ledgerMap) {
    if (refs.has(code) || refsRes.blocked.has(code)) continue;
    const base = { code, sessionDate: null, effectiveDate: prev.sessionDate, priority: 1 as const };
    // 2026-12-29: pull を保存できなかったものと、詳細が欠けたもの。画面に「次の同期で
    // 取り直します」と出しているのに、ここで拾っていなかったので、貼り直すまで残っていた。
    // 保存できなかった方は、取り込んだときに選んだコンテンツを既定にする (まだ 1 本も
    // 入っていないので、pull ごとの分類からは読み直せない)。
    const saveFailedBefore = !prev.ok && prev.reason === PULL_SAVE_FAILED_REASON;
    if (saveFailedBefore || (prev.ok && shouldRetryMissingDetails(prev.reason))) {
      targets.push({ ...base, categoryId: saveFailedBefore ? prev.categoryId : null, fromLedger: true });
    } else if (needsLastHitRefetch(prev, LAST_HIT_SINCE_MS)) {
      targets.push({ ...base, categoryId: null, lastHitsOnly: true });
    } else if (needsPullListFill(prev, LIST_FILL_SINCE_MS)) {
      targets.push({ ...base, categoryId: null, listOnly: true });
    }
  }
  }
  // 動画・日付ログに URL が 1 つも無いポータル (立ち上げた直後・「全 logs URL クリア」の
  // 後) でも、URL の取り込み・台帳からの取り直し・未分類の分類し直しはある。前は候補が
  // 0 件というだけで戻っていて、URL を貼っても「成功・0 件」で何も入らなかった
  // (2026-12-29)。どれも無いときだけ、下の後処理 (動画への橋渡しなど) もせずに終わる。
  const hasUnsorted = [...ledgerMap.values()].some((l) => l.ok && l.categoryId === null);
  if (refs.size === 0 && targets.length === 0 && !hasUnsorted) {
    return {
      ok: true,
      reportsKnown: 0,
      reportsFetched: 0,
      fightsUpserted: 0,
      failed: 0,
      truncated: false,
      remaining: 0,
      fetchedViaV2: 0,
      fetchedViaFallback: 0,
      reattributed: 0,
      failures: [],
      videosBridged: 0,
      notified: 0,
      videoOffsetsSeeded: 0,
      // 発見の結果はここでも返す。候補が 1 件も無いときこそ
      // 「guild ID が未設定」などの理由が要る (2026-09-07 マージ前レビュー)。
      discovered,
      discoveryNote,
      attendanceMatched: 0,
      attendanceUnresolved: 0,
      attendanceUnresolvedNames: [],
      attendanceNoNameReports: 0,
      detailsMissing: 0,
      detailsArchived: 0,
      saveFailed: 0,
    };
  }

  // 新しい日付から処理する (見たいのは直近の練習)。日付不明は最優先で
  // 拾う — 一度同期すれば日付が確定し、以後この分岐には来ない。
  targets.sort(
    (a, b) =>
      a.priority - b.priority ||
      (b.effectiveDate ?? "9999-99-99").localeCompare(
        a.effectiveDate ?? "9999-99-99",
      ),
  );
  // C-7 (2026-10-01 監査): FFLogs v2 はポイント制。残りが少なければ今回の枠を
  // 絞り (残りは台帳に未取得のまま次回へ)、ほぼ尽きていれば取りに行かない。
  const rateBudget = targets.length > 0 ? await fetchRateLimitBudget(token) : null;
  const limit = reportLimitForBudget(
    opts?.limit ?? DEFAULT_REPORT_LIMIT,
    rateBudget,
  );
  // 一覧の欄だけを足す分は、普通の取り込みの後に、別の枠で取りに行く。
  const sliced = [
    ...targets.filter((t) => !t.listOnly).slice(0, limit),
    ...targets
      .filter((t) => t.listOnly)
      .slice(0, reportLimitForBudget(LIST_FILL_REPORT_LIMIT, rateBudget)),
  ];

  let fetched = 0;
  // 2026-09-07: 取得経路の内訳。v2 (OAuth) で読めたレポートだけがフェーズ遷移 /
  // 死亡イベント (Summary table) を持てる。v1 / cookie の代替経路は fights の
  // 骨格だけなので、「フェーズ情報のある pull が増えない」理由をここで示す。
  let fetchedViaV2 = 0;
  let fetchedViaFallback = 0;
  let upserted = 0;
  // W-35 (2026-09-07): 今回の同期でレポートが入ったカテゴリ → 件数。
  // 通知の「新レポート N 件」と、ベスト更新 / 初討伐の判定対象になる。
  const newReportsByCategory = new Map<string, number>();
  let failed = 0;
  // 2026-10-05: 詳細を取れなかった pull の数 (結果に載せる)。
  let detailsMissing = 0;
  // 2026-10-06: そのうち FFLogs が保管扱いで断った pull の数 (取り直さない)。
  let detailsArchived = 0;
  // 2026-12-23: pull を保存できなかったレポートの数 (結果に載せる)。
  let saveFailed = 0;
  // W-6 (2026-09-08): 出席の自動突合。レポートごとの参加者名を集め、
  // ループの後で 1 回だけメンバーキーに解決して保存する
  // (名前はここから DB へ行かない。詳細は ./attendance-actuals.ts)。
  const attendanceReports: ReportParticipants[] = [];
  // 2026-10-06: 詳細は取れたのに参加者名が 1 つも無かったレポート。
  const attendanceNoNameCodes: string[] = [];
  const failures: Array<{ reportCode: string; reason: string }> = [];
  let truncated = targets.length > sliced.length;
  // C-7: 429 を受けたら立てる。以後のレポートは取りに行かない。
  let rateLimited = false;

  /**
   * 1 レポート分の取得と保存。並列ワーカーから呼ばれる。
   *
   * カウンタ (fetched / upserted / failed / failures) は複数ワーカーから
   * 触るが、JS は単一スレッドで `await` の境界でしか切り替わらないため
   * インクリメントの取りこぼしは起きない。
   */
  const processReport = async (
    ref: Target,
  ): Promise<void> => {
    // 処理前の台帳 (取り込み済みか・前回の分類と日付)。
    const prevLedger = ledgerMap.get(ref.code);
    // 保存済みの分類・日付・通知を変えない取り直しか。
    const preserve =
      opts?.preserveExisting === true || ref.lastHitsOnly === true || ref.fromLedger === true;
    let res = await fetchReportFights(token, ref.code);
    fetched += 1;
    // 2026-10-06: 取り直しの失敗の回数 (refetch-failed) に数えてよいのは、
    // そのレポート固有の失敗だけ (存在しない・空の応答)。通信・認証 (401)・5xx・
    // 429 のような全体の障害や、限定公開の代替経路の連鎖は数えない —
    // 障害中に押した回数でレポートが取り直しの対象から外れたままになる。
    const reportSpecificFailure =
      !res.ok && res.reportSpecific === true && !PERMISSION_ERROR_RE.test(res.reason);
    // C-7: レート制限 (429)。このレポートは台帳に書かず (次回に取り直す)、
    // 今回の同期はここで打ち切る。以前は残りのレポートも引き続けて全部 429 に
    // していた。
    if (!res.ok && res.rateLimited) {
      fetched -= 1;
      rateLimited = true;
      truncated = true;
      return;
    }
    // PT 指標 (Summary table) は v2 token で読めたレポートだけ取りに行く。
    // v1 / cookie fallback で取れたレポート (権限なし) は table も読めない
    // ので、無駄な 1 往復と権限エラーの warn を出さないためのフラグ。
    const fromV2 = res.ok;
    if (fromV2) fetchedViaV2 += 1;
    // permission エラー時は unlisted / private 向けの fallback チェーンを
    // 試し、**全経路の結果を reason に刻む** (2026-08-28: 「取得不可」の
    // 実機報告で、v1 が未設定スキップなのか試行失敗なのか切り分けられ
    // なかったため。次の報告で原因が一意に定まるようにする)。
    let failureReason = res.ok ? null : res.reason;
    if (!res.ok && PERMISSION_ERROR_RE.test(res.reason)) {
      // C-1 (2026-10-01): 期限を過ぎていたら v1 / cookie の fallback 連鎖
      // (最大 20s + 25s) を始めない。台帳にも書かず、取らなかった扱いで
      // 次回の同期に回す (`remaining` が正しく数えられるよう fetched も戻す)。
      if (Date.now() > deadlineAtMs) {
        fetched -= 1;
        truncated = true;
        return;
      }
      const attempts: string[] = ["v2: 権限なし"];
      // unlisted: v1 API は code 直指定なら読める (xivanalysis と同じ経路)。
      const viaV1 = await fetchReportFightsViaV1(ref.code);
      if (viaV1.ok) {
        res = viaV1;
      } else {
        attempts.push(`v1: ${viaV1.reason}`);
        // private: session cookie があれば内部 JSON で再試行する。
        if (sessionCookie) {
          const viaCookie = await fetchReportFightsViaCookie(
            sessionCookie,
            ref.code,
          );
          if (viaCookie.ok) res = viaCookie;
          else attempts.push(`cookie: ${viaCookie.reason}`);
        } else {
          attempts.push("cookie: 未登録");
        }
      }
      if (!res.ok) {
        // v1 が「does not exist or is private」を返したら private 確定
        // (unlisted なら v1 は 200 を返す)。原因不明時のみチェーンを羅列する。
        const v1Attempt = attempts.find((a) => a.startsWith("v1: "));
        failureReason =
          v1Attempt && V1_PRIVATE_ERROR_RE.test(v1Attempt)
            ? CONFIRMED_PRIVATE_REASON
            : PERMISSION_CHAIN_PREFIX + attempts.join(" / ");
      }
    }
    if (res.ok && !fromV2) fetchedViaFallback += 1;
    // 2026-12-29: pull の一覧の欄 (ボスの残り HP・幕間の印) だけを足す取り直し。
    if (ref.listOnly) {
      const filled = res.ok
        ? await fillPullList(db, ref.code, res.fights, fromV2)
        : { ok: false as const, reason: failureReason ?? res.reason };
      if (!filled.ok) {
        failed += 1;
        if (failures.length < 10) {
          failures.push({ reportCode: ref.code, reason: filled.reason.slice(0, 200) });
        }
      }
      // 足せたか、もう読めないと分かった (消された・非公開になった) ら、台帳の時刻だけを
      // 進めて次から選ばない。一時的な失敗は時刻を進めず (次の同期でもう一度)、回数を
      // 書ける行には回数を残す。ほかの印 (保管扱いなど) と ok は、どの場合も変えない。
      const settled =
        filled.ok ||
        (!res.ok && (reportSpecificFailure || failureReason === CONFIRMED_PRIVATE_REASON));
      const mark = settled ? null : nextRefetchFailedReason(prevLedger?.reason);
      if (settled || mark) {
        await db
          .from("fflogs_report_syncs")
          .update(settled ? { synced_at: new Date().toISOString() } : { reason: mark })
          .eq("report_code", ref.code);
      }
      return;
    }
    if (!res.ok) {
      failed += 1;
      const savedReason = (failureReason ?? res.reason).slice(0, 300);
      if (failures.length < 10) {
        failures.push({ reportCode: ref.code, reason: savedReason });
      }
      // 2026-10-06: 「既存を保つ」取り直しでは、一時的な失敗 (5xx・タイムアウト)
      // で台帳を書き換えない。書き換えると、以後の取り直しからも外れていた
      // (マージ前レビュー)。書くのは **private が確定した** ときだけ (後から
      // private にされた等。書かないと取り直しのたびに選ばれ続ける)。
      // ⚠ `isPermanentSyncFailure` では判定しない — v2 が権限エラーで v1 が
      // タイムアウト・5xx だっただけの「非公開の可能性」(試行の羅列) も恒久扱い
      // になり、v1 で読めていた限定公開のレポートが非公開の失敗に化ける。
      // 2026-12-29: 台帳から拾った「保存できなかった」行は、レポートそのものが
      // 読めなくなっていたら (消された等) その理由に書き換える (毎晩選ばれ続けない)。
      const gone = ref.fromLedger === true && !prevLedger?.ok && reportSpecificFailure;
      if (preserve && savedReason !== CONFIRMED_PRIVATE_REASON && !gone) {
        // 台帳に残らないので、runtime logs には残す (理由は画面にも返る)。
        console.warn(
          "[fflogs-fights] refetch failed (ledger kept):",
          ref.code,
          savedReason,
        );
        // 2026-10-06: 取り込み済み (ok) の行には失敗の回数だけを残す (ok・日付・
        // 分類は変えない)。回数の多いものは次の取り直しで後回しにし、3 回で
        // 外す (削除済みなどで毎回選ばれて枠を使っていた)。他の印は上書きしない。
        // 2026-12-24: 夜の同期が自動で選ぶ取り直しは、どの失敗も数える (数えないと、
        // 読めないレポートが毎晩選ばれ続ける)。
        if (prevLedger?.ok && (reportSpecificFailure || ref.lastHitsOnly || ref.fromLedger)) {
          const mark = ref.fromLedger
            ? detailsMissingReason(parseDetailsMissing(prevLedger.reason)?.missing ?? 0, prevLedger.reason)
            : nextRefetchFailedReason(prevLedger.reason);
          if (mark) {
            await db
              .from("fflogs_report_syncs")
              .update({ reason: mark })
              .eq("report_code", ref.code);
          }
        }
        return;
      }
      await db.from("fflogs_report_syncs").upsert(
        {
          report_code: ref.code,
          // 2026-10-06: 分かっているカテゴリと日付を null で潰さない。
          category_id: ref.categoryId ?? prevLedger?.categoryId ?? null,
          session_date: ref.sessionDate ?? prevLedger?.sessionDate ?? null,
          ok: false,
          reason: savedReason,
          synced_at: new Date().toISOString(),
        },
        { onConflict: "report_code" },
      );
      return;
    }

    // zone ID / 内容分類だけで決まるカテゴリ (動画リンクは含めない)。
    // 混在レポートで「個別に判定できない fight」の帰属先に使う。
    const zoneCategoryId = resolveCategory(
      categories,
      res.zoneId,
      res.zoneName,
      res.title,
    );
    // 動画リンクで決まらなかった場合は zone ID / 内容分類で解決する。
    const reportCategoryId = ref.categoryId ?? zoneCategoryId;
    // 2026-10-06: 「既存を保つ」取り直しでは、保存済みの pull のカテゴリを
    // そのまま使う (URL 取り込みで選んだコンテンツ・手動の割り当てを消さない)。
    // **未分類 (null) もそのまま** — 分類し直すと多数派のコンテンツへ流れ込む。
    // 読めなければ今回は書かない — 分類を壊すより取り直さない方がよい。
    // 台帳が ok でなくても (一時的な失敗で ok=false になっていた等) 保存済みの
    // pull は保つので、台帳の状態には依存させない。
    const keepExisting = preserve;
    const existingCategoryOf = new Map<number, string | null>();
    if (keepExisting) {
      const { data: existingRows, error: existingError } = await db
        .from("fflogs_fights")
        .select("fight_id, category_id")
        .eq("report_code", ref.code);
      if (existingError) {
        failed += 1;
        if (failures.length < 10) {
          failures.push({
            reportCode: ref.code,
            reason: `保存済みの pull を読めませんでした: ${existingError.message}`.slice(0, 200),
          });
        }
        return;
      }
      for (const r of (existingRows ?? []) as Array<{
        fight_id: number;
        category_id: string | null;
      }>) {
        existingCategoryOf.set(Number(r.fight_id), r.category_id ?? null);
      }
    }
    // 2026-09-06: fight ごとのカテゴリ。拡張をまたいだ絶は "Ultimates (Legacy)"
    // という 1 つの zone にまとめられ、レポート単位では何の絶か決められない
    // (実機: 絶オメガの 2024-07 以降が出ない)。fight の encounter 名
    // ("The Omega Protocol" 等) で決め、決まらなければレポート単位に戻す。
    const categoryOf = new Map<number, string | null>(
      res.fights.map((f) => [
        f.id,
        existingCategoryOf.has(f.id)
          ? (existingCategoryOf.get(f.id) ?? null)
          : resolveFightCategory(categories, f.name, reportCategoryId, {
              encounterId: f.encounterID ?? null,
              zoneName: res.zoneName,
              zoneCategoryId,
            }),
      ]),
    );
    // 台帳の代表カテゴリ (動画への橋渡し / 未確定判定に使う) は fight の最多。
    // 「既存を保つ」取り直しでは台帳の値を優先する。
    const categoryId =
      (keepExisting ? prevLedger?.categoryId : null) ??
      consensusCategory([...categoryOf.values()]) ??
      reportCategoryId;
    const sessionDate =
      (ref.lastHitsOnly ? prevLedger?.sessionDate : null) ??
      ref.sessionDate ??
      (keepExisting ? prevLedger?.sessionDate : null) ??
      jstYmdString(new Date(res.startMs));

    // 2026-08-30: カテゴリごとの取り込み難易度フィルタ。FFLogs の
    // difficulty はコンテンツ種別で値が変わり公開された対応表が無いため、
    // **観測値ベース** (画面に出した実データから admin が下限を決める)。
    // 未設定 (null) のカテゴリは従来どおり全て取り込む。fight ごとの
    // カテゴリで判定する (2026-09-06)。
    const acceptedFights = res.fights.filter((f) => {
      const cid = categoryOf.get(f.id) ?? null;
      const minDifficulty =
        cid !== null ? (minDifficultyByCategory.get(cid) ?? null) : null;
      return (
        minDifficulty === null ||
        typeof f.difficulty !== "number" ||
        f.difficulty >= minDifficulty
      );
    });

    // 2026-10-05: 詳細を取れなかった pull の数 (v2 で読めたレポートだけ。代替経路は
    // そもそも詳細を取らない)。台帳の印と結果に使う。
    let missingDetails = 0;
    // 2026-10-06: FFLogs が保管扱いで詳細を断ったか (台帳の印を分ける)。
    let detailsArchivedHere = false;
    // 2026-10-06: 詳細を途中のバッチで打ち切ったか (出席を記録しない判定)。
    let detailsTruncatedHere = false;
    // 2026-12-24: 「最後に受けた技」を最後まで読めたか (取り直しを済みにする判定)。
    let lastHitsDoneHere = true;
    // 2026-12-23: pull の保存に 1 つでも失敗したか (台帳を「済み」にしない)。
    let saveFailedHere = false;
    if (acceptedFights.length > 0) {
      // 2026-09-03: pull ごとの PT 合計 DPS / 死亡数。best-effort で、
      // 取れなかった pull は列を **payload に含めない** (upsert は payload
      // にある列しか更新しないので、前回の同期で入った値を null で潰さない)。
      const fetchedDetails = fromV2
        ? await fetchFightDetails(token, ref.code, acceptedFights, deadlineAtMs)
        : {
            details: new Map<number, FightDetail>(),
            archived: false,
            truncated: false,
            lastHitsDone: true,
          };
      const details = fetchedDetails.details;
      detailsArchivedHere = fetchedDetails.archived;
      detailsTruncatedHere = fetchedDetails.truncated;
      lastHitsDoneHere = fetchedDetails.lastHitsDone;
      await keepSavedDeathInfo(db, ref.code, details, lastHitsDoneHere);
      const reportStartMs = res.startMs;
      // 2026-09-06 W-2: フェーズ遷移はクエリに含められた時だけ列を送る。
      // PostgREST の一括 upsert は全行で同じキー集合を要求するので、
      // 「含めるか」はレポート単位で決める (同じクエリで取れた fights)。
      const hasPhases = acceptedFights.some((f) => f.phaseTransitions !== undefined);
      // 2026-12-29: ボスの残り HP も同じ (1 本も取れていなければ、保存してある値を残す)。
      const hasBoss = acceptedFights.some((f) => typeof f.bossPercentage === "number");
      const hasIntermissions = acceptedFights.some((f) => Array.isArray(f.intermissions));
      const baseRow = (f: FightPayload) => ({
        report_code: ref.code,
        fight_id: f.id,
        category_id: categoryOf.get(f.id) ?? null,
        session_date: sessionDate,
        name: f.name ?? null,
        kill: f.kill === true,
        fight_percentage:
          typeof f.fightPercentage === "number" ? f.fightPercentage : null,
        ...(hasBoss
          ? { boss_percentage: typeof f.bossPercentage === "number" ? f.bossPercentage : null }
          : {}),
        // 番号と幕間の印は必ず組で書く (片方だけ古い値が残ると、別のフェーズに読める)。
        ...storedLastPhase(f, f.intermissions ?? null),
        ...(hasIntermissions ? { phase_intermissions: f.intermissions ?? null } : {}),
        difficulty: typeof f.difficulty === "number" ? f.difficulty : null,
        encounter_id: typeof f.encounterID === "number" ? f.encounterID : null,
        // FFLogs の fight.startTime は report 開始からの相対 ms。絶対時刻に直す。
        start_ms: reportStartMs + f.startTime,
        end_ms: reportStartMs + f.endTime,
        report_start_ms: reportStartMs,
        ...(hasPhases
          ? {
              phase_transitions: normalizePhaseTransitions(
                f.phaseTransitions ?? null,
                f.startTime,
                f.endTime,
              ) as StoredPhaseTransition[] | null,
            }
          : {}),
      });
      const detailedRows = acceptedFights
        .filter((f) => details.has(f.id))
        .map((f) => {
          const d = details.get(f.id)!;
          return {
            ...baseRow(f),
            party_dps: d.partyDps,
            deaths: d.deaths,
            death_events: d.deathEvents,
          };
        });
      const plainRows = acceptedFights
        .filter((f) => !details.has(f.id))
        .map(baseRow);
      if (fromV2) {
        missingDetails = plainRows.length;
        if (detailsArchivedHere) detailsArchived += missingDetails;
        else detailsMissing += missingDetails;
      }
      // W-6 (2026-09-08): このレポートに映っていた人を pull 数で数える。
      // `players` は DB へ行かない (FightDetail の docstring 参照)。
      // 2026-10-06: 詳細を途中で打ち切ったレポートは記録しない。出席の行は
      // (レポート, 人) で上書きするので、途中までの pull 数で既存の正しい
      // 行を小さく書き換え、全部に出た人に「ごく一部しか映っていない」の
      // ズレが付いていた (マージ前レビュー)。台帳の details-missing の印で
      // 次の同期・取り直しが全部取れたときに記録される。
      // 2026-12-24: 「最後に受けた技」だけを足す取り直しでは、出席に触らない。
      if (details.size > 0 && !detailsTruncatedHere && !ref.lastHitsOnly) {
        const pullsByName = new Map<string, number>();
        for (const d of details.values()) {
          for (const name of d.players ?? []) {
            pullsByName.set(name, (pullsByName.get(name) ?? 0) + 1);
          }
        }
        if (pullsByName.size > 0) {
          attendanceReports.push({
            reportCode: ref.code,
            sessionDate,
            participants: [...pullsByName.entries()].map(([name, pulls]) => ({
              name,
              pulls,
            })),
          });
        } else {
          // 2026-10-06: 以前はここで黙って何もしなかったため、突合が 0 件の
          // ときに「名前を読めていない」のか「対応表に無い」のかを画面で
          // 分けられなかった (実機: 出席サマリーが 0 日のまま原因が分からない)。
          attendanceNoNameCodes.push(ref.code);
        }
      }
      let upsertOk = false;
      for (const rows of [detailedRows, plainRows]) {
        if (rows.length === 0) continue;
        const { error } = await db
          .from("fflogs_fights")
          .upsert(rows, { onConflict: "report_code,fight_id" });
        if (error) {
          failed += 1;
          saveFailedHere = true;
          console.warn("[fflogs-fights] upsert failed:", error.message);
          // 2026-10-05: 画面の「理由は下に表示」に出す (以前は件数だけで理由が無かった)。
          failures.push({ reportCode: ref.code, reason: `pull の保存に失敗: ${error.message}`.slice(0, 200) });
        } else {
          upserted += rows.length;
          upsertOk = true;
        }
      }
      // W-35: このレポートが入ったカテゴリを覚えておく (通知の対象)。
      // 1 レポートに複数コンテンツが混ざることがあるので fight 単位の
      // カテゴリを集める。件数はレポート数なので Set で重複を除く。
      //
      // 2026-10-06: 「新しいレポート」に数えるのは、まだ pull を取り込めて
      // いなかったレポートだけ。以前は取り直しも数えていたため、直近 14 日の
      // レポートを毎回取り直す日次の同期で、新しいものが無くても「新しい
      // レポート N 件」を投稿し得た (出席の突合の取り直しでまとめて取り直すと、
      // それが大量に出る)。カテゴリ自体は 0 件でも map に載せる — ベスト更新 /
      // 初討伐の判定は map にあるカテゴリだけを見るので、取り直しで増えた
      // pull の更新を落とさない。
      if (upsertOk) {
        // 取り込み済みかどうかは台帳の fight 数で見る (`NOT NULL DEFAULT 0`)。
        // ok / 失敗では見ない — 取り込み済みのレポートが一時的な失敗で
        // ok=false に書き換わっても fight 数は残るので、次に成功したときに
        // 「新しい」と数え直さない。失敗しかしていない・pull 0 件で取り込んだ
        // (アップロードの途中で先に同期した等) レポートは 0 なので新しい。
        // 「既存を保つ」取り直しでは、保存済みの pull があれば新しくない
        // (台帳の行が無い・読めなかったレポートでも数えない)。
        // 2026-12-23: 一部しか保存できなかった回は数えない (次に全部入った回に数える)。
        const isNewReport =
          !saveFailedHere &&
          (prevLedger?.fightCount ?? 0) === 0 &&
          existingCategoryOf.size === 0;
        // 「既存を保つ」取り直しでは、**新しく出た pull** のカテゴリだけを
        // 通知の判定に渡す。保存済みの pull しか無いカテゴリを渡すと、通知の
        // 記録が無い古いコンテンツ (前の tier 等) について、何か月も前の
        // 討伐が「初討伐」として投稿されてしまう (取り消せない。マージ前レビュー)。
        const touched = new Set<string>();
        for (const f of acceptedFights) {
          if (keepExisting && existingCategoryOf.has(f.id)) continue;
          const cid = categoryOf.get(f.id) ?? null;
          if (cid !== null) touched.add(cid);
        }
        for (const cid of touched) {
          newReportsByCategory.set(
            cid,
            (newReportsByCategory.get(cid) ?? 0) + (isNewReport ? 1 : 0),
          );
        }
      }
    }

    // 2026-12-23: pull を保存できなかったレポートは「済み」にしない。以前は保存に
    // 失敗しても ok で台帳に載り、14 日より前の練習は二度と取り直さなかった (その
    // 夜の pull が、理由の分からないまま欠けていた)。失敗の印なら、日付に関係なく
    // 次の同期で取り直す。fight_count は書かない (「新しいレポート」の判定に使う)。
    // 理由に DB のエラー文は入れない — "permission denied" のような文が、恒久の
    // 失敗 (非公開) の判定に当たると、取り直しの対象から外れてしまう。
    if (saveFailedHere) {
      saveFailed += 1;
      // 「既存を保つ」取り直しで前から済みの行は、一時的な失敗で書き換えない。
      if (preserve && prevLedger?.ok) return;
      await db.from("fflogs_report_syncs").upsert(
        {
          report_code: ref.code,
          category_id: categoryId,
          session_date: sessionDate,
          ok: false,
          reason: PULL_SAVE_FAILED_REASON,
          synced_at: new Date().toISOString(),
        },
        { onConflict: "report_code" },
      );
      return;
    }

    // 2026-12-24: 「最後に受けた技」だけを足す取り直しは、最後まで読めたときだけ
    // 済みにする (台帳の時刻を進めない = 次の同期でもう一度選ばれる)。時間切れは
    // そのレポートのせいではないので、失敗の回数に数えない。詳細が一部でも欠けたら
    // ここで止める (下の details-missing の印を付けると、次の同期で普通の取り直しに
    // 回り、分類や出席まで変わる)。
    if (
      ref.lastHitsOnly &&
      !detailsArchivedHere &&
      (missingDetails > 0 || !lastHitsDoneHere)
    ) {
      const mark =
        Date.now() <= deadlineAtMs ? nextRefetchFailedReason(prevLedger?.reason) : null;
      if (mark) {
        await db
          .from("fflogs_report_syncs")
          .update({ reason: mark })
          .eq("report_code", ref.code);
      }
      return;
    }

    await db.from("fflogs_report_syncs").upsert(
      {
        report_code: ref.code,
        category_id: categoryId,
        session_date: sessionDate,
        title: res.title?.slice(0, 300) ?? null,
        zone_id: res.zoneId,
        zone_name: res.zoneName?.slice(0, 200) ?? null,
        report_start_ms: res.startMs,
        fight_count: res.fights.length,
        ok: true,
        // 2026-10-05: 詳細を取れなかった pull があれば印を付ける (次の同期で取り直す)。
        // 2026-10-06: FFLogs が保管扱いで断ったときは取り直さない印にする。
        // 2026-10-06: 代替経路 (v1 / cookie) で読めたレポートには印を付ける
        // (参加者名を取れないので、出席の突合の取り直しの対象から外す)。
        reason: fromV2
          ? detailsLedgerReason(
              missingDetails,
              ledgerMap.get(ref.code)?.reason,
              detailsArchivedHere,
            )
          : VIA_FALLBACK_MARK,
        synced_at: new Date().toISOString(),
      },
      { onConflict: "report_code" },
    );
  };

  // 2026-09-04: レポート取得を有限並列にする (実機報告「同期時にラグを
  // 感じる」)。旧実装は完全直列で、1 レポートあたり最大 20 秒のタイムアウトが
  // そのまま積み上がり、40 件の枠を使い切る前に時間予算 (120 秒) で
  // 打ち切られていた。取得はほぼネットワーク待ちなので、並列度を上げた分だけ
  // 実時間が縮む。
  //
  // 並列度を 3 に留めるのは FFLogs 側への配慮。v2 API はポイント制の
  // 時間あたり上限なので同時実行数を上げても消費ポイントの総量は変わらないが、
  // 瞬間的なバーストは避ける。時間予算の判定は各ワーカーが次のレポートを
  // 取り出す前に行うので、打ち切りの挙動は直列版と同じ。
  let cursor = 0;
  const runWorker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= sliced.length) return;
      if (rateLimited) {
        truncated = true;
        return;
      }
      // 時間予算の判定は「まだ処理していないレポートが残っている」ときだけ
      // truncated を立てる。全件を処理し終えた直後に予算を超えていても、
      // 取り残しは無いので打ち切り扱いにしない (旧実装は最後の 1 件の
      // 直後で常に truncated=true になり得て、設定画面に「時間切れ」と出ていた)。
      if (Date.now() > deadlineAtMs) {
        truncated = true;
        return;
      }
      await processReport(sliced[index]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(REPORT_CONCURRENCY, sliced.length) }, () =>
      runWorker(),
    ),
  );

  // ---- オフライン再解決 + 掃除 (FFLogs を叩かない後処理) ----------------
  //
  // (a) 台帳にありながら category_id が NULL の report を、保存済みの
  //     zone 名 / タイトルで再分類する。動画リンクが後から付いた場合や、
  //     カテゴリの `fflogs_match_keywords` を後から設定した場合に、次の同期で
  //     ここが埋まる (再取得は不要)。fights 側の category_id も追随させる。
  // (b) Trash Fight (encounter_id = 0 / NULL) の既存行を削除する。取り込み側の
  //     フィルタ追加 (2026-08-28) より前に入ったゴミの掃除。
  let reattributed = 0;
  try {
    const { data: orphans } = await db
      .from("fflogs_report_syncs")
      .select("report_code, title, zone_name")
      .is("category_id", null)
      .eq("ok", true);
    for (const row of orphans ?? []) {
      const code = row.report_code as string;
      const zoneCid = resolveCategory(
        categories,
        null,
        (row.zone_name as string | null) ?? null,
        (row.title as string | null) ?? null,
      );
      const reportCid = zoneCid ?? refs.get(code)?.categoryId ?? null;
      // 2026-09-06: レポート単位で決まらなくても、保存済みの fight 名
      // (encounter 名) から fight ごとに決める (Ultimates (Legacy) 対応)。
      // 取得し直さずに済むので、既に台帳にある未確定レポートがこの経路で
      // 練習ログに出るようになる。
      const { data: fightRows } = await db
        .from("fflogs_fights")
        .select("fight_id, name, encounter_id")
        .eq("report_code", code)
        .is("category_id", null);
      const byCategory = new Map<string, number[]>();
      for (const fr of fightRows ?? []) {
        const cid = resolveFightCategory(
          categories,
          (fr.name as string | null) ?? null,
          reportCid,
          {
            encounterId:
              typeof fr.encounter_id === "number" ? fr.encounter_id : null,
            zoneName: (row.zone_name as string | null) ?? null,
            zoneCategoryId: zoneCid,
          },
        );
        if (!cid) continue;
        const list = byCategory.get(cid) ?? [];
        list.push(fr.fight_id as number);
        byCategory.set(cid, list);
      }
      const ledgerCid =
        consensusCategory(
          [...byCategory.entries()].flatMap(([cid, ids]) => ids.map(() => cid)),
        ) ?? reportCid;
      if (!ledgerCid) continue;
      await db
        .from("fflogs_report_syncs")
        .update({ category_id: ledgerCid })
        .eq("report_code", code);
      for (const [cid, ids] of byCategory) {
        await db
          .from("fflogs_fights")
          .update({ category_id: cid })
          .eq("report_code", code)
          .in("fight_id", ids);
      }
      reattributed += 1;
    }
  } catch (e) {
    console.warn("[fflogs-fights] re-attribution failed:", e);
  }

  try {
    await db.from("fflogs_fights").delete().eq("encounter_id", 0);
    await db.from("fflogs_fights").delete().is("encounter_id", null);
  } catch (e) {
    console.warn("[fflogs-fights] trash cleanup failed:", e);
  }

  // (b') 2026-12-14 監査 RH-1: ミス注釈のコンテンツを、pull のいまの
  //      コンテンツに合わせ直す。上の取り込み (決め直し) と (a) で pull の
  //      コンテンツが変わっても、注釈は書いた時点の値のままだった。レポートを
  //      指定せずに呼ぶので、この直しより前にずれた注釈もここで合う。注釈が
  //      0 件なら読み取り 1 本で終わる。投げない (失敗は warn に出る)。
  await realignPullNoteCategories();

  // (c) 取り込んだレポート → 同日動画への logs_url 橋渡し (2026-08-28)。
  //     URL インポートで入れたレポートは既存の auto-linker (一覧ベース) を
  //     通らないため、動画カードの FFLogs / Analysis バッジが付かなかった。
  //     台帳の全 ok レポートを対象に、**同じ JST 日付 + 同じカテゴリ** の
  //     logs_url 未設定動画へ URL を設定する (既存リンクは上書きしない、
  //     source='manual' なので auto wipe にも消されない = 冪等)。
  let videosBridged = 0;
  try {
    videosBridged = await bridgeSyncedReportsToVideos(db);
  } catch (e) {
    console.warn("[fflogs-fights] video bridge failed:", e);
  }

  // (d) Logs に紐づいた動画を、動画オフセット行として自動登録する
  //     (2026-08-30 実機要望)。秒数は人が後から入れる前提で 0 にするが、
  //     2026-10-02 からはタイトルに録画開始の時刻がある動画だけ秒数も
  //     入れる (`offsetsFromRecordingTitles`)。
  //     既存行 (人が入力済み) は絶対に上書きしない。
  let videoOffsetsSeeded = 0;
  try {
    videoOffsetsSeeded = await seedReportVideosFromLinks(db);
  } catch (e) {
    console.warn("[fflogs-fights] report video seed failed:", e);
  }

  // (e) W-35 (2026-09-07): 新レポート / ベスト更新 / 初討伐を Discord に
  //     流す。**全部既定 OFF** で、設定が全 OFF なら DB も Discord も
  //     触らない。通知は同期の付随処理なので、失敗しても同期は成功扱い
  //     にする (throw させない)。
  let notified = 0;
  try {
    const res = await notifyLogsEvents({
      newReportsByCategory,
      baseUrl: process.env.NEXT_PUBLIC_SITE_URL ?? null,
    });
    notified = res.posted;
    if (res.reason) {
      console.warn("[fflogs-fights] logs notify partial:", res.reason);
    }
  } catch (e) {
    console.warn("[fflogs-fights] logs notify failed:", e);
  }

  // (f) W-6 (2026-09-08): 出席の自動突合。参加者名をメンバーキーに解決して
  //     保存する。同期本体は成功しているので、ここが落ちても同期は成功扱い。
  const attendance = await recordAttendanceActuals(attendanceReports);
  if (attendanceNoNameCodes.length > 0) {
    console.warn(
      `[fflogs-fights] 詳細はあるのに参加者名が 0 件のレポート ${attendanceNoNameCodes.length} 件: ` +
        attendanceNoNameCodes.slice(0, 5).join(", "),
    );
  }

  return {
    ok: true,
    notified,
    videoOffsetsSeeded,
    attendanceMatched: attendance.matched,
    attendanceUnresolved: attendance.unresolved,
    attendanceUnresolvedNames: attendance.unresolvedNames,
    attendanceNoNameReports: attendanceNoNameCodes.length,
    discovered,
    discoveryNote,
    reportsKnown: refs.size,
    reportsFetched: fetched,
    fightsUpserted: upserted,
    failed,
    truncated,
    // 取りに行った件数 (fetched) を全候補から引く = 枠に入らなかった件数。
    remaining: Math.max(0, targets.length - fetched),
    rateLimited,
    pointsRemainingRatio: remainingRatio(rateBudget),
    fetchedViaV2,
    fetchedViaFallback,
    reattributed,
    failures,
    videosBridged,
    detailsMissing,
    detailsArchived,
    saveFailed,
  };
}

/**
 * 台帳 (fflogs_report_syncs) の ok レポートを、同日 (JST) + 同カテゴリの
 * logs_url 未設定動画へ橋渡しする。
 *
 * 同日判定は TOP / 手動橋渡し (session-logs-video-bridge.ts) と同じ
 * `resolveVideoJstYmd` (タイトル日付優先 → posted_at fallback)。手動橋渡しと
 * 違いカテゴリ一致も要求する — 台帳にはカテゴリが付いているので、同日に
 * 別コンテンツの動画があっても誤リンクしない。
 * export はテストからの直接検証用 (ページ / action からは使わない)。
 */
export async function bridgeSyncedReportsToVideos(db: Db): Promise<number> {
  // RD-4 (2026-12-08 監査): どちらも順序なしの 1 回読みで、1000 行を超えると
  // 黙って切れていた (auto の wipe 直後は logs_url の無い動画 = ほぼ全動画、
  // 台帳も 1 レポート 1 行で増え続ける)。失敗も見ていなかった。一意な順序で
  // ページを繰って取り切り、読めなければ投げる (呼び出し側が warn して次へ)。
  const [videosRes, reportsRes] = await Promise.all([
    fetchAllPages(async (from, to) => {
      const { data, error } = await db
        .from("category_links")
        .select("id, title, posted_at, category_id")
        .eq("kind", "video")
        .is("logs_url", null)
        .order("id", { ascending: true })
        .range(from, to);
      return { data, error };
    }),
    fetchAllPages(async (from, to) => {
      const { data, error } = await db
        .from("fflogs_report_syncs")
        .select("report_code, category_id, report_start_ms")
        .eq("ok", true)
        .not("category_id", "is", null)
        .not("report_start_ms", "is", null)
        .order("report_code", { ascending: true })
        .range(from, to);
      return { data, error };
    }),
  ]);
  const readErr = videosRes.error ?? reportsRes.error;
  if (readErr) throw new Error(`bridge read failed: ${readErr.message}`);

  // 日付キー + カテゴリ → 動画 id[] の索引を作る (クエリは上の 2 本だけ)。
  const videoIndex = new Map<string, string[]>();
  for (const v of videosRes.rows) {
    const ymd = resolveVideoJstYmd(
      (v.title as string) ?? "",
      (v.posted_at as string | null) ?? null,
    );
    if (!ymd) continue;
    const key = `${jstYmdKey(ymd)}:${v.category_id as string}`;
    let list = videoIndex.get(key);
    if (!list) {
      list = [];
      videoIndex.set(key, list);
    }
    list.push(v.id as string);
  }
  if (videoIndex.size === 0) return 0;

  let updated = 0;
  for (const r of reportsRes.rows) {
    const startMs = Number(r.report_start_ms);
    if (!Number.isFinite(startMs)) continue;
    const key = `${jstYmdKey(toJstYmd(startMs))}:${r.category_id as string}`;
    const ids = videoIndex.get(key);
    if (!ids || ids.length === 0) continue;
    const { data: rows, error } = await db
      .from("category_links")
      .update({
        logs_url: buildFflogsReportUrl(r.report_code as string),
        logs_url_source: "manual",
      })
      .in("id", ids)
      // 取得と更新の間に別リンクが入った場合の lost-update 防止再ガード。
      .is("logs_url", null)
      .select("id");
    if (error) {
      console.warn("[fflogs-fights] bridge update failed:", error.message);
      continue;
    }
    updated += rows?.length ?? 0;
    // 同キーの動画は設定済みになったので索引から除去 (同日同カテゴリに
    // 複数レポートがある場合、最初のレポートが勝つ)。
    videoIndex.delete(key);
  }
  return updated;
}

function isRecent(date: string | null): boolean {
  if (!date) return true; // 日付不明は毎回取り直す (件数は少ない)
  const t = Date.parse(`${date}T00:00:00${APP_UTC_OFFSET_ISO}`);
  if (!Number.isFinite(t)) return true;
  return Date.now() - t < REFRESH_WINDOW_DAYS * 24 * 60 * 60 * 1000;
}

type Db =
  | Awaited<ReturnType<typeof createClient>>
  | ReturnType<typeof createSupabaseServiceRoleClient>;

/**
 * portal が既に知っている report URL を集めて code に正規化する。
 * 新しいマッチングはしない (§ 冒頭のコメント参照)。
 */
async function collectReportRefs(
  db: Db,
): Promise<{ refs: Map<string, ReportRef>; blocked: Set<string>; error: string | null }> {
  const out = new Map<string, ReportRef>();
  // 2026-08-30: 誤取り込みで除外したレポートは候補から外す。動画リンクや
  // 日付ログから参照され続けるため、ここで弾かないと毎回復活する。
  // RD-4 (2026-12-08 監査): 読み取りの失敗を見ていなかった (除外リストが
  // 読めないと除外したレポートが復活する)。4 つとも一意な順序でページを
  // 繰って取り切り、失敗したら呼び出し側に返す。
  const [blocked, links, pastLogs, nativeLogs] = await Promise.all([
    fetchAllPages(async (from, to) => {
      const { data, error } = await db
        .from("fflogs_report_blocklist")
        .select("report_code")
        .order("report_code", { ascending: true })
        .range(from, to);
      return { data: data as Array<{ report_code: string }> | null, error };
    }),
    fetchAllPages(async (from, to) => {
      const { data, error } = await db
        .from("category_links")
        .select("id, category_id, logs_url")
        .eq("kind", "video")
        .not("logs_url", "is", null)
        .order("id", { ascending: true })
        .range(from, to);
      return {
        data: data as Array<{ category_id: string; logs_url: string | null }> | null,
        error,
      };
    }),
    fetchAllPages(async (from, to) => {
      const { data, error } = await db
        .from("schedule_past_session_logs")
        .select("id, url, raw_date")
        .order("id", { ascending: true })
        .range(from, to);
      return {
        data: data as Array<{ url: string | null; raw_date: string | null }> | null,
        error,
      };
    }),
    fetchAllPages(async (from, to) => {
      const { data, error } = await db
        .from("native_schedule_session_logs")
        .select("id, url, native_schedule_sessions!inner(raw_date)")
        .order("id", { ascending: true })
        .range(from, to);
      return {
        data: data as Array<{
          url: string | null;
          native_schedule_sessions:
            | { raw_date: string | null }
            | { raw_date: string | null }[]
            | null;
        }> | null,
        error,
      };
    }),
  ]);
  const readErr =
    blocked.error ?? links.error ?? pastLogs.error ?? nativeLogs.error;
  const blockedCodes = new Set(blocked.rows.map((r) => r.report_code));
  if (readErr) return { refs: out, error: readErr.message, blocked: blockedCodes };
  const put = (
    url: string | null,
    categoryId: string | null,
    sessionDate: string | null,
  ) => {
    const code = parseFflogsReportCode(url);
    if (!code || blockedCodes.has(code)) return;
    const prev = out.get(code);
    if (prev) {
      // 情報は足し算 (video リンクから category、セッションから日付)。
      prev.categoryId ??= categoryId;
      prev.sessionDate ??= sessionDate;
      return;
    }
    out.set(code, { code, categoryId, sessionDate });
  };

  for (const r of links.rows) {
    put(r.logs_url, r.category_id, null);
  }
  // 2026-10-05: 日程の rawDate (`2026/10/04(日) 21:30~0:00`) をそのまま
  // session_date に入れていた。`YYYY-MM-DD` にそろえる (`session-date.ts`)。
  for (const r of pastLogs.rows) {
    put(r.url, null, normalizeSessionDate(r.raw_date));
  }
  for (const r of nativeLogs.rows) {
    const joined = r.native_schedule_sessions;
    const rawDate = Array.isArray(joined)
      ? (joined[0]?.raw_date ?? null)
      : (joined?.raw_date ?? null);
    put(r.url, null, normalizeSessionDate(rawDate));
  }
  return { refs: out, blocked: blockedCodes, error: null };
}


/** カテゴリ一覧 (紐づけ用の最小フィールド)。同期 1 回につき 1 度だけ読む。 */
async function loadCategories(db: Db): Promise<CategoryRef[]> {
  const { data } = await db
    .from("categories")
    .select("id, name, slug, expected_fflogs_zone_ids, fflogs_match_keywords");
  return (data ?? []).map((r) => ({
    id: r.id as string,
    name: (r.name as string) ?? "",
    slug: (r.slug as string | null) ?? null,
    zoneIds: (r.expected_fflogs_zone_ids as number[] | null) ?? [],
    keywords: (r.fflogs_match_keywords as string[] | null) ?? [],
  }));
}

// resolveCategory / fight 単位の解決は `@/lib/fflogs-category` (純関数) に移した (2026-09-06)。

type ReportFightsResult =
  | {
      ok: true;
      title: string | null;
      zoneId: number | null;
      zoneName: string | null;
      startMs: number;
      fights: FightPayload[];
    }
  // rateLimited: FFLogs v2 が 429 を返した (C-7)。
  // reportSpecific (2026-10-06): そのレポート固有の失敗 (GraphQL の拒否・空の応答)。
  // 通信・認証 (401)・5xx・429 は false (全体の障害で、レポートのせいではない)。
  | { ok: false; reason: string; rateLimited?: boolean; reportSpecific?: boolean };

/**
 * 1 レポート分の fights を取得する。
 *
 * `lastPhase` は FFLogs 側のスキーマ変更で失われても機能全体が死なないよう、
 * GraphQL エラー時に **その項目を落とした最小クエリで 1 度だけ再試行** する。
 */
async function fetchReportFights(
  token: string,
  code: string,
): Promise<ReportFightsResult> {
  // 2026-09-06 W-2: フェーズ遷移 (`phaseTransitions { id startTime }`) 付き。
  // FFLogs 側でフィールドが消えても機能全体が死なないよう、拒否されたら
  // 従来の full → minimal の順に落とす (3 段の fallback)。
  // 2026-12-29: ボスの残り HP (`bossPercentage`) と、幕間の印・フェーズの一覧も
  // ここにだけ足す。
  const withPhases = `query ($code: String!) {
    reportData {
      report(code: $code) {
        title
        startTime
        zone { id name }
        phases { encounterID phases { id isIntermission } }
        fights {
          id
          name
          kill
          difficulty
          encounterID
          fightPercentage
          bossPercentage
          lastPhase
          lastPhaseIsIntermission
          lastPhaseAsAbsoluteIndex
          startTime
          endTime
          phaseTransitions { id startTime }
        }
      }
    }
  }`;
  const full = `query ($code: String!) {
    reportData {
      report(code: $code) {
        title
        startTime
        zone { id name }
        fights {
          id
          name
          kill
          difficulty
          encounterID
          fightPercentage
          lastPhase
          startTime
          endTime
        }
      }
    }
  }`;
  const minimal = `query ($code: String!) {
    reportData {
      report(code: $code) {
        title
        startTime
        zone { id name }
        fights {
          id
          name
          kill
          difficulty
          encounterID
          startTime
          endTime
        }
      }
    }
  }`;

  const withPhasesRes = await postGraphql(token, withPhases, code);
  if (withPhasesRes.ok) return withPhasesRes;
  // GraphQL エラーのときだけ「フィールド名の不一致かもしれない」と解釈して
  // 段階的に項目を落として再試行する。HTTP エラー (401 / 5xx) は再試行しない。
  if (withPhasesRes.kind !== "graphql") {
    return {
      ok: false,
      reason: withPhasesRes.reason,
      rateLimited: withPhasesRes.kind === "rate",
      reportSpecific: withPhasesRes.kind === "empty",
    };
  }
  console.warn(
    "[fflogs-fights] phase query rejected, retrying without phases:",
    withPhasesRes.reason,
  );
  const first = await postGraphql(token, full, code);
  if (first.ok) return first;
  if (first.kind !== "graphql") {
    return {
      ok: false,
      reason: first.reason,
      rateLimited: first.kind === "rate",
      reportSpecific: first.kind === "empty",
    };
  }
  console.warn(
    "[fflogs-fights] full query rejected, retrying minimal:",
    first.reason,
  );
  const second = await postGraphql(token, minimal, code);
  if (second.ok) return second;
  return {
    ok: false,
    reason: second.reason,
    rateLimited: second.kind === "rate",
    reportSpecific: second.kind === "graphql" || second.kind === "empty",
  };
}

/**
 * FFLogs v2 のポイント残量 (2026-10-01 監査 C-7)。取れなければ null —
 * 照会の失敗で同期を止めない (`reportLimitForBudget` は null なら枠を変えない)。
 */
async function fetchRateLimitBudget(token: string): Promise<RateLimitBudget | null> {
  try {
    const res = await fetch(FFLOGS_GRAPHQL_URL, {
      method: "POST",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: "query { rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn } }",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: { rateLimitData?: Partial<RateLimitBudget> | null };
    };
    const r = json.data?.rateLimitData;
    if (
      !r ||
      typeof r.limitPerHour !== "number" ||
      typeof r.pointsSpentThisHour !== "number"
    ) {
      return null;
    }
    return {
      limitPerHour: r.limitPerHour,
      pointsSpentThisHour: r.pointsSpentThisHour,
      pointsResetIn: typeof r.pointsResetIn === "number" ? r.pointsResetIn : 0,
    };
  } catch {
    return null;
  }
}

/**
 * private レポートの fallback: FFLogs のレポートページ自身が使う内部 JSON
 * (`/reports/fights-and-participants/<code>/0`) を session cookie 付きで叩く。
 *
 * 既存の「private レポートの一覧を cookie scrape で取る」方針 (fflogs.ts)
 * の延長で、新しい認証面は増やしていない。非公式エンドポイントなので
 * フィールド名のゆれ (boss/encounterID, start_time/startTime,
 * bossPercentage/fightPercentage) を許容する防御的パースにし、形が想定と
 * 違ったら黙って失敗に落とす (v2 の結果に上書きはしない)。
 */
async function fetchReportFightsViaCookie(
  sessionCookie: string,
  code: string,
): Promise<ReportFightsResult> {
  const raw = await fetchFightsJsonText(sessionCookie, code);
  if (!raw.ok) return raw;
  return parseFightsPayload(raw.text);
}

/**
 * v1 API (code 直指定) fallback — xivanalysis と同じ経路 (TODO #94 follow-up)。
 *
 * FFLogs の visibility セマンティクスは「一覧」と「個別取得」で異なる:
 *   - 一覧 (reports/user): public のみ
 *   - 個別 (report/fights/{code}): **unlisted は code を知っていれば読める**
 *     (「リンクを知っている人は閲覧可」の API 版。xivanalysis が unlisted
 *     ログを解析できるのはこの経路)。private は本人以外読めない。
 *
 * portal は動画リンク / 日付メモ経由で code を既に知っているので、v2 user
 * token が permission エラーを返した report もここで拾える可能性がある。
 * `/v1/` は API パスなので Cloudflare の bot 対策 (HTML scrape 403) の
 * 対象外 — 既存の v1 一覧取得が本番で現役なことが傍証。
 */
async function fetchReportFightsViaV1(
  code: string,
): Promise<ReportFightsResult> {
  const apiKey = process.env.FFLOGS_API_KEY?.trim();
  if (!apiKey) return { ok: false, reason: "FFLOGS_API_KEY 未設定" };
  try {
    const url = new URL(
      `https://www.fflogs.com/v1/report/fights/${encodeURIComponent(code)}`,
    );
    url.searchParams.set("api_key", apiKey);
    const res = await fetch(url.toString(), {
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      // v1 は private に 400 系 + エラー JSON を返す。文言は呼び出し側で
      // permission 判定に使うためそのまま返す。
      const body = await res.text().catch(() => "");
      return { ok: false, reason: `fflogs v1 ${res.status}: ${body.slice(0, 200)}` };
    }
    return parseFightsPayload(await res.text());
  } catch (e) {
    return {
      ok: false,
      reason: e instanceof Error ? e.message : "fetch failed",
    };
  }
}

/**
 * fights ペイロードの防御的パース。v1 `/report/fights/{code}` と内部
 * fights-and-participants はほぼ同じ形 (フィールド名のゆれのみ) なので共用。
 * export はテストからの直接検証用 (ページ / action からは使わない)。
 */
export function parseFightsPayload(text: string): ReportFightsResult {
  try {
    const json = JSON.parse(text) as {
      fights?: Array<Record<string, unknown>> | null;
      start?: number | null;
      startTime?: number | null;
      title?: string | null;
      zone?: number | { id?: number; name?: string } | null;
      zoneName?: string | null;
      phases?: unknown;
    };
    if (!Array.isArray(json.fights)) {
      return { ok: false, reason: "fights が取得できません (形式不一致)" };
    }
    const startMs = num(json.start) ?? num(json.startTime);
    if (startMs === null) {
      return { ok: false, reason: "レポート開始時刻が取得できません" };
    }
    // 代替経路の応答は、戦闘ごとの幕間の番号の一覧 (`intermissions: [5]`) を持つ。
    const intermissionsOf = new Map<number, number[]>();
    for (const p of Array.isArray(json.phases) ? json.phases : []) {
      const o = (p ?? {}) as Record<string, unknown>;
      const boss = num(o.boss);
      const list = asIntermissions(o.intermissions);
      if (boss !== null) intermissionsOf.set(boss, list ?? []);
    }
    const fights: FightPayload[] = [];
    for (const f of json.fights) {
      const id = num(f.id);
      const st = num(f.start_time) ?? num(f.startTime);
      const et = num(f.end_time) ?? num(f.endTime);
      const enc = num(f.boss) ?? num(f.encounterID);
      if (id === null || st === null || et === null) continue;
      if (enc === null || enc <= 0) continue; // trash は取り込まない
      fights.push({
        id,
        name: typeof f.name === "string" ? f.name : null,
        kill: f.kill === true,
        difficulty: num(f.difficulty),
        encounterID: enc,
        // v1 / 内部 JSON の百分率は 0-10000 の 100 倍整数 (v1 docs:
        // 3421 = 34.21%)。旧実装は raw のまま保存して読み出し側の
        // 「>100 なら /100」に頼っていたが、1% 未満の wipe (raw ≤ 100) が
        // 100 倍のまま表示される穴があった。書き込み時に常に /100 して
        // 真のパーセントで保存する (既存の 100 倍行は読み出し側の
        // normalizePercentage が引き続き吸収し、再同期で置き換わる)。
        fightPercentage: pct100x(
          num(f.fightPercentage) ?? num(f.bossPercentage),
        ),
        ...(num(f.bossPercentage) === null
          ? {}
          : { bossPercentage: pct100x(num(f.bossPercentage)) }),
        // 2026-09-07: v1 / 内部 JSON にもフェーズ遷移 (`phases: [{ id, startTime }]`)
        // が付くことがある。あれば v2 と同じ形で渡す (無ければ undefined = 列を
        // 触らない)。unlisted で v1 経路になったレポートでもフェーズ滞在時間が
        // 埋まる余地を残すため。
        ...(Array.isArray(f.phases)
          ? {
              phaseTransitions: (f.phases as unknown[])
                .map((p) => {
                  const o = (p ?? {}) as Record<string, unknown>;
                  const pid = num(o.id);
                  const pst = num(o.startTime) ?? num(o.start_time);
                  return pid === null || pst === null ? null : { id: pid, startTime: pst };
                })
                .filter((p): p is { id: number; startTime: number } => p !== null),
            }
          : {}),
        lastPhase:
          num(f.lastPhase) ?? num(f.lastPhaseForPercentageDisplay),
        ...(typeof f.lastPhaseIsIntermission === "boolean"
          ? { lastPhaseIsIntermission: f.lastPhaseIsIntermission }
          : {}),
        lastPhaseAsAbsoluteIndex: num(f.lastPhaseAsAbsoluteIndex),
        intermissions: intermissionsOf.get(enc) ?? null,
        startTime: st,
        endTime: et,
      });
    }
    const zoneObj = json.zone;
    return {
      ok: true,
      title: typeof json.title === "string" ? json.title : null,
      zoneId:
        typeof zoneObj === "number" ? zoneObj : num(zoneObj?.id ?? null),
      zoneName:
        typeof json.zoneName === "string"
          ? json.zoneName
          : typeof zoneObj === "object" && zoneObj && typeof zoneObj.name === "string"
            ? zoneObj.name
            : null,
      startMs,
      fights,
    };
  } catch (e) {
    return {
      ok: false,
      reason: e instanceof Error ? e.message : "JSON parse failed",
    };
  }
}

type FightsJsonText = { ok: true; text: string } | { ok: false; reason: string };

/**
 * fights-and-participants の生テキスト取得。
 *
 * 2026-08-28 実機: Vercel の Node Lambda IP からの fflogs.com 直接 fetch は
 * Cloudflare に恒常 403 で弾かれる (reports-list scrape が Edge proxy を
 * 経由しているのと同じ理由)。初版の cookie fallback は直接 fetch だった
 * ため本番で一度も成功していなかった。reports-list と同じく
 * `/api/fflogs/scrape-proxy` (Edge IP) を優先し、ローカル dev / proxy
 * 不達時のみ直接 fetch に fallback する。
 */
async function fetchFightsJsonText(
  sessionCookie: string,
  code: string,
): Promise<FightsJsonText> {
  if (process.env.VERCEL === "1" && process.env.NODE_ENV === "production") {
    const viaProxy = await fetchFightsJsonViaEdgeProxy(sessionCookie, code);
    if (viaProxy !== null) return viaProxy;
  }
  return fetchFightsJsonDirect(sessionCookie, code);
}

/** Edge proxy 経由。null = proxy 経路自体が使えない (直接 fetch へ)。 */
async function fetchFightsJsonViaEdgeProxy(
  sessionCookie: string,
  code: string,
): Promise<FightsJsonText | null> {
  const secret = process.env.CRON_SECRET?.trim();
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (!secret || !host) {
    console.warn(
      "[fflogs-fights] scrape-proxy 経路に必要な env が無い (CRON_SECRET / VERCEL_PROJECT_PRODUCTION_URL) — 直接 fetch に fallback",
    );
    return null;
  }
  try {
    const res = await fetch(`https://${host}/api/fflogs/scrape-proxy`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ reportCode: code, sessionCookie }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS + 5_000),
      cache: "no-store",
      // 2026-10-01 監査 S-7: CRON_SECRET (と session cookie) を載せるので、
      // 3xx で別の宛先へ転送させない (logs-auto-sync.ts の #397 と同じ)。
      redirect: "error",
    });
    if (res.status === 429) {
      return {
        ok: false,
        reason:
          "scrape-proxy がレート制限中 (429) — 1 分ほど待って再実行してください",
      };
    }
    if (!res.ok) {
      console.warn(
        `[fflogs-fights] scrape-proxy が ${res.status} を返却 — 直接 fetch に fallback`,
      );
      return null;
    }
    const data = (await res.json()) as {
      status: number;
      redirected: boolean;
      contentType?: string;
      body: string | null;
    };
    if (data.redirected) {
      return { ok: false, reason: "session cookie が無効の可能性 (要再登録)" };
    }
    if (data.status !== 200 || typeof data.body !== "string") {
      return { ok: false, reason: `fflogs internal ${data.status} (edge 経由)` };
    }
    if (data.contentType && !/json/i.test(data.contentType)) {
      return { ok: false, reason: "session cookie が無効の可能性 (要再登録)" };
    }
    return { ok: true, text: data.body };
  } catch (e) {
    console.warn(
      "[fflogs-fights] scrape-proxy fetch error — 直接 fetch に fallback:",
      e,
    );
    return null;
  }
}

/** 直接 fetch (ローカル dev / proxy 不達時の fallback)。 */
async function fetchFightsJsonDirect(
  sessionCookie: string,
  code: string,
): Promise<FightsJsonText> {
  try {
    const res = await fetch(
      `https://www.fflogs.com/reports/fights-and-participants/${encodeURIComponent(code)}/0`,
      {
        cache: "no-store",
        headers: buildFflogsXhrHeaders(code, sessionCookie),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (!res.ok) {
      return { ok: false, reason: `fflogs internal ${res.status}` };
    }
    const ctype = res.headers.get("content-type") ?? "";
    if (!/json/i.test(ctype)) {
      // ログイン画面 HTML 等 = cookie が失効している。
      return { ok: false, reason: "session cookie が無効の可能性 (要再登録)" };
    }
    return { ok: true, text: await res.text() };
  } catch (e) {
    // ⚠ e.message を使わない: ヘッダ値が不正だと cookie がそのまま載り、
    // fflogs_report_syncs.reason (メンバー全員が読める) に残る。
    return { ok: false, reason: fetchErrorReason(e) };
  }
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** v1 / 内部 JSON の 100 倍百分率 (0-10000) を 0-100 の実パーセントに。 */
function pct100x(v: number | null): number | null {
  if (v === null) return null;
  return Math.max(0, Math.min(100, v / 100));
}

/**
 * pull ごとの PT 合計 DPS / 死亡数を Summary table から取る (2026-09-03)。
 *
 * FFLogs v2 の `report.fights` には DPS も死亡数も無く、`report.table`
 * (dataType: Summary) を fight 単位で引く必要がある。1 fight = 1 table 呼び出し
 * になるので GraphQL alias (`f12: table(fightIDs: [12])`) で束ね、
 * `DETAIL_BATCH_SIZE` 件ずつリクエストする。
 *
 * **best-effort**: 同期の時間予算を超えたら残りを諦める (次回の再取得で
 * 埋まる — 直近 14 日のレポートは毎回取り直される)。HTTP / GraphQL エラーは
 * そのレポートの残りバッチを打ち切る (権限エラーを batch 数ぶん繰り返さない)。
 * 取れなかった fight は Map に入れない = 呼び出し側は列を更新しない。
 *
 * 取り出すのは **合計値のみ**。Summary には個人ごとの damageDone が並ぶが、
 * ここで足し合わせて捨てる (個人 DPS は DB にもログにも残さない)。
 *
 * `archived` (2026-10-06): FFLogs が保管扱いを理由に断ったか。呼び出し側は
 * 台帳の印を「取り直さない」方にする (`detailsLedgerReason`)。
 */
async function fetchFightDetails(
  token: string,
  code: string,
  fights: FightPayload[],
  deadlineAtMs: number,
): Promise<{
  details: Map<number, FightDetail>;
  archived: boolean;
  /** 途中のバッチで打ち切った (全部の pull を問い合わせられなかった)。 */
  truncated: boolean;
  /** 「最後に受けた技」を最後まで読めた (対象の死亡が無いときも true)。 */
  lastHitsDone: boolean;
}> {
  const out = new Map<number, FightDetail>();
  let archived = false;
  // 問い合わせを終えた pull の数 (打ち切りの判定)。
  let fetchedUpTo = 0;
  for (let i = 0; i < fights.length; i += DETAIL_BATCH_SIZE) {
    if (Date.now() > deadlineAtMs) break;
    const batch = fights.slice(i, i + DETAIL_BATCH_SIZE);
    // alias 名は英字始まりが必要なので `f<id>`。fight id は整数のみ。
    const fields = batch
      .map(
        (f) =>
          `f${Math.trunc(f.id)}: table(dataType: Summary, fightIDs: [${Math.trunc(f.id)}])`,
      )
      .join("\n");
    const query = `query ($code: String!) {
      reportData {
        report(code: $code) {
          ${fields}
        }
      }
    }`;
    try {
      const res = await fetch(FFLOGS_GRAPHQL_URL, {
        method: "POST",
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ query, variables: { code } }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.warn(
          `[fflogs-fights] summary table ${res.status} for ${code} — PT 指標は次回に持ち越し`,
        );
        break;
      }
      const json = (await res.json()) as {
        errors?: Array<{ message?: string }>;
        data?: {
          reportData?: {
            report?: Record<string, unknown> | null;
          } | null;
        };
      };
      if (json.errors?.length) {
        const message = json.errors[0]?.message;
        if (isArchivedReportError(message)) {
          // 古いレポート。取り直しても変わらないので印を分ける (警告ではない)。
          archived = true;
          console.info(
            `[fflogs-fights] summary table archived for ${code} — 取り直しません`,
          );
          break;
        }
        console.warn(
          `[fflogs-fights] summary table rejected for ${code}:`,
          message,
        );
        break;
      }
      const report = json.data?.reportData?.report ?? {};
      for (const f of batch) {
        const detail = parseSummaryTable(
          report[`f${Math.trunc(f.id)}`],
          Math.max(0, f.endTime - f.startTime),
          f.startTime,
          f.endTime,
        );
        if (detail) out.set(f.id, detail);
      }
      fetchedUpTo = i + batch.length;
    } catch (e) {
      console.warn(`[fflogs-fights] summary table fetch failed for ${code}:`, e);
      break;
    }
  }
  // 2026-10-06: 期限・HTTP・GraphQL・例外で途中のバッチで打ち切ったか。
  // pull ごとに詳細が無い (parseSummaryTable が null) のは打ち切りではない。
  const truncated = fetchedUpTo < fights.length;
  // 2026-12-24: 敵の技でない死亡に、最後に受けた技を添える (技名の解決より前)。
  const lastHitsDone = await fetchLastHits(token, code, fights, out, deadlineAtMs);
  // 2026-09-06: 致命技の名前を XIVAPI で解決する (ワイプ原因の表示 / 集計)。
  // L-7 (2026-09-08): **ja と en の両方**を入れる — 表示言語を切り替えた
  // ときに片方の言語しか無いと、もう片方で元の名前 (FFLogs のクライアント
  // 言語) が出てしまう。引けなかった技には、呼び出し側が保存してある名前を写す
  // (`keepSavedDeathInfo`)。それも無ければ元の名前のまま保存されるだけ。
  if (out.size > 0 && Date.now() <= deadlineAtMs) {
    const deaths = [...out.values()].flatMap((d) => d.deathEvents ?? []);
    await attachBothAbilityNames(deathAbilities(deaths), deadlineAtMs);
  }
  return { details: out, archived, truncated, lastHitsDone };
}

/**
 * 敵の技でない死亡 (落下など) の「最後に受けた技」を Deaths の表から付ける
 * (in place、2026-12-24)。
 *
 * Summary の表には致命の一撃しか無く、敵の技でない死亡は技名が空になる。Deaths の
 * 表には 1 件ごとに最後の数回の被弾が付くので、場面の手がかりとして添える。対象は
 * そういう死亡のある pull だけで、1 レポートにつき 1〜2 回の問い合わせになる。
 *
 * **best-effort**: 期限・HTTP・GraphQL のエラーでは何も付けずに戻る。死亡の記録は
 * そのまま保存される (直近 14 日のレポートは毎晩取り直すので、次の回で埋まる)。前の回に
 * 付いた分は、呼び出し側が写して残す (`keepSavedDeathInfo`)。
 * 詳細の打ち切り (`truncated`) や台帳の印には数えない。戻り値は最後まで読めたか
 * (1 回だけの取り直しを、読めなかったまま済みにしないため)。
 *
 * ⚠ 応答にはプレイヤー名が入っている。ログに出すのは件数と欄の名前だけにする。
 */
async function fetchLastHits(
  token: string,
  code: string,
  fights: FightPayload[],
  details: Map<number, FightDetail>,
  deadlineAtMs: number,
): Promise<boolean> {
  const pulls: LastHitPull[] = fights.flatMap((f) => {
    const deaths = details.get(f.id)?.deathEvents;
    return deaths?.some(isEnvironmentDeath)
      ? [{ id: f.id, startMs: f.startTime, endMs: f.endTime, deaths }]
      : [];
  });
  const total: LastHitStats = { environment: 0, entries: 0, matched: 0, hinted: 0 };
  let shape: string | null = null;
  for (const batch of chunk(pulls, LAST_HIT_BATCH_SIZE)) {
    const remainingMs = deadlineAtMs - Date.now();
    if (remainingMs <= 0) return false;
    try {
      const res = await fetch(FFLOGS_GRAPHQL_URL, {
        method: "POST",
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          query: `query ($code: String!) {
            reportData {
              report(code: $code) {
                table(dataType: Deaths, fightIDs: [${batch.map((p) => Math.trunc(p.id)).join(", ")}])
              }
            }
          }`,
          variables: { code },
        }),
        signal: AbortSignal.timeout(Math.min(FETCH_TIMEOUT_MS, remainingMs)),
      });
      if (!res.ok) {
        console.warn(`[fflogs-fights] deaths table ${res.status} for ${code} — 最後の被弾は付けません`);
        return false;
      }
      const json = (await res.json()) as {
        errors?: Array<{ message?: string }>;
        data?: { reportData?: { report?: { table?: unknown } | null } | null };
      };
      if (json.errors?.length) {
        console.warn(`[fflogs-fights] deaths table rejected for ${code}:`, json.errors[0]?.message);
        return false;
      }
      const table = json.data?.reportData?.report?.table;
      if (!table) {
        console.warn(`[fflogs-fights] deaths table empty for ${code}`);
        return false;
      }
      const stats = attachLastHits(batch, table);
      for (const key of Object.keys(total) as Array<keyof LastHitStats>) total[key] += stats[key];
      if (stats.hinted === 0) shape ??= describeDeathTable(table);
    } catch (e) {
      console.warn(`[fflogs-fights] deaths table fetch failed for ${code}:`, fetchErrorReason(e));
      return false;
    }
  }
  if (total.environment > 0) {
    console.info(
      `[fflogs-fights] last hits for ${code}: 環境死 ${total.environment} / 表の行 ${total.entries} / 一致 ${total.matched} / 付いた ${total.hinted}` +
        (shape ? ` / 欄 ${shape}` : ""),
    );
  }
  return true;
}

/**
 * 保存済みの pull に、一覧から読める欄 (そのフェーズのボスの残り HP・幕間の印) だけを
 * 足す (2026-12-29、`listOnly`)。到達フェーズの番号は、幕間の印と組で書き直す。
 *
 * ⚠ upsert ではなく update にする。取り込みで外した pull (難易度の下限など) や、読んでいる
 * 間に消されたレポートの行を、作り直してしまわないため。
 */
async function fillPullList(
  db: Db,
  code: string,
  fights: ReadonlyArray<FightPayload>,
  /** v2 で読めた応答か。代替経路は幕間の印を持たないことがあるので、欠けていても済みにする。 */
  fromV2: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const known = fights.filter((f) => typeof f.bossPercentage === "number");
  if (known.length === 0 && fights.length > 0) {
    return { ok: false, reason: "FFLogs の応答に、ボスの残り HP がありませんでした" };
  }
  // 欄の名前が変わって古いクエリで読み直したときは、済みにしない (次の同期でもう一度)。
  if (fromV2 && fights.some((f) => f.lastPhaseIsIntermission === undefined)) {
    return { ok: false, reason: "FFLogs の応答に、幕間の印がありませんでした" };
  }
  for (const batch of chunk(known, LIST_FILL_UPDATE_BATCH)) {
    const results = await Promise.all(
      batch.map((f) =>
        db
          .from("fflogs_fights")
          .update({
            boss_percentage: f.bossPercentage,
            ...(typeof f.lastPhaseIsIntermission === "boolean"
              ? storedLastPhase(f, f.intermissions ?? null)
              : {}),
            ...(Array.isArray(f.intermissions) ? { phase_intermissions: f.intermissions } : {}),
          })
          .eq("report_code", code)
          .eq("fight_id", f.id),
      ),
    );
    const error = results.find((r) => r.error)?.error;
    if (error) return { ok: false, reason: `一覧の欄の保存に失敗: ${error.message}` };
  }
  return { ok: true };
}

/**
 * 今回取れなかった補助の情報に、保存してある分を写す (2026-12-29)。死亡の記録は毎回
 * まるごと書き換えるので、写さないと前の回に付いた分が消える。
 *
 *   - 「最後に受けた技」: Deaths の表を最後まで読めなかった回
 *   - 技名の日本語・英語: 技名の辞書 (XIVAPI) を引けなかった技がある回
 *
 * 補助なので、読めなければ何もしない (死亡の記録の保存は止めない)。
 */
async function keepSavedDeathInfo(
  db: Db,
  code: string,
  details: ReadonlyMap<number, FightDetail>,
  lastHitsDone: boolean,
): Promise<void> {
  const fresh = [...details.values()].flatMap((d) => d.deathEvents ?? []);
  const abilities = deathAbilities(fresh);
  const lacksName =
    collectLookupIds(abilities, "ja").length > 0 || collectLookupIds(abilities, "en").length > 0;
  if (lastHitsDone && !lacksName) return;
  const { data, error } = await db
    .from("fflogs_fights")
    .select("fight_id, death_events")
    .eq("report_code", code);
  if (error) {
    console.warn(`[fflogs-fights] saved death info unreadable for ${code}:`, error.message);
    return;
  }
  const saved = data ?? [];
  if (!lastHitsDone) {
    for (const row of saved) {
      const deaths = details.get(Number(row.fight_id))?.deathEvents;
      if (deaths) keepLastHits(deaths, row.death_events);
    }
  }
  keepAbilityNames(
    fresh,
    saved.map((row) => row.death_events),
  );
}

/**
 * Summary table の JSON から PT 合計 DPS と死亡数を取り出す。
 * export はテストからの直接検証用 (ページ / action からは使わない)。
 *
 * 形 (WCL 系共通): `{ data: { totalTime, damageDone: [{ total, ... }],
 * deathEvents: [{ deathTime, ... }], ... } }`。`data` 直下でも root 直下
 * でも受ける。damageDone も deathEvents も無ければ null (= 未取得扱い)。
 *
 * @param fallbackDurationMs `totalTime` が無いときに使う戦闘時間 (ms)。
 */
export function parseSummaryTable(
  raw: unknown,
  fallbackDurationMs: number | null = null,
  /**
   * fight のレポート相対 start / end (ms)。死亡イベントの `deathTime` を
   * pull 相対に直すために使う (2026-09-06 W-1)。渡されなければ死亡イベント
   * は保存しない (件数だけ)。
   */
  fightStartMs: number | null = null,
  fightEndMs: number | null = null,
): FightDetail | null {
  if (!raw || typeof raw !== "object") return null;
  const root = raw as Record<string, unknown>;
  const inner = root["data"];
  const data =
    inner && typeof inner === "object"
      ? (inner as Record<string, unknown>)
      : root;
  const damageDone = Array.isArray(data["damageDone"])
    ? (data["damageDone"] as unknown[])
    : null;
  const deathEvents = Array.isArray(data["deathEvents"])
    ? (data["deathEvents"] as unknown[])
    : null;
  // W-6 (2026-09-08): 参加者名。Summary table の `composition` が PT 構成の
  // 配列で、無い実装 / 版でも `damageDone` の各行が名前を持つのでそちらを
  // 代替に使う (どちらの形で返ってくるかは実データでしか確かめられない
  // ため、両方を見る)。名前は呼び出し側のメモリから出ない。
  const players =
    extractPlayerNames(data["composition"]) ?? extractPlayerNames(damageDone);
  if (!damageDone && !deathEvents) return null;

  let partyDps: number | null = null;
  if (damageDone) {
    let total = 0;
    for (const entry of damageDone) {
      if (!entry || typeof entry !== "object") continue;
      total += num((entry as Record<string, unknown>)["total"]) ?? 0;
    }
    const durationMs = num(data["totalTime"]) ?? fallbackDurationMs;
    if (durationMs !== null && durationMs > 0) {
      partyDps = Math.round(total / (durationMs / 1000));
    }
  }
  const storedDeaths =
    deathEvents && fightStartMs !== null && fightEndMs !== null
      ? extractDeathEvents(deathEvents, fightStartMs, fightEndMs)
      : null;
  return {
    partyDps,
    deaths: deathEvents ? deathEvents.length : null,
    deathEvents: storedDeaths,
    players,
  };
}


async function postGraphql(
  token: string,
  query: string,
  code: string,
): Promise<
  | (ReportFightsResult & { ok: true })
  | { ok: false; reason: string; kind: "http" | "graphql" | "empty" | "rate" }
> {
  try {
    const res = await fetch(FFLOGS_GRAPHQL_URL, {
      method: "POST",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables: { code } }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status === 429) {
      return { ok: false, kind: "rate", reason: "FFLogs のレート制限 (429)" };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        kind: "http",
        reason:
          res.status === 401
            ? "FFLogs OAuth トークンが無効です — 設定で再認証してください"
            : `fflogs v2 ${res.status}: ${text.slice(0, 200)}`,
      };
    }
    const json = (await res.json()) as {
      errors?: Array<{ message?: string }>;
      data?: {
        reportData?: {
          report?: {
            title?: string | null;
            startTime?: number | null;
            zone?: { id?: number | null; name?: string | null } | null;
            phases?: Array<{
              encounterID?: number | null;
              phases?: Array<{ id?: number | null; isIntermission?: boolean | null }> | null;
            }> | null;
            fights?: FightPayload[] | null;
          } | null;
        } | null;
      };
    };
    if (json.errors?.length) {
      return {
        ok: false,
        kind: "graphql",
        reason: json.errors[0]?.message ?? "GraphQL error",
      };
    }
    const report = json.data?.reportData?.report;
    if (!report || typeof report.startTime !== "number") {
      return { ok: false, kind: "empty", reason: "レポートが取得できません" };
    }
    // 2026-12-29: 戦闘ごとの幕間の通し番号。一覧が返っていれば、載っていない戦闘は
    // 幕間なし ([])。一覧そのものが無ければ「分からない」(null) のまま。
    const phaseLists = Array.isArray(report.phases) ? report.phases : null;
    const intermissionsOf = (encounter: number | null | undefined): number[] | null =>
      phaseLists === null
        ? null
        : (asIntermissions(
            phaseLists
              .find((p) => p?.encounterID === encounter)
              ?.phases?.filter((p) => p?.isIntermission === true)
              .map((p) => p.id),
          ) ?? []);
    return {
      ok: true,
      title: report.title ?? null,
      zoneId: report.zone?.id ?? null,
      zoneName: report.zone?.name ?? null,
      startMs: report.startTime,
      fights: (report.fights ?? [])
        .filter(
          (f) =>
            typeof f?.id === "number" &&
            typeof f?.startTime === "number" &&
            // Trash Fight を除外する。FFLogs は雑魚戦を encounterID = 0 で返す
            // ので、ボス戦 (正の encounterID) だけを pull として取り込む。
            // これを入れないと道中の雑魚が「残 HP 不明の pull」として練習ログに
            // 混ざる (2026-08-28 ユーザー報告)。
            typeof f?.encounterID === "number" &&
            f.encounterID > 0,
        )
        .map((f) => ({ ...f, intermissions: intermissionsOf(f.encounterID) })),
    };
  } catch (e) {
    return {
      ok: false,
      kind: "http",
      reason: e instanceof Error ? e.message : "fetch failed",
    };
  }
}

/**
 * Logs URL が紐づいている動画から、動画オフセット行 (`fflogs_report_videos`)
 * を自動作成する (2026-08-30 実機要望)。
 *
 * 「動画は紐づいているのに、オフセット設定を開いて毎回『自動入力』を押す」
 * 手間を消すのが目的。`offset_seconds` は原則 0 — 動画のどこで pull #1 が
 * 始まるかは映像を見ないと分からず、機械的に決めると誤った時刻へ飛ぶ導線を
 * 量産してしまう (ユーザーも「秒数は後で手動編集」との認識)。
 *
 * 2026-10-02: 例外として、**タイトルが録画開始の時刻** (録画ソフトのファイル
 * 名。「2025 05 27 22 00 57」など) の動画は、その時刻と pull #1 の戦闘開始の
 * 差を秒数にする (実機要望)。時刻が読めない・取り違えの検査
 * (`offsetFromRecordingStart`) に通らない動画は従来どおり 0。
 *
 * 既存行は一切触らない (人が入れた秒数を壊さない)。
 *
 * 2026-10-10: **行の無い動画は、既に行があるレポートにも足す** (実機報告
 * 「同日に別経路で取り込んだ動画が片方紐づかない」)。2026-10-02 までは
 * 「1 行でもあるレポートは候補から外す」としていた (seed が 2 本目を勝手に
 * 足すと人が決めた並びを崩す、2 本目は「動画を追加」で) が、Discord 取り込みと
 * YouTube 再生リスト取り込みで**同じ日の動画が毎回 2 本**入る運用になり、
 * 2 本目が毎回手作業になっていた。並びは崩さない — 新しい行は既存の
 * `sort_order` の**末尾**に付け、既存行の秒数・表示名・並びは触らない。
 * 人が外した動画が次の同期で戻らないように、「この動画を外す」
 * (`deleteReportVideoAction`) は動画側の `logs_url` も外す (= 候補から消える)。
 */
export async function seedReportVideosFromLinks(db: Db): Promise<number> {
  const [videosRes, existingRes] = await Promise.all([
    db
      .from("category_links")
      .select("url, logs_url, title, category_id")
      .eq("kind", "video")
      .not("logs_url", "is", null)
      .not("url", "is", null)
      // 同じレポートの動画が複数あるとき、足す順 (= 並び) を投稿順で安定させる。
      .order("posted_at", { ascending: true, nullsFirst: false })
      .order("id", { ascending: true }),
    db.from("fflogs_report_videos").select("report_code, video_url, sort_order"),
  ]);
  // report code → 既に紐づいている URL と、末尾の sort_order。
  const existing = new Map<string, { urls: Set<string>; nextOrder: number }>();
  for (const r of (existingRes.data ?? []) as Array<{
    report_code: string;
    video_url: string | null;
    sort_order: number | string | null;
  }>) {
    const e = existing.get(r.report_code) ?? { urls: new Set<string>(), nextOrder: 0 };
    if (r.video_url) e.urls.add(r.video_url);
    e.nextOrder = Math.max(e.nextOrder, Number(r.sort_order ?? 0) + 1);
    existing.set(r.report_code, e);
  }

  // 候補 = logs_url の指すレポートにまだ行の無い動画 (同じ URL は 1 回)。
  type Candidate = {
    key: string;
    code: string;
    url: string;
    title: string | null;
    categoryId: string | null;
  };
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  for (const row of (videosRes.data ?? []) as Array<{
    url: string | null;
    logs_url: string | null;
    title: string | null;
    category_id: string | null;
  }>) {
    const code = parseFflogsReportCode(row.logs_url);
    if (!code || !row.url) continue;
    const key = `${code}\u0000${row.url}`;
    if (seen.has(key) || existing.get(code)?.urls.has(row.url)) continue;
    seen.add(key);
    candidates.push({
      key,
      code,
      url: row.url,
      title: row.title ?? null,
      categoryId: row.category_id ?? null,
    });
  }
  if (candidates.length === 0) return 0;

  // 2026-10-02: タイトルに録画開始の時刻がある動画は秒数も入れる。
  let offsets = new Map<string, number>();
  try {
    offsets = await offsetsFromRecordingTitles(db, candidates);
  } catch (e) {
    // 秒数は補助。出せなくても行は従来どおり 0 で作る。
    console.warn("[fflogs-fights] offset from title failed:", e);
  }
  // 並びは「既存の末尾 → 候補の順 (投稿順)」。同じレポートに 2 本足すときも
  // 番号が重ならないようにここで採番する。
  const nextOrder = new Map<string, number>();
  const rows = candidates.map((c) => {
    const order = nextOrder.get(c.code) ?? existing.get(c.code)?.nextOrder ?? 0;
    nextOrder.set(c.code, order + 1);
    return {
      report_code: c.code,
      video_url: c.url,
      offset_seconds: offsets.get(c.key) ?? 0,
      sort_order: order,
    };
  });
  // ignoreDuplicates: 取得と書き込みの間に人が登録した行を上書きしない。
  // 一意キーは (report_code, video_url) — 主キーが id になったため。
  const { data, error } = await db
    .from("fflogs_report_videos")
    .upsert(rows, { onConflict: "report_code,video_url", ignoreDuplicates: true })
    .select("report_code");
  if (error) {
    console.warn("[fflogs-fights] report video seed upsert failed:", error.message);
    return 0;
  }
  return data?.length ?? 0;
}

/**
 * タイトルにある録画開始の時刻から、動画ごとのオフセットを出す
 * (2026-10-02)。出せなかった動画は Map に載らない (呼び出し側は 0)。
 * 2026-10-10 から 1 レポートに複数の候補が来るので、キーは呼び出し側の
 * `key` (レポート + 動画 URL)。同じレポートの動画は同じ pull #1 を基準にし、
 * 録画開始の時刻だけが動画ごとに違う。
 *
 * pull #1 は練習ログ画面と **同じ定義** にする (`readCategoryPullStarts`)。
 */
async function offsetsFromRecordingTitles(
  db: Db,
  candidates: ReadonlyArray<{
    key: string;
    code: string;
    title: string | null;
    categoryId: string | null;
  }>,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  // カテゴリ → (key, report code, 録画開始)。時刻の読めない動画はここで落とす。
  const pending = new Map<
    string,
    Array<{ key: string; code: string; recordingStartMs: number }>
  >();
  for (const v of candidates) {
    if (!v.categoryId || !v.title) continue;
    const recordingStartMs = parseRecordingStartFromTitle(v.title, APP_UTC_OFFSET_ISO);
    if (recordingStartMs === null) continue;
    const list = pending.get(v.categoryId) ?? [];
    list.push({ key: v.key, code: v.code, recordingStartMs });
    pending.set(v.categoryId, list);
  }

  for (const [categoryId, targets] of pending) {
    const starts = await readCategoryPullStarts(db, categoryId);
    if (!starts) continue;
    for (const t of targets) {
      const span = starts.spans.get(t.code);
      if (!span) continue;
      const seconds = offsetFromRecordingStart(
        t.recordingStartMs,
        span.firstStartMs,
        span.lastStartMs,
      );
      if (seconds !== null) out.set(t.key, seconds);
    }
  }
  return out;
}
