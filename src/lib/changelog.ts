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
          "🎬 練習ログの「AI の分析」で、根拠の pull から、動画のその場面を開けるようにしました (動画を登録してある pull だけ。番号の横の紫のフィルムの印)",
      },
      {
        title:
          "🔎 練習ログの「AI の分析」を、技名などで探せるようにしました (その語が出てくる項目だけを、割合つきで新しい順に並べます)",
      },
      {
        title:
          "📣 外部の AI の分析を公開したときに、Discord へ題名・要約・リンクを投稿できるようにしました (最初はオフ。設定の「練習ログの通知」で切り替え)",
      },
      {
        title:
          "🔒 同期式のスケジュールの URL が未設定のとき、管理者でない人にも登録フォームが出ていたのを直しました (案内だけを出します)",
      },
      {
        title:
          "🆕 練習ログの「AI の分析」に、前に開いたときから増えた分析の「新着」の印を付けました (人ごと。開くと消えます)",
      },
      {
        title:
          "📅 練習ログの「AI の分析」で、根拠の pull を練習日ごとに分けて並べました (「p8ga…#4」のように、ログの記号の頭が付いて読みにくかったのを直しました)",
      },
      {
        title:
          "🎯 練習ログの「AI の分析」で、根拠の pull の番号を押すと、下の練習ログの行へ飛べるようにしました (番号順に並べ、FFLogs は横の黄色の印に分けました)",
      },
      {
        title:
          "🗂️ 「AI の分析」の公開していないメモから、新しい版に置き換わった分を分けました (却下と取り下げが埋もれないように。管理者だけの欄)",
      },
      {
        title:
          "🐛 練習ログの「日ごとの到達度」から 11 日目より前の日へ飛んだときに、その日が開かなかったのを直しました",
      },
      {
        title:
          "📈 練習ログに「技ごとの推移」を足しました (最初に落ちた技の回数を週ごとに並べ、どの技を越えて、今どの技で止まっているかが分かります)",
      },
      {
        title:
          "🪂 練習ログで死因が「不明」と出ていた死亡を、「環境 (落下など)」と表示するようにしました (敵の技でない死亡で、FFLogs にも技名がありません)",
      },
      {
        title:
          "🪂 「環境 (落下など)」の死亡に、落ちる前に最後に受けた技を「推定」として添えました (死因ではなく、どの場面で落ちたかの手がかりです)",
      },
      {
        title:
          "🪂 前の練習の「環境 (落下など)」にも、最後に受けた技の「推定」を付けます (夜の同期で数日かけて増えていきます)",
      },
    ],
  },
];
