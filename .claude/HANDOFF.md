# Raid Repository — 引き継ぎノート

> 2.19 (2026-12-23) 時点。完了済 TODO の見出しは `src/lib/changelog.ts` (最新) / `src/lib/changelog-archive.ts` (過去)、本文は `docs/release-notes/`、古い完了記録と過去版番号は `.claude/done.md`。
>
> **残タスクの正本は `docs/backlog.md`。** このファイルは番号体系の索引とコード外の判断待ちを持つ (下記「TODO 番号の体系」)。
>
> **新規会話の手順**: このファイルを読んだ後、TODO 一覧は自動表示せずユーザーの要望を待つ。新規 TODO 追記時は part 単位ではなく TODO 完了時のみ統合追記する (part 細分は commit log に任せる)。

## プロジェクト概要

**Raid Repository** — FFXIV レイド固定向け portal (Next.js 16 + Supabase, single-tenant)

- **Repo**: https://github.com/yyamazaki-lym/raid-repository
- **Path**: `D:\workd\raid-repository`
- **Stack**: Next.js 16.5 (Turbopack) / React 19.3 / Supabase / Tailwind v4 / @base-ui/react / Upstash Redis (レート制限・キャッシュ)
- **Deploy**: Vercel auto-deploy from `main`
- **Version**: `2.19 (2026-12-23)`。`package.json#version` は `1.9.38` のまま (履歴マーカー)、UI は `RELEASES[0].version + .date` を表示 (値は `src/lib/changelog-meta.ts`)
- **Next.js 16 注意**: 破壊的変更含む。`node_modules/next/dist/docs/` を参照すること (詳細は `AGENTS.md`)

## 🔄 保留オペレーション

- **CRON_SECRET の入れ替えの後始末** (2026-10-07 セキュリティ精査の残り)。**値の入れ替えそのものは 2026-10-09 に本番・デモとも済んでいる** (Vercel の env と、pg_cron が使う Supabase の vault の secret `cron_notify_native_schedule_bearer` を新しい値にそろえ、再デプロイ後に毎時の cron 2 本が 200 で通るのを確認。この行は 2026-12-09 まで「未実施」のままで、作業者の手順書の記録と食い違っていた)。残りは、夜間の Vercel cron 3 本 (スナップショット・Discord 取り込み・FFLogs 同期) が新しい値で通っているかを設定の「自動処理」で見ることと、手元の後片付け。作業者が手順書を持っている (手順 10・12・13)。**2026-12-15 に本番の設定の「自動処理」を見た**: 節は「正常」で、夜間の 3 本とも通っている。合言葉の合わない呼び出しを断った行は出ていない。残りは手元の後片付けだけ

