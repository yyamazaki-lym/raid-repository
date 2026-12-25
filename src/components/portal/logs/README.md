# 練習ログの部品 (`src/components/portal/logs/`)

`app/(portal)/category/[slug]/logs/logs-view.tsx` から切り出した表示部品。

## なぜ分けたか

練習ログは機能追加が集中する画面で、2026-09-06〜07 の 1 週間だけで
ワイプ原因サマリー (W-1) / フェーズ滞在時間 (W-2) / 各フェーズへの初到達 /
1 レポート N 動画 / レポート診断 / 再分類ボタンが載り、`logs-view.tsx` が
1,827 → 2,546 行になりました。調査ノート第 4 回 8-1 でも
「W-1〜W-4 を載せる前に、行ヘッダー / pull 行 / サマリの部品分割が要る」と
指摘されていた箇所です。

分割直後の `logs-view.tsx` は 1,319 行 (2026-12-17 時点で 2,036 行) で、**状態と組み立てだけ**を持ちます
(同期 / 取り込み / 診断のダイアログ、フィルタ、集計の `useMemo`、
`offsetTarget` の保持)。表示は本ディレクトリの部品が担います。

## 構成

| ファイル | 役割 |
|---|---|
| `stat-card.tsx` | 上部サマリのタイル (`StatCard`) と総 pull の内訳チップ (`PullBreakdownChips`) |
| `wipe-causes-card.tsx` | ワイプ原因の内訳カード (W-1) |
| `wipe-weeks-card.tsx` | 技ごとの推移 (2026-12-24。ワイプ原因を練習の週ごとに分けた表。数え方は `@/lib/wipe-cause-weeks`) |
| `phase-time-card.tsx` | フェーズ滞在時間 + 各フェーズへの初到達 (W-2、絶のみ) + 直近 2 週の突破 (到達 / ここで全滅 / 突破率、2026-12-16) |
| `floor-clear-card.tsx` | 各層の初討伐 (L-1、零式のみ。絶の「初到達まで」の層版) |
| `phase-span-bar.tsx` | 1 pull のフェーズ滞在バー (`pull-row.tsx` が使う) |
| `pull-box-row.tsx` | プル・ボックス列 (UI-1。1 pull = 1 小箱、日を開かずに俯瞰) |
| `segment-filter.tsx` | 層 / フェーズの絞り込みセグメント (UI-5。選択は URL に載る) |
| `day-row.tsx` | 日ごとの行 (見出し + 開いたときの pull 一覧 + 管理バー) |
| `pull-row.tsx` | pull 1 本の行 (時刻 / 層・フェーズ / 結果 / PT 指標 / 各種リンク) |
| `failed-list.tsx` | 取り込めなかったレポートの一覧 |
| `offset-dialog.tsx` | 動画 URL / オフセット / 表示名の編集ダイアログ |
| `video-link.ts` | 動画リンクの表示ヘルパー (`OffsetTarget` 型 / 表示名 / オフセット表記) |
| `video-sync-panel.tsx` | 動画を見ながらオフセットを合わせるパネル (W-11。YouTube 埋め込み + ±1 秒) |
| `session-summary-row.tsx` | セッションサマリー (W-3。練習 / 戦闘 / 戦闘外 / 1 pull 平均。2026-12-17 に「拘束」「平均プル長」から言い換えた) |
| `team-badges-card.tsx` | チーム実績バッジ (W-31。初討伐 / ノーデス / 最速 / 回数) |
| `trend-card.tsx` | 進行トレンド (W-4。インライン SVG の折れ線 2 本 + ペースの目安) |
| `pull-detail-panel.tsx` | pull 1 本の明細 (ミス注釈・死亡直前の被ダメージ。`pull-row.tsx` から開く) |
| `mitigation-draft-panel.tsx` | 被ダメージのタイムラインから軽減表の下書きを作るパネル (`pull-detail-panel.tsx` が使う) |
| `pull-notes-card.tsx` | ミス注釈の集計カード (タグ別の件数とまとめのコピー) |
| `missing-days-card.tsx` | ログが欠けている日のカード (予定があったのにログも手動の記録も無い日。「記録する」「中止だった」の入口) |
| `analysis-memos-card.tsx` | 外部の AI が作った分析メモのカード (2026-12-23)。`logs-view.tsx` ではなく `page.tsx` から出す |
| `analysis-memo-row.tsx` | 分析メモの 1 件 (一覧・承認待ち・探した結果で共通。中身は開いたときに読む) |
| `analysis-memo-search.tsx` | 分析メモを技名などで探す欄 (2026-12-24) |
| `analysis-memo-review.tsx` | 分析メモの管理者の操作 (承認・却下・取り下げ・完全な削除) |
| `analysis-memo-parts.tsx` | 分析メモの、見る画面と承認の画面で共通の部品 |
| `manual-day-dialog.tsx` | 練習ログの手動の記録の追加・編集・削除のダイアログ (#499) |

依存の向きは一方向です:

```
page.tsx
  └── analysis-memos-card
        ├── analysis-memo-search
        │     └── analysis-memo-row
        └── analysis-memo-row
              └── analysis-memo-review
  (4 つとも analysis-memo-parts を共有。根拠の pull の番号から logs-view の行へも、
   逆向きの day-row からその日の日次へも、src/lib/portal-commands.ts の合図で飛ぶ)
logs-view.tsx
  ├── stat-card / wipe-causes-card / wipe-weeks-card / phase-time-card / floor-clear-card
  │   / team-badges-card / trend-card / failed-list / segment-filter
  ├── pull-notes-card / missing-days-card
  ├── manual-day-dialog
  ├── offset-dialog
  │     └── video-sync-panel
  └── day-row
        ├── session-summary-row
        ├── pull-box-row
        └── pull-row
              ├── phase-span-bar
              └── pull-detail-panel
                    └── mitigation-draft-panel
  (day-row と pull-row は video-link を共有)
```

## 分割時に決めたこと

- **色のクラス表は `@/lib/fflogs-progress` へ移した**。`FLOOR_TEXT_TONE` /
  `PHASE_TEXT_TONE` / `PHASE_BAR_TONE` は `logs-view.tsx` のローカル定数
  でしたが、分割で 3 つ以上の部品から参照されるようになったため、色相の対に
  なっている `floorToneClass` / `phaseToneClass` の隣に
  `floorTextToneClass()` / `phaseTextToneClass()` / `phaseBarToneClass()`
  として置いてあります。フォールバック色が呼び出し側で
  `text-foreground/70` と `/75` に分かれていた (事故) のは `/75` に揃えました。
- **部品は原則として表示だけを持つ**。Server Action を呼ぶのは
  `offset-dialog.tsx` (動画の保存 / 削除)、`pull-detail-panel.tsx`
  (pull 明細・ミス注釈・死亡直前)、`mitigation-draft-panel.tsx`
  (被ダメージのタイムライン)、`manual-day-dialog.tsx` (手動の記録の保存 / 削除) だけです。
  `missing-days-card.tsx` の「中止だった」は、押したことを `logs-view.tsx` へ返し、
  Server Action はそちらが呼びます。
  `video-sync-panel.tsx` は外部プレーヤーと `postMessage` するだけで、
  保存はしません (オフセットの値を `offset-dialog` に返すところまで)。同期・取り込み・
  診断・再分類は `logs-view.tsx` 側です。
- **絶と零式で同じ枠に同じ性質の情報を置く** (2026-09-08、L-1)。
  ワイプ原因の右隣 (`sm:grid-cols-2` の 2 枠目) は、絶では
  `phase-time-card`、零式では `floor-clear-card` が占めます。どちらも
  「区間ごとの節目」で、コンテンツ種別が変わっても目の行き先が変わりません。
  幅の実測値と、値を足すときに何を hover へ退避するかは
  `floor-clear-card.tsx` の docstring にあります。
- **到達度の計算式は 1 つ** (2026-09-08、UI-1 / UI-2)。日ごとのバー・進行
  トレンド・プル箱・コンテンツカードのスパークラインは全部
  `@/lib/fflogs-progress` の `progressValue()` を通ります。式が分かれると
  同じ日のバーと箱の色が食い違うためです (`scripts/check-fflogs-progress.mjs`
  が境界を固定)。
- **グラフライブラリを入れない**。`trend-card.tsx` の折れ線はインライン SVG
  (座標は `@/lib/fflogs-trend` の `sparklinePath()` が組む純関数)。
  recharts / chart.js は 50〜200 KB の client bundle が乗るので、折れ線 1 枚
  では釣り合わない (調査ノート第 4 回 W-4 のデメリット欄への回答)。
- **`"use client"` は部品ごとに宣言**。`video-link.ts` は JSX も hook も
  持たない純関数なので付けていません。
- 列幅を固定して縦に揃える約束 (`w-14` / `w-[3.75rem]` など) は
  `day-row.tsx` が `reserve` オブジェクトで計算し `pull-row.tsx` に渡します。
  「その日に 1 つも無い列は幅を取らない」ため、日単位で決める必要があります。
