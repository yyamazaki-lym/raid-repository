# 外部連携（REST API + MCP）

Raid Repository のデータを、外部サービス（個人エージェント Muse、
他社の AI エージェント、自作ツール・スクリプト等）から読み取って
分析できるようにする連携。原則**読み取り専用**で、書き込みは
`write:memo` スコープを持つキーによる日付メモ追加
（`POST /api/v1/memos`）、`write:videos` スコープを持つキーによる
動画タグの付け外し（`POST` / `DELETE /api/v1/videos/tags`）、
`write:analysis` スコープを持つキーによる分析メモの送信
（`POST /api/v1/analysis-memos`）のみ。
MCP に書き込みツールは出さない。

連携先ごとに API キーを 1 つ発行する（設定ダイアログの
「外部連携」セクション、admin のみ）。どのサービスからでも
同じキー方式（`Authorization: Bearer <key>`）で接続できる。
ファイル名は当初の経緯で `muse-integration.md` のままにしてある。

## 目的

- 練習ログ（到達フェーズ・残 HP・pull 数）から攻略進捗を分析する
- pull 1 本ごとの死亡・フェーズ・チームの注釈から、どこで何に崩れているかを分析する
- スケジュールと出席から次回日程の候補を出す
- 軽減表の抜け・重なり、ロット取得の偏りを集計する
- 定期タスクで自動取得し、進捗トラッカー等を更新する
- 分析の結果を送り、練習ログに溜める（届いたら公開するか、管理者の承認を待つかは設定で選ぶ）

## 認証方式

- ユーザーごとの API キー（`rrk_` + ランダム 32 byte）を
  `Authorization: Bearer <key>` で送る
- DB（`public.api_keys`）には SHA-256 ハッシュと prefix のみ保存。
  平文は発行時の応答でのみ返り、再表示できない
- スコープは読み取り 6 種
  `read:practice` / `read:schedule` / `read:mitigation` / `read:loot` /
  `read:videos` / `read:docs`
  と書き込み 3 種 `write:memo` / `write:videos` / `write:analysis`。書き込みは既定発行に含めず、
  発行時に明示指定したキーだけが持つ。読み取り 6 種は既定発行に含まれる
  (スコープ追加前に発行したキーは新スコープを持たないので、
  動画・ドキュメントを読むには再発行が必要)
- 失効（`revoked_at`）と期限（`expires_at`）で即時無効化できる
- **キーは、作った人が Discord サーバーの管理者でいる間だけ使える**
  （2026-12-23 から）。キーが使われたときに Discord で確かめ、決まりは
  ログインと同じ。
  - 最後に確かめてから 6 時間までは、覚えている結果で通す。過ぎたら聞き直す
  - サーバーを抜けた・管理者のロールを外れたときは 403（`owner_not_admin`）。
    キーは失効させないので、管理者に戻れば 1 分ほどでまた通る
  - Discord が答えないときは、最後に確かめてから 72 時間まで通し、過ぎたら
    503（`owner_unverified`）
- **返すのは、キーを作った人が画面で見られるコンテンツだけ**（2026-12-23
  から）。ロールで限定したコンテンツは、作った人がそのロールを持つときだけ
  返す。持たないときは、一覧・件数・検索のどれにも出ず、`category` で指定
  しても「該当なし」になる（REST・MCP・動画タグの書き込みとも同じ）
- レート制限は二重: proxy の IP 単位 60 req/分、キー単位 120 req/分
- キー表は RLS 有効 + anon/authenticated 権限剥奪で、触るのは
  service role のサーバーコードだけ

## REST API（`/api/v1/*`）

応答は `{ "data": ... }`、エラーは
`{ "error": { "code": "...", "message": "..." } }` に統一。
認証なし・無効キーは 401、スコープ不足と、作った人が管理者でないキーは 403、
上限超過は 429、キーや作った人を確かめられないときは 503（時間をおいて読み直す）。

