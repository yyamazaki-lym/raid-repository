/**
 * FFLogs fights 同期の失敗理由まわりの共有定義 (TODO #94 follow-up)。
 *
 * `server/fflogs-fights.ts` (保存側) と `logs-view.tsx` (表示側 = client
 * component) の両方から使うため、`server-only` を含まないモジュールに
 * 切り出している。
 */

/**
 * FFLogs v2 が返す「アクセス権なし」エラー。private レポートは
 * **アップロード者本人が OAuth 認可していないと読めない** ため、固定
 * メンバーの誰かが private でアップしたレポートはこのエラーになる
 * (2026-08-28 実機で確認: 絶竜詩の 3 レポートが該当)。再試行しても
 * 結果は変わらない恒久エラーとして扱う。
 */
export const PERMISSION_ERROR_RE =
  /do(es)? not ha(ve|s) permission|did not grant|permission to view/i;

// 2026-08-28 実機 + 調査で確定した FFLogs の visibility セマンティクス:
// - 「一覧」(reports/user) は public のみ。unlisted / private は一覧に出ない
// - 「個別取得」(report/fights/{code}) は **unlisted なら code を知っていれば
//   読める** (xivanalysis が unlisted ログを解析できるのはこの経路)。
//   private は本人の OAuth 連携以外では読めない
// - session cookie の scrape 経路は Cloudflare の bot 対策で 403 になる
//   ことがある (Edge IP でも実測)
// portal は動画リンク / 日付メモで code を知っているので、unlisted は
// FFLOGS_API_KEY (v1) fallback で取得できる。この文言が出るのは
// それでも読めなかった = private (または v1 キー未設定) のケース。
export const PRIVATE_REPORT_REASON =
  "非公開レポートのため取得できません — unlisted (限定公開) なら Vercel の " +
  "FFLOGS_API_KEY 設定で取得できます。private (非公開) はアップロードした" +
  "本人の OAuth 連携か、レポートを Public / Unlisted に変更すると取り込めます";

/**
 * 試行チェーン付き失敗 reason のプレフィックス (2026-08-28)。
 * 「取得不可」の実機報告で v1 が「未設定でスキップ」なのか「試して失敗」
 * なのか切り分けられなかったため、各経路の結果を reason に全て刻む形に
 * 変更した。恒久失敗判定 (リトライ抑制) はこのプレフィックスで行う。
 */
export const PERMISSION_CHAIN_PREFIX = "非公開レポートの可能性 — ";

/**
 * v1 API が private レポートに返す確定エラー (2026-08-28 実機で観測:
 * `{"status":400,"error":"This report does not exist or is private."}`)。
 * これが出た場合は「private であること」が確定する (unlisted なら v1 は
 * 200 を返す) ので、試行チェーンの羅列ではなく確定文言を出す。
 */
export const V1_PRIVATE_ERROR_RE = /does not exist or is private/i;

export const CONFIRMED_PRIVATE_REASON =
  "private (非公開) レポートのため取得できません — アップロードした人が " +
  "公開設定を Unlisted (限定公開) 以上に変えるか、その人の FFLogs アカウントで " +
  "OAuth 連携すると取り込めます。Unlisted ならランキングに載らず、" +
  "リンクを知っている人しか閲覧できません";

/**
 * 読めたのに、pull を DB に保存できなかった (2026-12-23)。次の同期で取り直すので、
 * 下の恒久失敗には当たらない。
 */
export const PULL_SAVE_FAILED_REASON =
  "pull の保存に失敗しました (次の同期で取り直します)";

/** 恒久失敗 (再試行しても結果が変わらない) かどうかの共通判定。 */
export function isPermanentSyncFailure(reason: string | null): boolean {
  if (!reason) return false;
  return (
    PERMISSION_ERROR_RE.test(reason) ||
    reason === PRIVATE_REPORT_REASON ||
    reason === CONFIRMED_PRIVATE_REASON ||
    reason.startsWith(PERMISSION_CHAIN_PREFIX)
  );
}

/**
 * 保存済みの英文エラーも表示前に日本語へ寄せる (既存行の後方互換)。
 *
 * ⚠ 返すのは日本語。画面に出すときは `sr(...)` (`useServerText`) を通して
 * 表示言語に訳す (2026-12-09 監査 RI-3。訳は `server-text-en.ts`。上の定数の
 * 文言を変えたら、そちらのキーも同じ文字列に直す)。
 */
export function humanizeFflogsSyncReason(
  reason: string | null,
): string | null {
  if (!reason) return null;
  if (PERMISSION_ERROR_RE.test(reason)) return PRIVATE_REPORT_REASON;
  return reason;
}
