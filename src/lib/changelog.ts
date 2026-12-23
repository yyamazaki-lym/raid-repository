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
          "🧭 練習ログに「AI の分析」のカードを足しました。外部の AI (Muse など) が送った日次・週次の分析を、管理者が確かめて承認すると、メンバーに見えます",
      },
      {
        title:
          "🤖 外部連携 (Muse などの AI): 進捗サマリーの数え漏れを直した (練習日が 200 日を超えても pull 数・討伐数を全部足す。直近 10 回の死亡の集計が 1000 本で切れない。残り HP の最高到達は、100 倍で保存された値が混ざっていても正しく比べる。外の側で前の数字を保存している場合は取り直す)",
      },
      {
        title:
          "🤖 外部連携 (Muse などの AI): 練習ログの集計で、同じレポートに混ざった別のコンテンツの pull を数えないようにした (零式など層で分けるコンテンツだけ。画面の練習ログと同じ数え方。pull ごとの一覧には行を残して印を付ける。外の側で前の数字を保存している場合は取り直す)",
      },
      {
        title:
          "📅 同期式の予定: 管理者でない人が出欠を入れたときも、閉じた直後の表に反映するようにした。シートを切り替えて使っても過去の開催日と出欠が消えず、日をずらす・消すで無くなった予定が「開催した日」として残らないようにした (毎日 21:50 の保存は、登録してあるシート全部が対象)",
      },
      {
        title:
          "🔑 外部連携のキーを、作った人が管理者でいる間だけ使えるようにし、返す範囲と入力の確かめを直しました",
      },
      {
        title:
          "🎬 軽減表の予習モードと練習ログの表、縦に長い編集画面のずれを直しました",
      },
      {
        title:
          "📅 初クリアの日と、時刻を変えた予定の残り時間・カレンダーのずれを直しました",
      },
      {
        title:
          "🔧 Discord の取り込み・ログの同期・通知で、失敗したときに抜けが残るのを直しました",
      },
      {
        title:
          "🖼️ コンテンツの背景画像が左上に寄るのと、低い画面で追加のダイアログのボタンが隠れるのを直しました",
      },
      {
        title:
          "🔑 設定の「外部連携」で、失効したキーと期限が切れたキーを、一覧の下の別枠 (最初は折りたたみ) に分けました",
      },
      {
        title:
          "🧭 練習ログの「AI の分析」で、古い分析も「もっと読む」で開けるようにしました (週次と日次は別々に、対象の日が新しい順)",
      },
      {
        title:
          "🧭 外部の AI の分析を、届いたら自動で公開するようにしました。管理者が承認してから公開する形にも、設定の「外部連携」で切り替えられます",
      },
      {
        title:
          "🧭 練習ログの「AI の分析」を、ふだんは 1 行に畳むようにしました。押すと開きます (統計が下に押し出されないように)",
      },
      {
        title:
          "🎨 練習ログの「AI の分析」を読みやすくしました。課題・良くなった点・次に試すことを色の線で分け、割合を大きくして前回からの増減を出し、フェーズ名に練習ログと同じ色を付けます",
      },
    ],
  },
];
