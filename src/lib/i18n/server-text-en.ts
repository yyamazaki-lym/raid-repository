import type { ServerTextDictRaw } from "./server-text";

/**
 * Server Action の日本語の失敗理由 → 英語 (2026-10-01 監査 U-6)。
 *
 * 英語表示のときだけ遅延で読み込む (日本語表示の利用者には配らない)。
 * キーはソースの文字列と完全一致させること。新しい日本語の理由を足したら
 * ここにも足す (`scripts/check-server-text.mjs` が抜けを CI で止める)。
 * 使われなくなったキーは残っていても害はないが、検査が一覧に出す。
 */
export const SERVER_TEXT_EN: ServerTextDictRaw = {
  exact: {
    "分析の公開の設定を読み込めませんでした":
      "Could not load the setting for publishing AI analysis",
    "分析の公開の決め方が不正です":
      "The publishing setting is invalid",
    "分析メモが見つかりません。画面を読み直してください":
      "The analysis memo was not found. Reload the page",
    "確認している間に、下書きが更新されたか、承認・却下されました。画面を読み直してください":
      "The draft was updated, approved or rejected while you were reviewing it. Reload the page",
    "承認できません。題名・要約・採用する項目の文が空でないか、長すぎないかを確かめてください":
      "Could not approve. Check that the title, summary and the text of each kept finding are not empty or too long",
    "1 レポートに紐づけられる動画は 12 本までです":
      "Up to 12 videos can be linked to one report",
    "ADMIN ロールが必要です":
      "The ADMIN role is required",
    "BiS の ID が不正です":
      "Invalid BiS ID",
    "CANDIDATE ではない":
      "Not a candidate",
    "CSV 取得に対応しない URL 形式":
      "This URL format does not support CSV export",
    "Channel ID は 17〜20 桁の数字です":
      "A channel ID is a 17–20 digit number",
    "DISCORD_BOT_TOKEN 未設定":
      "DISCORD_BOT_TOKEN is not set",
    "Discord CDN URL ではありません":
      "Not a Discord CDN URL",
    "Discord 画像取得失敗 (不正な redirect Location)":
      "Failed to fetch the Discord image (invalid redirect location)",
    "Discord 画像取得失敗 — URL 期限切れ / タイムアウトの可能性 (":
      "Failed to fetch the Discord image — the URL may have expired or timed out (",
    "Discord 画像取得失敗 — redirect ループ":
      "Failed to fetch the Discord image — redirect loop",
    "Discord 画像取得失敗 — redirect 先が Discord CDN 以外でした":
      "Failed to fetch the Discord image — redirected outside the Discord CDN",
    "FFLOGS_API_KEY が無効です — fflogs.com/profile の Web API セクションで v1 Public Key を確認、Vercel に設定後 redeploy":
      "FFLOGS_API_KEY is invalid — check the v1 public key in the Web API section of fflogs.com/profile, set it in Vercel, and redeploy",
    "FFLOGS_API_KEY 未設定":
      "FFLOGS_API_KEY is not set",
    "FFLogs OAuth が未接続です — 設定ダイアログから接続すると pull 単位のログを取り込めます":
      "FFLogs OAuth is not connected — connect it in the settings dialog to import per-pull logs",
    "FFLogs OAuth が未接続です — 設定ダイアログから接続すると死亡の直前を読めます":
      "FFLogs OAuth is not connected — connect it in the settings dialog to read the moments before each death",
    "FFLogs OAuth が未接続です — 設定ダイアログから接続すると軽減表の雛形を作れます":
      "FFLogs OAuth is not connected — connect it in the settings dialog to draft a mitigation sheet",
    "FFLogs OAuth トークンが無効です — 設定で再認証してください":
      "The FFLogs OAuth token is invalid — re-authenticate in settings",
    "FFLogs URL は http:// か https:// で始めてください":
      "The FFLogs URL must start with http:// or https://",
    "FFLogs URL を入力してください":
      "Enter an FFLogs URL",
    "FFLogs access_token を暗号化保存できませんでした: ":
      "Could not store the FFLogs access_token encrypted: ",
    "FFLogs refresh_token を暗号化保存できませんでした: ":
      "Could not store the FFLogs refresh_token encrypted: ",
    "FFLogs から取得できませんでした":
      "Could not fetch from FFLogs",
    "FFLogs のレート制限 (429)":
      "FFLogs rate limit (429)",
    "FFLogs ソースが設定されていません — 表示名 (v1)、OAuth、Cookie のいずれかを設定してください":
      "No FFLogs source is configured — set a display name (v1), OAuth, or a cookie",
    "FFLogs レポート URL を入力してください (例: https://www.fflogs.com/reports/aBcD1234efGH5678)":
      "Enter an FFLogs report URL (e.g. https://www.fflogs.com/reports/aBcD1234efGH5678)",
    "Google フォトの共有 URL もしくは画像直リンクを入力してください":
      "Enter a Google Photos share URL or a direct image link",
    "Logs URL は http:// または https:// で始まる正しい URL である必要があります":
      "The Logs URL must be a valid URL starting with http:// or https://",
    "OAuth クライアント未設定 — Vercel の環境変数 FFLOGS_OAUTH_CLIENT_ID / FFLOGS_OAUTH_CLIENT_SECRET を設定して redeploy してください":
      "The OAuth client is not configured — set FFLOGS_OAUTH_CLIENT_ID / FFLOGS_OAUTH_CLIENT_SECRET in Vercel and redeploy",
    "OAuth クライアント未設定 — fflogs.com/api/clients/ で OAuth クライアントを作成し、Vercel の環境変数 FFLOGS_OAUTH_CLIENT_ID / FFLOGS_OAUTH_CLIENT_SECRET に設定して redeploy してください":
      "The OAuth client is not configured — create an OAuth client at fflogs.com/api/clients/, set FFLOGS_OAUTH_CLIENT_ID / FFLOGS_OAUTH_CLIENT_SECRET in Vercel, and redeploy",
    "OAuth クライアント認証失敗 — fflogs.com/api/clients/ で client_id / client_secret が正しいか、Public Client にチェックが入っていないかを確認してください":
      "OAuth client authentication failed — check the client_id / client_secret at fflogs.com/api/clients/ and make sure Public Client is not checked",
    "Role ID は 17〜20 桁の数字です":
      "A role ID is a 17–20 digit number",
    "SECRET_ENCRYPTION_KEY 未設定":
      "SECRET_ENCRYPTION_KEY is not set",
    "SUPABASE_SERVICE_ROLE_KEY 未設定":
      "SUPABASE_SERVICE_ROLE_KEY is not set",
    "Storage クライアント初期化失敗 — SUPABASE_SERVICE_ROLE_KEY 未設定の可能性 (":
      "Failed to initialize the storage client — SUPABASE_SERVICE_ROLE_KEY may not be set (",
    "URL から表示名を抽出できませんでした":
      "Could not extract a display name from the URL",
    "URL が不正":
      "Invalid URL",
    "URL が不正です":
      "Invalid URL",
    "URL が空です":
      "The URL is empty",
    "URL が長すぎます":
      "The URL is too long",
    "URL の形式が正しくありません":
      "The URL format is not valid",
    "URL は http:// または https:// で始まる正しい URL である必要があります":
      "The URL must be a valid URL starting with http:// or https://",
    "URL を入力してください":
      "Enter a URL",
    "URL を指定してください":
      "Specify a URL",
    "URL 形式不正":
      "Invalid URL format",
    "URL 末尾の数字 ID は API で使えません — fflogs.com/profile で表示名を確認してください":
      "The numeric ID at the end of the URL cannot be used with the API — check your display name on fflogs.com/profile",
    "XivGear から取得できませんでした":
      "Could not fetch from XivGear",
    "XivGear の共有 URL ではありません":
      "Not an XivGear share URL",
    "discord_schedule_channel_id 未設定 — 設定 dialog でチャンネル ID を登録してください":
      "discord_schedule_channel_id is not set — register the channel ID in the settings dialog",
    "fights が取得できません (形式不一致)":
      "Could not read the fights (unexpected format)",
    "guild ID が数値ではありません":
      "The guild ID is not a number",
    "guild ID は数字のみで入力してください (URL ではありません)":
      "Enter the guild ID as digits only (not a URL)",
    "http:// または https:// で始めてください":
      "Start with http:// or https://",
    "id が空です":
      "The id is empty",
    "mode は sync / native / disabled のいずれかです":
      "mode must be one of sync / native / disabled",
    "nativeSessionId が空です":
      "nativeSessionId is empty",
    "pull の指定が不正です":
      "Invalid pull",
    "pull の詳細を取得できませんでした":
      "Could not fetch the pull details",
    "rawDate が空です":
      "rawDate is empty",
    "scrape-proxy がレート制限中 (429) — 1 分ほど待って再実行してください":
      "scrape-proxy is rate limited (429) — wait about a minute and try again",
    "session cookie が無効の可能性 (要再登録)":
      "The session cookie may be invalid (register it again)",
    "sessionId が空です":
      "sessionId is empty",
    "status は CANDIDATE / DECISION / CANCELLED のいずれかです":
      "status must be one of CANDIDATE / DECISION / CANCELLED",
    "token レスポンスが想定外の形式です":
      "The token response has an unexpected format",
    "v1 レスポンス形式不正":
      "Unexpected v1 response format",
    "この Discord ID はすでに登録済みです":
      "This Discord ID is already registered",
    "この pull はレポート開始時刻を保存できていません (同期をもう一度実行してください)":
      "This pull has no saved report start time (run the sync again)",
    "この pull は取り込まれていません":
      "This pull has not been imported",
    "このアドレスへは接続できません":
      "Cannot connect to this address",
    "このシートでチェック列が見つかっていないため、アイコン行を特定できません。":
      "No check column was found in this sheet, so the icon row cannot be identified.",
    "この動画はすでに紐づいています":
      "This video is already linked",
    "この予定は見つかりません (削除された可能性があります)":
      "This session was not found (it may have been deleted)",
    "その pull が見つかりません":
      "That pull was not found",
    "そのタグは既に付いています":
      "That tag is already attached",
    "その期間に該当する曜日がありません (期間と曜日を確認してください)":
      "No matching weekdays in that period (check the period and the weekdays)",
    "アイコンは見つかりましたが、どれもこのシートのチェック列と重なりませんでした。別シートのアイコンを誤って並べないよう、採用を見送りました。":
      "Icons were found, but none overlapped this sheet's check columns. They were not used, to avoid placing icons from another sheet.",
    "アイコンを読み取れませんでした。共有設定が「リンクを知っている全員が閲覧可」になっているか確認してください。":
      "Could not read the icons. Check that sharing is set to \"Anyone with the link can view\".",
    "アクティブメンバーなし":
      "No active members",
    "アルバムが見つかりません":
      "Album not found",
    "オフセットは ±24 時間以内で指定してください":
      "The offset must be within ±24 hours",
    "カテゴリ ID が不正です":
      "Invalid category ID",
    "キャラクター名は 64 文字以内です":
      "The character name must be 64 characters or fewer",
    "コメントは 500 文字以内で入力してください":
      "The comment must be 500 characters or fewer",
    "コンテンツの指定が不正です":
      "Invalid content",
    "シート URL が未設定です":
      "The sheet URL is not set",
    "シートが大きすぎます":
      "The sheet is too large",
    "シートが空です":
      "The sheet is empty",
    "シートが非公開です（CSV ではなく HTML が返りました）":
      "The sheet is private (HTML was returned instead of CSV)",
    "シート取得に失敗しました":
      "Failed to fetch the sheet",
    "シート取得が時間内に終わりませんでした":
      "Fetching the sheet did not finish in time",
    "ジョブの指定が不正です":
      "Invalid job",
    "スケジュールが見つかりません (URL を確認してください)":
      "Schedule not found (check the URL)",
    "スケジュール機能が無効です":
      "The schedule feature is disabled",
    "セッションが見つかりません":
      "Session not found",
    "セッション不明":
      "Unknown session",
    "セット情報を解釈できませんでした":
      "Could not parse the gear set",
    "タグの指定が不正です":
      "Invalid tag",
    "「数えない」はチームの注釈として付けてください":
      'Add "Don’t count" as a team note',
    "タグは 24 文字以内です":
      "Tags must be 24 characters or fewer",
    "タグを入力してください":
      "Enter a tag",
    "タグを指定してください":
      "Specify a tag",
    "チャンネル ID は 17〜20 桁の数字です":
      "A channel ID is a 17–20 digit number",
    "テンプレートが長すぎます (最大 2000 文字)":
      "The template is too long (max 2000 characters)",
    "テンプレートは 2000 文字以内で入力してください":
      "The template must be 2000 characters or fewer",
    "デモ表示中はコメントを編集できません":
      "Comments cannot be edited in the demo",
    "デモ表示中は利用できません":
      "Not available in the demo",
    "デモ表示中は変更できません":
      "Changes are disabled in the demo",
    "デモ表示中は既読を変更できません":
      "Read status cannot be changed in the demo",
    "データセンター名は 20 文字以内です":
      "The data center name must be 20 characters or fewer",
    "ページが大きすぎます":
      "The page is too large",
    "ページを取得できませんでした":
      "Could not fetch the page",
    "予定の指定が不正です":
      "Invalid session",
    "マクロの指定が不正です":
      "Invalid macro",
    "メンバーキーが不正です":
      "Invalid member key",
    "メンバー一覧にあなたの行がありません (幹部に追加を依頼してください)":
      "You are not in the member list (ask an officer to add you)",
    "リンクの ID が不正です":
      "Invalid link ID",
    "レスポンスが大きすぎます":
      "The response is too large",
    "レポート URL が見つかりませんでした":
      "No report URL was found",
    "レポート URL が見つかりませんでした — https://www.fflogs.com/reports/... を含むテキストを貼り付けてください":
      "No report URL was found — paste text that contains https://www.fflogs.com/reports/...",
    "レポートが取得できません":
      "Could not fetch the report",
    "レポートコードが不正です":
      "Invalid report code",
    "レポート開始時刻が取得できません":
      "Could not get the report start time",
    "ロールの指定が不正です":
      "Invalid role",
    "不正な発見元です":
      "Invalid discovery source",
    "並び順は数値で指定してください":
      "The sort order must be a number",
    "予定時刻は HH:MM で入力してください":
      "Enter the scheduled time as HH:MM",
    "保存できませんでした":
      "Could not save",
    "備考は 200 文字以内で入力してください":
      "The note must be 200 characters or fewer",
    "催促の頻度の指定が不正です":
      "Invalid reminder frequency",
    "先に一覧へ登録してください":
      "Register it in the list first",
    "先に他経路が更新済み":
      "Already updated by another process",
    "入力の形式が正しくありません":
      "The input format is not valid",
    "凡例を 1 つ以上指定してください":
      "Specify at least one legend entry",
    "出席の突合の取り直しに失敗しました":
      "Failed to refetch logs for attendance reconciliation",
    "出席サマリーの取得に失敗しました":
      "Failed to load the attendance summary",
    "中止になった予定の出欠は変更できません":
      "Attendance cannot be changed for a cancelled session",
    "過去の予定の出欠は変更できません":
      "Attendance cannot be changed for a past session",
    "出欠の選択肢が変わりました。画面を読み込み直してから選んでください":
      "The attendance options have changed. Reload the page and choose again",
    "別の FFLogs 同期が実行中です — 数分後にもう一度実行してください":
      "Another FFLogs sync is running — try again in a few minutes",
    "動画の ID が不正です":
      "Invalid video ID",
    "取り直すレポートの選び出しに失敗しました":
      "Failed to pick the reports to refetch",
    "同期台帳を読めなかったため取り直しを中止しました — 時間をおいてもう一度押してください":
      "Stopped the refetch because the sync ledger could not be read — try again later",
    // 2026-12-08 監査 RD-2 / RD-4。
    "Logs の件数が上限を超えたため整理を中止しました":
      "Stopped the cleanup because there are more logs than the read limit",
    "動画の Logs を読み切れなかったため整理を中止しました":
      "Stopped the cleanup because the video logs could not be read completely",
    "取り込み候補 (動画リンク・日付ログ・除外リスト) を読めませんでした — 時間をおいてもう一度試してください":
      "Could not read the import candidates (video links, date logs, blocklist) — try again later",
    "催促の対象 (予定・メンバー・出欠) を読めませんでした":
      "Could not read the reminder targets (sessions, members, attendance)",
    "同じ URL が既に紐付いています":
      "The same URL is already linked",
    "同じ URL が既に登録されています":
      "The same URL is already registered",
    "アルバムの中に、既に登録されている画像があります":
      "The album contains an image that is already registered",
    "URL識別子は半角英数字とハイフン (a-z 0-9 -) で、2〜42文字で入力してください":
      "The URL slug must be 2–42 characters of lowercase letters, digits, and hyphens (a-z 0-9 -)",
    "同じレポートの URL が既に紐付いています (#fight 等の表記違いは同一レポート扱いです)":
      "A URL for the same report is already linked (variants such as #fight count as the same report)",
    "同じ日時の候補日がすでにあります":
      "A candidate date with the same date and time already exists",
    "同じ日時の候補日が追加されたところです。もう一度お試しください":
      "A candidate date with the same date and time was just added. Please try again",
    "名前を入力してください":
      "Enter a name",
    "対応表に無い名前の取得に失敗しました":
      "Failed to load the names missing from the member list",
    "対象が正しくありません":
      "Invalid target",
    "対象が見つかりませんでした":
      "The target was not found",
    "対象の候補日が見つかりませんでした":
      "The candidate date was not found",
    "対象の日程が見つかりませんでした":
      "The session was not found",
    "対象の行が見つかりませんでした":
      "The row was not found",
    "対象の過去予定が見つかりませんでした — 先にスナップショットを取るか、セッション情報を含めて再度お試しください":
      "The past session was not found — take a snapshot first, or try again with the session details",
    "対象の過去日程が見つかりませんでした — セッション情報を含めて再度お試しください":
      "The past session was not found — try again with the session details",
    "層タブは 20 件までです":
      "Up to 20 floor tabs are allowed",
    "帰属の指定が不正です":
      "Invalid attribution",
    "必要人数は 1〜24 で指定してください":
      "The required headcount must be between 1 and 24",
    "手順の指定が不正です":
      "Invalid step",
    "投稿先チャンネル ID 未設定":
      "The target channel ID is not set",
    "数値 ID ではなく表示名を入力してください（fflogs.com/profile の見出しに記載）":
      "Enter your display name, not the numeric ID (shown in the heading of fflogs.com/profile)",
    "数値 ID ではなく表示名（display name）を入力してください":
      "Enter your display name, not the numeric ID",
    "既定のスケジュールは削除できません":
      "The default schedule cannot be deleted",
    "既定のスケジュールの予定は空にできません":
      "The sessions of the default schedule cannot be cleared",
    "表示中のスケジュールの予定は空にできません":
      "The sessions of the schedule being shown cannot be cleared",
    "表示中のスケジュールを確かめられませんでした":
      "Could not check which schedule is being shown",
    "予定が多すぎて確かめられません":
      "Too many sessions to check",
    "予定を消せませんでした":
      "Could not delete the sessions",
    "旧名に使えない文字が含まれています":
      "A former name contains characters that cannot be used",
    "旧名の指定が不正です":
      "Invalid former names",
    "旧名は 1 つ 40 文字以内です":
      "Each former name must be 40 characters or fewer",
    "旧名は 5 つまでです":
      "Up to 5 former names",
    "日付が空です":
      "The date is empty",
    "日数は 0〜14 で指定してください":
      "The number of days must be between 0 and 14",
    "日時情報が不足しています":
      "Date and time information is missing",
    "時刻は 0〜23 で指定してください":
      "The hour must be between 0 and 23",
    "時刻は HH:MM 形式で入力してください":
      "Enter the time as HH:MM",
    "暗号化保存に失敗: ":
      "Failed to store encrypted: ",
    "曜日の指定が不正です":
      "Invalid weekday",
    "更新項目がありません":
      "Nothing to update",
    "有志練習 (自動確定の対象外)":
      "Optional session (not auto-confirmed)",
    "未入力のメンバーがいる":
      "Some members have not answered",
    "注釈の指定が不正です":
      "Invalid note",
    "注釈を保存できませんでした":
      "Could not save the note",
    "注釈を削除できませんでした":
      "Could not delete the note",
    "注釈を取得できませんでした":
      "Could not load the notes",
    "無効 (OFF)":
      "Disabled (OFF)",
    "状態の指定が不正です":
      "Invalid status",
    "現在のユーザー情報が取得できません — OAuth scope が view-user-profile を含んでいるか確認してください":
      "Could not get the current user — check that the OAuth scope includes view-user-profile",
    "画面のエラーの記録を消せませんでした":
      "Could not clear the screen error records",
    "画面のエラーの記録を読めませんでした":
      "Could not load the screen error records",
    "画像が見つかりませんでした。アルバムが公開設定になっているかご確認ください":
      "No images were found. Check that the album is shared publicly",
    "画像サイズが 5MB を超えています":
      "The image is larger than 5 MB",
    "登録できる URL がありませんでした":
      "There were no URLs to register",
    "目標時刻前":
      "Before the target time",
    "知らないジョブです":
      "Unknown job",
    "空文字は受け付けません":
      "Empty text is not accepted",
    "終了時刻は HH:MM 形式で入力してください":
      "Enter the end time as HH:MM",
    "自分が付けた注釈だけ削除できます":
      "You can only delete notes you added",
    "表示中のスケジュールは削除できません":
      "The schedule being shown cannot be deleted",
    "表示名は 40 文字以内です":
      "The display name must be 40 characters or fewer",
    "表示名を入力してください":
      "Enter a display name",
    "解除できませんでした（権限がない可能性があります）":
      "Could not remove it (you may not have permission)",
    // `noPermissionError()` (src/lib/text-length-error.ts)。サーバーからは locale
    // を渡さずに呼ぶので日本語で返る。訳は同じ関数の英語と揃える。
    "更新できませんでした（権限がない可能性があります）":
      "Could not update it (you may not have permission)",
    "削除できませんでした（権限がない可能性があります）":
      "Could not delete it (you may not have permission)",
    "URL が長すぎて登録できませんでした（短い URL にしてください）":
      "The URL is too long to save (use a shorter URL)",
    "メンバーの一覧に自分の行が無いため、コメントを保存できませんでした":
      "Your comment could not be saved because you are not in the member list",
    // 2026-12-22: 通信が切れたとき、画面の側 (`src/lib/safe-action.ts`) が返す理由。
    "通信に失敗しました。もう一度お試しください":
      "Network error. Please try again",
    "通知の種類が不正です":
      "Invalid notification type",
    "前回の通知の記録を読めませんでした":
      "Could not read the record of the last notification",
    "pull の保存に失敗しました (次の同期で取り直します)":
      "Failed to save the pulls (they will be fetched again on the next sync)",
    "FFLogs の応答に、ボスの残り HP がありませんでした":
      "The FFLogs response had no boss HP",
    "FFLogs の応答に、幕間の印がありませんでした":
      "The FFLogs response had no intermission flag",
    "画像の場所の形が違います":
      "Invalid image path",
    "FFLogs の連携の期限を保存できませんでした":
      "Could not save when the FFLogs connection expires",
    "通知先チャンネル ID 未設定":
      "The notification channel ID is not set",
    // 2026-12-18 (RG-5): 開催確定の通知の自動処理が、方式を読めなかったとき。
    "スケジュールの方式を読めませんでした":
      "Could not read the schedule mode",
    "通知時刻は 0〜23 の整数です":
      "The notification hour must be an integer from 0 to 23",
    "週が切り替わりました。ページを再読み込みしてください":
      "The week has changed. Please reload the page",
    "週のまとめを作れませんでした":
      "Could not build the weekly summary",
    "週の指定が不正です":
      "Invalid week",
    // #399 (pg_cron の催促を claim 先行に) が足す理由。
    "送信済み":
      "Already sent",
    "送信済みの印を確認できませんでした":
      "Could not check the sent marker",
    "進捗を保存できませんでした":
      "Could not save the progress",
    "進捗を取得できませんでした":
      "Could not load the progress",
    "進行モデルの指定が不正です":
      "Invalid progression model",
    // 2026-12-15: 全データ初期化の指定 (`admin-actions.ts`)。
    "初期化の指定が不正です":
      "Invalid initialization request",
    // 2026-10-05: データの取り込み (`data-import-actions.ts`)。
    "取り込みの指定が不正です":
      "Invalid import request",
    "取り込めない表です":
      "This table cannot be imported",
    "取り込みの確認で読む行が多すぎます":
      "Too many rows to read while checking the import",
    // 2026-10-02: YouTube 再生リストの取り込み (`updateCategoryAction`)。
    "再生リストの指定が不正です":
      "Invalid playlist",
    "登録できる再生リストの数を超えています":
      "Too many playlists",
    "部位の指定が不正です":
      "Invalid gear slot",
    "開始と終了が同じ時刻です":
      "Start and end are the same time",
    "開始・終了時刻は両方指定するか、両方 default に戻してください":
      "Set both the start and end times, or reset both to default",
    "開始時刻と終了時刻が同じです":
      "The start and end times are the same",
    "開始時刻は HH:MM 形式で入力してください":
      "Enter the start time as HH:MM",
    "難易度は 0〜1000 の整数で指定してください":
      "The difficulty must be an integer from 0 to 1000",
    // 2026-11-08: 練習ログの手動の記録 (practice-log-manual-actions.ts)。
    "コンテンツが不正です":
      "Invalid content",
    "記録の ID が不正です":
      "Invalid record ID",
    "記録が見つかりませんでした (消されたか、権限がありません)":
      "The record was not found (it was deleted, or you do not have permission)",
    "その日の手動の記録はすでにあります (その日の記録を直してください)":
      "A manual record for that day already exists (edit that record instead)",
    "日付が不正です":
      "Invalid date",
    "今日より後の日は記録できません":
      "You cannot record a day after today",
    "区間は 1〜12 個で入力してください":
      "Enter 1 to 12 segments",
    "pull 数は 1〜500 で入力してください":
      "Enter between 1 and 500 pulls",
    "討伐数は 0 以上、pull 数以下で入力してください":
      "Enter kills from 0 up to the number of pulls",
    "残 HP% は 0〜100 で入力してください":
      "Enter the HP% left between 0 and 100",
    "層 / フェーズの指定が不正です":
      "Invalid floor / phase",
    "同じ層 / フェーズが 2 回入っています":
      "The same floor / phase is entered twice",
    "練習時間は 0〜1440 分で入力してください":
      "Enter the practice time between 0 and 1440 minutes",
    "メモは改行なしの 200 文字以内で入力してください":
      "Keep the note to 200 characters without line breaks",
    // 2026-11-08: 欠けている日を「中止だった」にする (cancelMissingPracticeDayAction)。
    "今日より前の日だけ中止にできます":
      "Only days before today can be cancelled",
    "その日にはログか手動の記録があります (練習した日は中止にできません)":
      "That day has a log or a manual record (a day you practiced cannot be cancelled)",
    "その日の確定した日程が見つかりませんでした":
      "No confirmed session was found on that day",
    "その日の過去の日程が見つかりませんでした":
      "No past session was found on that day",
    // 2026-12-09 監査 RI-3: FFLogs の取り込み失敗の理由 (台帳に日本語で保存される)。
    // 文言は `src/lib/fflogs-sync-reason.ts` の定数と完全に一致させる
    // (`reason:` の形ではないので check-server-text の網羅には掛からない。
    // 一致は `scripts/check-audit-2026-12-09.mjs` が定数を読んで確かめる)。
    "非公開レポートのため取得できません — unlisted (限定公開) なら Vercel の FFLOGS_API_KEY 設定で取得できます。private (非公開) はアップロードした本人の OAuth 連携か、レポートを Public / Unlisted に変更すると取り込めます":
      "This report is not public, so it could not be fetched — an unlisted report can be fetched once FFLOGS_API_KEY is set in Vercel. A private report can be imported after its uploader connects via OAuth, or after it is changed to Public / Unlisted",
    "private (非公開) レポートのため取得できません — アップロードした人が 公開設定を Unlisted (限定公開) 以上に変えるか、その人の FFLogs アカウントで OAuth 連携すると取り込めます。Unlisted ならランキングに載らず、リンクを知っている人しか閲覧できません":
      "This report is private, so it could not be fetched — it can be imported after its uploader changes the visibility to Unlisted or Public, or connects their FFLogs account via OAuth. Unlisted reports stay off the rankings and are visible only to people who have the link",
    "非公開レポートの可能性 — ":
      "Possibly a private report — ",
    "cookie: 未登録":
      "cookie: not set",
    // 2026-12-10 (監査 RI-8): `reason: "…"` の形でないため検査に掛からず、訳が
    // 抜けていたもの (検証関数の return・条件式・定数・投げる Error・文の継ぎ足し)。
    "ラベルを入力してください":
      "Enter a label",
    "ラベルが長すぎます":
      "The label is too long",
    "ジョブ名が長すぎます":
      "The job name is too long",
    "担当者名が長すぎます":
      "The owner name is too long",
    "メモが長すぎます":
      "The note is too long",
    "Discord ID (17〜20 桁の数字) またはローカルキー (local_<英数字>, 3〜32 文字) を入力してください":
      "Enter a Discord ID (a 17–20 digit number) or a local key (local_<alphanumerics>, 3–32 characters)",
    "FFLogs にリダイレクトされました — session cookie が期限切れか無効です。fflogs.com に再ログインして cookie を取り直してください":
      "FFLogs redirected the request — the session cookie has expired or is invalid. Log in to fflogs.com again and copy a fresh cookie",
    "セットが見つかりませんでした (URL を確認してください)":
      "The set was not found (check the URL)",
    "シートが非公開です（「ウェブに公開」または「リンクを知っている全員が閲覧可」が必要）":
      "The sheet is private (it must be published to the web, or shared so that anyone with the link can view)",
    "アルバムページが大きすぎます":
      "The album page is too large",
    // 同期の結果文に入る経路の名前。訳は `logsNotify.routeLabels` (dict/settings.ts) と揃える。
    "guild から自動":
      "From the guild",
    "自分のアカウントから自動":
      "From your account",
    "guild ID が未設定です":
      "the guild ID is not set",
    "FFLogs OAuth が未接続です":
      "FFLogs OAuth is not connected",
    "除外リストを読めなかったため、今回の発見は見送りました":
      "The exclusion list could not be read, so discovery was skipped this time",
    "今回の発見枠が埋まったので次回に回します":
      "this run's discovery quota is full, so it is deferred to the next run",
    "新しいレポートはありませんでした":
      "No new reports",
    "v2: 権限なし":
      "v2: no permission",
    " (SECRET_ENCRYPTION_KEY と SUPABASE_SERVICE_ROLE_KEY を env に設定してください)":
      " (set SECRET_ENCRYPTION_KEY and SUPABASE_SERVICE_ROLE_KEY in the environment)",
    " (SECRET_ENCRYPTION_KEY と SUPABASE_SERVICE_ROLE_KEY を Vercel の env に設定してから再連携してください)":
      " (set SECRET_ENCRYPTION_KEY and SUPABASE_SERVICE_ROLE_KEY in Vercel's environment, then connect again)",
    " — Supabase の SQL Editor で supabase/schema.sql を再実行してください":
      " — re-run supabase/schema.sql in the Supabase SQL Editor",
    "対象の開催予定なし":
      "No upcoming sessions to remind about",
    "未入力者なし":
      "Everyone has answered",
    "時間切れ":
      "Timed out",
    "練習ログを読めませんでした":
      "Could not read the practice log",
    "手動の記録を読めませんでした":
      "Could not read the manual records",
    "SECRET_ENCRYPTION_KEY が未設定です。`openssl rand -hex 32` で 32 バイトの鍵を生成して env に設定してください":
      "SECRET_ENCRYPTION_KEY is not set. Generate a 32-byte key with `openssl rand -hex 32` and set it in the environment",
    "SECRET_ENCRYPTION_KEY は 64 文字の hex (= 32 バイト) で指定してください":
      "SECRET_ENCRYPTION_KEY must be 64 hex characters (= 32 bytes)",
    "encrypted_value のフォーマットが不正です":
      "Invalid encrypted_value format",
    "iv の長さが不正です":
      "Invalid IV length",
    "SUPABASE_SERVICE_ROLE_KEY / NEXT_PUBLIC_SUPABASE_URL が未設定":
      "SUPABASE_SERVICE_ROLE_KEY / NEXT_PUBLIC_SUPABASE_URL is not set",
    "YOUTUBE_API_KEY 未設定 — 限定公開動画は取得不可":
      "YOUTUBE_API_KEY is not set — unlisted videos cannot be fetched",
    // 軽減表のアイコンの読み取り元 (`source` の先頭)。
    "HTML ビュー":
      "HTML view",
    // 軽減表のアイコン判定の診断 (mitigation-icons.ts の `log.push`)。
    "xlsx ダウンロード":
      "xlsx download",
    "CSV (層の照合用)":
      "CSV (to identify the tab)",
    "xlsx: 通常の共有 URL ではないため試行せず (公開専用 URL)":
      "xlsx: not tried because this is not a normal share URL (publish-only URL)",
    "xlsx: zip として読めませんでした (ログイン画面の可能性)":
      "xlsx: could not be read as a zip (possibly a login page)",
    "シート照合: 決め手に欠けたため、チェック列の重なりで選びます":
      "Sheet match: inconclusive, so choosing by overlap with the check columns",
    "見出し行: アビリティ名の行を特定できませんでした":
      "Header rows: could not identify the ability-name row",
  },
  templates: {
    "探す語は 1〜${ANALYSIS_MEMO_QUERY_MAX} 文字で入力してください":
      "Enter 1 to {0} characters to search for",
    "理由は ${ANALYSIS_MEMO_LIMITS.reviewNote} 文字以内で入力してください":
      "Enter a reason of at most {0} characters",
    "${row} 行目: 日時の形式が不正です":
      "Row {0}: invalid date/time format",
    "${row} 行目: 終了が開始より前になっています":
      "Row {0}: the end is before the start",
    "${row} 行目: 開始と終了を入力してください":
      "Row {0}: enter a start and an end",
    "Discord 画像取得失敗 (HTTP ${res.status}) — URL 期限切れの可能性":
      "Failed to fetch the Discord image (HTTP {0}) — the URL may have expired",
    "FFLogs から取得できませんでした (${res.status})":
      "Could not fetch from FFLogs ({0})",
    "Storage アップロード失敗: ${upErr.message}":
      "Storage upload failed: {0}",
    "fflogs HTML scrape ${data.status} (page ${page}, edge 経由)":
      "fflogs HTML scrape {0} (page {1}, via edge)",
    "fflogs internal ${data.status} (edge 経由)":
      "fflogs internal {0} (via edge)",
    "gid「${gid}」は数字で指定してください":
      "gid \"{0}\" must be a number",
    "scrape-proxy がレート制限中 (429, page ${page}) — 連動が同時に複数走っていないか確認し、1 分ほど待って再実行してください":
      "scrape-proxy is rate limited (429, page {0}) — make sure several syncs are not running at once, wait about a minute, and try again",
    "token 交換失敗 (HTTP ${res.status}) — Vercel ログで詳細を確認してください":
      "Token exchange failed (HTTP {0}) — check the Vercel logs for details",
    "「${name}」の ID が不正です (17〜20 桁の数字)":
      "The ID for \"{0}\" is invalid (17–20 digits)",
    "アルバムの取得に失敗しました: ${msg}":
      "Failed to fetch the album: {0}",
    "ジョブは ${MAX_JOBS_PER_SCOPE} 件までにしてください":
      "Choose up to {0} jobs",
    "タグは 1 リンクにつき ${LINK_TAG_MAX_PER_LINK} 個までです":
      "Up to {0} tags per link",
    "プレビュー失敗: ${String(e)}":
      "Preview failed: {0}",
    "http(s) でない URL を含むリンクが ${bad} 行あります (この塊は取り込みませんでした)":
      "{0} links have a non-http(s) URL (this batch was not imported)",
    "FFLogs の URL が http(s) でない行が ${unsafe} 行、長すぎる行が ${tooLong} 行あります (この塊は取り込みませんでした)":
      "{0} rows have a non-http(s) FFLogs URL and {1} rows have one that is too long (this batch was not imported)",
    "pull の保存に失敗: ${error.message}":
      "Failed to save pulls: {0}",
    "一覧の欄の保存に失敗: ${error.message}":
      "Failed to save the pull list fields: {0}",
    "保存済みの pull を読めませんでした: ${existingError.message}":
      "Could not read the saved pulls: {0}",
    "ユーザー「${username}」が見つかりません":
      "User \"{0}\" was not found",
    "一言は ${NOTE_MAX} 文字以内で入力してください":
      "The note must be {0} characters or fewer",
    "予定が ${count} 件残っています (先に空にしてください)":
      "{0} sessions remain (empty it first)",
    "予定の数が確かめた時と違います (今は ${current} 件)。もう一度確かめてください":
      "The number of sessions changed since you checked (now {0}). Check again",
    "参加可能 ${available} 人 < 必要 ${minAvailable} 人":
      "{0} available < {1} required",
    "参加可能 ${available} 人で自動確定":
      "Auto-confirmed with {0} available",
    "取得に失敗しました (HTTP ${res.status})":
      "Fetch failed (HTTP {0})",
    "本文が長すぎます (最大 ${MAX_TOP_TEXT_LEN} 文字)":
      "The text is too long (max {0} characters)",
    "注釈は 1 日 ${NOTES_PER_DAY_LIMIT} 件までです。時間をおいてから付けてください":
      "You can add up to {0} notes per day. Try again later",
    "消化ウィンドウは 1〜${LOOT_WINDOW_WEEKS_MAX} 週で指定してください":
      "The window must be 1 to {0} weeks",
    "画像 MIME (${contentType || \"unknown\"}) は許可されていません":
      "Image MIME type ({0}) is not allowed",
    "登録できるのは ${MAINTENANCE_MAX_WINDOWS} 件までです":
      "Up to {0} entries can be registered",
    "登録できるのは ${MAX_NATIVE_SCHEDULES} 件までです":
      "Up to {0} entries can be registered",
    "登録できるのは ${MAX_REGISTERED_SCHEDULES} 件までです":
      "Up to {0} entries can be registered",
    "短時間に何度も取得しています。${rl.retryAfterSeconds} 秒ほど待ってから試してください":
      "Too many requests in a short time. Wait about {0} seconds and try again",
    "設定の取得に失敗しました: ${String(e)}":
      "Failed to load the settings: {0}",
    "難易度ラベルは ${DIFFICULTY_LABEL_MAX_LENGTH} 文字以内です":
      "The difficulty label must be {0} characters or fewer",
    // 2026-12-10 (監査 RI-8): 条件式・投げる Error・結果の欄に入る雛形。
    "XivGear API エラー (${res.status})":
      "XivGear API error ({0})",
    "シート取得に失敗しました (${res.status})":
      "Failed to fetch the sheet ({0})",
    "数値 ID「${username}」は使えません — fflogs.com/profile の表示名（display name）を入力してください":
      'The numeric ID "{0}" cannot be used — enter the display name shown on fflogs.com/profile',
    "表示名「${username}」が API に拒否されました — fflogs.com/profile と一致しているか確認":
      'The display name "{0}" was rejected by the API — check that it matches fflogs.com/profile',
    'アルバムを取得できませんでした (HTTP ${res?.status ?? "?"})':
      "Could not fetch the album (HTTP {0})",
    "(取得ソース: ${usedSource})":
      "(source: {0})",
    "${via} / ${best.sheet} (${best.row + 1} 行目)":
      "{0} / {1} (row {2})",
    // 軽減表のアイコン判定の診断 (mitigation-icons.ts の `log.push` と
    // sheet-icons.ts の `rejectedIdentified`)。
    "${label}: (キャッシュ) 取得済み":
      "{0}: (cached) fetched",
    "${label}: (キャッシュ) 取得失敗":
      "{0}: (cached) fetch failed",
    "${label}: サイズ超過 (${Math.round(buf.byteLength / 1e6)}MB)":
      "{0}: too large ({1}MB)",
    "${label}: 失敗 (${e instanceof Error ? e.message : String(e)})":
      "{0}: failed ({1})",
    "xlsx: IMAGE 数式 ${formulaCount} 件 / 埋め込み画像 ${mediaCount} 件 (候補 ${byRow.size} 行)":
      "xlsx: {0} IMAGE formulas / {1} embedded images ({2} candidate rows)",
    "シート照合: 「${hit.sheet}」に確定 (CSV にシート名そのものが出現)":
      'Sheet match: decided on "{0}" (the sheet name itself appears in the CSV)',
    "シート照合: 「${hit.sheet}」に確定 (重み付き一致 ${(hit.score * 100).toFixed(0)}% / 次点 ${(hit.runnerUp * 100).toFixed(0)}%)":
      'Sheet match: decided on "{0}" (weighted match {1}% / runner-up {2}%)',
    "HTML (${kind}): 画像のある行が見つかりませんでした":
      "HTML ({0}): no row with images was found",
    "指定された候補が見つかりません: ${pick}":
      "The specified candidate was not found: {0}",
    "${c.sheet} の ${c.row + 1} 行目に ${c.cells.length} 件 (${cols})":
      "{0} row {1}: {2} icons ({3})",
    "候補: ${top.join(\" / \")}":
      "Candidates: {0}",
    "チェック列: ${checkCols}":
      "Check columns: {0}",
    "採用: ${best.sheet} の ${best.row + 1} 行目 / アイコン ${best.cells.length} 件 / チェック列との一致 ${overlap} 件":
      "Picked: {0}, row {1} / {2} icons / {3} matching check columns",
    "${pickedLine} (手動指定)":
      "{0} (picked by hand)",
    "見出し行: ${best.sheet} の ${rows.abilityRow + 1} 行目をアビリティ名、${rows.jobRow + 1} 行目をジョブ名として読み取り (${readCount} 列)":
      "Header rows: read row {1} of {0} as ability names and row {2} as job names ({3} columns)",
    "見出し行: ${best.sheet} の ${rows.abilityRow + 1} 行目をアビリティ名として読み取り、ジョブ名は無し (${readCount} 列)":
      "Header rows: read row {1} of {0} as ability names, no job names ({2} columns)",
    "ジョブガイド: アクション ${names.size} 件を照合対象に取得":
      "Job guide: fetched {0} actions to match against",
    "ジョブガイド: 取得失敗 (${e instanceof Error ? e.message : String(e)})":
      "Job guide: fetch failed ({0})",
    "「${identified}」にチェック列と重なるアイコン行が無いため、重なりで選び直しました":
      '"{0}" has no icon row that overlaps the check columns, so it was re-chosen by overlap',
    "「${identified}」は列の重なりが ${identBest.overlap} 件しかなく、":
      'The column overlap of "{0}" is only {1}, ',
    "「${globalBest.best.sheet}」の ${globalBest.overlap} 件と食い違うため、確定を採用しませんでした":
      'which conflicts with {1} for "{0}", so the match was not used',
    // `textLengthError()` をサーバーから既定の言語 (日本語) で呼んだ結果
    // (src/lib/text-length-error.ts の FIELD_JA × 雛形)。訳は同じファイルの英語と揃える。
    "本文が長すぎます（最大 ${c.max} 文字）":
      "Body is too long (max {0} characters)",
    "ラベルが長すぎます（最大 ${c.max} 文字）":
      "Label is too long (max {0} characters)",
    "メモが長すぎます（最大 ${c.max} 文字）":
      "Note is too long (max {0} characters)",
    "名前が長すぎます（最大 ${c.max} 文字）":
      "Name is too long (max {0} characters)",
    "タイトルが長すぎます（最大 ${c.max} 文字）":
      "Title is too long (max {0} characters)",
    "URLが長すぎます（最大 ${c.max} 文字）":
      "URL is too long (max {0} characters)",
    "説明が長すぎます（最大 ${c.max} 文字）":
      "Description is too long (max {0} characters)",
  },
  labels: {
    "分析の公開の設定の保存":
      "save the setting for publishing AI analysis",
    "分析メモの読み取り":
      "load the analysis memo",
    "分析メモの新着の記録":
      "record which AI analyses you have seen",
    "分析メモの承認":
      "approve the analysis memo",
    "分析メモの却下":
      "reject the analysis memo",
    "分析メモの取り下げ":
      "withdraw the analysis memo",
    "分析メモの削除":
      "delete the analysis memo",
    "${step.table} 削除":
      "delete {0}",
    // 2026-12-08 監査 RD-5 (schedule-snapshot.ts)。
    "無くなった日程の片付け":
      "clean up removed dates",
    "手入力ログの確認":
      "check the manually added logs",
    "既存の過去日程の確認":
      "check the existing past sessions",
    "BiS リンク作成":
      "create the BiS link",
    "BiS リンク削除":
      "delete the BiS link",
    "BiS リンク更新":
      "update the BiS link",
    "BiS 部位の保存":
      "save the BiS slots",
    "Channel ID 保存":
      "save the channel ID",
    "Channel ID 削除":
      "delete the channel ID",
    "FFLogs ユーザー名保存":
      "save the FFLogs user name",
    "FFLogs ユーザー名削除":
      "delete the FFLogs user name",
    "FFLogs 連携解除":
      "disconnect FFLogs",
    "Role ID 保存":
      "save the role ID",
    "Role ID 削除":
      "delete the role ID",
    "URL 保存":
      "save the URL",
    "guild ID 保存":
      "save the guild ID",
    "logs URL 削除":
      "delete the Logs URL",
    "logs URL 追加":
      "add the Logs URL",
    "logs 取得":
      "load Logs",
    "native logs 取得":
      "load Logs",
    "native 重複 logs 削除":
      "delete duplicate Logs",
    "pull の再分類":
      "reclassify the pull",
    "pull の割り当て":
      "assign the pull",
    "pull 削除":
      "delete the pull",
    "secret 保存":
      "save the secret",
    "secret 削除":
      "delete the secret",
    "status 更新":
      "update the status",
    "お気に入り更新":
      "update the favorite",
    "アルバム作成":
      "create the album",
    "アルバム削除":
      "delete the album",
    "ウェイマーク作成":
      "create the waymark",
    "ウェイマーク削除":
      "delete the waymark",
    "ウェイマーク更新":
      "update the waymark",
    "カテゴリ作成":
      "create the content",
    "カテゴリ削除":
      "delete the content",
    "カテゴリ取得":
      "load the content",
    "取り込みの確認":
      "check the import",
    "取り込み":
      "import the data",
    // 2026-10-02: オフセットをタイトルの録画時刻から出す (`fetchVideoTitleAction`)。
    "動画のタイトル取得":
      "load the video title",
    // 2026-10-02: YouTube 再生リストの取り込み (`youtube-playlist-import.ts`)。
    // 2026-12-23: 画像のダイアログで使わなかった画像の後始末 (`unused-image-actions.ts`)。
    "使わなかった画像の確認":
      "check the unused image",
    "使わなかった画像の削除":
      "delete the unused image",
    "既存のリンクの取得":
      "load the existing links",
    "取り込み除外の取得":
      "load the import exclusions",
    "既存の動画の取得":
      "load the existing videos",
    "カテゴリ更新":
      "update the content",
    "クリア日更新":
      "update the clear date",
    "クリア日確認":
      "check the clear date",
    "コメント更新":
      "update the comment",
    "スケジュールの確認":
      "check the schedule",
    "スケジュール一覧の保存":
      "save the schedule list",
    "スケジュール削除":
      "delete the schedule",
    "スケジュール取り込み":
      "import the schedule",
    "スケジュール名の更新":
      "rename the schedule",
    "スケジュール数の確認":
      "count the schedules",
    "スケジュール追加":
      "add the schedule",
    "ステータス更新":
      "update the status",
    "スナップショット保存":
      "save the snapshot",
    "タグ削除":
      "delete the tag",
    "タグ取得":
      "load the tags",
    "タグ追加":
      "add the tag",
    "チャンネル ID 保存":
      "save the channel ID",
    "チャンネル ID 削除":
      "delete the channel ID",
    "デフォルト時刻保存":
      "save the default time",
    "マクロ作成":
      "create the macro",
    "マクロ削除":
      "delete the macro",
    "マクロ更新":
      "update the macro",
    "メンテ日程保存":
      "save the maintenance schedule",
    "メンバー削除":
      "delete the member",
    "メンバー更新":
      "update the member",
    "メンバー追加":
      "add the member",
    "モード保存":
      "save the mode",
    "リンク並び替え":
      "reorder the links",
    "リンク作成":
      "create the link",
    "リンク削除":
      "delete the link",
    "リンク取得":
      "load the links",
    "リンク更新":
      "update the link",
    "ルールクリア":
      "clear the rule",
    "ルール保存":
      "save the rule",
    "並び替え":
      "reorder",
    "並び順計算":
      "compute the order",
    "予定の確認":
      "check the sessions",
    "予定の削除":
      "delete the sessions",
    "ログの確認":
      "check the linked logs",
    "候補日の一括追加":
      "add the candidate dates",
    "候補日削除":
      "delete the candidate date",
    "候補日追加":
      "add the candidate date",
    "備考更新":
      "update the note",
    "出席の実績の削除":
      "delete the attendance records",
    "催促のプレビュー":
      "preview the reminder",
    "催促設定の保存":
      "save the reminder settings",
    "催促設定の取得":
      "load the reminder settings",
    "凡例保存":
      "save the legend",
    "凡例削除":
      "delete the legend",
    "出欠保存":
      "save the attendance",
    "出欠削除":
      "delete the attendance",
    "出欠の確認":
      "check the attendance",
    "列名の保存":
      "save the column names",
    "動画 logs_url クリア":
      "clear the video's Logs URL",
    "動画オフセット保存":
      "save the video offset",
    "動画リンクの取得":
      "load the video links",
    "動画リンク削除":
      "delete the video link",
    "動画一覧取得":
      "load the videos",
    "動画検索":
      "search the videos",
    "動画行取得":
      "load the video",
    "募集文作成":
      "create the recruitment text",
    "募集文削除":
      "delete the recruitment text",
    "募集文更新":
      "update the recruitment text",
    "名前の変更":
      "rename",
    "定期枠の保存":
      "save the recurring slots",
    "層タブ保存":
      "save the floor tabs",
    "必要人数の保存":
      "save the required headcount",
    "採用中の切り替え":
      "switch the current one",
    "攻略リンク一覧取得":
      "load the strategy links",
    "新規画像追加":
      "add the new image",
    "既存候補日の確認":
      "check existing candidate dates",
    "既存画像削除":
      "delete the existing image",
    "既存画像取得":
      "load the existing images",
    "既読の保存":
      "save the read status",
    "既読の取り消し":
      "undo the read status",
    "日程の中止":
      "cancel the session",
    "時刻更新":
      "update the time",
    "有志練習の切替":
      "toggle the optional session",
    "消化ウィンドウ保存":
      "save the loot window",
    "消化チェック更新":
      "update the weekly check",
    "画像登録":
      "register the image",
    "画像追加":
      "add the image",
    "発見元 保存":
      "save the discovery source",
    "確定時自動通知 ON/OFF 保存":
      "save the auto-notify-on-confirm setting",
    "自動確定 ON/OFF 保存":
      "save the auto-confirm setting",
    "自動連動 ON/OFF 保存":
      "save the auto-sync setting",
    "表示スケジュールの切替":
      "switch the displayed schedule",
    "通知 ON/OFF 保存":
      "save the notification setting",
    "通知 template 保存":
      "save the notification template",
    "通知 template 削除":
      "delete the notification template",
    "通知時刻保存":
      "save the notification time",
    "通知時刻削除":
      "delete the notification time",
    "通知設定保存":
      "save the notification settings",
    "過去ログからの除外":
      "remove it from the past log",
    "過去予定 logs_url クリア":
      "clear the past session's Logs URL",
    "過去予定件数取得":
      "count the past sessions",
    "過去予定削除":
      "delete the past session",
    "過去予定登録":
      "register the past session",
    "重複 logs 削除":
      "delete duplicate Logs",
    "除外 URL 取得":
      "load the excluded URLs",
    "除外 URL 登録":
      "add the excluded URL",
    "除外 URL 解除":
      "remove the excluded URL",
    "除外の解除":
      "remove the exclusion",
    "除外登録":
      "add the exclusion",
    "除外解除":
      "remove the exclusion",
    "除外リストの取得":
      "load the exclusion list",
    "難易度設定の保存":
      "save the difficulty setting",
    // 2026-11-08: 練習ログの手動の記録。
    "手動の記録の保存":
      "save the manual record",
    "手動の記録の削除":
      "delete the manual record",
    "練習した日の確認":
      "check the practice days",
    // 2026-12-10 (監査 RI-8): 配列に入れてから `dbError(label, …)` へ渡す見出し。
    "日付の取得":
      "load the dates",
    "native 日付の取得":
      "load the dates",
  },
};
