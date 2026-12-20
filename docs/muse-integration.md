# 外部連携（読み取り専用 REST API + MCP）

Raid Repository のデータを、外部サービス（個人エージェント Muse、
他社の AI エージェント、自作ツール・スクリプト等）から読み取って
分析できるようにする連携。**読み取り専用**で、書き込み系の
エンドポイント・ツール・スコープは定義しない。

連携先ごとに API キーを 1 つ発行する（設定ダイアログの
「外部連携」セクション、admin のみ）。どのサービスからでも
同じキー方式（`Authorization: Bearer <key>`）で接続できる。
ファイル名は当初の経緯で `muse-integration.md` のままにしてある。

## 目的

- 練習ログ（到達フェーズ・残 HP・pull 数）から攻略進捗を分析する
- スケジュールと出席から次回日程の候補を出す
- 軽減表の抜け・重なり、ロット取得の偏りを集計する
- 定期タスクで自動取得し、進捗トラッカー等を更新する

## 認証方式

- ユーザーごとの API キー（`rrk_` + ランダム 32 byte）を
  `Authorization: Bearer <key>` で送る
- DB（`public.api_keys`）には SHA-256 ハッシュと prefix のみ保存。
  平文は発行時の応答でのみ返り、再表示できない
- スコープは読み取り専用のみ:
  `read:practice` / `read:schedule` / `read:mitigation` / `read:loot`
- 失効（`revoked_at`）と期限（`expires_at`）で即時無効化できる
- レート制限は二重: proxy の IP 単位 60 req/分、キー単位 120 req/分
- キー表は RLS 有効 + anon/authenticated 権限剥奪で、触るのは
  service role のサーバーコードだけ

## REST API（`/api/v1/*`、全て GET）

応答は `{ "data": ... }`、エラーは
`{ "error": { "code": "...", "message": "..." } }` に統一。
認証なし・無効キーは 401、スコープ不足は 403、上限超過は 429。

| エンドポイント | スコープ | 内容 |
|---|---|---|
| `GET /api/v1/categories` | read:practice | カテゴリ一覧 |
| `GET /api/v1/practice-sessions?from=&to=&category=&limit=&offset=` | read:practice | 練習セッション一覧（日付×カテゴリ集計） |
| `GET /api/v1/progress-summary?category=` | read:practice | カテゴリ別攻略進捗 |
| `GET /api/v1/schedule?from=&days=` | read:schedule | 今後の予定と出席 |
| `GET /api/v1/mitigation?category=` | read:mitigation | 軽減表 |
| `GET /api/v1/loot?category=&status=&limit=&offset=` | read:loot | ロット履歴 |

`from` / `to` は `YYYY-MM-DD`、`limit` は最大 200。

## MCP サーバー（`/api/mcp`）

Streamable HTTP の最小実装（JSON-RPC 2.0、`initialize` / `ping` /
`tools/list` / `tools/call`）。公式 MCP SDK は追加依存とバンドル増を
避けるため使っていない。認可は REST と同じ Bearer キー + スコープで、
`tools/list` はキーのスコープで呼べるツールだけを返す。

| ツール | スコープ |
|---|---|
| `list_categories` | read:practice |
| `list_practice_sessions` | read:practice |
| `get_progress_summary` | read:practice |
| `get_schedule` | read:schedule |
| `get_mitigation_sheet` | read:mitigation |
| `get_loot_history` | read:loot |

## 運用手順

1. **DB 適用**: `api_keys` 表は `supabase/schema.sql` に取り込み済みで、
   main へのマージ時に deploy-database ワークフローが自動適用する
   （idempotent）。単体定義は `supabase/muse-integration.sql` にも残してある。
2. **キー発行（UI）**: admin がポータルにログインし、設定ダイアログの
   「外部連携」セクションで、連携先の名前（label）・読み取れる範囲
   （scopes）・有効期限（任意）を選んで発行する。平文キーは発行直後の
   画面でのみ表示され、再表示できない。その場でコピーして連携先の
   安全な保管場所に入れる。一覧・最終使用・失効も同セクションで行える。
   非 admin にはセクション自体が表示されない。
3. **キー発行（API）**: UI を使わない場合は、admin がログインした状態で
   `POST /api/admin/api-keys` に
   `{ "label": "<連携先の名前>", "scopes": ["read:practice"] }` を送る
   （`ownerDiscordId` 省略時は本人の Discord ID）。
   応答の `apiKey` が平文で、表示はこの一度だけ。
   一覧は `GET /api/admin/api-keys`、失効は
   `DELETE /api/admin/api-keys?id=<uuid>`。
4. **連携先の接続**: 連携先サービス側に
   `https://<本番ドメイン>/api/mcp`（MCP）または `/api/v1/*`（REST）を
   登録し、API キーをそのサービスのセキュア保管に入れる。
   Muse の場合はカスタムコネクタとして登録する。
   キーをチャットやリポジトリに貼らない。
5. **失効**: 漏れた疑いがあれば設定ダイアログの「外部連携」から
   （または上記 DELETE で）即時失効し、新規発行する。

## セキュリティ上の注意

- 読み取り専用でも、固定の練習データ・出席・ロットが見える。
  キーはメンバー本人ごとに発行し、共有しない
- `last_used_at` で最終利用を確認できる
- service role で読むため、エンドポイント側で返す列を明示的に絞っている。
  新しい列を足すときは公開してよいか確認すること

## 検証手順

- 静的検査: `node scripts/check-muse-integration.mjs`
  （`/api/v1/*` が GET のみで認可を通ること、MCP に書き込み系ツールが
  無いこと、キー表 SQL のハッシュ保存・権限剥奪を確認）
- 認証なし: `curl -i https://<本番ドメイン>/api/v1/categories` が 401
- 誤ったキー: `curl -i -H "Authorization: Bearer rrk_invalid" ...` が 401
- 書き込み試行: `curl -i -X POST -H "Authorization: Bearer <key>" /api/v1/categories`
  が 405（POST ハンドラ自体が無い）
- MCP: `tools/list` がスコープ内のツールだけを返し、
  `tools/call` で `get_progress_summary` が読めること
