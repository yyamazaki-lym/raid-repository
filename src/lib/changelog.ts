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
          "⏱ 煉獄編の「クリアまでの累計時間」に、題名に 2 つのコンテンツを書いた動画 (「煉獄零式2層＋絶竜詩42日目」) も入るようにしました",
      },
      {
        title:
          "🧹 メンテナンスの「クリア再計算」と「動画メタ取得」が、変わっていないものまで「更新」「取得」の件数に入れていたのを直しました",
      },
      {
        title:
          "⏱ 「クリアまでの累計時間」に、クリアした日の動画そのものが入っていないことがあったのを直しました。コンテンツの一覧と動画のページで、同じ値になります",
      },
      {
        title:
          "📅 YouTube の動画を手で足すと、題名に日付があっても、投稿日が YouTube の公開日になっていたのを直しました (題名の日付になります)",
      },
      {
        title:
          "🏆 一覧を開いてすぐにトロフィーを押すと、何も起きないことがあったのを直しました",
      },
      {
        title:
          "🏆 動画を手で足したとき、題名の日付が「【12/20】」のように年の無い形で、投稿日も取れない動画だと、初クリアの日が足した日になっていたのを直しました (題名の日付になります)",
      },
      {
        title:
          "🏆 題名に日付の無いクリア動画を未明 (0 時〜9 時前) に投稿していると、トロフィーを押しても「クリア動画が見つかりませんでした」になることがあったのを直しました",
      },
      {
        title:
          "🏆 一覧のトロフィーから動画へ飛んだとき、枠がすぐ消えることがあったのと、同じ日に動画が 2 本あるとクリアでない方に枠が付くことがあったのを直しました",
      },
      {
        title:
          "🤖 練習ログ: 練習日の行から、その日の「AI の分析」(日次) へ飛べるようにしました。日次の分析が届いていない練習日は、管理者にだけ知らせます",
      },
      {
        title:
          "🤖 外部連携 (Muse などの AI): 件数が多いと 1000 行で切れていたのと、開催時刻を変えた日が 2 件に見える・変える前の時刻が返るのを直しました (MCP は、複数の要求を 1 回にまとめた送り方も受けます)",
      },
      {
        title:
          "🤖 外部連携 (Muse などの AI): ロット・攻略ドキュメント・日付メモの一覧を続きのページまで読むと、同じ行が 2 回出たり、抜けたりすることがあり得たのを直しました",
      },
    ],
  },
];
