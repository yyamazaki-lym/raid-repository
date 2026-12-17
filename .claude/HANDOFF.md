# Raid Repository — 引き継ぎノート

> 2.19 (2026-12-15) 時点。完了済 TODO の見出しは `src/lib/changelog.ts` (最新) / `src/lib/changelog-archive.ts` (過去)、本文は `docs/release-notes/`、古い完了記録と過去版番号は `.claude/done.md`。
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
- **Version**: `2.19 (2026-12-15)`。`package.json#version` は `1.9.38` のまま (履歴マーカー)、UI は `RELEASES[0].version + .date` を表示 (値は `src/lib/changelog-meta.ts`)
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
/ 実物のシートが要る)。詳細は `docs/backlog.md` の各節 (練習ログの手動の記録は
`docs/release-notes/v2.19-2026-11-08.md`)。

2026-12-10 に、確かめやすい順の 3 つの表に分けた (行の中身は変えていない)。
表の中も、上にあるものから拾う。「後日行う」「OFF のまま」と決めた行は各表の下の方に置いた。

### 1. 見るだけで確かめられるもの (保存を伴わない)

開いて見る・押して閉じるだけで、データは変わらない。上から順に拾う。

| 対象 | 何を見るか | 外れていたら疑う場所 |
|---|---|---|
| 動画のカードの押し分け (#549) | スマホで、サムネイルを押すと再生・右上の「YouTube で開く」を押すと YouTube が開くか (dev の PC の幅では、マウス・Tab・Enter を実測。スマホの指では未実測)。**配った直後の公開デモで、TOP → コンテンツ一覧 → ヘビー級の動画のページと続けて開いたとき、エラー画面 (React #185 = 更新の繰り返しが上限超え) が 1 回出た。** 同じ順を 4 回・全コンテンツの動画のページを 1 回ずつ開き直しても再現せず、原因は分かっていない (配信の切り替わりの直後だったことと、#549 の変更のどちらが関係するかも不明)。**2026-12-10 の追加の調査 (#551)**: 初めて開く状態 (cookie・保存領域・キャッシュなし) で同じ順を 4 回、動画のページの本体だけ 6 秒遅れて届く形を手元の開発版で 2 回・本番ビルドで 4 回試しても出なかった。動画の一覧 (`VideosList`)・購読 (`useRealtimeTable`)・並べ替え (`useSortableReorder`)・上のタブ (`SubTabs` / `ActionSlot`) の更新の経路と、`useSyncExternalStore` の 8 か所の値が安定しているかは読んで確かめ、繰り返しになる箇所は見つからなかった。残る候補は、配信の切り替わりの瞬間の取り合わせと、読んでいない外の部品 (タブの下線の motion・遅れて読むダイアログとメニュー) の描画直後の更新。**2026-12-14 (#554) から、エラー画面の内容 (ページ・エラーの文・スタック・直前に開いたページの順) はサーバーに残る。次に出たら、設定 → 「画面のエラー」(admin) を見る** (「全部コピー」でそのまま貼れる。30 件・30 日で消える)。操作の順のうちページの移動は記録に入るが、押したボタンまでは入らないので、覚えていれば控える。**2026-12-15: 本番で同じエラーが 1 件記録されていた** (09:50、練習ログのページ。記録は消していない)。スタックは「Suspense の境界を隠す処理 → ref を外す → setState」で、ヘッダーに貼り付くボタン置き場 (`action-slot.tsx`) の `ref={setTarget}` に当たる。置き場の要素を state に置くのをやめて ref に置き、隠す・見せるのたびに描き直しが起きる経路を無くした (同じ日の PR。dev で、一覧と 4 ページの貼り付き・画面の中の移動・目印を隠したときの判定を測った)。⚠ **何が境界を繰り返し隠したのかは特定できておらず、エラー画面そのものも再現できていない。直ったかは、設定の「画面のエラー」に同じ文の記録が増えないかで見る**。**2026-12-17 に本番の「画面のエラー」を見た: 12-15 09:50 の 1 件だけで、直した後に増えていない** | `action-slot.tsx` の `SlotTarget`・`useActionSlotValue`・`sub-tabs.tsx`・`(portal)/error.tsx`・`client-error-reporter.ts` |
| 通知の mention のロールの表示 (#548、RG-12) | 設定 → Native Schedule Discord Notify を開き、「mention 対象 Role ID」の下に「現在のロール: @名前」が出るか (本物の Discord のロールの一覧では未実測。dev では一覧を差し替えて、ある・無い・一覧が空の 3 通りを測った)。出ないときは bot の設定か Discord の応答を疑う (空の一覧では何も出さない作り) | `native-discord-notify-section.tsx` の `savedRole`・`fetchAvailableGuildRoles` |
| 英語表示のサーバーの文 (#547、RI-8) | 英語に切り替えて、軽減表の列名のダイアログの判定の経過・取り込みの結果に日本語が残っていないか (辞書の検査は通っている。実際の画面では未確認) | `server-text-en.ts`・`sr()` を通していない表示 |
| 英語表示 (#542、RI-3 / RI-4 / RI-12) | 英語に切り替えて、日付の曜日・FFLogs の取り込み失敗の理由・数え方 (1 pull / 2 pulls) が英語か (dev では 15 画面で日本語の曜日 0 件)。**2026-12-14 に公開デモをゲストで 31 ページ巡回** (TOP・コンテンツ一覧・自分のページ・4 コンテンツ × 7 タブ): 例外・コンソールのエラー・エラー画面は 0、数え方の誤りは 0 (1 day / 25 sessions / 208 pulls / 1 item / 0 items)。**日本語の曜日が 1 か所だけ残っていた** — 練習ログの「ログが欠けている日」のカードの日付。#555 で直し、同じ漏れ (設定の中止した予定・催促のプレビュー・過去日程、過去の簡易ログのツールチップ、候補日を足したときの通知) もまとめて直した。dev (admin) の英語表示で、練習ログのページと設定の節を全部開いた状態の日本語の曜日は 0 か所。催促のプレビュー・過去日程 (同期式)・通知・ツールチップは画面に出して測っていない。**配った後 (2026-12-14 15:40 JST ごろ、#557 の配信) に公開デモをゲストで同じ 31 ページ巡回し直した**: 日本語の曜日は 0 か所・例外・コンソールのエラー・エラー画面は 0・数え方の誤りは 0。「ログが欠けている日」のカードは英語で `2026/09/10(Thu)`、日本語で `(木)`。今朝の巡回との違いは、その 1 行が消えたことだけ (残る日本語はデモのデータの名前) | `localizeDateLabel`・`i18n/plural.ts` |
| コメントの小窓がフォーカスを奪わない (#547) | スケジュール表で、メモなどを打っている途中にコメントの小窓のボタンへマウスが載っても、続きが打てるか (dev の検証用のページで実測)。**2026-12-14 に公開デモの実際の表で実測**: 入力欄で打っている途中にコメントのボタンへマウスを載せる → 小窓は開くがフォーカスは入力欄のまま → 続きが打てる → マウスを外すと閉じる → まだ打てる。⚠ ゲストの画面には本物の入力欄が無いので、測るための入力欄をページに差し込んだ。ログインした人の本物の入力欄 (メモ・自分のコメント) では未実測 | `comment-popover.tsx`・`native-member-comment-popover.tsx` の `openedByHover` |
| 通知の閉じるボタン (#542、RI-9) | スマホの幅で、通知の閉じるボタンが押せる位置・大きさで出るか (dev のスマホ幅では通知そのものを撮れなかった)。エラーが 8 秒残るか | `ui/sonner.tsx` |
| 軽減表の列名を層ごとに (#539、2026-12-09 精査 RE-1) | 本番の軽減表で「層 A の列名のダイアログで名前を打つ → 保存せず閉じる → 層 B で開く」と、A で打った内容が出ないか (デモには軽減表の URL が無く、画面で測れていない)。**2026-12-17 に本番 (ヘビー級の軽減表) で確かめた**: 層 1 のアビリティ名のダイアログの「まとめて入力」に打って「閉じる」→ 層 2 で開くと、層 1 で打った文字は出ず、層 2 の登録済みの名前だけが出る (層 1 はチェック列が無く、列ごとの欄では試せなかった)。保存は押していない | `mitigation/page.tsx` の `key={activeGid}` |
| URL 識別子の重複の案内 (#540、RH-5) | コンテンツの追加で既にある URL 識別子を入れると「このURL識別子は既に使用されています」と出るか | `categories-actions.ts` の 23505 の扱い |
| W-8 死亡の直前 | 実 pull を 1 つ開いて直前の被弾が並ぶか。**2026-12-15 に本番で見た: 並ばない。** 「8:13 DEA」のような行だけが出た (FFLogs の `events(dataType: Deaths)` が時刻と `type: "death"` しか返さない)。同じ日の PR で、時刻しか取れないときは行を出さず「FFLogs からは死亡の時刻しか返りませんでした」と伝えるようにした。**2026-12-16 に取り方を直した** (`docs/backlog.md` の L-25): 死亡の一覧と名前の表を読んだ後、死亡ごとに直前 10 秒の被ダメージと付与・弱体を読み直す。配った後に本番で 1 回押して、各行に HP (致命の一撃の前)・シールド・効果が出るか、ダメージダウンの印が付くかを見る。断られたら FFLogs の理由の文がそのまま出る。1 回に使ったポイントは本番の runtime logs の `[death-leadup] points` の行に出る。**2026-12-17 に本番で押した (12-15 の 1 本目・死亡 8 件): ジョブは 8 行とも出たが、HP・シールドは 8 行とも空、効果は 3 行だけで本人が自分に掛けたものしか無かった。ポイントは 1 点。** 別名で束ねた 1 本の問い合わせで `nextPageTimestamp` をたどっていなかったのが原因と見て (FFLogs の API の説明に「互換の events の欄はまとめて扱われ、続きの時刻を共有する」とある)、同じ日に events を 1 つずつ・ページをたどる・人で絞らない形に直した (`docs/release-notes/v2.19-2026-12-17.md`)。**配った後に同じ pull をもう一度押して、HP・他の人が掛けた効果 (Medica III など) が出るかを見る**。ログの `damageEvents` が 0 なら被ダメージの取り方をさらに疑う。**同じ日に配った後に押した: HP は 8 行とも出た** (問い合わせ 6 回・6 点・打ち切りなし)。FFLogs の画面と突き合わせると、効果は死亡の記録の時点 (致命の一撃の約 2 秒後で、効果は全部外れた後) を見ていて、シールドは % を単位なしで出していた → 同じ日に、効果は致命の一撃の時点・一撃の `buffs` も合わせる・シールドは % に直した。**配った後に、12-15 の 1 本目の 12:25 BRD の行に Dark Missionary・Kerachole・Well Fed・Troubadour・Tempera Grassa が出て、シールドが 9〜10% で出るかを見る**。**#571 を配った後に押した: 5 つのうち Troubadour 以外の 4 つが出て、シールドは 9%、PLD の Raise は消えた** (はみ出し 0)。Troubadour は計算の後に掛かっていて、当たりの方の `buffs` にしか無かった → 両方を読むように直した (#572)。**#572 を配った後に押した: 12:25 BRD の行に FFLogs と同じ 5 つ (Dark Missionary・Tempera Grassa・Kerachole・Well Fed・Troubadour) が出た** (ほかに Damage Down・Kerakeia・Spell-in-Waiting の Return など)。8 行ともはみ出し 0 (PC の幅)。1 回 6 点・問い合わせ 6 回。残りは、スマホの幅で見ることと、他の pull (討伐の pull・死亡の少ない pull) で押してみること。**同じ日に利用者の要望で、既定は軽減・防御と弱体だけを出す形にした** (攻撃用のバフ・食事は「ほか N」、切り替えで全部)。dev では本番の 8 件と同じ形の作り物で測った。**配った後に本番で押した (12-15 の 1 本目)**: 8 行とも作り物と同じ分け方で、「ほか」に入ったのは攻撃用のバフ (Fight or Flight・Requiescat・Wanderer's Minuet ほか)・構え (Iron Will)・回復 (Kerakeia・Medica III・Kardia)・食事だけ (防御の効果の漏れなし)。はみ出し 0。残りは、他の pull・他のジョブの組み合わせで漏れが出ないかと、スマホの幅 | `death-leadup.ts` の `buildLeadUpEventsQuery`・`collectLeadUpEventPages`・`readLeadUpWindow`・`death-leadup-actions.ts` |
| ストラテジーボードを XIVPlan で開く (#565、2026-12-16) | マクロのタブのストラテジーボードに、共有コード (`[stgy:…]`) を 1 つだけ貼った行があれば、その行の「XIVPlan で開く」(外部リンクの印) を押して、XIVPlan にボードが出るか。**本物の共有コードで開いたことはまだ無い** (dev では、URL の形を XIVPlan の README とソースに合わせ、行の並び・はみ出しを幅 3 つで測ったまで)。開かない・空になるときは、共有コードの括弧ごと渡す作り (`xivplanBoardHref`) か、XIVPlan のドメインの移動を疑う。**2026-12-17: 本番は 12 コンテンツともストラテジーボードが 0 件** (マクロのタブの HTML に共有コードが無い) なので、ボードを登録するまでは確かめられない | `waymark-preset.ts` の `xivplanBoardHref`・`XIVPLAN_SHARE_BASE` |
| 軽減表の予習モード (2026-12-16) | 本番の軽減表のタブで「予習モード」を開き、動画タブの攻略動画を選んで再生する。戦闘が始まる場面で「いまを戦闘開始に」を押すと、「戦闘 m:ss」と「いま / 次 (あと N 秒)」が動き、時刻の合うカードが目立つか。一覧の行を押すと動画がその時刻へ移るか。読み直しても戦闘開始の秒が残るか (端末ごと)。**本物のシートと本物の動画では未実測** (dev では作り物の 40 行の表とデモの動画で、幅 3 つを測った)。枠が出ないときは、シートの時刻の列が `0:16` の形で読めているか (`parseTimelineSeconds`) と、動画タブに YouTube の動画があるかを疑う。再生位置が読めないときは、その動画の埋め込みの許可を疑う。**2026-12-17 に本番 (絶もうひとつの未来の軽減表・動画タブの「[2026 09 18] … Day1」、PC の幅) で確かめた**: 枠が出て、時刻の一覧 (0:00 開幕・0:15 サイクロニックブレイク…) が並ぶ。消音で再生 →「いまを戦闘開始に」→ 戦闘 0:03 → 0:13 と進み、「次 サイクロニックブレイク あと 12 秒 → 2 秒」。0:21 で一覧とシートのカードの両方が「いま」の印になる。一覧の 0:00 を押すと戦闘 0:34 → 0:01 に戻る。読み直しても戦闘開始 (16.3 秒) が残る。確かめた後、端末に覚えた値は消した。スマホの幅では見ていない | `sheet-csv.ts` の `parseTimelineSeconds`・`mitigation-prep.tsx`・`mitigation/page.tsx` |
| 直近 2 週の突破 (#567、2026-12-16) | 本番の絶のコンテンツの練習ログで、フェーズ滞在時間のカードの下に「直近 2 週の突破」の表 (フェーズ / 到達 / そこで終了 / 次へ) が出るか。見出しにマウスを載せると範囲と母数が出るか。数が日の行と食い違わないか (dev ではデモの絶で、P3 の次へ 19 = P4 の到達 19 まで確かめた)。**2026-12-17 に本番 (絶もうひとつの未来) で確かめた**: 表が出て P1 39/5/87%・P2 34/6/82%・P3 28/9/68%・P4 19/17/11%・P5 2/2/— (前のフェーズの次へ = 次のフェーズの到達が全部つながる)。見出しのヒントは「2026-12-02 〜 2026-12-15 の 39 pull」で、日の行の 12-15 (11)・12-08 (9)・12-07 (7)・12-03 (12) の合計 39 と一致。表は横にはみ出さない (PC の幅)。**同じ日に利用者の要望で見た目を直した** (列を「到達 / ここで全滅 / 突破率」に・範囲と pull 数を見出しの横に・フェーズ滞在時間をフェーズごとの表に・ワイプ原因のカードと高さと下端をそろえた・手動の記録の pull 数を出す)。dev (デモ) では幅 3 つで測った。**配った後に本番で見た (PC の幅)**: 2 つのカードの高さと下端の表の位置がそろう・はみ出し 0・表の行の折り返し 0・母数は「482 pull の集計 · 手動の記録 18 pull は含まない」・直近 2 週の見出しの横は「12-02〜12-15 · 39 pull」・セッションの行は「練習 114:23 … 1 pull 平均 9:35」。スマホの幅では見ていない | `fflogs-phase-totals.ts` の `phaseFunnel`・`phase-time-card.tsx` |
| 死亡の時刻 (1 本目の pull) | 同期が何回か回った後、レポートの 1 本目の pull を開いて、全滅の最後の死亡が pull の終わりの近くに並ぶか (**2026-12-15 に本番で、12-03 と 12-08 のレポートの 1 本目だけ 43〜45 秒早いのを見つけた**。FFLogs の `deathTime` は pull の開始からの値で、レポートの開始からの値として読んでいた。同じ日の PR で読み方を直し、前に同期したレポート (254 本ほど) を 1 回の同期で 40 本ずつ取り直す印を足した。直るのは取り直された後)。**2026-12-17 に本番で確かめた: 直っている** — 12-03 の 1 本目は長さ 8:27 に対して死亡が 8:04〜8:24、12-08 の 1 本目は長さ 8:37 に対して 8:12〜8:34。12-15 の 1 本目も 12:51 に対して最後が 12:48 | `fflogs-fight-detail.ts` の `deathTimeToFightRelativeMs`・`fflogs-fights.ts` の `DEATH_TIME_FIX_SINCE_MS` |
| 全データ初期化の選択 (2026-12-15) | admin で 設定 → DANGER ZONE →「全データ初期化」を押し、**1 段目を見るだけ**: 「アプリ設定も消す」(入っている)・「除外したレポートと、出席の突合も消す」(外れている) の 2 つが出るか。次へ進むと、選んだ範囲が 2 行で出るか。**「キャンセル」で閉じる (`INITIALIZE` を打たない)**。dev (デモの DB) では開いて閉じるまでを見た。実行は偽の DB でだけ確かめている (`scripts/check-data-init.mjs`)。**本物の DB では 1 回も実行していない**。**2026-12-17 に本番で 1 段目と 2 段目を見た** (`INITIALIZE` は打っていない): 1 段目は「アプリ設定も消す」(入っている)・「除外したレポートと、出席の突合も消す」(外れている)、2 段目は「アプリ設定: 消す / 除外したレポートと出席の突合: 残す」の 2 行で「初期化を実行」は押せない。キャンセルで閉じた | `data-init-confirm-dialog.tsx`・`admin-actions.ts` の `initializeAllDataAction`・`OPTIONAL_STEPS` |
| 画面のエラーの記録 (#554) | admin で 設定 → 「画面のエラー」を開き、読めるか。**公開デモには、配った後の確かめ用の 1 件が入っている** (文が「[verify 2026-12-14] …」で始まるもの。2026-12-14 に受け口へ送って 204 = 本物の Upstash に書けた、まで確認。本番は、ログインしていない送信を `/login` へ返すのを確認)。その 1 件が一覧に出れば、Upstash からの読み戻しも通っている (admin でしか見られないので未実測)。見たら「記録を消す」で消してよい。「読めませんでした」と出たら Upstash の接続を疑う。**2026-12-15 に本番で確認: 設定の「画面のエラー」は読める** (Upstash からの読み戻しが通っている)。本物の記録が 1 件入っていた (09:50・練習ログのページ・React #185。上の「動画のカードの押し分け」の行)。消していない。公開デモの確かめ用の 1 件は見ていない。⚠ `[client-error]` は runtime logs に error の段で出るので、Vercel の実行時エラーの件数に数えられる (本当のサーバーのエラーと見分ける) | `client-error-log.ts`・`/api/client-error`・`client-errors-section.tsx` |
| 取り込みの確認の中身の比べ (#556、RG-9) | admin で 設定 → 「データの書き出し・取り込み」。種類を 1 つ書き出し、そのファイルを選んで「件数を確認 (書き込みません)」を押す (**押すのはここまで。書き込まない**)。表ごとに「追加 0 / 上書き N (中身が変わる 0・今と同じ N)」と出るか。古い書き出しのファイルなら、その後に変えた行の数だけ「中身が変わる」に出るか (dev ではデモの DB で、書き出したばかりの 5 種類が全部「変わる 0」、書き換えた写しが作った通りの件数、まで実測。更新時刻だけの違いは数えない作り)。行の多い表 (1 つの照会が 1000 行を超える形・数万行の明細) は、デモのデータに無いので、確認の Server Action の実物を偽の DB につないで動かす検査 (`scripts/check-data-import-compare.mjs`) で数え方を確かめた (2,500 行・1,000 行と 1,001 行の境目・50 ページの上限・明細 40,040 行)。⚠ **本物の DB での所要時間は未実測** — 確認が前より遅い (行の中身を送って比べる。明細 4 万行なら塊 21 個・読み取り 400 回ほど) ので、明細で時間がかかりすぎないかを見る。**2026-12-15 に本番で確認を押して見た** (書き込まない): 書き出したばかりのファイルは、どの表も「中身が変わる 0」。明細 (`fflogs_fights` 3,593 行) の確認は 5.2 秒ほど。**確認の件数の残り方** (同じ日の見直しで直した): 確認をやり直して失敗した後と、取り込んだ後は、前の件数が消えて「上書きして取り込む」が押せなくなる (dev では、失敗は要求を書き換えて作り、書き込みの Action は止めて、直した版と直す前の対照を測った。**取り込みが成功した後の画面は未実測**) | `compareImportRowsAction`・`data-import.ts` の `classifyImportRows`・`data-import-panel.tsx` の `setCounts(null)` |

### 2. 保存を伴うもの (admin が書き込む)

押すとデータが変わる。試すなら、変わってよい状態で (公開デモか、あとで戻せる値で)。

| 対象 | 何を見るか | 外れていたら疑う場所 |
|---|---|---|
| 予定を空にする (#556、RG-3) | admin で 設定 → Native Schedules。表示中でも既定でもないスケジュールの行の「予定を空にする」(カレンダーに × の印) を押すと、消える中身 (予定・確定・期間・出欠の回答・ログの URL の数) が確認に出るか。「キャンセル」で何も消えないか。**消すと元に戻せない** ので、試すなら試し用のスケジュールを足して予定を 1〜2 件入れたもので (予定を足すには一度そのスケジュールを表示中にする)。消した後、そのスケジュールを削除できるか。既定と表示中の行ではボタンが押せないか (dev では、画面からサーバーの DB の手前までを差し替えで、消す SQL を PGlite に schema を当てた DB で、別々に確かめた)。**2026-12-14 に、許可を受けてデモの DB で実際の削除まで通した** (デモの DB につないだ dev・差し替えなし): 試し用のスケジュールに予定 4 件 (過去の候補・過去の中止・未来の候補・未来の確定)・出欠 3 件 (うち 2 件は過去の予定)・ログの URL 1 件を足す → 確認に「予定 4 件（うち確定 1 件）・出欠の回答 3 件・ログの URL 1 件」→ 送る数を 1 つ減らすとサーバーが断り 1 件も消えない → 消すと予定 4・出欠 3・ログ 1 がちょうど消え、既定のスケジュールの 95 件・出欠 116 件・ログ 22 件は変わらない → もう一度押すと「予定はありません」→ スケジュールを削除できる。試し用の行は残していない。**残りは、本番の DB と、配った画面 (公開デモ・本番) で admin が押すこと**。同じ日の見直しで、「表示中かどうか」の判定は、設定を読めなければ断るようにした (空にする・削除の両方。前は読み取りの失敗で既定に倒れた。Action の実物を偽の DB につないだ検査で確認。本物の DB で読み取りを失敗させた実測は無い) | `native-schedules-actions.ts` の `clearNativeScheduleSessionsAction`・`native-schedule-clear.ts`・`native-active.ts` の `readActiveNativeScheduleIdStrict` |
| 取り込みで同じ行を書かない (2026-12-15) | admin で、種類を 1 つ書き出し、そのファイルをそのまま取り込む (**書き込む操作。中身が同じなら 1 行も書かないはずだが、試すなら公開デモか、変わってよい状態で**)。結果に「取り込み 0 行 (今と同じなので書かない N 行)」と、書かなかった行の数が出るか。取り込みの前後で、練習ログの動画の並び順が変わらないか。古い書き出しのファイルなら、違う行だけが書かれるか (取り込みの Action の実物を偽の DB につないだ検査で、全部同じ = 0 行・混ざったファイル = 違う行だけ・読み取りの失敗 = 書かない、を確かめた。**本物の DB への取り込みは未実測**) | `data-import-actions.ts` の `applyImportBatchAction`・`readCurrentRows`・`data-import.ts` の `rowsToWrite` |
| ミス注釈の「数えない」(2026-12-16) | 開幕の確認やわざとのリセットの pull を開き、注釈で「数えない (捨て・リセット)」を選ぶと「自分」が押せなくなり、チームで付くか。付けた後にページを読み直すと、ワイプ原因 (ページ全体のカードと、その日の行) からその pull が外れるか。pull 数・討伐・トレンドは変わらないか。ミス注釈の傾向と「振り返りをコピー」には出ないか (**保存を伴う**。dev では、印を一時の差し替えで付けて 90 → 86 wipe・その日の行の消え方を測り、入力欄は選ぶところまで。実際の保存は未実測)。⚠ 注釈は新しい 400 件までしか読まないので、それより古い印は外れない | `pull-note-tags.ts` の `discardedPullKeys`・`logs-view.tsx` の `wipeCountedFights`・`day-row.tsx` |
| ジョブの選択 (#555、RI-11) | 自分のページ (`/me`) か軽減表のタブの「ジョブを追加」で、キーボードの ↓ で選択肢を動かしても保存されず (「○○ を追加」のボタンが出る)、Enter かそのボタンで追加されるか。マウス・スマホでは、今までどおり選んだ瞬間に追加されるか (dev では保存を止めて、キー入力は実際の入力経路で・マウスはイベントの順を作って測った。**スマホの native の一覧と、実際の保存は未実測**)。**チップの × で外した後** (同じ日に直した): Tab でチップの × へ行き Enter で外すと、フォーカスが次のチップの × (最後の 1 つなら「ジョブを追加」の欄) に移り、続けて Enter で外せるか (dev では保存を DB の手前で返す形にして、直した版と直す前の対照を測った。読み上げソフトでは未実測) | `my-job-picker.tsx` の `viaKeyboard`・`pendingChoice`・`remove` |
| ミス注釈の付け替えへの追従 (#555、RH-1) | ミス注釈の付いた pull を、設定の「URL から取り込む」の「このコンテンツに割り当て」か「いまの分類器で再分類」で別のコンテンツへ移すと、注釈が移した先の練習ログの傾向に出るか (**付け替えは pull の行を書き換えるので、試すなら変わってよいレポートで**。dev ではデモの DB で読み取りまで: 注釈 13 件・ずれ 0 件。書き込みは止めて測った)。前からずれていた注釈は、次の同期の後に合う。注釈が 1000 件を超える形は、同じ日の見直しで読み取りのページ送りを直し、追従の実物を偽の DB につないだ検査で確かめた (画面からは作れない量) | `pull-note-category-sync.ts`・`planPullNoteCategoryMoves` |
| 催促の文面の保存 (#549) | 設定 → 出欠の催促 で文面を変えて保存し、開き直しても残るか。プレビューと実際の催促が変えた文面になるか。空にして保存すると既定の文面に戻るか (dev では保存を DB の手前で止めて、欄・通知・2,000 字の上限まで測った。実際の保存と Discord への投稿は未実測) | `setAttendanceReminderTemplateAction`・`attendance-reminder-section.tsx` の `onSaveTemplate` |
| ふつうの編集が保存できるか (#547、RG-12) | コンテンツ・リンク・マクロ・ウェイマーク・募集文・BiS・予定の時刻と備考・メンバー・自分のコメントを 1 つずつ編集して、今までどおり保存できるか (0 行なら失敗にする分岐を足した。保存を伴うので押して確かめていない) | 各 `*-actions.ts` の `.select("id")` と `noPermissionError` |
| 並べ替えのキーボード操作 (#547、RI-2) | 並べ替えのつかむ所へ Tab → Space → 矢印 → Space で順が変わり、読み直しても残るか (dev ではコンテンツの一覧で、保存の呼び出しまで。保存そのものは止めて測った)。マクロ・ウェイマーク・BiS はつかむ所を開閉ボタンの外へ出したので、マウスでの並べ替えと開閉が前と同じに動くか | `use-sortable-reorder.ts` の `useReorderAccessibility`・各一覧の `setActivatorNodeRef` |
| 画面の入力の取りこぼし (#539、RE-3〜RE-12) | 保存を伴うので押して確かめていない。通知の設定でチャンネル ID を保存しても書きかけのテンプレートが残るか / コンテンツの新規作成で Discord・難易度・タブの設定が保存されるか (RE-6) を優先して見る | `native-discord-notify-section.tsx`・`category-form-dialog.tsx` の `followUp` |
| キーボードと読み上げ (#542、RI-1 / RI-6 / RI-10) | 出欠・時刻・Logs の URL の小窓を Esc / Enter で閉じると開いたボタンへ戻るか (Logs の URL の小窓は 2026-12-10 に dev で実測: キーボードで開いて Esc → 開いたボタンへ戻る / http(s) でない値で Enter → 送らずに開いたまま、Esc で戻る / マウスで開いて外を押す → 戻さない。デモに確定の予定が無かったので、候補日にも小窓を出す一時の差し替えで測った。#552 でデモに確定の予定を 2 件足したので、実際の確定の行で試せる (選んだ日が過ぎても、次にデモの seed が流れたときに足し直す。無いときは Actions の「Deploy Database (Demo)」を手で流す)。URL の追加・削除の保存は未実測)。読み上げソフトで「○ 参加可」と読まれるか・保存の失敗が読まれるか | `ui/popover.tsx` の `returnFocusOnKeyboardClose` |
| コメントの小窓のフォーカス (#546、RI-1 の残り) | メンバーの名前の横のコメントの小窓を、キーボードで開いて Esc (自分の欄は保存を Enter) で閉じると開いたボタンへ戻るか。マウスを載せて外しただけのときに、ボタンへ白い枠が付かないか (dev の検証用のページで両方実測。実際のスケジュール表の中では未実測) | `comment-popover.tsx`・`native-member-comment-popover.tsx` の `closedByHover` |
| 除外したレポートの解除 (#543、RF-4) | 「URL から取り込む」に「除外しているレポート」が出て、「除外を解く」のあと URL を貼って取り込み直せるか (dev では一覧と解除の画面まで。実際の行の削除は未実測) | `listBlockedFflogsReportsAction`・`unblockFflogsReportAction` |
| W-6 出席の自動突合 | 同期後のトーストで突合が 0 件でないか | `extractPlayerNames` の入力側 (参加者名が `composition` か `damageDone` か) |
| 「ウェブに公開」だけのシート (#533、2026-12-08 精査 RA-4) | 共有せず「ウェブに公開」しただけのシートを軽減表に貼り、全行の表の取得に Google がどう応えるか (ログイン画面か別の形か)。Google のアカウントで公開設定を変えて試す | `sheet-table.ts` の全行の表の「非公開だった」印 (`deniedTtlSeconds`) |
| 練習ログの手動の記録 (#499) | admin で手動の記録の保存・削除ができるか (デモでは読み取りまで実測)。**後日行う (2026-12-09)** | `practice-log-manual-actions.ts` |
| 「中止だった」の直後の表示 (#533、2026-12-08 精査 RA-5) | 公開デモ (本物の Upstash) に admin でログインし、欠けている日のカードで「中止だった」を押した直後にその日が消えるか。手動の記録の保存・削除の直後も同じ。デモの DB につないだ dev (保存先はメモリ) では 0.5 秒で消えるのを実測済み。**後日行う (2026-12-09)** | `invalidateMissingPracticeDays` (`practice-log-missing-days.ts`) と、それを呼ぶ admin の Server Action 15 個 |
| 「全 logs URL クリア」(#540、RG-6) | 自前作成式の予定に紐づけたログも消え、件数が過去予定に合算されるか (**消す操作なので、試すなら消してよい状態で**) | `clearAllFflogsLinks` |

### 3. 条件が揃うまで待つもの

決まった時刻・外の出来事・設定の切り替えを待つ。こちらから急いで起こせない。

| 対象 | 何を見るか | 外れていたら疑う場所 |
|---|---|---|
| 自動確定の数え方 (2026-12-15) | 自前作成式で自動確定を ON にしている環境で、△ (未定) の多い日に全員が入力しても、○・遅刻・一部参加が必要な人数に足りなければ確定しないか。足りていれば今までどおり確定するか (数え方は純関数の検査で、行の人数と 300 通りで一致するのを確かめた。**実際の自動確定は未実測**。本番は同期式なので、この経路は通らない — 試すなら公開デモ) | `attendance-summary.ts` の `countForAutoConfirm`・`native-schedule-auto-confirm.ts` |
| 公開デモの FFLogs 同期の記録 (#554、RJ-8) | 配った後の最初の 04:00 JST の回のあと、公開デモの 設定 → 自動処理 で FFLogs 同期が「何もせず終了」になり、失敗の表示 (配る前は 74 回続けて失敗) が消えているか。本番では今までどおり成功・失敗が出るか | `/api/cron/fflogs-sync` の `PUBLIC_DEMO_MODE` の分岐 |
| cron の認証で断った呼び出しの表示 (#554、RJ-5) | 合言葉 (CRON_SECRET) を次に入れ替えるとき、呼び出し側を直す前の回のあとに、設定 → 自動処理 のそのジョブへ「合言葉の合わない呼び出しを断りました」の 1 行が出て、直した後の回で消えるか (dev では、DB への書き込みを差し替えて中身を・読み取りに仮の値を差し込んで表示を測った)。**2026-12-14 に、許可を受けて公開デモの FFLogs 同期をわざと違う合言葉で呼んで確かめた**: 合言葉なしは 401 で何も残らない / 違う合言葉は 401 で、`cron_status:auth-failed:fflogs-sync` に 1 行 (時刻・種類・Bearer の形だったかだけ。届いた値は入らない) / 10 秒後のもう 1 回では時刻が変わらない (10 分に 1 回まで) / ジョブの成否の記録 (連続失敗の回数) は変わらない / 設定 → 自動処理 のそのジョブに 1 行出る (日本語・英語。デモの DB につないだ dev で見た)。確かめの後、その 1 行は DB から消した。**残りは「次に通った実行で消えるか」と、配った画面で admin が見ること** | `cron-auth.ts` の `noteRefusedCall`・`recordCronAuthFailure`・`cron-status-section.tsx` |
| 時刻を変えた予定の通知 (#547) | 作ったあとに時刻を変えた予定の開催通知・催促で、日付の行がいまの時刻か (実際の投稿では未確認) | `rawDateWithTimes` (`attendance-times.ts`) |
| 催促の時刻 (#540、RG-2) | 時刻を入れていない予定の催促に、既定の時刻が出るか | `attendance-reminder.ts` の時刻の補い |
| 2000 字を超える通知 (#540、RF-2) | 長い開催通知・週のまとめが、送信の失敗でなく 2000 字に収めて届くか | `postToDiscord` の手前の `clampDiscordContent` |
| W-21 Discord の回答ボタン | 催促メッセージのボタンを実際に押して出欠に反映されるか | `/api/discord/interactions` の署名検証・`DISCORD_PUBLIC_KEY` |
| 同期式のスケジュールの取得 (#550) | 同期式 (character-sheets) を使っている環境で、TOP の表が出るか・編集ダイアログで出欠を変えて閉じた直後に表へ反映されるか・runtime logs に `[schedule-swr]` の warn が続けて出ていないか (**2026-12-15 に本番の画面を見て確認: 本番は同期式で動いていて、TOP の表は出ている** = この経路は本番で通っている。前はここに「本番は自前作成式で運用している想定」と書いていたが、外れていた。編集ダイアログを閉じた直後の反映と、runtime logs の warn は見ていない。dev では存在しない鍵の URL で、取得の回数と捨てた後の取り直しまで測った。本物の表の HTML と Upstash の保存先では未実測)。**2026-12-17: 本番の TOP を開いた前後 50 分の runtime logs に warn・error の行は 0 件** (Hobby はログを 1 時間しか残さないので、それより前は見られない) | `next-session.ts` の `loadScheduleHtml`・`scheduleHtmlSwr`・`invalidateScheduleHtml` |
| C-4 週のまとめ | 火曜の同期後に Discord へ実際に投稿されるか (dev ではプレビューのみ確認)。**本番は OFF のまま (2026-12-09 決定)** — `app_settings` に `logs_notify_weekly_summary` の行が無く、送った印 `logs_weekly_summary_last_week` の行も無い。ON にしたら、次の火曜の 01:00 の回では送られず 04:00 の回のあとに印の行が付くかを見る (#532 の時刻の条件) | 練習ログの通知設定の 4 つ目・`isWeeklySummaryDueAt` |

## 完了済み TODO

直近版のみ列挙。詳細経緯は `src/lib/changelog.ts`、過去版アーカイブは `.claude/done.md`。

- **2026-11-25: L-8 — 軽減表の見出し行をシートで隠していても、列の名前と担当ジョブを読む** — 実機確認待ちだった L-8 を本番の実物のシート (絶もうひとつの未来) で確かめたところ、チェック列 29 本の自動ラベル・列 → ジョブの対応が 0 本だった。通常の共有 URL は gviz で CSV を取っていて、gviz の CSV はシートで隠した行を落とす (このシートはジョブ名・アビリティ名・対象種別の行を隠していた)
  - **#516**: カードに出す行は gviz のまま。表示中の表で見出し行が見つからないときだけ、隠した行も含む全行の表 (`/export?format=csv`、`fetchSheetFullGrid`) を取り、列の並びが揃っているとき (`sameColumnLayout`) だけそこから見出しを読む
  - **✅ 2026-11-25 ユーザー実機検収 OK**: 本番で列の名前 (`パッセージ・オブ・アームズ (ナイト)` など) が出て、「自分の担当だけ」で絞り込めた。runtime logs のエラー 0

- **2026-11-20〜22: L-24 — キャッシュを Upstash の自前の SWR に置き換え、`unstable_cache` を全廃** — `unstable_cache` の取り直しが応答の後に waitUntil の外で走り、凍結で落ちて「revalidating cache with key … TimeoutError」を本番の別のルートに残していた (表示は壊れない、月 7 件ほど)。`docs/backlog.md` の L-24 の案 B で実装
  - **#508**: シート (軽減表・ロット) を `redis-swr.ts` (純ロジック) + `redis-swr-store.ts` (Upstash、`retry: false`) に載せ替え。保存先に書くのは `after()` の中だけ
  - **#509**: 残りの 4 か所 (`xivapi-action-names` / デモの `category-progress`・`practice-log-missing-days`・出席サマリーのゲスト) も移し、`redis-swr-next.ts` に共通化。締め切り `Infinity` で `setTimeout` が 1ms に丸められる不具合も直した。`check-sheet-swr.mjs` が「`src` に `unstable_cache` が無い」を見る
  - **#511 / #513**: 確認用の `written` ログを止めた
  - **✅ 本番・デモで確認**: シートは本番で空 (miss)・古い (refresh)・新しい (ログなし) の 3 経路、xivapi は本番の Logs 同期、スパークライン・欠けている日・出席サマリーはデモで miss / refresh。#509 の後、本番の `revalidating cache` は 0 件 (2026-11-25 時点)
  - **✅ 2026-12-07 に閉じた (条件 4)**: #509 のデプロイ (2026-11-20) 以降、本番の実行時エラーは 0 件 (Vercel の runtime errors で 11/24〜12/1・11/30〜12/7 とも 0 件、デモも 0 件。11/25 に見えた xivapi の 3 件は #509 前の 11/20 08:09 が最後)

- **2026-08-28: TODO #94 — FF14 ツール調査 (Tier A) の実装 5 件 + XIVAnalysis 連携 + BiS リンク** — 外部ツール調査 (`docs/ff14-tools-research-2026-08.md`) の Tier A 提案をユーザー指示で一括実装。ブランチ `claude/ff14-tools-features-research-kr8l44`。
  - **schema**: 6b 章を新設 (`category_waymarks` / `category_bis_links` / `loot_weekly_checks` / `fflogs_fights` / `fflogs_report_syncs` / `fflogs_report_videos` + sort_order RPC 2 本)。**7 章 (RLS) より前に配置**する必要がある (ENABLE / policy ループが名指しするため)。realtime 購読は `category_waymarks` のみ追加 (7b FULL + 8 章 publication)、他 5 テーブルは DEFAULT のまま。`categories_default_tab_check` に `'logs'` を追加
  - **A-5 ウェイマーク**: `category_macros` と同型 (client/actions/fetch + マクロタブ内セクション)。markercode をラベル + メモ付きで保存 → ワンタップコピー、DnD 並べ替え
  - **A-3 シートのモバイルビュー**: `sheet-csv.ts` (URL → CSV 変換 + 自前 CSV パーサ + 列マッチ) / `server/sheet-table.ts` (isPublicHttpUrl + safeFetch + 2MB/15s 上限 + 5 分 revalidate) / `sheet-cards.tsx`。**mobile のみカード、PC は従来 iframe**、取得失敗時は iframe だけ描画する fallback。軽減表 / ロット両対応
  - **A-4 週次消化 + BiS**: `loot_weekly_checks` は火 17:00 JST 起点の `week_start` (`week-jst.ts`)。**本人書き込みは Server Action + service role で自分の discord_id の行のみ** (member-writable な RLS 面を増やさない = 監査 M-1 と同種のリスクを作らない)。client に Discord ID は一切渡さず `isMe` を server 側で畳む。BiS は admin CRUD の URL 預かりのみ
  - **A-1/A-2 練習ログタブ**: 新サブタブ `logs`。`server/fflogs-fights.ts` が v2 GraphQL `reportData.report.fights` を materialize (report ↔ カテゴリ/日付は **既存資産のみ** = video の `logs_url` / `expected_fflogs_zone_ids` / session logs。新規マッチングは足していない)。cron `/api/cron/fflogs-sync` の末尾に追加 + admin の手動同期ボタン。`lastPhase` が取れない場合に最小クエリで 1 度だけ再試行する degrade あり。UI は進捗サマリ + 日別バー + pull 一覧 (FFLogs fight / XIVAnalysis / 動画時刻)
  - **XIVAnalysis 連携**: `fflogs-url.ts` に code 抽出と URL 組み立てを集約。動画カードに Analysis バッジ、pull 行にも同バッジ
  - **方針**: 個人 DPS は集計も表示もしない (調査ノート §1-F)。Sheets を正とする過去判断は覆さない (読み取りビューの上乗せのみ)
  - **検証**: `npx tsc --noEmit` / `npm run lint` (新規エラー 0、既存 warning 1 のみ) / `npx next build` pass。純関数 22 ケースを tsx で実測 pass (週境界 / CSV / URL 変換)。**ローカル PG16 に schema.sql を適用 → 新 6 テーブル各 4 policy + publication 反映 + 冪等再適用 + CHECK 実発火 (`javascript:` URL 拒否) + sort_order RPC 連番を実測**
  - ⚠ **未検収**: 実データでの FFLogs fights 同期 (OAuth 接続済み本番でのみ確認可能) / Google Sheets 実 URL でのカードパース / 非 admin メンバーの消化チェック書き込み。本番デプロイ後にユーザー実機確認が必要


2026-07-12 以前の完了記録は `.claude/done.md` の先頭へ移した (2026-11-25)。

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

- `proxy.ts` の `RATE_LIMIT_RULES` が経路ごとに固定ウィンドウを掛ける (`@/lib/rate-limit.ts`): `/auth/callback` と `/api/cron/*` は 10 req / 30 sec、`/api/page-title` は 30 req / 60 sec、`/api/fflogs/scrape-proxy` と `/api/discord/interactions` は 60 req / 60 sec。経路でなく操作に掛ける回数制限は別にある (外部へ取りに行く Server Action は `server/external-fetch-guard.ts`、メンバーの確認のやり直しは `server/membership-revalidation.ts`)。Upstash Redis (KV_REST_API_* か UPSTASH_REDIS_REST_*) があれば全インスタンスで共有、無ければ・失敗したらインスタンスごとのメモリに縮退。本番・デモとも Upstash 接続済み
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
│   └── api/                            # cron / fflogs OAuth・scrape-proxy / discord interactions / admin export / page-title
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

**確定フロー**: 実装 → `tsc --noEmit` → commit → 直後に `git push origin main` 自動実行 → 結果 (commit range) を事後報告。

⚠ **2026-12-09 時点の実際の流れは PR 経由**: main から作業ブランチ → `tsc` / `eslint` / `scripts/check-*.mjs` → push → PR → CI (`lint`) が緑 → squash マージ。main へ入ると Vercel が本番とデモを配り、`supabase/schema.sql` が変わっていれば DB にも流れる。マージするとリモートのブランチは自動で消える (GitHub の設定)。上の「直後に push」は Stop フックの自動 push として残っているが、main に直接 commit する作業はしていない (`docs/backlog.md` の G-2 も参照)。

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
- Claude Desktop は `.claude/settings.json` hooks が動かない (CLI 版のみ) — Claude が直接 push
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

**API キーローテ履歴**: 2026-05-02 — 旧 context7 key (`ctx7sk-870c8d52-...`) と旧 Supabase access token を漏洩扱いで revoke、新キーで user scope に再登録。新キーは `~/.claude.json` のみに格納、git 管理外。

### 有効化されているプラグイン (`~/.claude/settings.json`)

- `claude-code-setup@claude-plugins-official`
- `frontend-design@claude-plugins-official`
