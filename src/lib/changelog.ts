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
          "🩺 設定 (管理者): エラー画面が出たときの内容を残し、「画面のエラー」で読めるようにした (ページ・エラーの文・直前に開いたページの順。誰の画面で起きたかは残さない)",
      },
      {
        title:
          "🩺 設定の自動処理: 合言葉 (CRON_SECRET) の合わない呼び出しを断ったとき、そのジョブに 1 行出すようにした (「呼ばれていない」と「呼ばれたが断った」を見分けられる)",
      },
      {
        title:
          "🩹 公開デモ: FFLogs 同期が毎晩「失敗」と記録されていたのを、「何もせず終了」にした (デモは FFLogs につないでいない)",
      },
      {
        title:
          "🩹 練習ログ: pull を別のコンテンツへ付け替えたとき、その pull に付けたミス注釈も一緒に付いていくようにした (前は元のコンテンツに残り、付け替え先の傾向に出なかった)",
      },
      {
        title:
          "♿ 自分のジョブ: キーボードで選択肢を動かしただけでは保存されないようにした (Enter か「追加」ボタンで追加。マウス・タッチは今までどおり、選んだ瞬間に追加)",
      },
      {
        title:
          "♿ 自分のジョブ: チップの × で外した後、フォーカスが隣のチップの × (無ければ追加の欄) に移るようにした (前はページの先頭に外れ、続けて外すには Tab でやり直しだった)",
      },
      {
        title:
          "🌐 英語表示: 練習ログの「ログが欠けている日」と、設定の中止した予定・催促のプレビュー・過去日程などで、日付の曜日が日本語のまま出ていたのを直した",
      },
      {
        title:
          "📝 設定の自動確定: 「参加可能な人数」が × 以外 (△ などの未定を含む) を数えることと、予定の行の人数とは数え方が違うことを、説明に書いた",
      },
      {
        title:
          "🗓 設定のスケジュール一覧 (管理者): 「予定を空にする」を足した (消える予定・確定・期間・出欠・ログの数を見せてから消す。前は、予定が残るスケジュールを消すには表示中に切り替えて 1 件ずつ消すしかなかった)",
      },
      {
        title:
          "🔍 データの取り込み (管理者): 「件数を確認」が、上書きになる行のうち中身が実際に変わる行と、今と同じ行を分けて出すようにした (前は ID の重なりしか分からなかった)",
      },
      {
        title:
          "🔍 データの取り込み (管理者): 確認をやり直して失敗したとき・取り込んだ後に、前の確認の件数が出たまま残らないようにした (前は、古い件数のまま取り込みへ進めた)",
      },
    ],
  },
];