| エンドポイント | スコープ | 内容 |
|---|---|---|
| `GET /api/v1/categories` | read:practice | カテゴリ一覧 |
| `GET /api/v1/practice-sessions?from=&to=&category=&limit=&offset=` | read:practice | 練習セッション一覧（日付×カテゴリ集計） |
| `GET /api/v1/progress-summary?category=` | read:practice | カテゴリ別攻略進捗 |
| `GET /api/v1/pulls?category=&date=&from=&to=&limit=&offset=` | read:practice | pull ごとの練習ログ（下記） |
| `GET /api/v1/schedule?from=&days=` | read:schedule | スケジュールと出席（下記） |
| `GET /api/v1/mitigation?category=` | read:mitigation | 軽減表（DB 分 + シート CSV） |
| `GET /api/v1/loot?category=&status=&limit=&offset=` | read:loot | ロット履歴（DB 分 + シート CSV + 週次チェック） |
| `GET /api/v1/videos?category=&kind=&tag=&favorite=&q=&limit=&offset=` | read:videos | 動画集積の一覧・検索（下記） |
| `GET /api/v1/docs?category=&q=&limit=&offset=` | read:docs | 攻略ドキュメント検索 + チーム pull 注釈 |
| `GET /api/v1/memos?q=&limit=&offset=` | read:docs | 日付メモの直近分・検索 |
| `POST /api/v1/memos` | write:memo | 日付メモを 1 件追加 |
| `GET /api/v1/analysis-memos?category=&kind=&status=&q=&limit=&offset=` | read:docs | 分析メモの一覧（下記） |
| `POST /api/v1/analysis-memos` | write:analysis | 分析メモを送る（下記） |
| `POST /api/v1/videos/tags` | write:videos | 動画にタグを追加（下記） |
| `DELETE /api/v1/videos/tags` | write:videos | 動画からタグを外す（下記） |

補足:

- `progress-summary` には直近 10 セッションの死亡イベント集計
  `recentDeaths`（ジョブ別・致命技別）も含まれる。プレイヤー名は
  保存も返却もしない（練習ログの設計原則どおり）。
- `practice-sessions` と `progress-summary` は、**別のログと同じ pull を
  1 本に数える**（2026-12-22 から。画面の練習ログと同じ数え方）。
  同じ夜を 2 人が上げると同じ pull が 2 行になるが、pull 数・討伐数・
  戦闘時間・フェーズ別の到達数・死亡の集計には、数える側の 1 行だけを
  入れる。`pulls` の `duplicateOf` が `null` で `otherContent` が `true` で
  なく、練習日のある行の数と同じになる。
  - 2026-12-22 より前に取った数字は、そういう夜だけ 2 重になっている。
    外の側で保存している場合は取り直す（1 人だけが上げた夜は変わらない）
  - 数える pull が 1 本も無い日は行を作らない（2 本のログで練習日が
    ずれたときの、数えない側の日。練習日数にも入れない）
  - 同じ pull の判定を読めなかったときは、2 重の数字を返さずに失敗
    （REST は 500、MCP はツールのエラー）で返す。時間をおいて読み直す
- `practice-sessions` と `progress-summary` は、**同じレポートに混ざった
  別のコンテンツの pull を数えない**（2026-12-23 から。画面の練習ログと
  同じ決め方）。零式など層で分けるコンテンツだけで、絶は変わらない。
  - 2026-12-23 より前に取った数字は、混ざった分だけ多い。外の側で
    保存している場合は取り直す
  - 別のコンテンツの pull しか無い日は行を作らない
  - 画面との違いとして残るのは 2 つ: 手動の記録は API に入らない /
    零式の画面の「クリア」は最終層だけで、`kills` は全部の層
- `practice-sessions` と `progress-summary` は、**絞り込みに当たる pull を
  全部読んで数える**（2026-12-22 から。前は新しい 1000 本だけを数えていて、
  pull が 1000 本を超えると古い日が落ちていた）。
  - 2026-12-22 より前に取った数字は、pull が 1000 本を超えるコンテンツ
    （コンテンツを指定しない `practice-sessions` は、全部のコンテンツを
    合わせて 1000 本を超えるとき）で古い日が欠けている。外の側で保存して
    いる場合は取り直す（1000 本以下のときは変わらない）
  - 途中まで読めなかったとき・件数が取れないときは、欠けた数字を返さずに
    失敗（REST は 500、MCP はツールのエラー）で返す。時間をおいて読み直す
  - 絞り込みに当たる pull が 2 万本を超えるときも失敗で返す
    （`from` / `to` か `category` で絞って読む）
  - 同じ日に 2 つのコンテンツの行があるときは、その日の最後の pull が
    新しい方を先に返す
  - `progress-summary` の pull 数・討伐数は全部の練習日を足し、
    `recentDeaths` は直近 10 回分の pull を全部読む（2026-12-23 から。
    前は新しい 200 日ぶんまで・新しい 1000 本まで）
  - `bestFightPercentage` は 0〜100 に直した値（2026-12-23 から。`pulls` の
    `fightPercentage` と同じ。前は DB の値のままで、100 倍の値が混ざりえた）。
    いちばん先まで進んだ pull の**戦闘全体の残り**で、ボスの残り HP ではない
    （下の「残りの 2 つの値」）
  - `bestBossPercentage`（2026-12-29 追加）は、その同じ pull の、
    **そのフェーズのボスの残り HP**。討伐は 0、取れていなければ `null`
