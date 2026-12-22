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
          "📶 ボタンやチェックを押した瞬間に通信が切れると、ページごとエラー画面に替わっていたのを直した (その場に「通信に失敗しました」と出て、入力も画面も残る。何も起きなかったように見えていた所も同じ通知を出す)",
      },
      {
        title:
          "🧯 アプリの外枠で起きたエラーが、白地に英語の画面 (This page couldn't load) になっていたのを、アプリの色と表示言語の画面にした (「読み直す」「トップへ戻る」が出て、設定の「画面のエラー」にも残る)",
      },
      {
        title:
          "📱 スマホで設定を開くと、一番下の「閉じる」が画面の外に出ていたのを直した (どの画面の高さでもダイアログが画面に収まり、中だけを送れる。背の低い PC の窓でも同じ)",
      },
      {
        title:
          "🧭 存在しない URL を開いたときの画面を、アプリの見た目と表示言語にした (スケジュール・コンテンツの一覧へ戻るリンクつき。以前は英語の 1 行だけで、戻る先が無かった)",
      },
      {
        title:
          "🔒 軽減表・ロット管理が未設定のコンテンツで、管理者でない人にも URL の登録フォームが出ていたのを直した (押すと断られていた。管理者でない人には「まだ登録されていません」の案内だけを出す)",
      },
      {
        title:
          "📅 TOP の「次回開催日」で時刻が 2 回出ていたのを直した (見出しは日付だけ、時刻は横の 1 か所。時刻を後から変えた予定で、見出しに古い時刻が残るのも直る)",
      },
      {
        title:
          "🌐 英語表示: 難易度のバッジ「絶」「零式」を Ultimate / Savage と出し、未回答の人の名前の区切りを「, 」にした。スマホでは、パンくずの Contents と攻略リンクの「既読にする」を押しやすくした (当たり判定だけを広げた)",
      },
      {
        title:
          "🤖 外部連携 (Muse などの AI): pull 1 本ごとの中身を読めるようにした (戦闘時間・到達フェーズ・残り HP・死亡の時系列・フェーズの切り替わり・チームのミス注釈。発行済みのキーでそのまま使える。プレイヤー名と個人の注釈は出さない)",
      },
      {
        title:
          "🤖 外部連携 (Muse などの AI): 練習セッションの集計と進捗サマリーで、同じ夜を 2 人が上げた pull を 1 本に数えるようにした (画面と同じ数え方。そういう夜だけ、pull 数・討伐数・戦闘時間・死亡の集計が今までより減る。外の側で前の数字を保存している場合は取り直す)",
      },
      {
        title:
          "🤖 外部連携 (Muse などの AI): 練習セッションの集計と進捗サマリーが、pull が 1000 本を超えると古い日を落としていたのを直した (絞り込みに当たる pull を全部数える。1000 本を超えるコンテンツと、コンテンツを指定しない読み取りで、練習日数・pull 数・討伐数が今までより増える。外の側で前の数字を保存している場合は取り直す)",
      },
    ],
  },
];
