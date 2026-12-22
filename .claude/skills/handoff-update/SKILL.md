---
name: handoff-update
description: 完了した TODO の情報（番号・概要・差分・コミット履歴）から `.claude/HANDOFF.md` への統合追記文を生成する。part 単位の細切れ追記はしない（part 細分は commit log に任せる）。ユーザーが明示的に呼び出した時のみ実行する
disable-model-invocation: true
---

# handoff-update

`/handoff-update` で呼び出されたら、現在のセッションで完了した TODO を `.claude/HANDOFF.md` に統合追記するための文面を作成する。

## 前提ルール（メモリ参照）

- HANDOFF 追記は **TODO 完了時のみ統合追記**。part 単位の進捗は追記しない
- 文面は **日本語**
- TODO ごとに 1 セッション運用なので、追記は通常 1 件分

## 手順

1. ユーザーに「どの項目（`docs/backlog.md` の `L-N` / `W-N` / `UI-N` / `B-N` など）を完了として追記するか」を 1 行で確認（複数あれば列挙）。`#N` は凍結済みなので新しく振らない
2. 以下を収集:
   - この作業でマージした PR の番号と変更ファイル（`gh pr view <番号> --json title,files`。squash マージの後は `origin/main..HEAD` では拾えない）
   - 既存 `.claude/HANDOFF.md` を読んで追記位置とフォーマットを揃える
3. 以下のテンプレで追記文を生成:

```markdown
- **YYYY-MM-DD: <項目の番号> — <タイトル> (#<PR>)** — <目的と結果を 1〜2 文>
  - <主な変更。`path/to/file.ts` と一言>
  - <確かめたこと>
  - <申し送り。無ければこの行は書かない>
```

4. 追記文をユーザーに提示し、確認後に `.claude/HANDOFF.md` の「完了済み TODO」の先頭へ追記し、`docs/backlog.md` の該当の行を閉じる。実機で確かめる分が残るなら「実機確認待ち」の表に行を足す
5. 追記後、未完了 TODO 一覧の自動転記は **しない**（メモリルール: HANDOFF 読込時に TODO 自動表示しない）

## やらないこと

- part 単位の追記（commit log で十分）
- 完了していない TODO の事前追記
- HANDOFF.md 全体のリライト（追記のみ）