- **残りの 2 つの値**（2026-12-29 から。`pulls` は `fightPercentage` と
  `bossPercentage`、集計は `best〜`）。前の説明は「残り HP」とだけ書いていて、
  フェーズのボスの残り HP と読めた。
  - `fightPercentage` = 戦闘全体の残り。例: 絶もうひとつの未来の P5 は全体の
    40〜0% に当たるので、P5 のボスが残り 68.2% のとき 27.3 になる。
    どこまで進んだかを比べるときはこちらを使う
  - `bossPercentage` = そのフェーズのボスの残り HP。FFLogs の画面の「68% P5」と
    同じ値。**「P5 残◯%」とフェーズと並べて書くときはこちらを使う**
  - 零式は、1 層にフェーズが無ければ 2 つは同じ。フェーズのある層
    （クルーザー級の 4 層など）では違うので、「4 層 残◯%」には
    `fightPercentage` を使う
  - 手元に残してある前の文章で「P5 残 27.3%」のように書いたものは、
    `fightPercentage` をボスの残り HP と読んだもの
- **フェーズの番号**（2026-12-29 から、フェーズの間の幕間は **0.5 を足した番号**）。
  `4.5` = P4 の後の幕間。大小で比べると、そのまま進んだ順になる。
  - 同じ番号を使うところ: `pulls` の `lastPhase`・`phaseTransitions[].id`・
    `deathEvents[].phase`・`wipe.phase`、集計の `bestLastPhase`
  - 文に書くときは「P4.5」ではなく「P4 の後の幕間」とする
  - 幕間があるのは絶竜詩（P4 と P5 の間）と絶アレキサンダー（P1 と P2・P2 と P3 の
    間）。ほかのコンテンツは整数だけで、前と変わらない
  - 前は、絶竜詩の幕間で終わった pull の `lastPhase` が `1` で返り、P1 と区別
    できなかった。`phaseTransitions[].id` と死亡の `phase` は幕間も数えた通し番号で、
    手前にある幕間の数だけ大きかった（絶竜詩の P5 が `6`）。外の側で保存している
    場合は取り直す
  - 集計の `phaseReachCounts` は整数のフェーズだけを数える（幕間は入れない）
- `pulls` は `fflogs_fights` の 1 行を 1 本の pull として、新しい順に返す
  （2026-12-22 追加。スコープは既存の `read:practice` なので、
  発行済みのキーでそのまま読める）。`date` で 1 日、`from` / `to` で
  範囲を絞る（`date` があれば `from` / `to` は使わない）。1 本ごとに
  次を返す。
  - `reportCode` / `fightId` / `fflogsUrl`（その pull を FFLogs で開く URL）
  - `sessionDate` / `category` / `name`（ボス名）/ `encounterId`
  - `startedAt`（開始、ISO 8601 の UTC）/ `durationSeconds`
  - `kill` / `lastPhase` / `fightPercentage`（終了時点の戦闘全体の残り、0〜100）/
    `bossPercentage`（終了時点の、そのフェーズのボスの残り HP、0〜100。取れて
    いない pull は `null`。2026-12-29 追加。上の「残りの 2 つの値」）
  - `partyDps`（PT 合計。個人の内訳は持たない）/ `deaths`
  - `deathEvents`: 死亡の時系列
    `{ tSeconds, job, ability, environment, lastHit, phase }`。
    `ability` は致命の一撃の技名（日本語の名前が解決済みならそれ）。
    `environment` が `true` の死亡は、敵の技でない死亡（落下・外周の壁など。
    FFLogs では相手が「Environment」）で、`ability` は `null`（2026-12-24 追加）。
    `wipe` にも同じ欄がある。`recentDeaths` の `byAbility` では
    「環境 (落下など)」に数える。
    `lastHit` は、`environment` の死亡の直前 10 秒以内に最後に受けた敵の技
    （2026-12-24 追加。`wipe` にもある）。**死因ではなく**、どの場面で落ちたかの
    推定の手がかりなので、文に書くときは「推定」と付ける。分からなければ `null`。
    この欄ができる前に取り込んだ pull は、取り直すまで `null` のまま
    未取得の pull は `null`、死亡 0 件は空の配列
  - `phaseTransitions`: フェーズの切り替わり `{ id, tSeconds }`（`id` は上の
    「フェーズの番号」。幕間は `4.5` の形）
  - `wipe`: ワイプ原因の要約（画面の「崩れ方」と同じ決め方。最初の死亡と、
    そこから 10 秒以内の死亡数 `cluster`、その pull の死亡の総数 `total`）
  - `teamNotes`: チーム共有のミス注釈 `{ tag, note }`。`tag` は
    `aoe-hit` / `mit-missing` / `switch-late` / `position` / `knockback` /
    `add-handling` / `heal-timing` / `call-missed` / `downtime` / `other` /
    `discard`。`discarded` は「数えない」（捨て・リセット）の印が付いた pull。
    **この 2 つは、キーに `read:docs` もあるときだけ返す**（注釈は
    `docs` の `pullNotes` と同じく `read:docs` の範囲）。`read:practice`
    だけのキーには注釈の表を読まず、どちらも `null` で返し、応答の
    `teamNotesIncluded` が `false` になる
  - `duplicateOf`: 同じ夜を 2 人が上げると同じ pull が 2 行になる。
    集計に数えない側の行に、数える側の pull（`reportCode` / `fightId`）を
    付ける。件数や原因を数えるときは、`duplicateOf` が `null` で
    `otherContent` が `true` でない行だけを数える（`practice-sessions` /
    `progress-summary` も同じ数え方。上の補足）
  - `otherContent`: 同じレポートに混ざった、別のコンテンツの pull なら
    `true`（2026-12-23 追加）。絶はいつも `false`。判定を読めないときと、
    コンテンツ未割り当ての pull は `null`

  プレイヤー名・Discord ID・個人の注釈（`scope='self'`）は返さない。
  応答の `duplicatesChecked` が `false` のときは数えない pull の判定を
  読めておらず、`duplicateOf` と `otherContent` は全部 `null`。`teamNotesTruncated` は
  注釈が 1 万行を超えて読み切れなかったとき（ふつうは `false`）。
