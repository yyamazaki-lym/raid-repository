/**
 * Hand-curated release notes. Shown in the settings dialog when the
 * user clicks the "更新履歴" button.
 *
 * Entries are user-facing (paste-into-a-newsletter level), not
 * commit-level.
 *
 * **File split** (TODO #67, 2026-05-02): only the latest release lives
 * in this module so the initial client bundle stays small. Older
 * entries are kept in `./changelog-archive.ts` (`RELEASES_ARCHIVE`)
 * and loaded lazily via `dynamic import("@/lib/changelog-archive")`
 * when the user clicks "過去の更新履歴を見る" in the settings dialog.
 * When a release graduates from this module, prepend it to the top
 * of `RELEASES_ARCHIVE`.
 *
 * **Graduation restored** (2026-09-06): the rule above had lapsed since
 * 2026-05 and this module had grown to 32 entries / ~420 KB, which every
 * page downloaded on load (see `settings-dialog-lazy.tsx`). All entries
 * except the head were moved verbatim into `RELEASES_ARCHIVE` (combined
 * list verified byte-identical). `scripts/check-changelog.mjs` now runs in
 * CI and fails when `RELEASES.length !== 1`, so a new entry must graduate
 * the previous head in the same commit (step 4 in `changelog-meta.ts`).
 *
 * **Body split** (2026-09-06): the per-part `body` text (developer-facing
 * background / implementation / verification notes) was never rendered by
 * the UI, which shows `title` only, yet made up >90% of the archive
 * (~630 KB). Bodies now live in `docs/release-notes/v<version>-<date>.md`,
 * one file per entry, one `## <title>` section per part (see
 * `docs/release-notes/README.md`). `scripts/check-changelog.mjs` verifies
 * that every entry with `parts` has its md file and that the `##`
 * headings match the part titles in order.
 *
 * **Meta split** (2026-07-22): the latest entry's `version` / `date` live
 * in `./changelog-meta.ts` (`LATEST_RELEASE_META`) and are spread into
 * `RELEASES[0]`, so `site-header.tsx` can show the header badge without
 * pulling this ~300 KB module into every page's server bundle. When
 * adding a new entry, follow the 3-step procedure documented in
 * `changelog-meta.ts`. When a release graduates to the archive it must
 * be literal (frozen) — never move an entry that still spreads the meta.
 *
 * Versioning scheme (from 2026-04-28, while staying on v1.9):
 *   `MAJOR.MINOR` + `(YYYY-MM-DD)` date suffix — patch dropped.
 *     - Small fixes / tweaks: keep MAJOR.MINOR, add a NEW entry with the
 *       new date. Multiple entries can share the same `version` field.
 *     - Notable feature additions / reworks: bump MINOR (e.g. 1.9 → 1.10).
 *     - Breaking / sweeping changes: bump MAJOR (e.g. 1.x → 2.0).
 *
 *   Pre-scheme entries (1.9.38 and earlier) used `MAJOR.MINOR.PATCH` and
 *   bumped patch per commit, which inflated 1.9 to 38 patches. Those
 *   entries are kept as-is for history (now in `changelog-archive.ts`).
 *
 * Order: newest first (the UI renders top-to-bottom as-is).
 */

import { LATEST_RELEASE_META } from "./changelog-meta";

export type ReleaseEntry = {
  version: string;
  /** ISO date `YYYY-MM-DD` of the bump. */
  date: string;
  /**
   * Short bullet points for the release. Markdown not supported.
   * 旧スキーム (1.9.38 以前) で使用、新スキームでも軽微な変更で使う。
   * `parts` と排他: 同時指定された場合 UI は `parts` を優先表示。
   */
  notes?: string[];
  /**
   * 1 日内に多数のコミットがある日 (新スキーム運用後の典型) で、
   * notes を「コミットごとの part」に分割して表示するためのフィールド。
   * UI はリリース単位で折りたたみ、開くと各 part の title を箇条書きで
   * 出す (2026-05-02 以降、本文は画面に出さない)。
   */
  parts?: ReleasePart[];
};

export type ReleasePart = {
  /**
   * 画面に出る 1 行サマリー (絵文字 + 短い見出し)。
   * 本文 (狙い / 実装 / 検証) は `docs/release-notes/v<version>-<date>.md`
   * の同名 `##` 見出しの下に書く (2026-09-06 に body フィールドを廃止)。
   */
  title: string;
};

export const RELEASES: ReleaseEntry[] = [
  {
    // 最新エントリーの version / date は changelog-meta.ts が single source
    // of truth (site-header がヘッダーバッジ用に参照)。新エントリー追加時の
    // 手順 (5 点セット: freeze / 追加 / meta 更新 / graduate / md) は
    // changelog-meta.ts の docstring を参照。
    ...LATEST_RELEASE_META,
    parts: [
      {
        title:
          "📊 練習ログ: 絶竜詩の幕間で終わった pull を「幕間」と表示し、滞在時間などのフェーズの番号を FFLogs にそろえました",
      },
      {
        title:
          "📊 練習ログ: 絶竜詩の「日ごとの到達度」で、P1 と P2 の境目の縦線が左に寄っていたのを直しました",
      },
      {
        title:
          "📊 練習ログ: 絶の「P5 残◯%」を、FFLogs の画面と同じ数字 (そのフェーズのボスの残り HP) に直しました。到達度のバーが実際より長く出ていたのも直しました",
      },
      {
        title:
          "🔁 動画にも日付にもログの URL が 1 つも無いポータルで、URL の取り込みと取り直しが動かないのを直しました",
      },
      {
        title:
          "📥 AI の分析: 却下した内容がもう一度送られても、承認待ちの別の版が消えないようにしました",
      },
      {
        title:
          "🏷️ 練習ログの同期: 技名の辞書を引けない回に、保存済みの日本語・英語の技名を消さないようにしました",
      },
      {
        title:
          "🙈 管理者でない人の画面から、押しても断られる編集のボタンをなくしました",
      },
      {
        title:
          "💾 設定のメンバー一覧で、ジョブだけを変えても「保存」が出るようにしました",
      },
      {
        title:
          "🏆 2 つのコンテンツを書いた題名の「クリア」を、語が付いている側だけのクリアとして扱うようにしました",
      },
      {
        title:
          "🏆 トロフィーから飛んだ先・題名を直したときの投稿日・クリアまでの時間の、細かいずれを直しました",
      },
      {
        title:
          "🔔 予定のシートを一部だけ読めなかったときに、保存した出欠が空になったり、催促が 2 回飛んだりし得たのを直しました",
      },
      {
        title:
          "📥 URL から取り込んだレポートが、「次の同期で取り直します」と出たまま取り直されていなかったのを直しました",
      },
      {
        title:
          "🧭 AI の分析を承認するとき、画面を開いた後に送り直されていると、前の題名・要約のまま公開できてしまうことがあったのを直しました",
      },
      {
        title:
          "🤖 外部連携 (Muse などの AI): 予定・軽減表・ロットのシートが、前に誰かが開いたときの古い表で返ることがあったのを直しました。読めない件数や種類の指定も、黙って別の意味に読まずに断ります",
      },
      {
        title:
          "📅 出欠の枠を開いて閉じたとき、予定の元のサイトが落ちていると、全員の TOP が「スケジュール取得失敗」になることがあったのを直しました (最後に取れた表を出し続けます)",
      },
    ],
  },
];
