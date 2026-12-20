# 外部連携（REST API + MCP）

Raid Repository のデータを、外部サービス（個人エージェント Muse、
他社の AI エージェント、自作ツール・スクリプト等）から読み取って
分析できるようにする連携。原則**読み取り専用**で、書き込みは
`write:memo` スコープを持つキーによる日付メモ追加
（`POST /api/v1/memos`）のみ。MCP に書き込みツールは出さない。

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
- スコープは読み取り 4 種
  `read:practice` / `read:schedule` / `read:mitigation` / `read:loot`
  と書き込み 1 種 `write:memo`。書き込みは既定発行に含めず、
  発行時に明示指定したキーだけが持つ
- 失効（`revoked_at`）と期限（`expires_at`）で即時無効化できる
- レート制限は二重: proxy の IP 単位 60 req/分、キー単位 120 req/分
- キー表は RLS 有効 + anon/authenticated 権限剥奪で、触るのは
  service role のサーバーコードだけ

## REST API（`/api/v1/*`）

応答は `{ "data": ... }`、エラーは
`{ "error": { "code": "...", "message": "..." } }` に統一。
認証なし・無効キーは 401、スコープ不足は 403、上限超過は 429。

| エンドポイント | スコープ | 内容 |
|---|---|---|
| `GET /api/v1/categories` | read:practice | カテゴリ一覧 |
| `GET /api/v1/practice-sessions?from=&to=&category=&limit=&offset=` | read:practice | 練習セッション一覧（日付×カテゴリ集計） |
| `GET /api/v1/progress-summary?category=` | read:practice | カテゴリ別攻略進捗 |
| `GET /api/v1/schedule?from=&days=` | read:schedule | スケジュールと出席（下記） |
| `GET /api/v1/mitigation?category=` | read:mitigation | 軽減表（DB 分 + シート CSV） |
| `GET /api/v1/loot?category=&status=&limit=&offset=` | read:loot | ロット履歴（DB 分 + シート CSV + 週次チェック） |
| `POST /api/v1/memos` | write:memo | 日付メモを 1 件追加 |

補足:

- `progress-summary` には直近 10 セッションの死亡イベント集計
  `recentDeaths`（ジョブ別・致命技別）も含まれる。プレイヤー名は
  保存も返却もしない（練習ログの設計原則どおり）。
- `schedule` は `app_settings.schedule_source_mode` で読む先が変わり、
  応答の `sourceMode` に出る。`native` は今後の予定と出席
  （`sessions`）、`sync` は未来の予定が DB に無いため
  `schedule_past_sessions` の直近 60 件の過去セッションと出欠
  （`pastSessions`）、`disabled` はどちらも空。
- `mitigation` / `loot` は DB テーブル分（`sheets` / `items`）に加え、
  カテゴリにシート URL（`mitigation_sheet_url` / `loot_sheet_url`）が
  あれば Google Sheets の CSV テーブルを `sheetTables`
  （`source: "google-sheet"`、`headers` / `rows`、最大 2000 行で
  超過時は `truncated: true`、取得失敗時は `error` に理由）で返す。
  軽減表・ロットの実運用の正はシート側。
- `loot` にカテゴリを指定すると、`loot_weekly_checks` の直近週分を
  `weeklyChecks`（`weekStart` と表示名・状態・メモ。Discord ID は
  返さない）で返す。カテゴリ未指定時は `null`。
- `POST /api/v1/memos` の body は
  `{ "raw_date": "<日付キー>", "body": "<本文>" }`
  （`rawDate` でも可）。`raw_date` は 64 字以内・制御文字不可、
  `body` は 4000 字以内（DB CHECK と同じ）。所有者はキー所有者の
  Discord ID、表示名はキーの label（無ければ「外部連携」）で記録され、
  編集・削除は既存 UI の所有者モデルに従う。成功時は 201 で
  作成行を返す。レート制限は読み取りと同じキー単位 120 req/分。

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
   「外部連携」セクションで、連携先の名前（label）・許可する範囲
   （scopes、書き込み `write:memo` は既定 OFF）・有効期限（任意）を
   選んで発行する。平文キーは発行直後の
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
- `write:memo` を付けたキーは日付メモを追加できる。信頼できる
  連携先にだけ付け、不要になったら失効する
- `last_used_at` で最終利用を確認できる
- service role で読むため、エンドポイント側で返す列を明示的に絞っている。
  新しい列を足すときは公開してよいか確認すること

## 検証手順

- 静的検査: `node scripts/check-muse-integration.mjs`
  （`/api/v1/*` が原則 GET のみで認可を通ること、`memos` だけが
  POST + `write:memo` 認可であること、MCP に書き込み系ツールが
  無いこと、キー表 SQL のハッシュ保存・権限剥奪を確認）
- 認証なし: `curl -i https://<本番ドメイン>/api/v1/categories` が 401
- 誤ったキー: `curl -i -H "Authorization: Bearer rrk_invalid" ...` が 401
- 書き込み試行: `curl -i -X POST -H "Authorization: Bearer <key>" /api/v1/categories`
  が 405（POST ハンドラ自体が無い）。`POST /api/v1/memos` は
  `write:memo` の無いキーで 403、あるキーで 201
- MCP: `tools/list` がスコープ内のツールだけを返し、
  `tools/call` で `get_progress_summary` が読めること