- `schedule` は `app_settings.schedule_source_mode` で読む先が変わり、
  応答の `sourceMode` に出る。どの方式でも、**これからの予定は `sessions`、
  過去の日は `pastSessions`** で、境目は日本時間の今日 0:00
  （2026-12-23 から）。
  - `native`: `sessions` に自前作成式の予定と出席（`from` から `days` 日）。
    `parsed_date` は、いまの時刻での開始（2026-12-25 から。前は予定を作った時の
    時刻のままだった）。`start_time` が `null` の予定は、設定の既定の時刻で始まる。
    `raw_date` に入っている時刻は作った時のもので、日付キーとしてだけ使う
  - `sync`: `sessions` に表示中のシートのこれからの予定と出欠
    （`from` から `days` 日。`id` と `note` は `null`、`status` は `DECISION` =
    確定 / `CANDIDATE` = 候補）、`pastSessions` に保存してある過去の日と出欠
    （新しい 60 件）。シートを読めないときは `sessionsUnavailable` に理由
    （`fetch-failed` など）が入り、`sessions` は空
  - `sync` のシートは、60 秒より古ければ取り直してから返す（2026-12-29 から。前は、
    前に誰かが画面を開いたときの表が返っていた）。取った時刻は `sessionsAsOf`（UTC）。
    元のサイトが落ちているときは前の表が返るので、古さはこの時刻で見分ける
  - `pastSessions` は、開催 1 つにつき 1 件（2026-12-25 から）。開催時刻を後から
    変えた日は時刻違いの 2 行で保存されるので、画面と同じ決め方でまとめ、まとめた側の
    日付キーを `mergedRawDates` に入れる（ふつうは空の配列）。日付メモの `rawDate` と
    突き合わせるときは、`rawDate` と `mergedRawDates` の両方を見る。前に取った分では、
    そういう日が 2 件になっている
  - `disabled`: どちらも空
  - 2026-12-23 より前は、`sync` の `pastSessions` にこれから開催の日と、
    「実施しなかった日」として外した日が混ざっていて、`sessions` は空だった。
    次の予定は `sessions` から読む
  - `from` の既定は日本時間の今日
- `mitigation` / `loot` は DB テーブル分（`sheets` / `items`）に加え、
  カテゴリにシート URL（`mitigation_sheet_url` / `loot_sheet_url`）が
  あれば Google Sheets の CSV テーブルを `sheetTables`
  （`source: "google-sheet"`、`headers` / `rows`、最大 2000 行で
  超過時は `truncated: true`、取得失敗時は `error` に理由）で返す。
  軽減表・ロットの実運用の正はシート側。1 分より古い表は取り直してから返し、
  取った時刻を `asOf` に入れる（2026-12-29 から。取り直せないときは前の表が返る）。
- `loot` にカテゴリを指定すると、`loot_weekly_checks` の直近週分を
  `weeklyChecks`（`weekStart` と表示名・状態・メモ。Discord ID は
  返さない）で返す。カテゴリ未指定時は `null`。