(2026-10-02: 残っていた 2 項目をユーザー決定で閉じた — ① Discord 通知トグルは OFF のまま。固定の Discord 運用は別の方法で行っているので、OFF を正式な運用にもしない ② TODO #92 (日付メモの所有者) は 2026-09-09 に所有者限定で決着済み。あわせて所有者不明の行の削除開放 (S-10) と admin の代理作成 (S-11) も閉じ、1 人 1 日付 10 件の上限 (S-3) を入れた。旧い記述 (pg_cron 移管の観察記録・2026-05-08 の pre-check) は git 履歴を参照)

## 📌 次回の作業優先度

> 2026-09-09 更新。**残タスクの正本は `docs/backlog.md`** (調査ノート
> `docs/ff14-tools-research-2026-09-06-wide.md` が根拠)。このファイルは
> 「番号体系の索引」と「コード外の判断待ち」だけを持つ。

残っている実装は **W-9 + UI-13 (軽減の計画 × 実測) のみ**で、これは 8.0 の
軽減再編後に着手する方が保守的に有利 (調査ノート自身の判断)。TODO #11
(パフォーマンス) は休眠中。L-24 (シートのキャッシュの作り直し) は 2026-11-20〜22
に実装・本番確認まで済み、2026-12-07 に最後の条件 (実行時エラー 0 件) も満たして
閉じた (下の「完了済み TODO」)。

手が空いたときに拾う順:

1. **実機確認** (ユーザー操作が必要。下記「実機確認待ち」)
2. **保留** (`docs/backlog.md` の G-1 DB デプロイの承認制 / G-2 main のブランチ保護。
   2026-11-25 にユーザー判断で保留のまま。旧「判断待ち 2 件」(Discord 通知 / TODO #92)
   は 2026-10-02 に閉じた)
3. **8.0 の残り** (W-33): 発表内容は 2026-12-07 に確かめて
   `docs/patch-8.0-readiness.md` に反映した (発売 2027-02-23、新難易度は「改」、
   零式はロット廃止、アライアンスレイド零式は 2 層)。アライアンスレイド零式の層数の
   想定 (2 層) も同日に直した。残りは (1) ④ 立ち上げウィザードを作るかのユーザー判断
   (提案は 8.01 のパッチノート後。**2026-12-15 に「後に回す」と決定** — 作るかどうかは
   まだ決めていない。こちらから蒸し返さない)、(2) 発売後のチェックリスト
4. W-9 + UI-13 (8.0 後)

## 🔢 TODO 番号の体系

番号が 3 系統あるので、**接頭辞で出どころを見分ける**。混ぜて振り直さない
(過去の `changelog.ts` / PR 本文が参照キーとして持っているため)。

| 体系 | 例 | 出どころ | 一覧の場所 |
|---|---|---|---|
| `#N` (数字のみ) | #11 / #92 | 2026-04〜07 の履歴上の通番。`changelog.ts` の参照キー | このファイルの「未完了 TODO 一覧」 |
| `W-N` / `UI-N` / `B-N` | W-9 / UI-13 / B-5 | 調査ノート (`docs/ff14-tools-research-2026-09-06-wide.md`) の項目番号。W=機能、UI=画面、B=第 1 回ノートの項目 | `docs/backlog.md` |
| `L-N` | L-7 / L-8 | 実機で出た要望・不具合。調査ノートに番号が無いので `docs/backlog.md` 側で採番 | `docs/backlog.md` |

⚠ **新しい実機要望は `L-N` を `docs/backlog.md` で採番する** (このファイルの
`#N` を伸ばさない)。`#N` は既に閉じた体系で、`changelog.ts` の過去エントリが
参照しているキーなので現状のまま凍結する。

## 未完了 TODO 一覧

ページ / 領域ごとに分類。番号は上表の体系に従う。

### 🗓 スケジュールページ (`/` = top)

| # | 項目 | 規模 |
|---|---|---|
| _(現在なし)_ | — | — |

### 📂 カテゴリ詳細ページ (`/category/[slug]`)

| # | 項目 | 規模 |
|---|---|---|
| W-9 + UI-13 | 軽減の「計画 × 実測」3 要素バー / レーン型タイムライン。x 軸に当たる W-10 (雛形の自動生成) は 2026-09-08 実装済み。⚠ **8.0 の軽減再編後に着手する** — シートの略称と FFLogs の正式名が一致せず、計画側の重ね合わせが壊れやすい (調査ノートの判断) | 大 |

### ⚙ 設定 / 管理系 (settings-dialog / maintenance-menu)

| # | 項目 | 規模 |
|---|---|---|
| _(現在なし)_ | — | — |

### 🌐 サイト全体 / 横断 UI

| # | 項目 | 規模 |
|---|---|---|
| 11 | ページ全体のパフォーマンス最適化。phase 1-10 完了済、**休眠中** (新ボトルネック発見時のみ再開)。見送り候補は再検討禁止。詳細: `.claude/todos/11.md` | — |

### 🧹 コードベース最適化 / リファクタ

| # | 項目 | 規模 |
|---|---|---|
| _(現在なし)_ | — | — |

### 🚀 インフラ / デプロイ (コード外作業)

| # | 項目 | 規模 |
|---|---|---|
| _(現在なし)_ | — | — |

## 🔍 実機確認待ち

実装は入っているが、**この環境から確かめられない**もの (実 API に到達できない
/ 実物のシートが要る)。詳細は `docs/backlog.md` の各節か、その日の
`docs/release-notes/` (練習ログの手動の記録は `v2.19-2026-11-08.md`、2026-12-16 の
4 行は `v2.19-2026-12-16.md`、2026-12-22 の 6 行は `v2.19-2026-12-22.md`)。確かめ終えた行は外して「完了済み TODO」にまとめる。

2026-12-10 に、確かめやすい順の 3 つの表に分けた (行の中身は変えていない)。
表の中も、上にあるものから拾う。「後日行う」「OFF のまま」と決めた行は各表の下の方に置いた。

### 1. 見るだけで確かめられるもの (保存を伴わない)

開いて見る・押して閉じるだけで、データは変わらない。上から順に拾う。

| 対象 | 何を見るか | 外れていたら疑う場所 |
|---|---|---|
| 通知の閉じるボタン (#542、RI-9) | スマホの幅で、通知の閉じるボタンが押せる位置・大きさで出るか (dev のスマホ幅では通知そのものを撮れなかった)。エラーが 8 秒残るか | `ui/sonner.tsx` |
| URL 識別子の誤りと重複の案内 (#540、RH-5 → #594) | コンテンツ一覧の「追加」で、既にある URL 識別子 (大文字・全角でも) を打つと、欄のすぐ下に「このURL識別子は既に使用されています」が出て「追加」が押せないか。形の誤り (空白・先頭のハイフンなど) も同じ所に出るか。**保存は要らない (打つだけで出る)**。2026-12-21 (#594) に、押した後にダイアログの一番下に出る形から、打っている途中に欄の下に出る形にした (利用者の要望「識別子まわりは適切に処理したい」)。デモの DB につないだ開発版で、重複 3 通り・形の誤り 2 通り・正しい形・空・日本語入力の変換中を確かめた。送った後の重複 (一覧を読んだ後に別の人が作った場合) はサーバーが今までどおり断り、欄へフォーカスを戻す | `category-form-dialog.tsx` の `slugProblem`・`category-slug.ts` の `normalizeCategorySlugInput`・`isTakenCategorySlug` |
| W-8 死亡の直前 | 実 pull を 1 つ開いて直前の被弾が並ぶか。**2026-12-15 に本番で見た: 並ばない。** 「8:13 DEA」のような行だけが出た (FFLogs の `events(dataType: Deaths)` が時刻と `type: "death"` しか返さない)。同じ日の PR で、時刻しか取れないときは行を出さず「FFLogs からは死亡の時刻しか返りませんでした」と伝えるようにした。**2026-12-16 に取り方を直した** (`docs/backlog.md` の L-25): 死亡の一覧と名前の表を読んだ後、死亡ごとに直前 10 秒の被ダメージと付与・弱体を読み直す。配った後に本番で 1 回押して、各行に HP (致命の一撃の前)・シールド・効果が出るか、ダメージダウンの印が付くかを見る。断られたら FFLogs の理由の文がそのまま出る。1 回に使ったポイントは本番の runtime logs の `[death-leadup] points` の行に出る。**2026-12-17 に本番で押した (12-15 の 1 本目・死亡 8 件): ジョブは 8 行とも出たが、HP・シールドは 8 行とも空、効果は 3 行だけで本人が自分に掛けたものしか無かった。ポイントは 1 点。** 別名で束ねた 1 本の問い合わせで `nextPageTimestamp` をたどっていなかったのが原因と見て (FFLogs の API の説明に「互換の events の欄はまとめて扱われ、続きの時刻を共有する」とある)、同じ日に events を 1 つずつ・ページをたどる・人で絞らない形に直した (`docs/release-notes/v2.19-2026-12-17.md`)。**配った後に同じ pull をもう一度押して、HP・他の人が掛けた効果 (Medica III など) が出るかを見る**。ログの `damageEvents` が 0 なら被ダメージの取り方をさらに疑う。**同じ日に配った後に押した: HP は 8 行とも出た** (問い合わせ 6 回・6 点・打ち切りなし)。FFLogs の画面と突き合わせると、効果は死亡の記録の時点 (致命の一撃の約 2 秒後で、効果は全部外れた後) を見ていて、シールドは % を単位なしで出していた → 同じ日に、効果は致命の一撃の時点・一撃の `buffs` も合わせる・シールドは % に直した。**配った後に、12-15 の 1 本目の 12:25 BRD の行に Dark Missionary・Kerachole・Well Fed・Troubadour・Tempera Grassa が出て、シールドが 9〜10% で出るかを見る**。**#571 を配った後に押した: 5 つのうち Troubadour 以外の 4 つが出て、シールドは 9%、PLD の Raise は消えた** (はみ出し 0)。Troubadour は計算の後に掛かっていて、当たりの方の `buffs` にしか無かった → 両方を読むように直した (#572)。**#572 を配った後に押した: 12:25 BRD の行に FFLogs と同じ 5 つ (Dark Missionary・Tempera Grassa・Kerachole・Well Fed・Troubadour) が出た** (ほかに Damage Down・Kerakeia・Spell-in-Waiting の Return など)。8 行ともはみ出し 0 (PC の幅)。1 回 6 点・問い合わせ 6 回。残りは、スマホの幅で見ることと、他の pull (討伐の pull・死亡の少ない pull) で押してみること。**同じ日に利用者の要望で、既定は軽減・防御と弱体だけを出す形にした** (攻撃用のバフ・食事は「ほか N」、切り替えで全部)。dev では本番の 8 件と同じ形の作り物で測った。**配った後に本番で押した (12-15 の 1 本目)**: 8 行とも作り物と同じ分け方で、「ほか」に入ったのは攻撃用のバフ (Fight or Flight・Requiescat・Wanderer's Minuet ほか)・構え (Iron Will)・回復 (Kerakeia・Medica III・Kardia)・食事だけ (防御の効果の漏れなし)。はみ出し 0。残りは、他の pull・他のジョブの組み合わせで漏れが出ないかと、スマホの幅。**2026-12-18 に本番で、ヘビー級の 09-01 の 1 本目 (1 層の討伐・死亡 3 件・黒魔・白魔・リーパーほか) を押した**: 3 行とも HP が出て、「軽減: Desperate Measures」(学者の展開戦術) と「弱体: Magic Vulnerability Up / Sustained Damage」、4:02 の黒魔にダメージダウンの印。「ほか」は攻撃用 (Firestarter・Enhanced Gibbet)・敵の印 (Crest of Time Returned)・食事だけ。はみ出し 0。1 回 4 点・問い合わせ 4 回。**残りはスマホの幅だけ** (Claude in Chrome では窓の幅を変えられなかった) | `death-leadup.ts` の `buildLeadUpEventsQuery`・`collectLeadUpEventPages`・`readLeadUpWindow`・`death-leadup-actions.ts` |
| 軽減表の予習モード (2026-12-16) | 本番の軽減表のタブで「予習モード」を開き、動画タブの攻略動画を選んで再生する。戦闘が始まる場面で「いまを戦闘開始に」を押すと、「戦闘 m:ss」と「いま / 次 (あと N 秒)」が動き、時刻の合うカードが目立つか。一覧の行を押すと動画がその時刻へ移るか。読み直しても戦闘開始の秒が残るか (端末ごと)。**本物のシートと本物の動画では未実測** (dev では作り物の 40 行の表とデモの動画で、幅 3 つを測った)。枠が出ないときは、シートの時刻の列が `0:16` の形で読めているか (`parseTimelineSeconds`) と、動画タブに YouTube の動画があるかを疑う。再生位置が読めないときは、その動画の埋め込みの許可を疑う。**2026-12-17 に本番 (絶もうひとつの未来の軽減表・動画タブの「[2026 09 18] … Day1」、PC の幅) で確かめた**: 枠が出て、時刻の一覧 (0:00 開幕・0:15 サイクロニックブレイク…) が並ぶ。消音で再生 →「いまを戦闘開始に」→ 戦闘 0:03 → 0:13 と進み、「次 サイクロニックブレイク あと 12 秒 → 2 秒」。0:21 で一覧とシートのカードの両方が「いま」の印になる。一覧の 0:00 を押すと戦闘 0:34 → 0:01 に戻る。読み直しても戦闘開始 (16.3 秒) が残る。確かめた後、端末に覚えた値は消した。スマホの幅では見ていない (**残りはスマホの幅だけ**)。2026-12-18: 公開デモには枠が出るコンテンツが無い (7 つとも軽減表の HTML に「予習モード」が 0 件。対照の「軽減表」は各 8 件。時刻の読める行か YouTube の動画が無い) ので、スマホの幅は本番の画面か実機で見る | `sheet-csv.ts` の `parseTimelineSeconds`・`mitigation-prep.tsx`・`mitigation/page.tsx` |
| TOP の過去日程の表と重さ (#593・#598・#600、2026-12-21) | Android の Chrome で TOP の表のアイコン (過去日程の詳細) を押すと、表は枠の中だけで横に送れ、ページごとは横に送れないか。もう一度押すと表が閉じるか (前は閉じても表が出たまま残り、ページごと横に送れる状態が続いた)。TOP の重さが前より軽く感じるか (表を開いたまま覚えていると、読み込むたびに表を描く)。手元の模擬 (幅 360・指の操作) では、開いてもページ 360px・もう一度押すと閉じる・PC のマウスの覗き見は今までどおり、を確かめた。重さの主な原因は表ではなく背景のアニメ (雪・格子) で、何もしない 30 秒に主スレッドが約 6.4〜7.6 秒動いていた (本番と同じビルド・過去日程 26 行の作り物・CPU 4 倍遅く)。**#598 でタッチ端末ではアニメを止めた** (#599 のマージで一度打ち消され、#600 で戻した)。#600 を配った後の公開デモ (スマホの模擬) で、何もしない 30 秒の主スレッドは TOP 7,443ms → 2ms・動画のページ 8,125ms → 3ms。表の描き方そのものは変えていない (開く時間は 161〜769ms でばらつき、アニメの有無で変わらない)。詳細は `docs/backlog.md` の「TOP が Android で少し重い」 | `schedule-list.tsx` の表の枠の `relative`・`schedule-page-body.tsx` の `ToggleButton` の `pointerType`・`globals.css` の `@media (pointer: coarse)` |
| 練習ログの日ごとの行 (#593、2026-12-21) | スマホで練習ログの「到達度の推移」の行が画面に収まり、バーが見えるか (幅 360 未満では最高の到達が 2 行になることがある)。手元の模擬では幅 320・344・360 ではみ出し 0、バーは 22・46・38px (直す前の 360 は約 8px) | `logs-view.tsx` の日ごとの行の `w-[3.25rem]`・`max-[359px]:w-[5rem]` |
| タブの列が貼り付く瞬間 (#597、L-26、2026-12-21) | Android の Chrome でコンテンツのページ (動画・攻略・練習ログなど) を下へ送り、タブの列 (サブバー) が上に貼り付く瞬間・外れる瞬間に、中身が跳ねないか・列が小さくならないか (前は列が 38 → 34px に縮み、動画のページでは中身が 79px 跳ねた)。手元の模擬と、配った後の公開デモ (幅 360・2px ずつ送る) では、跳ね 0・列は 38px のまま・貼り付きの切り替わりは行きと戻りで 1 回ずつ | `action-slot.tsx` の `useHoldParentHeight`・`sub-tabs.tsx` の貼り付いたタブの余白 |
| 設定のダイアログの縦の収まり (#605、2026-12-22) | スマホで設定を開き、一番下の「閉じる」が画面の中に全部見えるか・本文だけが中で送れるか (前は「閉じる」が画面の下に出ていた。右上の × では閉じられた)。手元の模擬では 9 つの画面の大きさ (320×568〜412×915 と、背の低い PC の窓) で下に切れる 0px | `settings-dialog.tsx` のダイアログの高さの上限と本文の `min-h-0` |
| 存在しない URL の画面 (#605、2026-12-22) | 存在しない URL (例: `/nonexistent-page`) を開くと、アプリの見た目と表示言語で、「スケジュールへ」「コンテンツの一覧へ」のリンクが出るか。無効にしたタブの古い URL (ポータルの中の `notFound()`) では、ヘッダーとナビが残るか (デモに無効のタブが無く、こちらは画面で見ていない) | `not-found-card.tsx`・`app/not-found.tsx`・`app/(portal)/not-found.tsx` |
| 未設定の軽減表・ロット管理 (#605、2026-12-22) | 管理者でないメンバーで、スプレッドシートの URL が未設定のコンテンツの軽減表・ロット管理を開くと、入力欄が無く「まだ登録されていません」の案内だけが出るか。管理者には今までどおり登録フォームが出るか (開発版の管理者と、管理者でない設定の両方で確かめた。本番の本物のメンバーでは未実測) | `SheetUrlOnboarding` の `canEdit` |
| TOP の「次回開催日」の時刻 (#605、2026-12-22) | TOP の「次回開催日」のカードで、時刻が 1 回だけ出るか (前は見出しと横の 2 回)。開発版のデモのデータで確かめた。本番 (同期式) の実際の予定では未実測 | `next-session-card.tsx`・`attendance-times.ts` の `dateLabelWithoutTimes` |
| 押した瞬間に通信が切れたとき (#603、2026-12-22) | スマホを機内モードにしてから、学習パスのチェック・マクロの「採用中にする」・言語の切り替えなどを押すと、ページがエラー画面に替わらず、「通信に失敗しました。もう一度お試しください」の通知が出て画面と入力が残るか (保存は届かないので何も変わらない)。手元では、デモの DB につないだ開発版で保存の通信だけをブラウザの出口で失敗させて確かめた (実際に通信の悪い回線では未実測)。アプリの外枠で起きたエラーの画面 (`global-error.tsx`。暗い背景に「読み直す」「トップへ戻る」) は、本番のビルドでは見ていない — わざとは起こせないので、設定の「画面のエラー」に記録が出たときに見る | `src/lib/safe-action.ts` の `safeAction`・`src/app/global-error.tsx` |
| 予習モードの一覧と戦闘開始 (#620、2026-12-23) | 上の「軽減表の予習モード」を見るときに、いっしょに見る: 再生が進むと、一覧がいまの行まで送られるか (前は動かないことがあった)。別の攻略動画へ替えて戻っても、戦闘開始の秒が残るか (前は 1 つだけで消えた)。デモに軽減表が無いので、一時ページで確かめた | `mitigation-prep.tsx`・`mitigation-prep.ts` |
| 背の高い編集画面 (#620・#625、2026-12-23) | スマホの縦と横で、コンテンツの編集・マクロの編集・候補日の追加・動画とリンクと画像の追加を開き、一番下の保存のボタンが画面の中に見えるか。手元の模擬では 5 つの大きさで切れ 0px | `category-form-dialog.tsx`・`macros-list.tsx`・`candidate-date-dialog.tsx`・`link-form-dialog.tsx`・`image-form-dialog.tsx` |
| 背景画像の位置 (#625・#626、2026-12-23) | コンテンツ一覧で、背景画像のあるカードの見え方を見る。位置を決めていないものは中央になった (前は左上に寄っていた)。わざと左上にしていたものがあれば、編集画面で選び直す。デモには背景画像が無いので、本番でしか見えない | `types.ts` の `clampPercent`・`schema.sql` 2 章 |
| 一覧のトロフィー (#621、2026-12-23) | コンテンツ一覧のクリア日 (トロフィー) を押すと、動画タブでクリアの動画まで送られて枠が付くか (前は「クリア動画が見つかりません」になることがあった) | `category-list.tsx`・`videos-list.tsx` の `findVideoIdByDate` |

### 2. 保存を伴うもの (admin が書き込む)

押すとデータが変わる。試すなら、変わってよい状態で (公開デモか、あとで戻せる値で)。

| 対象 | 何を見るか | 外れていたら疑う場所 |
|---|---|---|
| 予定を空にする (#556、RG-3) | admin で 設定 → 「スケジュールの一覧」(2026-12-18 までの見出しは Native Schedules)。表示中でも既定でもないスケジュールの行の「予定を空にする」(カレンダーに × の印) を押すと、消える中身 (予定・確定・期間・出欠の回答・ログの URL の数) が確認に出るか。「キャンセル」で何も消えないか。**消すと元に戻せない** ので、試すなら試し用のスケジュールを足して予定を 1〜2 件入れたもので (予定を足すには一度そのスケジュールを表示中にする)。消した後、そのスケジュールを削除できるか。既定と表示中の行ではボタンが押せないか (dev では、画面からサーバーの DB の手前までを差し替えで、消す SQL を PGlite に schema を当てた DB で、別々に確かめた)。**2026-12-14 に、許可を受けてデモの DB で実際の削除まで通した** (デモの DB につないだ dev・差し替えなし): 試し用のスケジュールに予定 4 件 (過去の候補・過去の中止・未来の候補・未来の確定)・出欠 3 件 (うち 2 件は過去の予定)・ログの URL 1 件を足す → 確認に「予定 4 件（うち確定 1 件）・出欠の回答 3 件・ログの URL 1 件」→ 送る数を 1 つ減らすとサーバーが断り 1 件も消えない → 消すと予定 4・出欠 3・ログ 1 がちょうど消え、既定のスケジュールの 95 件・出欠 116 件・ログ 22 件は変わらない → もう一度押すと「予定はありません」→ スケジュールを削除できる。試し用の行は残していない。**残りは、本番の DB と、配った画面 (公開デモ・本番) で admin が押すこと**。同じ日の見直しで、「表示中かどうか」の判定は、設定を読めなければ断るようにした (空にする・削除の両方。前は読み取りの失敗で既定に倒れた。Action の実物を偽の DB につないだ検査で確認。本物の DB で読み取りを失敗させた実測は無い) | `native-schedules-actions.ts` の `clearNativeScheduleSessionsAction`・`native-schedule-clear.ts`・`native-active.ts` の `readActiveNativeScheduleIdStrict` |
| ミス注釈の「数えない」(2026-12-16) | 開幕の確認やわざとのリセットの pull を開き、注釈で「数えない (捨て・リセット)」を選ぶと「自分」が押せなくなり、チームで付くか。付けた後にページを読み直すと、ワイプ原因 (ページ全体のカードと、その日の行) からその pull が外れるか。pull 数・討伐・トレンドは変わらないか。ミス注釈の傾向と「振り返りをコピー」には出ないか。**2026-12-18 に、許可を受けてデモの DB で実際の保存まで通した** (デモの DB につないだ開発版・使い捨ての headless Chrome): 絶もうひとつの未来の 07-10 の 1 本目 (P4 残 27.3%・死亡あり) で「数えない」を選ぶと「自分」が押せなくなり「チーム」が選ばれたまま → 追加 → 読み直すとページ全体のワイプ原因が 90 → 89 wipe、pull 数は 105 のまま → 注釈を消して読み直すと 90 wipe に戻り、その pull の注釈は 0 件 (試した注釈は残していない)。**残りは、その日の行のワイプ原因と、ミス注釈の傾向・「振り返りをコピー」に出ないかを画面で見ること**。⚠ 注釈は新しい 400 件までしか読まないので、それより古い印は外れない | `pull-note-tags.ts` の `discardedPullKeys`・`logs-view.tsx` の `wipeCountedFights`・`day-row.tsx` |
| ジョブの選択 (#555、RI-11) | 自分のページ (`/me`) か軽減表のタブの「ジョブを追加」で、キーボードの ↓ で選択肢を動かしても保存されず (「○○ を追加」のボタンが出る)、Enter かそのボタンで追加されるか。マウス・スマホでは、今までどおり選んだ瞬間に追加されるか (dev では保存を止めて、キー入力は実際の入力経路で・マウスはイベントの順を作って測った。**スマホの native の一覧と、実際の保存は未実測**)。**チップの × で外した後** (同じ日に直した): Tab でチップの × へ行き Enter で外すと、フォーカスが次のチップの × (最後の 1 つなら「ジョブを追加」の欄) に移り、続けて Enter で外せるか (dev では保存を DB の手前で返す形にして、直した版と直す前の対照を測った。読み上げソフトでは未実測) | `my-job-picker.tsx` の `viaKeyboard`・`pendingChoice`・`remove` |
| ミス注釈の付け替えへの追従 (#555、RH-1) | ミス注釈の付いた pull を、設定の「URL から取り込む」の「このコンテンツに割り当て」か「いまの分類器で再分類」で別のコンテンツへ移すと、注釈が移した先の練習ログの傾向に出るか (**付け替えは pull の行を書き換えるので、試すなら変わってよいレポートで**。dev ではデモの DB で読み取りまで: 注釈 13 件・ずれ 0 件。書き込みは止めて測った)。前からずれていた注釈は、次の同期の後に合う。注釈が 1000 件を超える形は、同じ日の見直しで読み取りのページ送りを直し、追従の実物を偽の DB につないだ検査で確かめた (画面からは作れない量) | `pull-note-category-sync.ts`・`planPullNoteCategoryMoves` |
| 催促の文面の保存 (#549) | 設定 → 出欠の催促 で文面を変えて保存し、開き直しても残るか。プレビューと実際の催促が変えた文面になるか。空にして保存すると既定の文面に戻るか。**2026-12-18 に、許可を受けてデモの DB で保存まで通した** (デモの DB につないだ開発版): 中身が同じ間は「文面を保存」が押せない → 試しの文面で保存すると「催促の文面を保存しました」→ 読み直しても残る → 元の値 (空 = 既定の文面) に戻して保存すると「催促の文面を消しました (既定の文面に戻りました)」→ 読み直すと空。**残りは、実際の催促 (Discord への投稿) が変えた文面になるか** (投稿を伴うので押していない) | `setAttendanceReminderTemplateAction`・`attendance-reminder-section.tsx` の `onSaveTemplate` |
| ふつうの編集が保存できるか (#547、RG-12) | コンテンツ・リンク・マクロ・ウェイマーク・募集文・BiS・予定の時刻と備考・メンバー・自分のコメントを 1 つずつ編集して、今までどおり保存できるか (0 行なら失敗にする分岐を足した。保存を伴うので押して確かめていない) | 各 `*-actions.ts` の `.select("id")` と `noPermissionError` |
| 並べ替えのキーボード操作 (#547、RI-2) | 並べ替えのつかむ所へ Tab → Space → 矢印 → Space で順が変わり、読み直しても残るか (dev ではコンテンツの一覧で、保存の呼び出しまで。保存そのものは止めて測った)。マクロ・ウェイマーク・BiS はつかむ所を開閉ボタンの外へ出したので、マウスでの並べ替えと開閉が前と同じに動くか | `use-sortable-reorder.ts` の `useReorderAccessibility`・各一覧の `setActivatorNodeRef` |
| 画面の入力の取りこぼし (#539、RE-3〜RE-12) | 保存を伴うので押して確かめていない。通知の設定でチャンネル ID を保存しても書きかけのテンプレートが残るか / コンテンツの新規作成で Discord・難易度・タブの設定が保存されるか (RE-6) を優先して見る | `native-discord-notify-section.tsx`・`category-form-dialog.tsx` の `followUp` |
| キーボードと読み上げ (#542、RI-1 / RI-6 / RI-10) | 出欠・時刻・Logs の URL の小窓を Esc / Enter で閉じると開いたボタンへ戻るか (Logs の URL の小窓は 2026-12-10 に dev で実測: キーボードで開いて Esc → 開いたボタンへ戻る / http(s) でない値で Enter → 送らずに開いたまま、Esc で戻る / マウスで開いて外を押す → 戻さない。デモに確定の予定が無かったので、候補日にも小窓を出す一時の差し替えで測った。#552 でデモに確定の予定を 2 件足したので、実際の確定の行で試せる (選んだ日が過ぎても、次にデモの seed が流れたときに足し直す。無いときは Actions の「Deploy Database (Demo)」を手で流す)。URL の追加・削除の保存は未実測)。読み上げソフトで「○ 参加可」と読まれるか・保存の失敗が読まれるか | `ui/popover.tsx` の `returnFocusOnKeyboardClose` |
| コメントの小窓のフォーカス (#546、RI-1 の残り) | メンバーの名前の横のコメントの小窓を、キーボードで開いて Esc (自分の欄は保存を Enter) で閉じると開いたボタンへ戻るか。マウスを載せて外しただけのときに、ボタンへ白い枠が付かないか (dev の検証用のページで両方実測。実際のスケジュール表の中では未実測) | `comment-popover.tsx`・`native-member-comment-popover.tsx` の `closedByHover` |
| 除外したレポートの解除 (#543、RF-4) | 「URL から取り込む」に「除外しているレポート」が出て、「除外を解く」のあと URL を貼って取り込み直せるか (dev では一覧と解除の画面まで。実際の行の削除は未実測) | `listBlockedFflogsReportsAction`・`unblockFflogsReportAction` |
| 「ウェブに公開」だけのシート (#533、2026-12-08 精査 RA-4) | 共有せず「ウェブに公開」しただけのシートを軽減表に貼り、全行の表の取得に Google がどう応えるか (ログイン画面か別の形か)。Google のアカウントで公開設定を変えて試す | `sheet-table.ts` の全行の表の「非公開だった」印 (`deniedTtlSeconds`) |
| 練習ログの手動の記録 (#499) | admin で手動の記録の保存・削除ができるか (デモでは読み取りまで実測)。**後日行う (2026-12-09)** | `practice-log-manual-actions.ts` |
| 「中止だった」の直後の表示 (#533、2026-12-08 精査 RA-5) | 公開デモ (本物の Upstash) に admin でログインし、欠けている日のカードで「中止だった」を押した直後にその日が消えるか。手動の記録の保存・削除の直後も同じ。デモの DB につないだ dev (保存先はメモリ) では 0.5 秒で消えるのを実測済み。**後日行う (2026-12-09)** | `invalidateMissingPracticeDays` (`practice-log-missing-days.ts`) と、それを呼ぶ admin の Server Action 15 個 |
| 週次の消化チェックを一般メンバーが書く (TODO #94、2026-08-28) | admin でないメンバーがロットのタブで自分の消化チェックを付け、読み直しても残るか・ほかの人の行は変えられないか。2026-08-28 の完了記録 (`.claude/done.md`) の「未検収」3 つのうち、確かめた記録が見つからない 1 つ (練習ログの同期とシートのカード表示は、その後に本番で確かめた記録がある) | `loot-weekly-actions.ts` の `setMyLootWeeklyStatusAction` |
| 「全 logs URL クリア」(#540、RG-6) | 自前作成式の予定に紐づけたログも消え、件数が過去予定に合算されるか (**消す操作なので、試すなら消してよい状態で**) | `clearAllFflogsLinks` |
| 管理者でないメンバーの出欠の反映 (#618、2026-12-23) | 本番 (同期式) で、管理者でないメンバーが TOP の編集の枠で出欠を変えて閉じると、直後の表に変わった出欠が出るか (前は、入れる前の表が最長 1 分ほど出ていた) | `schedule-cache-actions.ts` の `invalidateScheduleCache` |
| 外部連携のキーの持ち主 (#619、2026-12-23) | 設定 → 外部連携 の一覧に「作った人」が出るか。前からあるキーは、次に使われたときに Discord で確かめて名前が入る。作った人が管理者でなくなると、そのキーは 403 で止まり「停止中」と出る (戻ればまた動く)。デモの DB で、発行 → 使う → 停止中 → 読み取り・メモ → 失効 を通して確かめ、行は消した。**本番で今使っているキーが止まっていないかを見る** | `api-key-owner.ts`・`external-integrations-section.tsx` |

### 3. 条件が揃うまで待つもの

決まった時刻・外の出来事・設定の切り替えを待つ。こちらから急いで起こせない。

| 対象 | 何を見るか | 外れていたら疑う場所 |
|---|---|---|
| 自動確定の数え方 (2026-12-15) | 自前作成式で自動確定を ON にしている環境で、△ (未定) の多い日に全員が入力しても、○・遅刻・一部参加が必要な人数に足りなければ確定しないか。足りていれば今までどおり確定するか (数え方は純関数の検査で、行の人数と 300 通りで一致するのを確かめた。**実際の自動確定は未実測**。本番は同期式なので、この経路は通らない — 試すなら公開デモ) | `attendance-summary.ts` の `countForAutoConfirm`・`native-schedule-auto-confirm.ts` |
| cron の認証で断った呼び出しの表示 (#554、RJ-5) | 合言葉 (CRON_SECRET) を次に入れ替えるとき、呼び出し側を直す前の回のあとに、設定 → 自動処理 のそのジョブへ「合言葉の合わない呼び出しを断りました」の 1 行が出て、直した後の回で消えるか (dev では、DB への書き込みを差し替えて中身を・読み取りに仮の値を差し込んで表示を測った)。**2026-12-14 に、許可を受けて公開デモの FFLogs 同期をわざと違う合言葉で呼んで確かめた**: 合言葉なしは 401 で何も残らない / 違う合言葉は 401 で、`cron_status:auth-failed:fflogs-sync` に 1 行 (時刻・種類・Bearer の形だったかだけ。届いた値は入らない) / 10 秒後のもう 1 回では時刻が変わらない (10 分に 1 回まで) / ジョブの成否の記録 (連続失敗の回数) は変わらない / 設定 → 自動処理 のそのジョブに 1 行出る (日本語・英語。デモの DB につないだ dev で見た)。確かめの後、その 1 行は DB から消した。**残りは「次に通った実行で消えるか」と、配った画面で admin が見ること** | `cron-auth.ts` の `noteRefusedCall`・`recordCronAuthFailure`・`cron-status-section.tsx` |
| 時刻を変えた予定の通知 (#547) | 作ったあとに時刻を変えた予定の開催通知・催促で、日付の行がいまの時刻か (実際の投稿では未確認)。**2026-12-18 から、既定の文面は時刻を日付の行の 1 回だけで出す** (「📅 2026/12/19(土) 21:30~0:00 (3 時間後)」。🕘 の行を外した)。実際の投稿で、時刻が 1 回だけか・相対の時刻が日付の行の後ろに付くかも合わせて見る | `dateLabelWithTimes`・`rawDateWithTimes` (`attendance-times.ts`)・`native-discord-template.ts` |
| 催促の時刻 (#540、RG-2) | 時刻を入れていない予定の催促に、既定の時刻が出るか | `attendance-reminder.ts` の時刻の補い |
| 2000 字を超える通知 (#540、RF-2) | 長い開催通知・週のまとめが、送信の失敗でなく 2000 字に収めて届くか | `postToDiscord` の手前の `clampDiscordContent` |
| W-21 Discord の回答ボタン | 催促メッセージのボタンを実際に押して出欠に反映されるか | `/api/discord/interactions` の署名検証・`DISCORD_PUBLIC_KEY` |
| 同期式のスケジュールの取得 (#550) | 同期式 (character-sheets) を使っている環境で、TOP の表が出るか・編集ダイアログで出欠を変えて閉じた直後に表へ反映されるか・runtime logs に `[schedule-swr]` の warn が続けて出ていないか (**2026-12-15 に本番の画面を見て確認: 本番は同期式で動いていて、TOP の表は出ている** = この経路は本番で通っている。前はここに「本番は自前作成式で運用している想定」と書いていたが、外れていた。編集ダイアログを閉じた直後の反映と、runtime logs の warn は見ていない。dev では存在しない鍵の URL で、取得の回数と捨てた後の取り直しまで測った。本物の表の HTML と Upstash の保存先では未実測)。**2026-12-17: 本番の TOP を開いた前後 50 分の runtime logs に warn・error の行は 0 件** (Hobby はログを 1 時間しか残さないので、それより前は見られない)。2026-12-18 にも TOP を読んだ前後 55 分で warn・error 0 件 (info 8 件だけ)。残りは編集ダイアログを閉じた直後の反映 (保存を伴う) | `next-session.ts` の `loadScheduleHtml`・`scheduleHtmlSwr`・`invalidateScheduleHtml` |
| C-4 週のまとめ | 火曜の同期後に Discord へ実際に投稿されるか (dev ではプレビューのみ確認)。**本番は OFF のまま (2026-12-09 決定)** — `app_settings` に `logs_notify_weekly_summary` の行が無く、送った印 `logs_weekly_summary_last_week` の行も無い。ON にしたら、次の火曜の 01:00 の回では送られず 04:00 の回のあとに印の行が付くかを見る (#532 の時刻の条件) | 練習ログの通知設定の 4 つ目・`isWeeklySummaryDueAt` |
| 通知の mention のロールの表示 (#548、RG-12) | 設定 → 「Discord 通知」(2026-12-18 までの見出しは Native Schedule Discord Notify) を開き、「mention 対象 Role ID」の下に「現在のロール: @名前」が出るか (本物の Discord のロールの一覧では未実測。dev では一覧を差し替えて、ある・無い・一覧が空の 3 通りを測った)。出ないときは bot の設定か Discord の応答を疑う (空の一覧では何も出さない作り)。**2026-12-18: 本番は同期式なので、設定にこの節が出ない** — 確かめるには自前作成式の環境 (公開デモなど) で、本物の Discord のロールが要る **2026-12-21 に利用者の判断で表 3 へ移した**: 今の環境では Discord の連携をロールの取得にしか使っていないので、Discord の連携 (通知の投稿) を使うようになったときに確かめる | `native-discord-notify-section.tsx` の `savedRole`・`fetchAvailableGuildRoles` |
| 夜の自動処理 (#618・#621・#622、2026-12-23) | 2026-12-24 の朝に、設定 → 自動処理 で 3 つを見る: 21:50 の予定の保存 (登録してあるシート全部を読む形になった) / 1:00 の Discord の取り込み (フィルタで外れた投稿の先まで見る。「deferred」が毎晩同じ数で残っていないか) / 4:00 の FFLogs の同期 (「report(s) not saved」が出ていないか)。どれも本物のシート・Discord・FFLogs では未実測 | `schedule-snapshot.ts`・`discord-import.ts`・`fflogs-fights.ts` |
| シートを切り替える運用 (#618、2026-12-23) | 今は使っていない。使い始めたら、切り替えた後の夜の保存を 1 回待ち、前のシートの過去の開催日・出欠・Logs が残っているかを見る | `snapshot-plan.ts` の `planScheduleSnapshot` |
| 3 日ぶりに複数のタブを開いたとき (#622、2026-12-23) | 72 時間以上あけてから、保存したタブを一度に開いて「ACCESS DENIED」にならないか (前は 2 枚目以降がなり得た) | `membership-revalidation.ts` の `waitForConcurrentCheck` |

## 完了済み TODO

直近版のみ列挙。詳細経緯は `src/lib/changelog.ts`、過去版アーカイブは `.claude/done.md`。

- **2026-12-23: 全体のスキャンで見つけた 28 件を直した (#618〜#622)** — 利用者の依頼「全体をスキャンしてバグ、想定外の動作、セキュリティ不備など…確認できるか」で報告し (高 0・中 16・低 12)、「見つかった問題を修正していってほしい。マージ、検証までして構わない」で全部直した。実機の確かめは表 1〜3 に 8 行足した。本文は `docs/release-notes/v2.19-2026-12-23.md`
  - **同期式の予定 (#618)**: 出欠の枠を閉じた後の取り直しを、管理者でないメンバーでも行う / 夜の保存は、登録してあるシート全部を読み、どのシートの行かを `sheet_key` で分ける (切り替えて使っても過去の日が消えない) / ずらした・消した予定が「開催した日」に残らない
  - **外部連携 (#619)**: キーは作った人が管理者でいる間だけ使える (6 時間ごとに Discord で確かめ、確かめられないまま 72 時間で止まる。利用者の選択「自動で止める」)。返すのは、作った人が画面で見られるコンテンツだけ (「作った人と同じ範囲」)。日付メモは画面と同じ上限・スケジュールにある日だけ。⚠ **読む側 (Muse) で変わること**: これからの予定は `schedule` の `sessions`、過去の日は `pastSessions` に分かれた (前は `sessions` が空で、`pastSessions` にこれからの日も混ざっていた) / 読めない日付は 400 で断る
  - **練習ログ・予習モード・編集画面 (#620)** / **日付と初クリア (#621)** / **取り込み・同期・通知・ログイン・画像 (#622)**: 本文は release-notes
  - 題名の年の打ち間違い (去年の年を書いた動画) は、黙って直さずカードに注意を出すだけにした (ちょうど 1 年前の動画と区別が付かないため)
  - スキーマは 2 回変えた (#618 `schedule_past_sessions.sheet_key`、#619 `api_keys` の 3 列と `add_schedule_memo_from_api`)。本番・デモとも適用済み。⚠ #619 のデモへの適用は 1 回目がデッドロックで失敗した (ページの読み取りと重なった。1 トランザクションなので途中までの変更は残らない)。同じ実行のやり直しで通った
  - 検査は 124 本 (`check-schedule-snapshot.mjs`・`check-api-access.mjs`・`check-stored-dates.mjs`・`check-import-sync-login.mjs` を足した)
  - 直す対象に入れなかった小さいものは `docs/backlog.md` の「全体のスキャン (2026-12-23) の残り」。そのうち 4 つは、同じ日に利用者の依頼で直した (下の 2 行)
  - **画面と外部連携 (#625)**: 背景画像の位置を決めていないコンテンツは中央 / 動画・リンク・画像の追加のダイアログは低い画面でも保存のボタンが見える / 攻略リンクのタグは、保存できてから欄を閉じる / 外部連携の失敗は決まった文だけを返し、元の文はサーバーの記録に残す (`api-error-text.ts`。利用側に見せる失敗は `ReadApiFailure` で投げる)
  - **DB の適用 (#626・#628)**: 全文をまとめて 1 回で送り、適用の間 (前は約 1 分) ページが止まらないようにした。デッドロックなら間を空けてやり直し、ほかの失敗なら 1 文ずつ流し直す (`scripts/apply-sql.mjs`。CI で本物の Postgres を使って確かめる) / 0・0 で入っていた背景画像の位置を、一度だけ未設定へ戻す

- **2026-12-23: 外部連携 (Muse) の集計を画面の練習ログとそろえ、本番の数字で確かめた (#613・#615)** — #613 は前の日の申し送りの分 (利用者の選択「外部連携の3件」)、#615 は本番の数字の突き合わせで見つけた分。権限と DB は変えていない。本文は `docs/release-notes/v2.19-2026-12-23.md`
  - `progress-summary` の pull 数・討伐数を、200 日ぶんまででなく全部の練習日で足す / `recentDeaths` は、日ごとの集計で決まった直近 10 回の日付の pull を全部読む (前は新しい 1000 本から) / 残り HP が 100 倍の値 (3421 = 34.21%) で入っている行を、比べる前に直す (`practice-sessions` にも効く)
  - 検査は `check-api-pulls.mjs` の節 10 と対照 2 つ (本数は 120 のまま)
  - **#609・#611 は本番で確かめ済み**: Muse の答えが、絶竜詩 1097 pull・討伐 3・45 セッション (#611 の条件 = 1000 本超え)、ヘビー級 639・121・55、クルーザー級 506・69・44 (#609 の条件 = 同じ夜の 2 本のログ) で、画面のページの pull の一覧から出した数と 3 件とも一致した。絶もうひとつの未来も、手動の記録の 2 日・18 pull を引くと画面と同じ (33 セッション・501 pull)。#613 の 3 つは、本番に当てはまるデータがあるかを見ていない (練習日が 200 日を超えるコンテンツは無い)
  - **混ざった別のコンテンツの pull を除く (#615)**: 零式で、画面は層の外の pull を除くのに集計は除いていなかった。利用者の依頼「Museの集計からも別コンテンツのpullを除いてほしい」で、画面と同じ関数 (`filterToFloorCluster`) を通した。絶は変わらない。`pulls` / `list_pulls` は行を残し、新しい欄 `otherContent` の印を付ける (利用者の選択)。⚠ pull から数え直すときは、`duplicateOf` が null で `otherContent` が true でない行だけを数える。検査は `check-api-pulls.mjs` の節 11。**直した後の数も本番で確かめ済み (2026-12-23)**: Muse の答えが、ヘビー級 634 pull・討伐 116・55 セッション (直す前は 639・121)、クルーザー級 503・66・44 (直す前は 506・69) で、期待の数と 2 件とも一致した
  - 配った後 (#615): 本番・デモとも配信は成功、キーなしの集計の口は 401 のまま、実行時エラー 0 件
  - 画面との違いとして残るのは 2 つで、不具合の印ではない: 手動の記録は API に入らない / 零式の画面の「クリア」は最終層だけで、API の `kills` は全部の層
  - 集計の口が 500 を返すときは、エラーの文で見分ける: `duplicate pull check failed` = 数えない pull の判定の読み取りが失敗 (混ざった・2 重の数字を返さない作り) / `practice sessions read was incomplete`・`practice sessions count unavailable` = pull を読み切れていない (時間をおいて読み直す) / `too many pulls to aggregate…` = 絞り込みに当たる pull が 2 万本を超えた (`from` / `to` か `category` で絞る)

- **2026-12-22: 全体の巡回で見つけたものを直し、外部連携 (Muse) から pull 1 本ごとの中身を読めるようにした (#603・#605・#606・#609・#611)** — 利用者の依頼「全体を通して UI 崩れ・動作不良・エンバグ・操作不能がないか」で巡回した (公開デモのゲストで 54 ページ × 幅 4 つ・英語・テーマ 6 つ、デモの DB につないだ開発版の管理者で 54 ページ、押したボタン 599 回)。実機の確かめは表 1 に 6 行足した。本文は `docs/release-notes/v2.19-2026-12-22.md`
  - **押した瞬間に通信が切れるとページごとエラー画面になる (#603)**: 画面から呼ぶ Server Action のうち、通信の失敗を受け止めていない呼び出しが 173 か所あった。`src/lib/safe-action.ts` の包み (`safeAction` / `safeActionOr` / `safeRead`) に通し、アプリの外枠のエラー画面 (`src/app/global-error.tsx`) を足した。⚠ **新しく足す呼び出しも包みを通す** (`scripts/check-action-failures.mjs` が CI で落とす)
  - **巡回で見つけた UI (#605)**: 設定の「閉じる」がスマホで画面の外に出る / 存在しない URL の画面が英語の 1 行だけ / 未設定の軽減表・ロット管理の登録フォームが管理者でない人にも出る / TOP の「次回開催日」に時刻が 2 回出る / 英語表示の難易度のバッジと名前の区切り・スマホの押し場所 2 つ
  - **外部連携の pull ごとの読み取り (#606)**: `GET /api/v1/pulls` と MCP の `list_pulls` を足した (範囲は既存の `read:practice`。発行済みのキーでそのまま読める)。チームのミス注釈と「数えない」の印は、キーに `read:docs` もあるときだけ返す (最初の版は `read:practice` だけで返していて、push の後の自動の見直しの指摘でマージ前に直した)。⚠ 外部連携に欄を足すときは、名前や ID が出ないかだけでなく、**その欄が今どの範囲で読めるか** を先に調べて合わせる
  - **集計の口の 2 重計上 (#609)**: `practice-sessions`・`progress-summary` が、同じ夜を 2 人が上げた pull を 2 重に数えていたのを、画面と同じ数え方 (1 本) にした。利用者の判断「Muse の方は取得し直せば良い」。同じ pull の判定を読めないときは、2 重の数字を返さずに失敗で返す。デモの DB を読むだけで直す前後を並べ、数字が変わらないのを見た (デモには同じ夜の 2 本のログが無い)。本番の数字は 2026-12-23 に確かめた (上の項目)
  - **集計の口が pull 1000 本で古い日を落とす (#611)**: `practice-sessions`・`progress-summary` の元 (`listPracticeSessions`) は `.limit(5000)` で 1 回だけ読んでいて、PostgREST の 1 回 1000 行の上限で、新しい 1000 本だけを数えていた (古い日が印なしで落ちる。画面の側は 2026-09-07 に直してあった)。#609 の作業で読んで気づき、利用者の判断「直す」で、ページを送って絞り込みに当たる pull を全部読む形にした (`fetchSessionFightRows`。並びは練習日 → 開始の時刻 → pull の番号 → レポート)。読み切れないとき (ページの失敗・件数が取れない・読んでいる間に行が減った) と、2 万本を超えるときは、欠けた数字を返さずに失敗で返す。⚠ **500 を見て確かめを外す・上限で切って返す直しはしない** (欠けた数字が正しい数字と同じ形で返るようになる)。⚠ supabase-js の `.limit(N)` は 1000 行を超えて返さない (エラーも警告も出ない)。コンテンツを指定しない読み取りで、同じ日に 2 つのコンテンツの行があるときの順は「その日の最後の pull が新しい方が先」に決まった。デモの DB を読むだけで直す前後を並べ、数字も DB を読む回数も変わらないのを見た (デモは 1000 本未満)。本番の数字は 2026-12-23 に確かめた (上の項目)
  - **Muse の側**: 設定のコネクターの画面は道具の一覧を出さない作りで、`list_pulls` が「出ない」のは不具合ではなかった (サーバーは道具を持っていて、キーなしの `tools/call` は認可で 401、無い名前は `unknown tool`)。Muse は 12-22 に更新を読ませた後、`GET /api/v1/pulls` を実際に読めている
  - 検査は 120 本 (`check-action-failures.mjs`・`check-ui-sweep-2026-12-22.mjs`・`check-api-pulls.mjs` を足した)
  - 申し送りだった小さいもの 3 つは、2026-12-23 に直した (#613。上の項目)。同じ日に main へ入った #604・#607・#608 は別の作業 (AI 向けの指示・フックの記録) で、ここには書いていない

- **2026-12-21 (2 回目): Android の実機の報告の残り 2 つを直し、RH-2 を閉じた (#597〜#600)** — 実機の確かめは表 1 に 1 行足し、TOP の行を書き換えた
  - **サブバーが小さくなる動き (#597、L-26)**: 貼り付く瞬間に、ボタンを移した元の段が縮み (動画のページで 79px)、タブの余白も縮んでいた (38 → 34px)。元の段の高さを保ち、余白は変えないようにした。配った後の公開デモで跳ね 0
  - **TOP の重さ (#598・#600)**: 主な原因は背景のアニメ (雪・格子) で、タッチ端末では止めた。⚠ #599 のマージの commit が #598 を打ち消したまま配られ (途中の commit を `git reset --soft origin/main` でまとめた時点で main が進んでいた)、約 30 分後に #600 で戻した。#600 の後の公開デモで、何もしない 30 秒の主スレッドが TOP 7,443ms → 2ms。同じ日に main へ入った他の 11 本は、追加した行が全部残っているのを突き合わせた
  - **RH-2 (#599)**: 新しい Supabase のプロジェクトでも今と同じ権限になるよう、`schema.sql` の冒頭で既定の権限をそろえた。本番・デモの DB デプロイのログは両方「前からある」(既存は何も変わらない)、cron 3 本も登録済みのまま。`docs/backlog.md` の持ち越しの行を閉じた
  - **外部連携の API・MCP (#583〜#589)**: 利用者の許可「デモのDBも使って良い」を受け、デモの DB で通しで確かめた。読み取りの 6 つの範囲を持つ試しの鍵で REST の 9 本が 200、鍵なし・でたらめな鍵は 401、範囲外の書き込み (メモ・動画のタグ) は 403。MCP は初期化・道具の一覧 (読み取りの 8 本)・`get_progress_summary` が動いた。鍵を取り消すと 401、試しの鍵の行は消した (残り 0 件)
  - 検査は 117 本 (`check-default-privileges.mjs` を足した)

- **2026-12-21: 実機確認待ちの 3 行を閉じ、Android の実機の報告から 4 つを直した (#590〜#595)** — 外した行の本文は git の履歴 (この日の前の `.claude/HANDOFF.md`) にある
  - **動画のカードの押し分け (#549)**: 利用者の実機で「特に挙動に問題はない」(2026-12-21)。React #185 の本番の記録は 12-15 の 1 件のまま。⚠ 下へ送るときにサブバー (練習ログなどのタブの列) が小さくなる動きが少し気になる、との報告は前からのもので、`docs/backlog.md` の L-26 に置いた
  - **コメントの小窓がフォーカスを奪わない (#547)**: 利用者の実機で「多分取られていない」(2026-12-21)
  - **ストラテジーボードを XIVPlan で開く (#565)**: 利用者は XIVPlan を使っていないので、こちらで確かめた。公開されている攻略の文書の本物の共有コード 3 つ (357〜560 字、`+`・`-` を含む) を、サイトの `xivplanBoardHref` で URL にして使い捨ての headless Chrome で開くと、3 つとも XIVPlan にボードが描かれた (題・敵と役割の印・範囲の図。エラーの文・例外なし)。本番はストラテジーボードが 0 件なので、サイトの行のボタンからは押していない
  - **設定のダイアログがスマホで横に伸びる (#591)**: 利用者の Android の実機で「幅が適切に収まった」(2026-12-21)。原因はヘッダーの列が 363px より縮まず、幅 360 以下でページが広がっていたこと (Android の Chrome は画面の基準の幅ごと広げる)。機種による差: 幅 320〜390 の模擬でどれも収まる。360 未満ではアプリ名を隠す。端末の文字を大きくした場合も列は画面を越えない作り (ロゴの側が縮む)
  - **依存の見張り (#592)**: 12-21 の定期の回が遅れていたので手で動かすと、next 16.5.1 に advisory 8 件 (high 4・medium 4、修正版 16.5.2)。利用者の判断で 7 日の例外にして 16.5.2 へ上げた (lock で動いたのは next と `@next/*` の 10 個だけ。新旧の比べは同じ)。PR の上の見張りは緑
  - **TOP の過去日程 (#593)**: 表を開くとページごと横に送れ (表の中の読み上げ用の文字が枠を抜けていた)、もう一度押しても閉じなかった (指で押すと覗き見の「載った」状態が残っていた) のを直した。練習ログの日ごとの行も幅 320 で収まるようにした。表 1 に実機の確かめの行を足した
  - **URL 識別子 (#594)**: 打っている途中で形の誤りと重複を欄の下に出すようにした。表 1 の行を書き換えた
  - **shadcn の版上げ (#595)**: 12-15 に見送った分。npm の `--before` で解き直し、新しく入る 72 版は全部公開 7 日以上。本番のビルドに関わる依存は動いていない
  - 同じ日の #590 で、別の作業で入った外部連携 (#583〜#589) から赤くなっていた main の CI を直した (時刻帯の直書き・`api_keys` の書き出しの除外)

2026-12-18 以前の完了記録は `.claude/done.md` にある (2026-08-28〜12-18 の分は 2026-12-22 に移した)。

## アーキテクチャ重要ポイント

### スケジュール ↔ 動画紐付け

- マッチ条件: 動画日付 (タイトル → `posted_at` JST 日付 → スキップ) == セッションの JST カレンダー日
- `posted_at` 解決順: タイトル日付 → YouTube uploadDate → 既存値 (`resolvePostedAt` in `categories-actions.ts`)
- 撤廃済 (再導入禁止): ±36h ウィンドウ / `created_at` フォールバック / Discord 時刻優先 — 古い動画の誤紐付け原因

### FFLogs マッチング

- マッチ条件: 動画タイトル日付 == レポートの JST カレンダー日 + `contentMismatchPenalty !== 1`
- カスタムマッチワード: カテゴリ毎の `fflogs_match_keywords` で part 一致 cross-group reject を override
- 1 レポート → N 動画 OK (`usedReports` 撤廃)
- 取得経路: v2 GraphQL (Public のみ) + HTML scrape (Public + Unlisted + Private、session cookie 必要)
- **scrape の外向き fetch は `/api/fflogs/scrape-proxy` (Edge runtime) 経由必須** — Cloudflare bot 判定は Edge IP を通すが Node Lambda IP を**恒常 403** (2026-06-11 実測確定、「間欠的」ではない)。ポータルページ自体は 2.9 で全て Node runtime 化済み (cold start 対策) なので、scrape 系コードを Node 直 fetch に変えてはいけない。エラー reason の経路表記 (`edge 経由` / `direct`) で切り分け可能
- **2026-12-21 の実測 (cookie なし)**: Node は hnd1・sin1・iad1 とも、手元の PC (家庭の回線) からも 403 `cf-mitigated: challenge` で、出口の IP ではなく取り方で弾かれている。Edge は Cloudflare は越えるが FFLogs 自身の人の確認 (`/human-challenge`) へ 302。別の地域・Vercel の外への中継の置き直しは効かない見込み (`docs/backlog.md` の「実測の結果」)。cookie ありの取得が Edge で今も通るかは未実測

### 認証 / 認可 — 4 層防御

| 層 | 手段 | コード |
|---|---|---|
| 1. リクエスト | Discord OAuth gate | `proxy.ts` (`app_metadata.discord_guild_member`) |
| 2. ページ | ロール gate | `[slug]/layout.tsx` の `requireDiscordRoles()` |
| 3. アプリ | Server Action 入口 admin gate | `assertAdminResult()` |
| 4. DB | RLS write 制限 | `auth.jwt()->'app_metadata'->>'is_admin' = 'true'` |

- **dev bypass**: `.env.local` の `DEV_AUTH_BYPASS=true` (NODE_ENV != production 時のみ偽 admin で短絡)。`DEV_AUTH_BYPASS_NON_ADMIN=true` で roles=[] 視点
- **Service role bypass**: dev bypass のとき (`NODE_ENV` が production でなく `DEV_AUTH_BYPASS=true`) に限り、`SUPABASE_SERVICE_ROLE_KEY` があれば server-side の `createClient()` が service role になる (RLS バイパス)。本番は鍵があっても `createClient()` は anon + セッションのままで、service role を使うのは `createSupabaseServiceRoleClient()` を名指しで呼ぶ所だけ。**dev で通っても RLS の確認にはならない** (anon / authenticated の権限は、鍵を指定したクライアントで確かめる)
- **Admin 判定**: `DISCORD_ADMIN_ROLE_IDS` 未設定なら **全員 false (fail-closed)**。2026-06-09 に fail-open (未設定 = 全員 admin) から変更済
- **Public demo mode**: `PUBLIC_DEMO_MODE=true` で proxy gate を skip (実セッション cookie は app 層へ素通し)。TODO #91 (2.7) から実セッション優先 — guild member は本物の roles を取得 (owner は編集可能)、セッションなし / 非メンバーは roles=[] ゲスト fallback (redirect なし、read-only)。ログイン導線は demo ゲスト時のみ設定ダイアログ footer に Sign in 表示

### character-sheets iframe (編集ダイアログ)

- 編集ダイアログは `schedule-edit-frame-dialog.tsx` で character-sheets を iframe 埋め込み (cross-origin, sandbox 付)
- **URL hash anchor は honor される** (2.1 part7-8 で実証、1.9.15 のコメント "URL hash hints aren't honored" は誤った観察)
  - `#row_N` (各日程行 TR の id) — N は character-sheets の HTML DOM 出現順 (実機確認: row_0 = 直近未来日 / 表の最上端、N が増えるほど未来日へ)。`parse.ts` の `ROW_RE` に capture group を入れて parser が `ScheduleSession.rowIndex` に保存。dialog 側が `#row_${rowIndex}` を URL に append すると character-sheets が window scroll + 内部 table-container scroll を両方連動して該当行までジャンプ
  - `#comment` (一言コメント入力欄) で window scrollY ~299 (docMax 付近) にジャンプ → 凡例 + table 行 + 下端 overlay 登録ボタンが同時表示 (= 通常 mode = `targetRowIndex` 無し時のデフォルト着地)
  - cross-origin SOP とは無関係 (ブラウザ native 機能)
- **iframe 経由で開いた時、character-sheets が responsive 判定で上部要素 (デイコードナビ / 大タイトル / 上部登録ボタンセット top=145) を非表示にする**。Chrome 直接アクセスでは見える。デフォルトの scroll=0 では「凡例から始まる短い表示」になるため、`#comment` / `#row_N` hash で初期スクロールを補正する方針に集約
- **dialog 側の構造**: prop は `targetRowIndex?: number | null` のみ (`targetOffsetPx` / mode toggle / `SCROLL_OFFSETS` / translateY clipping は part8 で全廃)。iframe は `absolute inset-0 h-full w-full` でフルサイズ表示、初期スクロール位置の制御は URL hash 一本
- **synthetic 行**: Discord 通知 / snapshot 由来の past セッション (`next-session.ts` の additions) は character-sheets の DOM に対応行が無いので `rowIndex: null`。null は dialog で `#comment` フォールバックされる
- **`/list` ページのみ -1 補正** (2.1 part9-11): 確定セルクリック (= `/schedule/list?key=...` 開く) では `#row_${rowIndex}` だと固定 header に anchor 行が被さり「日付+1 の行が画面最上端」に見えるズレが発生。確定セル handler のみ `rowIndex - 1` を渡して 1 行手前にシフトする。`rowIndex === 0` (= 最古未来日 = 一覧最上端) は `-1` 補正できないので sentinel `-1` を渡し、dialog 側で **`#stickyhead`** anchor (= `<thead id="stickyhead">` 固定 header 自体) に変換 → 凡例 / 運用ルール / コメントが画面外上にスクロールされ、固定 header 直下に row_0 がそのまま表示される。これで他の確定セル click と画面最上端の見た目が一貫する (`schedule-list.tsx` 確定セル handler / `schedule-edit-frame-dialog.tsx` の hash 派生で `targetRowIndex < 0` を `#stickyhead` に分岐)。メンバー列 (= `/schedule/input?...&userId=...`) は `/input` 側で固定 header の被りが起きないため補正不要、`session.rowIndex` をそのまま渡す。`/list` と `/input` で character-sheets の表示構造が違うことが原因
- **character-sheets の anchor 候補** (curl で `id=` 列挙、2.1 part11): `stickyhead` (thead 固定 header), `namerow` (thead 内最初の tr = ユーザー名行), `filterrow` (thead 内 2 番目の tr = フィルター行), `row_0`〜`row_N` (各日程行), `input_0`〜`input_N` (`/input` 側の入力 cell), `comment` (一言コメント), `title` / `serverName` / `filter` / `addUserModal` 等。新しい anchor 候補が必要になったら curl で再列挙: `curl -s "$NEXT_PUBLIC_SCHEDULE_URL" | grep -oE 'id="[^"]*"' | sort -u`
- **撤廃済 (再導入禁止)**:
  - heuristic translateY による per-date jump (`280 + (upcomingIndex - 1) * 36`, 2.1 part8 で削除) — 行高変動 / レイアウト改修で容易にズレ、`#row_N` hash 方式の方が正確かつ自動追従
  - `bottom` mode (offset=2400/3600) の translateY 下端ジャンプ — character-sheets が flex layout (header + table[overflow:auto, flex-grow] + footer) のため iframe height を伸ばすと中央 table が同期拡大 → 行が空白に隠れて使い物にならない (2.1 part4-5 で試行 → 撤回)

### YouTube メタデータ

- 優先順: Data API v3 (`YOUTUBE_API_KEY`) → HTML scrape
- API key 設定で unlisted も取得可。private (uploader 限定) は不可
- 取得失敗でもタイトル日付があれば `posted_at` に書く

### Rate limit / エラー汎用化

- `proxy.ts` の `RATE_LIMIT_RULES` が経路ごとに固定ウィンドウを掛ける (`@/lib/rate-limit.ts`): `/auth/callback` と `/api/cron/*` は 10 req / 30 sec、`/api/page-title` は 30 req / 60 sec、`/api/fflogs/scrape-proxy` と `/api/discord/interactions` は 60 req / 60 sec、`/api/client-error` (画面のエラーの記録、2026-12-14) は 10 req / 60 sec。経路でなく操作に掛ける回数制限は別にある (外部へ取りに行く Server Action は `server/external-fetch-guard.ts`、メンバーの確認のやり直しは `server/membership-revalidation.ts`)。Upstash Redis (KV_REST_API_* か UPSTASH_REDIS_REST_*) があれば全インスタンスで共有、無ければ・失敗したらインスタンスごとのメモリに縮退。本番・デモとも Upstash 接続済み
- `dbError(label, error)` (`@/lib/server/db-error.ts`) で「{label}に失敗しました」を返し、生 PG エラーは `console.warn("[db-error] {label}:", detail)` で server log のみ

## 既知のペインポイント (再触らない方が良い)

| 領域 | 経緯 |
|---|---|
| チップ縦中央揃え | 1.9.28-37 で 10 回試行、Yu Gothic UI metrics の固有差で完全解決不能。1.9.38 で symmetric `py-1` に固定 |
| FFLogs マッチング | 1.9.4-25 で大量パッチ、現在 (2.1) 安定 |
| Status 右端揃え | flex-col 化は他の崩れを誘発、`padding` 調整で妥協済 (TODO #28)。再調整は revert 履歴 (`d7cdecd` 等) を確認 |

## 主要ファイル (navigation 用)

```
src/
├── app/
│   ├── (portal)/
│   │   ├── layout.tsx                  # 全ポータルの layout (Node runtime。2.9 で Edge から移行)
│   │   ├── page.tsx                    # スケジュールページ (top)
│   │   ├── category/page.tsx           # コンテンツ一覧
│   │   ├── category/category-list.tsx  # カードレイアウト
│   │   └── category/[slug]/
│   │       ├── layout.tsx              # 詳細レイアウト + role gate
│   │       ├── videos/videos-list.tsx
│   │       └── ...
│   ├── auth/                           # OAuth callback / sign-out / denied
│   └── api/                            # cron / fflogs OAuth・scrape-proxy / discord interactions / admin export / page-title / client-error
├── components/portal/
│   ├── schedule-list.tsx
│   ├── schedule-past-simple.tsx
│   ├── schedule-edit-frame-dialog.tsx
│   ├── next-session-card.tsx
│   ├── settings-dialog.tsx
│   ├── maintenance-menu.tsx            # Discord 取込 + duration / posted_at backfill + クリア再計算
│   ├── category-form-dialog.tsx        # カテゴリ編集
│   └── session-memo-popover.tsx
├── lib/
│   ├── server/
│   │   ├── fflogs.ts                   # マッチャ + HTML scrape
│   │   ├── categories-actions.ts       # admin-gated Server Actions
│   │   ├── session-video-link.ts       # スケジュール↔動画紐付け
│   │   ├── auth.ts                     # requireDiscordRoles / assertAdminResult
│   │   ├── db-error.ts
│   │   ├── secret-store.ts             # 暗号化 secret CRUD
│   │   └── ...
│   ├── schedule/{parse.ts, next-session.ts}
│   ├── clear-detection.ts              # tier-aware クリア検出
│   ├── content-groups.ts               # CONTENT_GROUPS + classifier
│   ├── title-date.ts                   # extractDateFromTitle
│   ├── url-safe.ts                     # safeHref / isSafeUrl
│   ├── rate-limit.ts
│   └── changelog.ts                    # 更新履歴の最新 1 件 (過去は changelog-archive.ts、本文は docs/release-notes/)
└── proxy.ts                            # Discord OAuth gate + rate limit
```

## 開発コマンド

```bash
# 型チェック (main repo / worktree 共通)
node ./node_modules/typescript/bin/tsc --noEmit

# 本番ビルド
node ./node_modules/next/dist/bin/next build
```

dev server は `.claude/launch.json` の `portal-dev` 設定 (`npm run dev`、ポートは `autoPort` で空いている番号)。Claude Preview から起動可。

**ローカル env**: `.env.local` を main repo (`D:\workd\raid-repository\.env.local`) からコピー。`.env*` は gitignore 済。`.env.local` には dev で Discord OAuth gate を抜けるため `DEV_AUTH_BYPASS=true` を含めること (NODE_ENV !== "production" 時のみ偽 admin で短絡、Vercel 本番では fail-safe で無効化)。新 worktree でも main repo の `.env.local` をそのまま流用可。

**worktree での tsc / eslint / 検査**: `.claude/worktrees/<name>` に作った worktree は独自の `node_modules` を持たない。main repo の中にあるので、Node の解決が親をたどって main repo の `node_modules` に届く。型チェック・eslint・`scripts/check-*.mjs` は `npm install` なしで走る (2026-12-09 に実測):

```bash
node D:/workd/raid-repository/node_modules/typescript/bin/tsc --noEmit
node D:/workd/raid-repository/node_modules/eslint/bin/eslint.js
```

⚠ **`next build` / `next dev` は別。worktree で `npm ci` が要る。** Turbopack は lockfile のある場所 (= worktree) を根にして、その外のファイルを読まない。`node_modules` が無いと `Could not find the Next.js package (next/package.json)` で止まり、main repo の `node_modules` への junction を置いても同じ文で止まった (2026-12-09 に実測。この節は以前「`npm install` は不要」と書いていたが、当たっていたのは型チェックなどだけだった)。画面を動かして確かめるときは、worktree で `npm ci` → main repo の `.env.local` を写す。

**Node の版**: `package.json` の `engines.node` (`24.x`) が正本。Vercel はこの値を project の設定より優先するので、系列を上げるときは `package.json`・`.github/workflows/` の `node-version`・Vercel の project の設定をそろえて変える (`check-audit-2026-12-09.mjs` が前の 2 つのずれを見る)。

## コミット & Push 運用

**流れは PR 経由**: main から作業ブランチ → `tsc` / `eslint` / `scripts/check-*.mjs` → push → PR → CI (`lint`) が緑 → squash マージ。main へ入ると Vercel が本番とデモを配り、`supabase/schema.sql` が変わっていれば DB にも流れる。マージするとリモートのブランチは自動で消える (GitHub の設定)。`git push origin main` は Stop フックの自動 push として残している (2026-12-22 の利用者の判断で今のまま) が、main に直接 commit する作業はしていない (`docs/backlog.md` の G-2 も参照)。

**改行ありメッセージ**: PowerShell の `Out-File -Encoding utf8` は BOM 混入するので必ず:

```powershell
$path = 'D:/workd/raid-repository/.git/COMMIT_EDITMSG_TEMP'  # worktree の場合は .git/worktrees/<name>/
[System.IO.File]::WriteAllText($path, $msg, (New-Object System.Text.UTF8Encoding $false))
git commit -F $path
Remove-Item $path
```

- BOM 混入時: `git commit --amend -F <path>` (push 前のみ)
- Bash heredoc は Windows で不安定 → 避ける
- 連続 commit 時は cwd が外れることがあるので PowerShell 冒頭に `Set-Location D:\workd\raid-repository\.claude\worktrees\<name>`
- `.claude/settings.json` の hooks は Claude Desktop の会話でも動く (2026-12-22 に会話の記録で Stop フックの実行を確認)
- 既存 commit 取消は `git revert --no-edit <hash>` (`reset --hard` 不使用方針)

## バージョン更新

`MAJOR.MINOR (YYYY-MM-DD)` 方式、patch は使わない。同じ日の追加は `src/lib/changelog.ts` の先頭のエントリに part を足し、本文を `docs/release-notes/v<version>-<date>.md` の同じ見出しの下に書く。**日付が変わる新しいエントリは 5 点セット** (前の先頭を固定値にする → 新しい先頭を足す → `changelog-meta.ts` を更新 → 前の先頭を `changelog-archive.ts` の先頭へ移す → release notes の md を作る)。手順の正本は `src/lib/changelog-meta.ts` の docstring、食い違いは `scripts/check-changelog.mjs` が CI で落とす。画面に見えない変更は版も項目も足さない。

## Claude Code 自動化セットアップ

`8850b78` (2026-05-02) でプロジェクト全体に導入。

### Project scope (`.claude/` 配下、git 管理)

- **skills/**
  - `check-next-docs` — Next.js 16 / React 19 の API を編集する前に `node_modules/next/dist/docs/` を必ず読む
  - `handoff-update` — `/handoff-update` で完了 TODO を本ファイルに統合追記
- **agents/**
  - `supabase-rls-reviewer` — RLS / GRANT / ポリシー整合の読み取り監査
  - `next16-migration-reviewer` — async params / fetch caching / use() 等の現行 API 適合監査
- **hooks/** (`.claude/settings.json` に登録)
  - `UserPromptSubmit` → `long-session-reminder.sh` (15 / 30 ターンで会話の切り替えを促す。数えるのは session ごと)
  - `PreToolUse(Edit|Write|MultiEdit)` → `block-sensitive-files.sh` (`.env*` / lock 自動編集を遮断。許可するのは `.env.local.example` と `.env.example` の 2 つだけ)
  - `PostToolUse(Edit|Write|MultiEdit)` → `eslint-fix.sh` (`.ts|.tsx|.js|.jsx|.mjs|.cjs` のみ `eslint --fix`、失敗時もブロックしない)
  - `Stop` → `settings.json` に直書きの自動 push (作業ツリーが空で、`origin/main` より先に進んでいるときだけ `git push origin main`。`claude/*` ブランチでは何もしない。記録は `.claude/auto-push.log`)

### User scope (`~/.claude.json` 直下の `mcpServers`、コミット禁止)

| MCP | コマンド | 環境変数 |
|---|---|---|
| `supabase` | `npx -y @supabase/mcp-server-supabase --read-only --project-ref=jmzjwesxqnaqmysuzrjt` | `SUPABASE_ACCESS_TOKEN` |
| `context7` | `npx -y @upstash/context7-mcp` | `CONTEXT7_API_KEY` |

**API キーローテ履歴**: 2026-05-02 — 旧 context7 key と旧 Supabase access token を漏洩扱いで revoke、新キーで user scope に再登録。新キーは `~/.claude.json` のみに格納、git 管理外。