- `videos` は `category_links` の一覧・検索。`kind` 省略時は `video`
  のみ、`kind=all` で全 kind（`strategy` / `image` / `gphoto` 含む）。
  知らない `kind` は 400（2026-12-29 から。前は 0 件で返していた）。
  `tag` はタグ名の完全一致、`favorite=true` でお気に入りのみ、
  `q` はタイトル・説明・URL の部分一致。各行に `tags`（名前配列）、
  キー所有者本人の既読だけを示す `isRead`（他人の既読は出さない）、
  FFLogs レポートとの対応 `reportVideos`
  （`reportCode` / `offsetSeconds` / `label`）を含む。
- `docs` は `strategy_docs` のタイトル・本文部分一致検索。本文は
  20,000 字で打ち切り、超過時は `truncated: true`。あわせて
  チーム共有の pull 注釈（`fflogs_pull_notes` の `scope='team'` のみ）を
  `pullNotes` で返す。個人注釈（`scope='self'`）と Discord ID は返さない。
  `pullNotes` は新しい 50 件で、全部の数は `pullNotesTotal`。付けるのは最初の
  ページ（`offset` が 0）だけ（2026-12-29 から）。全部の注釈は `pulls` の
  `teamNotes` で読む。
- `GET /api/v1/memos` は日付メモの直近分・検索（`q` は本文・表示名・
  日付キーの部分一致）。`authorName` は返すが Discord ID は返さない。
- `POST /api/v1/memos` の body は
  `{ "raw_date": "<日付キー>", "body": "<本文>" }`
  （`rawDate` でも可）。`raw_date` は 64 字以内・制御文字不可、
  `body` は 4000 字以内（DB CHECK と同じ）。所有者はキー所有者の
  Discord ID、表示名はキーの label（無ければ「外部連携」）で記録され、
  編集・削除は既存 UI の所有者モデルに従う。成功時は 201 で
  作成行を返す。レート制限は読み取りと同じキー単位 120 req/分。
  - **`raw_date` は、スケジュールにある予定の日付キーだけ**（2026-12-23 から）。
    `GET /api/v1/schedule` の `raw_date`（過去の日は `rawDate`）をそのまま
    渡す。無い日付は 400（`unknown_date`）、スケジュールを読めないときは 503。
    「実施しなかった日」として外した日・開催しなかった候補日・中止にした予定も、
    画面に出ないので「無い日付」になる（2026-12-29 から）
  - 画面と同じ上限（1 つの日付に 10 件・1 人 300 件・本文の合計 20 万字）に
    当たると 409（`limit_reached`）。1 人 = キーを作った人で、画面で書いた分も
    数える
- `POST /api/v1/analysis-memos`（2026-12-23 追加）は、AI が作った練習の分析を
  1 件送る。届いたらすぐ公開するか、管理者の承認を待つかは、**ポータルの設定**
  （設定 → 外部連携 → 「AI の分析の公開」。既定は自動）で決まり、送る側は選べない。
  公開・承認の口は API にも MCP にも無い。

  自動のときも、次のものは公開せず、承認待ちの下書きに残す（応答の `status` が
  `draft`、`warnings` に `needs_approval`）:
  文か `generator` にメンバーの名前（名簿と、同期式のシートから保存した過去の日にある名前。
  抜けた人・代理の人も）に当たる語がある・確かめられない（名簿が空のときも）/
  同じ `subject` のメモを管理者が前に却下・取り下げ・削除している / 公開中のメモを管理者が
  直している / 設定を読めない。

  ```json
  {
    "category": "<GET /api/v1/categories の slug>",
    "kind": "weekly",
    "subject": "2026-12-22",
    "title": "P4→P5 の突破率は横ばい",
    "summary": "...",
    "findings": [
      {
        "type": "problem",
        "text": "...",
        "count": { "hit": 3, "of": 10, "label": "P4到達→P5到達" },
        "previousCount": { "hit": 1, "of": 3 },
        "relation": "continuing",
        "tag": "position",
        "evidence": [{ "type": "pull", "reportCode": "...", "fightId": 12 }]
      }
    ],
    "body": "...",
    "generator": "Muse",
    "dataAsOf": "2026-12-29T08:54:00+09:00"
  }
  ```

  - `kind` と `subject`: 日次は `session-review` と練習日、週次は `weekly` と
    対象の週の始まりの火曜日（火〜月）。まだ来ていない日は断る
  - `title` 100 字・`summary` 600 字・`findings` 1〜12 件・`text` 1,000 字・
    `body`（省ける）20,000 字・`generator` 60 字まで。改行は生かすが、Markdown と
    HTML は解釈しない
  - `type` は `problem`（課題）/ `progress`（良くなった点）/ `next`（次に試すこと）。
    `problem` と `progress` は `evidence` が必須（代表の 20 件まで）。根拠の pull が
    そのコンテンツのログに無ければ 400
  - `count` は `hit` と `of`（母数）を組で。`previousCount` は同じ数え方の前回分。
    `relation` は `new` / `continuing` / `resolved`（比べる相手は前回の承認済み）。
    `tag` は `teamNotes` と同じ語で、`discard` は不可。合うものが無ければ省く
  - 知らない欄は断る。プレイヤーの名前は書かず、ジョブ名までにする
  - **技名とコンテンツ名は略さず、元の名前のまま書く**（技名は `pulls` の
    `deathEvents` の `ability`、コンテンツ名は `categories` の `name`）。機械では
    確かめていない
  - 過去の日の分も送れる。画面と一覧は `subject` の新しい順で、送った順・公開した
    順ではない
  - **日次が届かない練習日は、管理者の画面に出る**（2026-12-25 から）。ログを取り込んだ
    後の昼 12 時（JST。朝 9 時より後の取り込みなら次の日の昼）を過ぎても、その日の
    `session-review` が 1 件も無いとき、「AI の分析」のカードに「日次が未着」と出る。
    承認待ち・却下も「届いた」に数える。出るのは、そのコンテンツで日次を始めた日より後の、
    7 日前まで。わざと送らなかった日も、区別せずに出る。集計に数えない pull
    （`duplicateOf` / `otherContent`）しか無い日は、`practice-sessions` に出ないので
    「未着」にもしない（2026-12-29 から）
  - 根拠の pull に動画が登録してあれば、画面はその場面から開くリンクを付ける
    （動画の URL を送る欄は無い。文に書いた URL はリンクにしない）
  - 公開したことを Discord へ投稿するかは、ポータルの設定（設定 → 練習ログの通知 →
    「AI の分析の公開」、**既定 OFF**）。載せるのは題名・要約・練習ログへのリンクだけ。
    同じ `subject` の出し直し・終わって 1 週間より前の期間・見られる人をロールで
    限ったコンテンツは投稿しない
  - 応答は `{ "id", "status", "result", "warnings" }`。`status` は `approved`（公開した）/
    `draft`（承認待ち）/ `archived`（同じ内容を前に却下・取り下げている）。`result` は `created`（201）/
    `updated`（同じ対象の自分の下書きを上書き、200）/ `unchanged`（同じ内容を
    もう送っている、200。却下したものは再送では戻らない。承認待ちの別の版が
    あっても、その版は変わらない）。`warnings` の
    `member_name` は、メンバーの名前に当たる語があったこと
  - 409: `draft_exists` = 別の連携先（作った人か名前の違うキー）の下書きがある。
    `limit_reached` = 承認を待つ下書きが 30 件
- `GET /api/v1/analysis-memos` は、既定で公開中のもの（管理者が直した後の中身）を
  新しい対象の順に返す。人の確認を通らずに出たものは `autoPublished` が `true` で、
  `reviewedAt` は `null`。`q` は題名・要約・項目・長文の部分一致。
  `status=draft` / `archived` は `write:analysis` も持つキーに、**自分が送った分
  だけ**を返す（`archived` には `archivedReason` = `rejected` / `withdrawn` /
  `replaced` と、却下の理由 `reviewNote` が付く。管理者が中身を消したものは題名と要約が `-`）。Discord ID は返さない
- `POST` / `DELETE /api/v1/videos/tags` の body は単体
  `{ "videoId": "<category_links.id>", "tags": ["P4", "pov:ピクト"] }`
  （`videoId` の代わりに `url` の完全一致でも可）と、一括
  `{ "items": [{ "videoId": "...", "tags": ["..."] }] }` の両形式。
  上限は 1 回 20 動画まで・1 動画あたり指定タグ 10 個まで。
  タグ名の検証と上限は既存 UI と同じ（正規化後 24 字以内・空不可・
  制御文字不可、1 リンク 8 個まで、大文字小文字だけ違うラベルは
  同じタグとして重複追加を無視）。検証は書き込み前に全件行い、
  1 件でも不正（タグ名・動画不在・URL 複数一致・上限超過）なら
  全体を 400 で失敗させ、何も書かない。成功時は 200 で
  動画ごとの `added` / `removed` と適用後の `tags` を返す。
  存在しないタグの削除は冪等に成功する。

`date` / `from` / `to` は `YYYY-MM-DD`、`limit` は最大 200（既定 50）。
空の値（`limit=`）は「指定なし」。数でない `limit`・`offset`・`days` と、`true` /
`false`（`1` / `0`）でない `favorite` は 400 で断る（2026-12-29 から。前は既定の値に
読み替えていた）。`q` の中の `%` と `_` は文字そのものとして探す（`*` だけは「何か
1 文字」）。
当たる行が多くても途中で切らない（2026-12-25 から。前は軽減表・ロット・動画のタグ・
出欠が 1000 行で切れることがあった）。途中を読めなかったときは、失敗で返す。
一覧の並びは `id` まで決めてあるので、`offset` で続きを読んでも、行は重ならず抜けない
（2026-12-25 から。前はロット・ドキュメント・日付メモで、同じ値の行の順が決まって
いなかった）。読んでいる間に行が増減・更新されたときは、ずれることがある。
形の違う日付（`2026/12/20`・実在しない日）は 400 で断る（2026-12-23 から。前は
「指定なし」と同じに扱い、全期間を返していた）。`offset` が総数を超えたときは、
空の一覧と総数を返す（前は 500）。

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
| `list_pulls` | read:practice（チームの注釈は `read:docs` もあるキーだけ） |
| `get_schedule` | read:schedule |
| `get_mitigation_sheet` | read:mitigation |
| `get_loot_history` | read:loot |
| `list_videos` | read:videos |
| `search_docs` | read:docs |

`search_docs` は攻略ドキュメント・チーム pull 注釈に加え、日付メモの
検索結果（`memos`、新しい 20 件。全部の数は `memosTotal`）も最初のページにだけ付ける。`initialize` / `tools/list` はスコープを
問わず有効なキーで通る（ツール単位の認可は `tools/call` で行う）ため、
`read:videos` のみのキーでも接続できる。引数の形が違うとき（読めない日付・
文字列でない値・数でない `limit` や `offset`・真偽でない `favorite`）は `-32602` で、本文がメッセージの形でないとき（`null`・数値など）は
`-32600` で断る。

複数のメッセージを 1 回にまとめた送り方（JSON の配列）も受ける（2026-12-25 から）。
20 個まで。送った順に 1 つずつ答え、1 つが断られても残りは答える（範囲の外の道具は、
その 1 つが `-32000` になる）。`initialize` は入れられない。通知と `id` の無い
メッセージには答えず、答えるものが無ければ本文なしの 202。キーの回数の上限には、
道具の呼び出しが 1 つずつ数えられる。

## 他 AI クライアントからの MCP 接続

MCP エンドポイントは `https://<本番ドメイン>/api/mcp`
（Streamable HTTP）で、認可は `Authorization: Bearer <キー>` ヘッダー。
Bearer トークン／カスタムヘッダーを送れるクライアントなら、そのまま
接続できる。

- **Claude Code**: `claude mcp add --transport http raid-repository https://<本番ドメイン>/api/mcp --header "Authorization: Bearer <キー>"`
  （プロジェクト共有の `.mcp.json` に書く場合はキーを直書きせず、
  環境変数展開や各自のローカル設定に置くこと）
- **Cursor**: `.cursor/mcp.json` の `mcpServers` に
  `{ "url": "https://<本番ドメイン>/api/mcp", "headers": { "Authorization": "Bearer <キー>" } }`
- **VS Code (Copilot)**: `.vscode/mcp.json` の `servers` に
  `{ "type": "http", "url": "https://<本番ドメイン>/api/mcp", "headers": { "Authorization": "Bearer <キー>" } }`
- **Codex / Gemini CLI 等**: 各クライアントの MCP 設定で HTTP サーバーを
  追加し、同じく `Authorization: Bearer <キー>` ヘッダーを付ける
- **ChatGPT**: OAuth（CIMD/DCR）が推奨で Bearer トークンは
  ドキュメントに明記が無いため、現状は未対応。対応するには
  OAuth 認可サーバーの追加実装が必要

キーは連携先（クライアント・利用者）ごとに発行し、設定ファイルや
リポジトリに平文でコミットしない。

## 運用手順

1. **DB 適用**: `api_keys` 表は `supabase/schema.sql` に取り込み済みで、
   main へのマージ時に deploy-database ワークフローが自動適用する
   （idempotent）。単体定義は `supabase/muse-integration.sql` にも残してある。
2. **キー発行（UI）**: admin がポータルにログインし、設定ダイアログの
   「外部連携」セクションで、連携先の名前（label）・許可する範囲
   （scopes、書き込み `write:memo` / `write:videos` / `write:analysis` は既定 OFF）・有効期限（任意）を
   選んで発行する。平文キーは発行直後の
   画面でのみ表示され、再表示できない。その場でコピーして連携先の
   安全な保管場所に入れる。一覧・作った人・最終使用・失効も同セクションで行える。
   作った人が管理者でなくなったキーは「停止中」と出る。
   非 admin にはセクション自体が表示されない。
3. **キー発行（API）**: UI を使わない場合は、admin がログインした状態で
   `POST /api/admin/api-keys` に
   `{ "label": "<連携先の名前>", "scopes": ["read:practice"] }` を送る
   （発行できるのは本人の名義だけ。`scopes` が知らない範囲を含む・配列でない、
   `expiresAt` が日時として読めないときは 400）。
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
- `write:memo` を付けたキーは日付メモを追加でき、`write:videos` を
  付けたキーは動画タグを付け外しでき、`write:analysis` を付けたキーは
  分析メモを送れる（設定が自動なら、そのままメンバーに見える）。信頼できる連携先にだけ付け、不要になったら
  失効する
- **`write:analysis` のキーは 1 本だけにする。** 1 つの対象に公開中のものは 1 件
  なので、2 つの AI に配ると、片方の公開中のメモをもう片方が置き換えることがある
  （発行の画面でも知らせる）。作り直すときは連携先の名前を同じにすると、
  前の下書きを続けて更新できる
- 分析メモを公開する口・欄・引数を API や MCP に足さない。送る側の AI が、ポータルの
  設定（管理者の承認を待つ）や名前の確かめを飛ばして公開できてしまう
- `last_used_at` で最終利用を確認できる
- 作った人が管理者を外れるとキーは止まるが、**キーそのものは残る**。連携を
  続けないなら失効する。別の管理者が連携を引き継ぐときは、その人が発行し直す
- service role で読むため、エンドポイント側で返す列を明示的に絞っている。
  新しい列を足すときは公開してよいか確認すること
- 同じ理由で、コンテンツに付いたデータを返す口は、キーを作った人のロール
  （`principal.ownerRoles`）を渡して `loadContentScope` で絞る。新しい口を足す
  ときも同じにし、`check-api-access.mjs` の一覧に加える

## 検証手順

- 静的検査: `node scripts/check-muse-integration.mjs`
  （`/api/v1/*` が原則 GET のみで認可を通ること、`memos` が
  POST + `write:memo` 認可（GET は `read:docs`）、`analysis-memos` が
  POST + `write:analysis` 認可（GET は `read:docs`）、`videos/tags` が
  POST / DELETE + `write:videos` 認可であること、
  `videos` / `docs` がそれぞれ `read:videos` / `read:docs` で
  守られること、MCP に書き込み系ツールが無いこと、キー表 SQL の
  ハッシュ保存・権限剥奪を確認）
- 認可・範囲・入力: `node scripts/check-api-access.mjs`
  （REST と MCP の口の実物を、偽の DB・Discord・シートにつないで動かす。
  作った人の確かめ、ロール限定のコンテンツがどの口からも出ないこと、発行と
  失効、読めない日付、総数を超えた `offset`、スケジュールの分け方とまとめ方、日付メモの
  日付と上限、分析メモの下書きと承認、1000 行を超える読み取り、MCP のまとめ送りを確認）
- 分析メモの形: `node scripts/check-analysis-memos.mjs`
  （断る入力・上限・承認の直し・画面の出し方を確認）
- pull ごとの読み取り: `node scripts/check-api-pulls.mjs`
  （読み取りの実物を偽の DB につないで動かし、返す形・絞り込み・
  チームの注釈だけを返すこと・個人の注釈と ID を返さないこと・
  `read:docs` の無いキーには注釈を返さないこと・
  別のログと同じ pull の印・1000 行を超える注釈の読み切りを確認。
  集計の口（`practice-sessions` / `progress-summary`）が同じ pull を
  1 本に数えること・混ざった別のコンテンツの pull を数えないこと・
  判定を読めないときは失敗で返すこと・pull が
  1000 本を超えても全部の日を数えること・読み切れないときは失敗で
  返すこともここで確認。
  API キーの発行は共有の DB への書き込みになるので、本物の口は叩かない）
- 認証なし: `curl -i https://<本番ドメイン>/api/v1/categories` が 401
- 誤ったキー: `curl -i -H "Authorization: Bearer rrk_invalid" ...` が 401
- 書き込み試行: `curl -i -X POST -H "Authorization: Bearer <key>" /api/v1/categories`
  が 405（POST ハンドラ自体が無い）。`POST /api/v1/memos` は
  `write:memo` の無いキーで 403、あるキーで 201。
  `POST /api/v1/videos/tags` は `write:videos` の無いキーで 403、
  あるキーで 200（タグが付き、再送しても重複しないこと）
- MCP: `tools/list` がスコープ内のツールだけを返し、
  `tools/call` で `get_progress_summary` が読めること
