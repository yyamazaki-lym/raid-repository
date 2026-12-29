import { plural } from "../plural";
import type { DeepWiden } from "../widen";

/**
 * 設定ダイアログの各セクションの文言 (第 3 段、2026-09-07)。
 * 書き方は `./core.ts` と同じ: ja を正 (`as const`)、en は同じ形を型で強制。
 * セクション名は core / content と重複させない。
 *
 * 数や名前を埋め込むものは関数にする。JSX 内で <strong> / <code> と
 * 混在する文は before / after のように分割して持つ。
 */
export const ja = {
  // ---- settings-dialog.tsx (シェル: OAuth 復帰トースト / 保存) ----
  settingsDialog: {
    toastOauthConnected: "FFLogs OAuth 認証に成功しました",
    toastOauthError: (reason: string) => `FFLogs OAuth: ${reason}`,
    // 2026-10-07: `?fflogs_oauth_error=<コード>` の文言 (`fflogs-oauth-error.ts`)。
    // 詳しい理由 (HTTP status など) はサーバーのログにだけ出る。
    oauthErrors: {
      denied: "FFLogs 側で連携が拒否されました",
      missing_params: "FFLogs からの戻りに必要な値がありません。もう一度接続してください",
      state_mismatch: "確認用の値が一致しません (時間が経ちすぎたか、別の画面から戻った可能性)。もう一度接続してください",
      not_configured: "OAuth クライアントが未設定です (Vercel の FFLOGS_OAUTH_CLIENT_ID / FFLOGS_OAUTH_CLIENT_SECRET)",
      client_auth: "OAuth クライアントの認証に失敗しました。fflogs.com/api/clients/ の client_id / client_secret と、Public Client に印が付いていないかを確かめてください",
      exchange_failed: "token の交換に失敗しました (詳しくは Vercel のログ)",
      bad_response: "token の応答が想定外の形式です",
      persist_failed: "token を暗号化して保存できませんでした (SECRET_ENCRYPTION_KEY と SUPABASE_SERVICE_ROLE_KEY を確かめてください)",
      network: "FFLogs に接続できませんでした。時間をおいてもう一度試してください",
    },
    oauthErrorUnknown: "連携に失敗しました。もう一度接続してください",
    toastChannelError: (reason: string) => `チャンネルID: ${reason}`,
    toastSaved: "設定を保存しました（全員共有）",
  },
  // ---- schedule-source-mode-section.tsx ----
  scheduleSourceMode: {
    // 2026-12-18: 節の見出し (前は「Schedule Source Mode」を直書き)。読み上げ用の legend も同じ名前にした
    // (前は「スケジュールソースモード」)。`docs/setup.md` の手順 7-1 の呼び方と同じ。
    title: "スケジュールの方式",
    legend: "スケジュールの方式",
    syncLabel: "同期式 (既存)",
    syncDescription:
      "外部サイト character-sheets.appspot.com の URL を登録して同期。これまで通りの挙動。",
    nativeLabel: "自前作成式",
    nativeDescription:
      "portal 内で候補日の追加・出欠入力・開催確定まで完結。FFLogs 連携と Discord 通知にも対応。",
    disabledLabel: "使わない",
    disabledDescription:
      "スケジュール機能を停止。トップは案内表示のみ。設定を戻せば復活。",
    toastSaveError: (reason: string) => `モード保存: ${reason}`,
    toastSaved: "ソースモードを保存しました",
    adminRequired: "モード変更には ADMIN ロールが必要です。",
  },
  // ---- schedule-source-section.tsx ----
  scheduleSource: {
    // 2026-12-18: 節の見出し (前は「Schedule Source」を直書き)。同期式でだけ出る節。
    title: "同期するスケジュール",
    urlLabel: "スケジュールを追加",
    listLabel: "登録済みスケジュール",
    loading: "読み込み中…",
    refreshingNames: "名前を確認中…",
    toastNamesRefreshed: (count: number) =>
      `スケジュール名を ${count} 件更新しました`,
    emptyHint:
      "まだ登録がありません。下の欄にスケジュールページの URL を貼って追加してください。",
    unnamed: "（名前なし）",
    activeBadge: "表示中",
    useThis: (name: string) => `${name} を表示する`,
    addButton: "追加",
    urlRequired: "URL を入力してください",
    duplicate: "この URL は登録済みです",
    limitReached: (max: number) => `登録できるのは ${max} 件までです`,
    renameLabel: "名前を編集",
    renameSave: "名前を保存",
    renameCancel: "編集を取り消す",
    refetchName: "元ページから名前を取り直す",
    removeLabel: "一覧から削除",
    activeCannotRemove: "表示中のスケジュールは削除できません",
    nameNotFound: "名前を取得できませんでした（手で入力できます）",
    removeConfirmTitle: "登録を削除しますか？",
    removeConfirmDescription: (name: string) =>
      `「${name}」を一覧から外します。元のスケジュールページ自体と、これまでに保存した過去の日程は消えません。`,
    removeConfirmButton: "削除する",
    toastAdded: "スケジュールを追加しました",
    toastRemoved: "登録を削除しました",
    toastRenamed: "名前を変更しました",
    toastSwitched: (name: string) => `「${name}」に切り替えました`,
    toastNameFetched: (name: string) => `名前を取得しました: ${name}`,
    openSiteTitle: "character-sheets.appspot.com を開く",
    openSite: "character-sheets を開く",
    formatBefore: "character-sheets.appspot.com の",
    formatAfter: "形式を指定してください。",
    helpSummary: "URL の取得手順",
    step1Suffix: "を開く",
    step2: "固定で使っているスケジュールページに移動",
    step3Before: "ブラウザのアドレスバーから URL をコピー（",
    step3After: "で終わるもの）",
    step4: "上の入力欄に貼り付けて「追加」",
    // 2026-12-09 監査 RF-6: 取得の保持は 60 秒 (`next-session.ts` の revalidate)。
    // 以前の「最大 10 分」は保持が長かった頃の文言。期限が切れたあと最初に開いた
    // 人には古い内容が出て、裏で取り直す (次に開くと新しい) ので「最大」とは書かない。
    delayBefore: "※ 元サイトの変更は",
    delayStrong: "1 分ほど",
    delayAfter:
      "遅れて反映されます。しばらく誰も開いていなかったときは、もう一度読み込むと最新になります。",
  },
  // ---- native-schedules-section.tsx ----
  nativeSchedules: {
    // 2026-12-18: 節の見出し (前は「Native Schedules」を直書き)。自前作成式でだけ出る節。
    title: "スケジュールの一覧",
    description:
      "予定と出欠はスケジュールごとに分かれます。メンバー・既定時刻・定期枠・凡例・日付メモは全スケジュール共通です。通知や催促、出席サマリーは全スケジュールの予定が対象で、通知と催促にはスケジュール名が入ります。",
    loading: "読み込み中…",
    activeBadge: "表示中",
    useThis: (name: string) => `${name} を表示する`,
    addLabel: "スケジュールを追加",
    namePlaceholder: "例: 零式固定（水金）",
    addButton: "追加",
    nameRequired: "名前を入力してください",
    limitReached: (max: number) => `登録できるのは ${max} 件までです`,
    renameLabel: "名前を編集",
    renameSave: "名前を保存",
    renameCancel: "編集を取り消す",
    removeLabel: "削除",
    activeCannotRemove: "表示中のスケジュールは削除できません",
    defaultCannotRemove: "既定のスケジュールは削除できません",
    deleteHint:
      "※ 予定が残っているスケジュールは削除できません。先に「予定を空にする」で予定を消してください（既定と表示中のスケジュールの予定は空にできません）。",
    removeConfirmTitle: "スケジュールを削除しますか？",
    removeConfirmDescription: (name: string) =>
      `「${name}」を削除します。予定が 1 件でも残っている場合は削除できません。`,
    removeConfirmButton: "削除する",
    // 2026-12-14 監査 RG-3: 予定を空にする
    clearLabel: "予定を空にする",
    clearLabelFor: (name: string) => `${name} の予定を空にする`,
    activeCannotClear: "表示中のスケジュールの予定は空にできません",
    defaultCannotClear: "既定のスケジュールの予定は空にできません",
    clearCheckFailed: "予定の中身を読めませんでした",
    clearNothing: (name: string) =>
      `「${name}」に予定はありません（そのまま削除できます）`,
    clearConfirmTitle: "予定をすべて消しますか？",
    clearConfirmDescription: (p: {
      name: string;
      sessions: number;
      confirmed: number;
      first: string | null;
      last: string | null;
      attendances: number;
      logs: number;
    }): string =>
      [
        `「${p.name}」の予定をすべて消します。`,
        `・予定 ${p.sessions} 件（うち確定 ${p.confirmed} 件）`,
        ...(p.first && p.last
          ? [p.first === p.last ? `・日付 ${p.first}` : `・期間 ${p.first} 〜 ${p.last}`]
          : []),
        `・出欠の回答 ${p.attendances} 件`,
        `・予定に紐づけたログの URL ${p.logs} 件`,
        "消した予定と出欠は元に戻せません（先に「データの書き出し・取り込み」で「予定・出欠・メンバー・日付メモ」を書き出しておくと、取り込みで戻せます）。確定の予定は、出席サマリーと「ログが欠けている日」からも外れます。スケジュール自体は残ります。",
      ].join("\n"),
    clearConfirmButton: (n: number) => `予定 ${n} 件を消す`,
    toastCleared: (n: number) =>
      `予定を ${n} 件消しました（スケジュールは残っています）`,
    toastAdded: "スケジュールを追加しました",
    toastRemoved: "スケジュールを削除しました",
    toastRenamed: "名前を変更しました",
    toastSwitched: (name: string) => `「${name}」に切り替えました`,
  },
  // ---- past-sessions-section.tsx ----
  pastSessions: {
    // 2026-12-18: 節の見出し (前は両方の言語で「Past Sessions from Discord」を直に書いていた)。
    // コマンドパレットの名前 (`core.ts` の `commandPalette.sections`) と同じにする。
    title: "過去の活動",
    channelLabel: "スケジュール通知チャンネル ID（任意）",
    channelPlaceholder: "例: 1234567890123456789",
    channelHelpBefore:
      "日次の活動予定通知が投稿されているチャンネル ID。設定すると「",
    channelHelpStrong: "本日YYYY/MM/DD(曜) HH:MM~HH:MM",
    channelHelpAfter: "」形式のメッセージから過去の開催日を取得できます。",
    botAccessNote:
      "Bot がこのチャンネルにアクセスできる必要があります（View Channels + Read Message History）。",
    importTitleNeedChannel: "チャンネル ID を入力してください（先に保存）",
    importTitle: "Discord 履歴から過去日程を取り込み",
    importing: "取り込み中…",
    importButton: "Discord 履歴から取り込み",
    snapshotTitle: "現在の出席状況を即時スナップショット（自動: 毎日21:50 JST）",
    snapshotting: "保存中…",
    snapshotButton: "出席状況を即時保存",
    countTitle: "schedule_past_sessions の現在の保存件数を確認（デバッグ用）",
    countButton: "DB の保存件数",
    excludedTitle: "過去ログから外した日付を一覧表示 / 解除",
    excludedButton: "過去ログから除外中の日程",
    closeImportResultAria: "取り込み結果を閉じる",
    closeSnapshotResultAria: "スナップショット結果を閉じる",
    closeExcludedAria: "除外中の日程表示を閉じる",
    closeCountAria: "保存件数表示を閉じる",
    importSummary: (r: {
      scanned: number;
      parsed: number;
      inserted: number;
      duplicates: number;
    }) =>
      `scanned ${r.scanned} / 検出 ${r.parsed} / 新規 ${r.inserted} / 重複 ${r.duplicates}`,
    importSkippedFuture: (n: number) => ` / 未来日時 skip ${n}`,
    importCleanedFuture: (n: number) => ` / 未来日時 cleanup ${n}`,
    importNote:
      "Discord は最新 100 件まで取得します（必要なら時間をおいて再実行）。未来日時の通知メッセージは過去日程に混ざらないよう自動で除外・クリーンアップされます。",
    errorPrefix: (reason: string) => `エラー: ${reason}`,
    unknownReason: "原因不明",
    snapshotTarget: (n: number) => `対象 ${n} 件 / 新規`,
    snapshotUpdated: "/ 更新",
    snapshotCleanup: "/ 無くなった日の片付け",
    snapshotFailedSheets: (n: number) =>
      `登録してあるシートのうち ${n} 枚を読めませんでした。その分は次の自動の保存 (毎日 21:50) でもう一度読みます。`,
    snapshotKept: (n: number) =>
      `${n} 日は、シートの側に出欠が 1 つもありませんでした。前に保存した出欠を残しています (出欠の欄を読めていないかもしれません。TOP の表と見比べてください)。`,
    snapshotNote:
      "登録してあるシートの確定の日を、出欠ごと保存します (候補の日は保存しません)。保存した後で候補に戻した日と、日をずらす・消すでシートから無くなったこれからの日は、保存した分も片付けます。",
    excludedCountBefore: "除外中:",
    excludedCountAfter: "件",
    restoreAria: (rawDate: string) => `${rawDate} の除外を解除`,
    restoreTitle: "過去ログに戻す",
    excludedNote:
      "スケジュールページの過去ログでゴミ箱アイコンから外した「実施しなかった日」です。出欠のスナップショットと FFLogs URL は残っているので、↺ で過去ログに戻せます。自前作成式 (native) で中止にした日程は「中止した日程」セクションから戻してください。",
    storedCount: "DB 保存件数:",
    recentRows: (n: number) => `直近 ${n} 件（新しい順 / 削除可）:`,
    deleteRowAria: (rawDate: string) => `${rawDate} を削除`,
    deleteRowTitle: "この行を schedule_past_sessions から削除",
    excludedBadge: "除外中",
    storedNote:
      "この件数はスケジュールページの「過去」にマージされる候補数です (「除外中」の行はマージ対象外)。実際は開催されていない日が混ざっていれば × ボタンで個別削除できます。0 なら保存されていない or SELECT が RLS で拒否されています。",
    // toasts / confirm
    toastImportFailed: (reason: string) => `取り込み失敗: ${reason}`,
    toastImported: (n: number) => `${n} 件の過去日程を追加`,
    toastNoNew: "新規分なし（すべて取り込み済み）",
    toastNoMessages: "通知メッセージ未検出",
    toastCountFailed: (reason: string) => `件数取得失敗: ${reason}`,
    confirmDeleteTitle: "過去日程を削除",
    confirmDeleteDescription: (rawDate: string) =>
      `削除しますか？\n${rawDate}\n\n過去日程からこの日が消えます。Discord 取り込みを再実行しても、この raw_date のメッセージが Discord 100 件に残っていれば再度 insert されます。`,
    toastDeleteFailed: (reason: string) => `削除失敗: ${reason}`,
    toastDeleted: (rawDate: string) => `削除しました: ${rawDate}`,
    toastExcludedFailed: (reason: string) => `取得失敗: ${reason}`,
    toastNoExcluded: "除外中の日程はありません",
    confirmRestoreTitle: "除外を解除",
    confirmRestoreDescription: (rawDate: string) =>
      `「${rawDate}」を過去ログに戻します。\n\n出欠のスナップショットと FFLogs URL は行に残っているので、そのまま復活します。`,
    confirmRestoreButton: "戻す",
    toastRestoreFailed: (reason: string) => `解除失敗: ${reason}`,
    toastRestored: (rawDate: string) => `過去ログに戻しました: ${rawDate}`,
    toastSnapshotFailed: (reason: string) => `スナップショット失敗: ${reason}`,
    toastSnapshotSaved: (scanned: number, inserted: number, updated: number) =>
      `${scanned} 件保存（新規 ${inserted} / 更新 ${updated}）`,
    toastSnapshotNone: "保存対象のセッションなし",
    toastSnapshotCleanup: (base: string, n: number) =>
      `${base} / 無くなった日の片付け ${n}`,
  },
  // ---- native-members-section.tsx ----
  nativeMembers: {
    // 2026-12-18: 節の見出し (前は「Members」を直書き)。パレットの名前と同じにする。
    title: "メンバー一覧",
    keyReason:
      "Discord ID (17〜20 桁の数字) またはローカルキー (local_<英数字>, 3〜32 文字) を入力してください",
    errDisplayName: "表示名を入力してください",
    errSortOrder: "並び順は数値で入力してください",
    toastAdded: (name: string) => `メンバー「${name}」を追加しました`,
    toastUpdated: (name: string) => `「${name}」を更新しました`,
    toastActivated: (name: string) => `「${name}」を 有効化 しました`,
    toastDeactivated: (name: string) => `「${name}」を 無効化 しました`,
    confirmDeleteTitle: "メンバーを削除",
    confirmDeleteDescription: (name: string, key: string) =>
      `「${name}」(${key}) を削除します。\n` +
      `関連する出欠データも一緒に削除されます (元に戻せません)。\n` +
      `よろしいですか？`,
    toastDeleted: (name: string) => `「${name}」を削除しました`,
    // 2026-10-01 監査 F-4: 削除のとき、残る関連データを整理するかの 2 段目。
    purgeConfirmTitle: "この人の個人データも消しますか？",
    purgeConfirmDescription: (name: string, lines: string) =>
      `「${name}」はこのあと削除します。次のデータは、消さなければ DB に残ります。\n` +
      `${lines}\n` +
      `チームの注釈・日付メモ・分析メモは消さず、書いた人の ID だけ外します (日付メモは名前が残ります)。` +
      `消したデータは元に戻せません。`,
    purgeItem: (id: string, n: number): string =>
      `・${
        id === "linkReads"
          ? "リンクの既読"
          : id === "lootWeekly"
            ? "週制限の消化チェック"
            : id === "onboarding"
              ? "はじめての手順の進み具合"
              : id === "analysisMemoViews"
                ? "AI の分析をどこまで見たか"
                : id === "attendanceActuals"
                  ? "ログからの出席の実績"
                  : id === "selfNotes"
                    ? "自分用のミス注釈"
                    : id === "apiKeys"
                      ? "外部連携の API キー (消すと使えなくなる)"
                      : id === "teamNotesAuthor"
                        ? "チームのミス注釈 (書いた人の ID を外す)"
                        : id === "analysisMemoOwner"
                          ? "分析メモ (キーを作った人の ID を外す)"
                          : id === "analysisMemoReviewer"
                            ? "分析メモ (承認した人の ID を外す)"
                            : "日付メモ (書いた人の ID を外す)"
      } ${n} 件`,
    purgeConfirmButton: "個人データも消す",
    purgeKeepButton: "残す",
    toastPurged: (n: number) => `関連データ ${n} 件を整理しました`,
    description:
      "スケジュール表に出欠列として表示するメンバー。Discord ID またはローカルキーで識別し、並び順 (昇順) で左から並びます。無効化されたメンバーはスケジュール表に出ませんが、過去の出欠履歴は DB に残ります。",
    descriptionOtherModes:
      "固定のメンバー一覧です。自分のページ・BiS・欲しい人行列・軽減表の「自分のロール」・出席サマリーが、誰の行かをここで判定します。Discord ID で登録してください (出席サマリーの突合にはログ名も)。スケジュール表の出欠列は外部シートのままで、ここで登録しても変わりません。",
    localKeyNoteBefore: "※ ローカルキー (",
    localKeyNoteAfter:
      ") で登録したメンバーは本人として出欠入力できません (admin が代理運用)。",
    empty: "メンバーがまだ登録されていません。下のフォームから追加してください。",
    displayNamePlaceholder: "表示名",
    /** W-33 ③ (2026-09-07): データセンター表記 (クロスプレイ前提)。 */
    dcLabel: "DC",
    dcPlaceholder: "例: Elemental",
    // W-6 (2026-09-08): 出席の自動突合の対応表。
    // UI-4 (2026-09-08): ロール (軽減表の「自分のロールだけ」に使う)。
    roleLabel: "ロール",
    roleUnset: "未設定",
    charNameLabel: "ログ名",
    charNamePlaceholder: "ログ名 (例: Taro Yamada)",
    charNameHint:
      "FFLogs のログに出るキャラクター名。表示名と同じなら空のままで構いません (表示名でも一致を試します)。出席の自動突合にだけ使います。",
    // 2026-10-06: 同期式のシートでの旧名 (名前が変わる前の日の回答を結びつける)。
    aliasLabel: "シートでの旧名",
    aliasPlaceholder: "シートでの旧名 (例: Lym, makiton)",
    aliasHint:
      "スケジュールのシートで以前使っていた名前 (カンマ区切りで 5 つまで)。シートを切り替えたり名前を変えたりした前の日の回答を、過去ログと出席サマリーでこのメンバーに結びつけます。名前を変えていなければ空のままで構いません。",
    aliasError: (code: "too-long" | "control" | "too-many"): string =>
      code === "too-long"
        ? "旧名は 1 つ 40 文字以内です"
        : code === "control"
          ? "旧名に使えない文字が含まれています"
          : "旧名は 5 つまでです",
    sortLabel: "並び",
    sortPlaceholder: "並び",
    active: "有効",
    deleteAria: (name: string) => `「${name}」を削除`,
    keyPlaceholder: "Discord ID または local_xxx",
    generateKeyAria: "ローカルキーを自動生成",
    generateKeyTitle: "Discord アカウント未取得メンバー用のローカルキーを自動生成",
    // 2026-10-06: 出席の突合で、ログに出たがどのメンバーにも一致しなかった名前。
    unresolvedTitle: (n: number) => `ログに出たが対応表に無い名前 (${n})`,
    unresolvedHint:
      "FFLogs のログに映っていたのに、どのメンバーにも一致しなかった名前です。メンバーを選ぶとその人の「ログ名」に入ります (行の「保存」で反映)。保存すると、次の同期から直近 14 日のログで出席に数えられます。参加者が 1 人も紐づいていなかった日は、スケジュールの出席サマリーの「取り直す」で過去の分も数え直せます。固定外の人の名前は放っておいて構いません。",
    unresolvedMeta: (pulls: number, date: string | null) =>
      date ? `${pulls} pull · 最後 ${date}` : `${pulls} pull`,
    unresolvedAssign: "メンバーに割り当て…",
    unresolvedAssignAria: (name: string) => `「${name}」をメンバーのログ名に割り当てる`,
  },
  // ---- native-choice-values-section.tsx ----
  nativeChoices: {
    // 2026-12-18: 節の見出しと入力欄の名前 (前は「Native Schedule Choice Values」を直書き)。
    // パレットの名前と同じにする。
    title: "出欠の凡例",
    toastSaved: (n: number) => `凡例を保存しました (${n} 項目)`,
    toastReset: "凡例を既定値に戻しました",
    confirmResetTitle: "凡例を既定値に戻す",
    confirmResetDescription:
      "凡例を既定値 (○,×,△,⏰,－) に戻します。よろしいですか？",
    confirmResetButton: "戻す",
    description:
      "スケジュール表の出欠列で選べる凡例。CSV 形式 (カンマ区切り) で記号を並べます。空のまま保存すると既定値 (○, ×, △, ⏰, －) に戻ります。",
    defaultBadge: "(既定値)",
    resetButton: "既定値に戻す",
  },
  // ---- native-cancelled-sessions-section.tsx ----
  nativeCancelled: {
    // 2026-12-18: 節の見出し (前は「Native Schedule Cancelled Sessions」を直書き)。
    // パレットの名前と同じにする。
    title: "中止した候補日",
    decisionLabel: "確定 (DECISION)",
    candidateLabel: "候補 (CANDIDATE)",
    confirmTitle: "ステータスを戻す",
    confirmDescription: (label: string, nextLabel: string) =>
      `「${label}」を ${nextLabel} に戻します。よろしいですか？`,
    confirmButton: "戻す",
    toastRestored: (label: string, nextLabel: string) =>
      `「${label}」を ${nextLabel} に戻しました`,
    description:
      "キャンセル済みの候補日。スケジュール表からは非表示ですが、ここから候補または確定に戻すと再びスケジュール表に出現します。",
    empty: "キャンセル済みの候補日はありません。",
    restoreCandidate: "候補に戻す",
    restoreDecision: "確定に戻す",
  },
  // ---- native-default-raid-time-section.tsx ----
  nativeRaidTime: {
    // 2026-12-18: 節の見出し (前は「Native Default Raid Time」を直書き)。
    title: "既定の時刻",
    errSameTime: "開始時刻と終了時刻が同じです",
    errFormat: "時刻は HH:MM 形式で入力してください",
    toastDetail: (updated: number, deletedSuffix: string) =>
      ` (候補日 ${updated} 件を更新${deletedSuffix})`,
    toastDeleted: (n: number) => ` / ${n} 件を削除 (手動行と衝突)`,
    toastSaved: (start: string, end: string, detail: string) =>
      `既定時刻を ${start}〜${end} に変更しました${detail}`,
    description:
      "当月日付の自動補完で使うレイド開始 / 終了時刻の既定値。保存時に未来日付 (今日以降) の候補日も新しい時刻に自動更新されます。手動で同じ日時の候補日を追加済みの場合は、衝突した自動生成行を削除して手動行を温存します。",
    startAria: "開始時刻",
    endAria: "終了時刻",
    jstNoteBefore: "JST 基準。深夜またぎ (例:",
    jstNoteAfter: ") も登録できます。",
  },
  // ---- native-discord-notify-section.tsx ----
  nativeDiscordNotify: {
    // 2026-12-18: 節の見出し (前は「Native Schedule Discord Notify」を直書き)。
    // パレットの名前と同じにする。
    title: "Discord 通知",
    toastOnDecisionOn: "確定時の自動通知を ON にしました",
    toastOnDecisionOff: "確定時の自動通知を OFF にしました",
    errTemplateTooLong: "テンプレートは 2000 文字以内で入力してください",
    toastTemplateSaved: "通知テンプレートを保存しました",
    toastTemplateCleared: "通知テンプレートを削除しました (既定に戻りました)",
    toastHourChanged: (hour: string) => `通知時刻を ${hour}:00 JST に変更しました`,
    toastDailyOn: "当日昼の自動通知を ON にしました",
    toastDailyOff: "当日昼の自動通知を OFF にしました",
    errChannelId: "Channel ID は 17〜20 桁の数字です",
    toastChannelSaved: "通知先 channel ID を保存しました",
    toastChannelCleared: "通知先 channel ID を削除しました",
    errRoleId: "Role ID は 17〜20 桁の数字です",
    toastRoleSaved: "mention 対象 role ID を保存しました",
    toastRoleCleared: "mention 対象 role ID を削除しました (mention なし平文に切替)",
    description:
      "当日の指定時刻 (JST) に自動で「本日の固定活動予定日です」を Discord に投稿します。手動 button (確定列の Bell icon) は ON/OFF と無関係に常時動作します。",
    dailyLabel: "当日の自動通知",
    dailyOn: (hh: string) => `ON (${hh}:00 JST cron が動作)`,
    dailyOff: "OFF (cron 停止)",
    hourLabel: "通知時刻 (JST)",
    hourDescription: "毎時 cron が発火し、選択時刻のみ Discord に投稿",
    channelLabel: "通知先 Channel ID",
    roleLabel: "mention 対象 Role ID（任意）",
    rolePlaceholder: "123456789012345678 (空なら mention なし)",
    // 保存済みのロール ID を Discord の一覧と突き合わせた結果 (2026-12-10)。
    roleFound: (name: string) => `現在のロール: @${name}`,
    roleMissing:
      "このロール ID は Discord のサーバーに見つかりません（削除された可能性があります）。このままだと通知の mention は誰にも届きません。ID を入れ直すか、空にして保存してください。",
    onDecisionLabel: "確定時に自動通知",
    onDecisionDescription:
      "開催日を「確定」に切り替えた瞬間に 1 回だけ Discord 投稿 (同セッションの再送は last_notified_at で抑止)",
    templateLabel: "通知メッセージテンプレート（任意）",
    placeholdersLabel: "利用可能な placeholder:",
    placeholderNote1Before: "は",
    placeholderNote1After:
      "Discord が読む側のタイムゾーンで「9月8日(火) 21:00」「3 時間後」に置き換える表記です。",
    placeholderNote2:
      "は括弧付きの相対表記で、日付が読めないときは括弧ごと省略されます。",
    placeholderNote3: "空欄で保存すると既定 (現行の hardcode フォーマット) に戻ります。",
    placeholderNote4: "は note 有無で自動的に行ごと出現/省略します。",
    placeholderNoteSchedule:
      "はスケジュールが 2 つ以上あるとき「【スケジュール名】」になります (1 つなら空)。どの予定の通知か分かるよう、テンプレートに {schedule} も {schedule_block} も無いときは先頭に自動で付きます。",
    fillDefaultTitle: "既定テンプレートを textarea に流し込む (保存はまだしない)",
    fillDefault: "既定を流し込む",
    clearTitle: "textarea をクリア (保存すると DB から削除、既定に戻る)",
  },
  // ---- native-auto-confirm-section.tsx ----
  /** W-33 ② (2026-09-07): 週制限の消化ウィンドウ (8.0 の 2 週管理対応)。 */
  /** W-30 公式メンテ / パッチ日程 (2026-09-07)。 */
  /** 2026-10-01 監査 F-3: データの書き出し (バックアップ)。 */
  dataExport: {
    title: "データの書き出し・取り込み",
    description:
      "固定のデータを JSON でダウンロードします。種類ごとに 1 ファイルです。Private / Unlisted の FFLogs レポートや出席の実績・ミス注釈は作り直せないので、「全データ初期化」の前や、節目ごとに保存しておくと安全です。",
    partLabel: (id: string): string =>
      id === "schedule"
        ? "予定・出欠・メンバー・日付メモ"
        : id === "logs"
          ? "練習ログの台帳・動画・注釈・出席の実績"
          : id === "fights"
            ? "練習ログの明細 (pull ごと)"
            : id === "loot"
              ? "ロット・週制限チェック・BiS"
              : id === "content"
                ? "コンテンツ・リンク・軽減表・攻略・マクロ"
                : "設定値",
    partHint: (id: string): string =>
      id === "fights"
        ? "pull 数に比例して大きくなります (数千 pull で数 MB〜数十 MB)"
        : id === "settings"
          ? "token / cookie などの秘密は含みません"
          : "",
    note: "書き出しには token や cookie などの秘密を含めません (FFLogs 連携などは書き戻した後に設定し直してください)。書き戻すには下の「データの取り込み」を使います。",
  },
  /** 2026-10-05 (監査 F-3 の残り): 書き出したファイルからの取り込み直し。 */
  dataImport: {
    heading: "データの取り込み (書き出したファイルから復元)",
    description:
      "書き出した JSON を選ぶと、同じ ID の行は上書きし、無い行は足します。ファイルに無い行は消しません。今のデータと中身が同じ行は書きません (更新時刻も変わりません)。書き込む前に「件数を確認」で、表ごとの追加と上書きの件数、上書きのうち中身が実際に変わる行の数を見られます (更新時刻だけの違いは数えません)。",
    orderHint: (order: string): string =>
      `表どうしに参照があるので、${order} の順に取り込んでください。`,
    chooseFile: "ファイルを選ぶ",
    invalidJson: "JSON として読めませんでした",
    invalidFile: (reason: string): string =>
      reason === "version"
        ? "書き出しの形式の版が違います"
        : reason === "part"
          ? "知らない種類のファイルです"
          : "このアプリの書き出しのファイルではありません",
    exportedAt: (when: string): string => `(書き出し ${when} JST)`,
    exportErrors: (tables: string): string =>
      `書き出しのときに読めなかった表があります: ${tables}`,
    ignoredTables: (tables: string): string =>
      `この種類に含まれない表は読みません: ${tables}`,
    rows: (n: number): string => `${n} 行`,
    skipped: (n: number): string => `飛ばす ${n} 行`,
    counts: (add: number, changed: number, same: number): string =>
      `→ 追加 ${add} / 上書き ${changed + same} (中身が変わる ${changed}・今と同じ ${same})`,
    // 2026-12-15: 今と同じ行は書かないので、書いた数と分けて出す。
    resultOk: (n: number, unchanged: number): string =>
      unchanged > 0
        ? `取り込み ${n} 行 (今と同じなので書かない ${unchanged} 行)`
        : `取り込み ${n} 行`,
    resultFailed: (
      written: number,
      unchanged: number,
      failed: number,
      reason: string,
    ): string =>
      unchanged > 0
        ? `取り込み ${written} 行 (今と同じなので書かない ${unchanged} 行)・失敗 ${failed} 塊 (${reason})`
        : `取り込み ${written} 行・失敗 ${failed} 塊 (${reason})`,
    progress: (done: number, total: number): string => `${done} / ${total}`,
    checkButton: "件数を確認 (書き込みません)",
    importButton: "上書きして取り込む",
    importNeedsCheck: "先に「件数を確認」を押してください",
    checkFailed: (table: string, reason: string): string =>
      `${table} の確認に失敗: ${reason}`,
    confirmTitle: "データを取り込みますか？",
    confirmDescription: (
      part: string,
      add: number,
      changed: number,
      same: number,
    ): string =>
      add === 0 && changed === 0
        ? `「${part}」のファイルの ${same} 行は、どれも今のデータと中身が同じです。取り込んでも何も書きません。`
        : `「${part}」を取り込みます。追加 ${add} 行・上書き ${changed + same} 行 (うち中身が変わる ${changed} 行、今と同じ ${same} 行)。今と同じ行は書きません。中身が変わる行は元に戻せません (先に今のデータを書き出しておくと安全です)。`,
    confirmButton: "上書きして取り込む",
    importDone: "取り込みました",
    importPartial: "一部の取り込みに失敗しました (結果を確認してください)",
    note: "token や cookie などの秘密はファイルに含まれないので、FFLogs 連携などは取り込んだ後に設定し直してください。日付メモは 1 人 1 日付 10 件の上限が取り込みにも効きます。",
  },
  /** W-35 練習ログのイベント通知 (2026-09-07)。既定はすべて OFF。 */
  logsNotify: {
    title: "練習ログの通知",
    description:
      "同期のたびに、練習ログで起きたことを Discord に投稿します。通知が多すぎると読まれなくなるので、**すべて既定 OFF** です。必要なものだけ ON にしてください。",
    label: (kind: string): string =>
      kind === "newReport"
        ? "新しいレポートの取り込み"
        : kind === "bestUpdate"
          ? "ベスト到達の更新"
          : kind === "weeklySummary"
            ? "週のまとめ"
            : kind === "analysisMemo"
              ? "AI の分析の公開"
              : "初討伐",
    hint: (kind: string): string =>
      kind === "newReport"
        ? "同期で新しいレポートが入ったときに件数を投稿します (最も頻度が高い通知です)"
        : kind === "bestUpdate"
          ? "到達フェーズが進んだとき、または同じフェーズで残 HP% が下がったときに投稿します"
          : kind === "weeklySummary"
            ? "火曜の朝 (04:00 の同期のあと) に、前の週 (練習日の火〜月) の練習量・最高到達・初突破・討伐をコンテンツごとに 1 通ずつ投稿します。練習の無かったコンテンツには送りません"
            : kind === "analysisMemo"
              ? "外部の AI の分析を公開したとき (届いて自動で公開・管理者が承認) に、題名・要約・練習ログへのリンクを投稿します。同じ日・週の出し直し、1 週間より前の分、見られる人をロールで限ったコンテンツの分は投稿しません"
              : "そのコンテンツを初めて討伐したときに 1 回だけ投稿します",
    // 2026-10-05 (C-4): 週のまとめのプレビュー (送らない)。
    weeklyPreview: "週のまとめをプレビュー (送りません)",
    weeklyPreviewLoading: "作成中…",
    weeklyPreviewWeek: (range: string): string => `${range} の週 (直近に終わった週)`,
    weeklyPreviewEmpty: "この週は練習ログがありません (送るものはありません)",
    channelHint:
      "投稿先はスケジュール通知と同じ Discord チャンネルです (上の「Discord 通知」で設定したチャンネル)。メンションは付けません。",
    toastOn: (label: string) => `${label} の通知を ON にしました`,
    toastOff: (label: string) => `${label} の通知を OFF にしました`,
    guildIdLabel: "FFLogs guild ID (任意)",
    guildIdPlaceholder: "例: 123456",
    guildIdHint:
      "固定の FFLogs guild の ID です。上の「guild から自動」を ON にしたときに、この guild のレポート一覧を見ます。数字のみ (URL ではありません — FFLogs の guild ページの URL に含まれる数字です)。",
    guildIdSaved: "guild ID を保存しました",
    // 折りたたんだままでも運用状態が読めるようにするバッジ (2026-09-08)。
    badgeOn: (n: number): string => `${n} 件 ON`,
    badgeOff: "OFF",
    // L-3 (2026-09-08): 初期読み込みが失敗したことを画面に出す。
    loadFailed: (reason: string): string =>
      `設定を読み込めませんでした (${reason})。表示は既定値です — 保存する前に読み直してください。`,
    reload: "読み直す",
    // W-5 (2026-09-07) / L-4 (2026-09-08): レポートの発見元。
    // 2026-09-08: 発見元は FFLogs Sync 節へ移した。通知節に行き先を残す。
    sourceMovedHint:
      "「レポートの発見元」(貼られた URL のほかに guild や自分のアカウントも見るか) は、下の FFLogs 連携に移動しました。",
    sourceLabel: "レポートの自動発見",
    sourceAlwaysOn:
      "貼られた URL からは常に取り込みます (動画や日付メモの FFLogs URL)。これは切れません — portal の土台の経路です。下の 2 つは、URL が貼られていないレポートも自動で探しに行くかどうかです。",
    routeLabels: {
      guild: "guild から自動",
      user: "自分のアカウントから自動",
    },
    routeHints: {
      guild:
        "FFLogs 上の static (guild) のレポート一覧も見ます。⚠ 前提が 2 つあります: (1) レポートが guild に属していること — 所属はアップロード時に決まるので、Uploader で guild を選んでいないレポートは 0 件です (既存の履歴は後から移せません)。(2) 一覧が Unlisted を返すかは未確認です (API の一覧には可視性の引数が無く、実測できている経路はすべて Public のみでした)。guild ID の入力が必要です。",
      user:
        "接続した FFLogs アカウントが上げたレポート一覧も見ます。⚠ 上の連動 (OAuth / 表示名) と**同じ一覧を見る**ので、取れるレポートの範囲は変わりません。違うのは取り込み方だけです — 連動は「動画や日付メモの日付と合うレポート」だけを紐づけますが、これを ON にすると**日付が合う先が無いレポートも台帳に未分類として入ります**。guild を作っていない固定 (計測担当が個人アカウントで上げている) の拾い漏れ対策です。API の仕様で Public のレポートしか返らないため、Unlisted 運用では拾えません。",
    },
    sourceUnlistedWarning:
      "⚠ Unlisted のレポートは、どちらの一覧にも出てきません。Unlisted 運用のままだと ON にしても 0 件です (確実なのは URL の貼り付け — 設定の FFLogs 節にレポート一覧から URL をまとめて拾うブックマークレットがあります)。",
    sourceSaved: "発見元を保存しました",
    sourceNeedsGuildId:
      "guild ID が未設定です。下の欄に入れるまでこの経路は動きません。",
  },
  lootWindow: {
    title: "週制限の消化ウィンドウ",
    description:
      "ロット管理の「消化チェック」で、何週分を入力できるようにするかです。パッチ 8.0 ではアラガントームストーンが 2 週管理になり前週分を遡って取得できるため、そのときに「今週 + 前週」へ切り替えてください。",
    oneWeek: "今週だけ",
    twoWeeks: "今週 + 前週",
    oneWeekHint:
      "火曜 17:00 (JST) のリセットで前週は締まります (7.x までの挙動)。",
    twoWeeksHint:
      "前週の行も開いたままにして、遡って消化を記録できます (8.0 以降)。",
    // 戻り値を string に固定する。注釈が無いとリテラル union に推論され、
    // DeepWiden で en 側が「同じリテラルを返せ」と要求されてしまう。
    saved: (weeks: number): string =>
      weeks === 1 ? "今週だけに設定しました" : "今週 + 前週に設定しました",
  },
  nativeAutoConfirm: {
    toastOn: "自動確定を ON にしました",
    toastOff: "自動確定を OFF にしました",
    toastMinSaved: "必要人数を保存しました",
    title: "全員入力で自動確定",
    descriptionBefore:
      "候補日にアクティブメンバー全員が出欠を入れ、参加可能な人数が下の人数以上になったとき、その候補日を自動で",
    descriptionStrong: "確定",
    descriptionAfter: "に切り替えます。既定は OFF です。",
    // 2026-12-15 (監査 RF-1 の決定): 数え方を予定の行の人数とそろえた。
    // 2026-12-14 までは「× 以外」を数えていて (△ も頭数に入る)、その違いを
    // ここに書いていた。今は同じ数え方なので、数えないものを書く。
    countNote:
      "「参加可能な人数」は、予定の行に出る人数と同じ数え方です (○・遅刻・時間帯つきの参加を数えます)。△ (未定) と × は数えません。凡例を自分で決めた文字に変えている場合、その文字も数えません。",
    toggleLabel: "自動確定",
    toggleAria: "全員入力での自動確定 ON/OFF",
    minLabel: "必要な参加可能人数",
  },
  // ---- attendance-reminder-section.tsx ----
  attendanceReminder: {
    toastOn: "催促を ON にしました",
    toastOff: "催促を OFF にしました",
    // W-21 (2026-10-05): Discord のボタンで回答。
    buttonsLabel: "Discord のボタンで回答 (自前作成式のみ)",
    buttonsHint:
      "催促メッセージに予定ごとの回答ボタン (出欠の選択肢、未回答の印を除いて 5 つまで) を付けます。押すとその人の出欠がポータルに入り、押した本人にだけ結果が返ります。Discord Developer Portal で Bot のアプリに Interactions Endpoint URL (…/api/discord/interactions) を設定し、サーバーに DISCORD_PUBLIC_KEY を入れてから ON にしてください。",
    buttonsNotReady:
      "サーバーに DISCORD_PUBLIC_KEY が設定されていないため、ON にしてもボタンは付きません。",
    buttonsToastOn: "回答ボタンを ON にしました",
    buttonsToastOff: "回答ボタンを OFF にしました",
    toastBasicsSaved: "送信設定を保存しました",
    // W-20 (2026-09-07): 催促の頻度。
    cadenceLabel: "催促の頻度",
    cadenceOption: (cadence: string): string =>
      cadence === "once"
        ? "期限に 1 回"
        : cadence === "once_plus_day_of"
          ? "期限 + 当日"
          : "毎日 1 回",
    cadenceHint: (cadence: string): string =>
      cadence === "once"
        ? "設定した日数前に 1 通だけ送ります (これまでと同じ挙動)。"
        : cadence === "once_plus_day_of"
          ? "設定した日数前と、開催当日にもう 1 通送ります。"
          : "設定した日数前から開催当日まで、未入力が残っている間は 1 日 1 通送ります。",
    cadenceSaved: (label: string) => `催促の頻度を「${label}」にしました`,
    toastMembersSaved: "メンション先 / 除外を保存しました",
    toastSendFailed: (reason: string) => `送信失敗: ${reason}`,
    toastSent: "催促を送信しました",
    toastNotSent: (reason: string) => `送信しませんでした (${reason})`,
    noTargets: "対象なし",
    title: "出欠の催促",
    descriptionBefore:
      "開催予定日の指定日数前になっても出欠が未入力の人だけを、まとめて Discord でメンションします。",
    descriptionStrong: "既定は OFF",
    descriptionAfter: " で、ON にするまで 1 通も送りません。",
    cronLabel: "自動催促 (cron)",
    cronOn: (leadDays: number, hour: number) =>
      `ON (${leadDays} 日前 ${hour}:00 JST 以降に送信)`,
    cronOff: "OFF (何も送りません)",
    toggleAria: "自動催促の ON/OFF",
    leadLabel: "何日前",
    hourLabel: "時刻 (JST)",
    channelLabel: "チャンネル ID",
    channelPlaceholder: "空 = 通常通知と同じ",
    saveBasics: "送信設定を保存",
    membersDescriptionBefore:
      "メンション先の Discord ユーザー ID (17〜20 桁)。未設定の人は名前だけ本文に出ます。",
    membersDescriptionStrong: "除外",
    membersDescriptionAfter: "にチェックした人は催促にも集計にも出しません。",
    noMembers:
      "メンバーを取得できませんでした (スケジュールの設定を確認してください)",
    userIdPlaceholder: "Discord ユーザー ID",
    userIdAria: (name: string) => `${name} の Discord ユーザー ID`,
    excludeAria: (name: string) => `${name} を催促から除外`,
    exclude: "除外",
    saveMembers: "メンション先 / 除外を保存",
    previewTitle: "今の設定で誰に飛ぶかを確認 (送信はしません)",
    previewButton: "誰に飛ぶか確認",
    sendNowTitle: "ON/OFF・時刻・送信済み判定を無視して今すぐ送ります",
    sendNowButton: "今すぐ送信 (テスト)",
    previewEmpty: (leadDays: string) =>
      `対象の開催予定がありません (${leadDays} 日後に予定が無い、またはスケジュールを取得できませんでした)`,
    previewAnswered: (answered: number, total: number) =>
      `— 回答済み ${answered}/${total}`,
    previewTargetsBefore: "催促対象",
    previewTargetsAfter: "人:",
    previewNone: "なし (全員入力済み)",
    willMention: "メンションされます",
    noIdNameOnly: "ID 未設定 — 名前のみ表示されます",
    previewExcluded: (names: string) => `除外中: ${names}`,
    // 2026-12-10: 催促の文面を変える欄。
    templateLabel: "催促メッセージの文面（任意）",
    templatePlaceholdersLabel: "使える差し込み:",
    templateHint:
      "{mentions} は未入力の人へのメンション、{names} は名前だけの並び、{count} は未入力の人数、{answered} / {total} は回答済みと全体の人数です。{discord_time} / {discord_relative} は Discord が読む人のタイムゾーンで出す日時と「3 時間後」の表記です。{schedule_block} はスケジュールが 2 つ以上あるときだけ「【スケジュール名】」になり、文面に {schedule} も {schedule_block} も無いときは先頭に自動で付きます。空欄で保存すると既定の文面に戻ります。",
    templateFillDefault: "既定を流し込む",
    templateFillDefaultTitle: "既定の文面を入力欄に入れる (保存はまだしない)",
    templateClearTitle: "入力欄を空にする (保存すると既定の文面に戻る)",
    saveTemplate: "文面を保存",
    errTemplateTooLong: "文面は 2000 文字以内で入力してください",
    toastTemplateSaved: "催促の文面を保存しました",
    toastTemplateCleared: "催促の文面を消しました (既定の文面に戻りました)",
  },
  // ---- fflogs-sync-section.tsx ----
  fflogsSync: {
    // 2026-12-18: 節の見出し。コマンドパレットの名前 (`core.ts` の `commandPalette.sections.fflogsSync`) とそろえる。
    title: "FFLogs 連携",
    toastCronOn: "日次自動連動を ON にしました",
    toastCronOff: "日次自動連動を OFF にしました",
    toastLinkFailed: (reason: string) => `FFLogs 連動失敗: ${reason}`,
    unknownReason: "原因不明",
    toastLinked: (videos: number, sessions: number) =>
      `動画 ${videos} 件 / 過去予定 ${sessions} 件に Logs URL を紐づけ`,
    toastBridged: (n: number) => ` · 日付登録 Logs から動画 ${n} 件に補完`,
    toastNothingToLink: "logs_url 未設定の動画 / 過去予定なし",
    toastNoMatch: (reports: number, videos: number, sessions: number) =>
      `合うレポートなし (レポート ${reports} / 動画 ${videos} / 予定 ${sessions})`,
    toastDedupeFailed: (reason: string) => `重複 Logs 整理失敗: ${reason}`,
    toastDeduped: (removed: number, dup: number, conflict: number) =>
      `重複 Logs を ${removed} 件削除しました (同一レポートの重複 ${dup} / 同日動画と競合する auto ${conflict})`,
    toastNoDupes: "削除対象の重複 Logs はありませんでした",
    usernameLabel: "FFLogs 表示名 (基本)",
    profileTitle: "自分のプロフィールページを開く",
    usernamePlaceholder: "例: Ascian_Emet-Selch",
    toastUsernameFailed: (reason: string) => `表示名保存失敗: ${reason}`,
    toastUsernameSaved: "表示名を保存しました",
    basicStrong: "基本構成",
    basicPart1: ": 表示名 + サーバーの",
    basicPart2: "env var (v1 Public Key) で",
    basicStrong2: "Public レポート",
    basicPart3:
      " を取得します。Private/Unlisted も自動取得したい場合は、下のオプションを開いて",
    basicStrong3: "Session Cookie",
    basicPart4: " を設定してください。",
    oauthSummary: "OAuth 認証 (v2 API・オプション)",
    connected: "接続済み",
    oauthTitle: "OAuth 認証 (v2 API)",
    connectedAsSuffix: "として接続中",
    connectedGeneric: "FFLogs と接続済み",
    tokenExpiry: (when: string) =>
      `access_token 有効期限: ${when}（期限切れ時は refresh_token で自動更新）`,
    toastDisconnectFailed: (reason: string) => `切断失敗: ${reason}`,
    toastDisconnected: "FFLogs OAuth を切断しました",
    disconnecting: "切断中…",
    disconnect: "切断",
    oauthDescription:
      "FFLogs にログインして認可すると、Public / Unlisted / Private を含む自分のレポートを動画 / 過去予定に自動紐づけできます。",
    oauthConnect: "FFLogs と OAuth 接続",
    oauthEnvBefore: "※ サーバー側で",
    oauthEnvAnd: "と",
    oauthEnvRequired: "の設定が必要（",
    oauthEnvCreate: "で OAuth クライアントを作成）。リダイレクト URI には現在のドメイン",
    oauthEnvRegister: "を登録。",
    cookieSummary: "Session Cookie (Private/Unlisted 用・オプション)",
    cookieSet: "セット済み (次回連動で消費)",
    cookieDescStrong: "Private / Unlisted のレポートも取得したい場合のみ",
    cookieDescAfter:
      " 使う opt-in 機能。fflogs.com にログインしたブラウザの cookie を一時的にここに保存し、次回「FFLogs と動画を連動」時に使われます。",
    cookieWarnStrong: "⚠ セキュリティ注意",
    cookieWarnPart1:
      ": cookie は FFLogs アカウントの全権限を持ちます。漏れると当該アカウントに自由にアクセスできてしまいます。リスクを最小化するため、",
    cookieWarnStrong2: "連動実行直後に自動削除",
    cookieWarnPart2:
      "される設計です（ワンタイムユース）。次回紐づけ時に都度再貼り付けが必要。",
    cookieHowSummary: "▸ Cookie の取り方（Network タブから一括コピー — 推奨）",
    cookieStep1Before: "fflogs.com を開いて",
    cookieStep1Strong: "ログイン",
    cookieStep2Before: "自分のプロフィール",
    cookieStep2After: "に移動",
    cookieStep3Before: "F12 で DevTools →",
    cookieStep3After: "タブを開く",
    cookieStep4Before: "ページを",
    cookieStep4Strong: "F5 でリロード",
    cookieStep4After: "→ リクエスト一覧の一番上（HTML ドキュメント）をクリック",
    cookieStep5Before: "右側",
    cookieStep5Mid1: "タブ →",
    cookieStep5Mid2: "セクション →",
    cookieStep5After: "の右側の値（長い文字列）を全て選択してコピー",
    cookieStep6: "下の入力欄に貼り付け → 保存 → すぐ「連動」を実行",
    cookieNote1Before:
      "※ Cookie の名前は FFLogs 側の実装で変わる可能性があるため、特定の cookie 名を探すのではなく",
    cookieNote1Strong: "Cookie ヘッダー全体",
    cookieNote1After: "をそのまま使うのが確実です。",
    cookieNote2Before: "※ 値は",
    cookieNote2After: " の形式で 1 行のテキスト。改行が含まれる場合は削除。",
    cookiePlaceholder: "name1=value1; name2=value2; ... (Cookie ヘッダー全体)",
    toastCookieSaveFailed: (reason: string) => `Cookie 保存失敗: ${reason}`,
    toastCookieSaved:
      "Cookie を保存しました — 次回連動時に使われ、その後自動削除されます",
    cookieSave: "Cookie 保存",
    toastCookieDeleteFailed: (reason: string) => `Cookie 削除失敗: ${reason}`,
    toastCookieDeleted: "Cookie を削除しました",
    cookieDeleteNow: "今すぐ削除",
    cronLabel: "日次自動連動 (cron)",
    cronOn: "ON (毎日 04:00 JST と、Discord 取り込みで動画が入った直後・日付に Logs を登録した直後に自動で連動を実行)",
    cronOff:
      "OFF — 毎朝 04:00 の同期も、Discord 取り込み・日付への Logs 登録の直後の自動連動も止まります (FFLogs の紐づけ・pull の取り込み・解析・通知・週のまとめが動きません)。手動では「FFLogs と動画を連動」→ 練習ログの「ログを同期」の順に押すと補えます",
    linkTitleNeedSource:
      "先に「FFLogs 表示名」を保存するか「OAuth 接続」を実行してください",
    linkTitle: "FFLogs レポートを動画 / 過去予定に自動紐づけ",
    linking: "連動中…",
    linkButton: "FFLogs と動画を連動",
    dedupeTitle:
      "同じ日に複数の Logs が取り込まれている場合に整理します (同一レポートの表記揺れ重複と、同日動画と食い違う auto 行を削除)",
    deduping: "整理中…",
    dedupeButton: "重複 Logs を整理",
    conflictsRemaining: (n: number) =>
      `⚠ 自動では判断できない競合が ${n} 日分残っています — 日付のメモから不要な URL を個別に削除してください`,
    conflictItem: (label: string, n: number) => `${label} — ${n} 件の Logs`,
    conflictsMore: (n: number) => `ほか ${n} 日分`,
    closeResultAria: "結果を閉じる",
    resultVideos: "動画",
    resultSessions: "過去予定",
    resultLinkedSuffix: (reports: number) => `件を紐づけ · レポート ${reports}`,
    limitReachedTitle:
      "FFLogs v2 API のページネーション上限 (25 ページ × 25 件) に達しました。それ以前の古いレポートは取得できていない可能性があります",
    limitReached: "上限到達",
    bridgedBefore: "日付登録 Logs から動画",
    bridgedAfter: "件に補完",
    candidates: (videos: number, sessions: number) =>
      `候補: 動画 ${videos} / 過去予定 ${sessions}`,
    noMatchTitle: "⚠ どれもマッチしませんでした — 期間の不一致が原因の可能性",
    queriedUsername: "クエリしたユーザー名:",
    reportsRange: "レポート期間:",
    videosRange: "未紐づけ動画期間:",
    sessionsRange: "未紐づけ過去予定期間:",
    causeTitle: "想定される原因 — FFLogs API の制約:",
    causePart1: "FFLogs v2 API は",
    causeStrongPublic: "Public",
    causePart2: "設定のレポートしか自動取得できません（OAuth で本人認証していても",
    causeStrongPrivate: "Private (非公開)",
    causeStrongUnlisted: "Unlisted (限定公開)",
    causePart3: "は API では露出されない仕様）。レポート期間が",
    causeStrongOld: " 古い日付に偏っている",
    causePart4:
      "場合、最近のレポートは Public 以外の visibility になっている可能性が高いです。また session cookie による補完取得 (scrape) も、FFLogs 側の bot 対策強化により現在はブロックされる (403) ことがあります —",
    causeStrongFix:
      "確実に自動取得したい場合はアップローダの既定公開設定を Public にしてください",
    causePart5: "。",
    remedyTitle: "対処:",
    remedy1Strong: "fflogs.com で当該レポートを Public に変更",
    remedy1After: "→ 再度「FFLogs と動画を連動」で取得可能",
    remedy2Strong: "個別に手動紐づけ",
    remedy2Mid: "— スケジュール上の日付をクリックしてメモポップオーバー最下部の",
    remedy2Strong2: "FFLogs URL 欄",
    remedy2After: "にレポート URL を貼り付け",
    remedy3Strong: "表示名 / API キーが別人の可能性",
    remedy3After:
      "— 下の「詳細診断」を開いて「v2 currentUser」が想定通りのユーザーになっているか確認",
    reportSamplesSummary: (n: number) => `取得済みレポート (新しい順・上位 ${n} 件)`,
    untitledReport: "(無題のレポート)",
    diagSummary: "詳細診断（v2 / HTML スクレイプの取得状況）",
    dateMismatchTitle: "video 日付とレポート日付がズレている",
    dateMatchTitle: "video 日付と一致",
    detailsMore: (n: number) => `…他 ${n} 件`,
    errorPrefix: (reason: string) => `エラー: ${reason}`,
  },
  // ---- fflogs-diagnostics-panel.tsx ----
  fflogsDiagnostics: {
    empty: "(空)",
    none: "(なし)",
    ownerFilterPassed: " / owner-filter 通過: ",
    ownersSample: "v2 取得時の owner 上位:",
    htmlScrape: "HTML スクレイプ: page1 size=",
    codesFound: " bytes / 検出 codes=",
    reportsFetched: " / 取得 reports=",
    cookieLabel: "Session Cookie 設定:",
    yes: "あり",
    no: "なし",
    cookieDeleted: "(scrape 成功 → 自動削除済み)",
    cookieKept: "(scrape 失敗/未実行のため温存 — 次回連動でも使われます)",
    scrapeError: (err: string) => `HTML スクレイプエラー: ${err}`,
    skippedNoDate: "⚠ タイトル日付なしでスキップ:",
    countSuffix: " 件",
    skippedNoDateNote:
      "※ 1.9.9 から、タイトルに raid 日が無い動画は自動マッチ対象から除外（誤マッチ防止）。動画編集ダイアログから FFLogs URL を手動指定してください。",
    titleDateLabel: "タイトル日付抽出:",
    success: " 成功 ",
    failure: " / 失敗 ",
    failureNote: "(失敗 = 自動マッチ対象外)",
    missSampleSummary: (n: number) => `日付抽出に失敗したタイトル (上位 ${n} 件)`,
    htmlSampleSummary: "HTML サンプル (最初のレポートコード周辺)",
    userFieldsSummary: (n: number) =>
      `User 型のフィールド一覧 (introspect、${n} 個)`,
  },
  // ---- danger-zone-section.tsx ----
  dangerZone: {
    // 2026-12-18: 節の見出し (前は「Danger Zone」を直書き)。パレットの名前と同じにする。
    // 確認のダイアログの見出し (`dataInit.title` = 全データ初期化) とは別。
    title: "データの初期化",
    clearLogsDescription:
      "動画 / 過去予定に紐づいた FFLogs レポート URL をすべて削除します（自動紐づけ + 手動紐づけの両方が対象）。過去の誤紐づけをリセットしたいときに使います。",
    confirmClearTitle: "全ての logs URL をクリアしますか？",
    confirmClearDescription:
      "動画 / 過去予定の自動紐づけ + 手動紐づけの両方が対象です。",
    toastClearFailed: (reason: string) => `クリア失敗: ${reason}`,
    unknownReason: "原因不明",
    toastCleared: (videos: number, sessions: number) =>
      `動画 ${videos} 件 / 過去予定 ${sessions} 件の logs URL をクリア`,
    clearLogsTitle:
      "全 logs URL を一括削除（過去の v1 fallback で誤って紐づいたものをリセット）",
    clearing: "クリア中…",
    clearLogsButton: "全 logs URL クリア",
    initDescription:
      "サイト全体のデータを削除して初期化します。すべてのコンテンツ / 動画 / 攻略情報 / 過去スケジュールが消去されます (アプリ設定などを消すかは、次の画面で選べます)。この操作は取り消せません。",
    initButton: "全データ初期化",
  },
  // ---- data-init-confirm-dialog.tsx ----
  dataInit: {
    toastDone: (total: number) => `データ初期化完了 — 合計 ${total} 行削除`,
    toastFailed: (reason: string) => `初期化失敗: ${reason}`,
    title: "全データ初期化",
    description: "この操作は取り消せません。サイト全体のコンテンツが削除されます。",
    targetsLabel: "削除対象",
    target1:
      "コンテンツ + 関連 (動画 / 攻略情報 / マクロ / ウェイマーク / 募集文 / ロット管理 / 軽減表 / BiS リンク / 週次消化)",
    target2: "練習ログ (FFLogs の pull 記録 / 同期台帳 / 動画オフセット / 分析メモ)",
    target3: "過去スケジュール / 日付メモ / タグ",
    // 2026-12-15 (監査 RG-4 + RH-3 の決定): 消すかどうかを選べる 2 つ。
    optionsLabel: "選べるもの",
    optionSettings: "アプリ設定も消す",
    optionSettingsHint:
      "Schedule URL / FFLogs username / Discord channel ID のほか、スケジュールの方式・通知の ON/OFF も消えます。外すと、設定は今のまま残ります。",
    optionLogExtras: "除外したレポートと、出席の突合も消す",
    optionLogExtrasHint:
      "除外したレポートを消すと、次の同期でそのレポートが戻ってきます。出席の突合 (実際に来ていたかの記録) を消すと、出席の履歴から過去の分が消えます。",
    summarySettingsDelete: "アプリ設定: 消す",
    summarySettingsKeep: "アプリ設定: 残す",
    summaryLogExtrasDelete: "除外したレポートと出席の突合: 消す",
    summaryLogExtrasKeep: "除外したレポートと出席の突合: 残す",
    keepNote:
      "認証情報 / FFLogs OAuth トークンと、自前作成式のスケジュール (予定・メンバー・出欠) は保持されます。",
    finalQuestion: "本当にすべてのデータを初期化しますか？",
    typeBefore: "実行するには、下のフィールドに",
    typeAfter: "と入力してください。",
    inputLabel: "確認入力",
    next: "次へ",
    running: "実行中…",
    execute: "初期化を実行",
  },
  // ---- changelog-footer.tsx ----
  changelogFooter: {
    loadFailed: "読み込みに失敗しました",
    toggleTitle: "更新履歴を表示 / 非表示",
    hideChangelog: "更新履歴を隠す",
    showChangelog: "更新履歴",
    githubTitle: "GitHub リポジトリを新しいタブで開く",
    lodestoneTitle: "FF14 Lodestone (公式) を新しいタブで開く",
    signInTitle: "Discord アカウントでログイン",
    confirmSignOutTitle: "サインアウトしますか？",
    signOut: "サインアウト",
    heading: "更新履歴 — Release Notes",
    noRecords: "記録なし",
    loadArchive: "↓ 過去の更新履歴を見る",
    commitLogTitle: "これ以前の commit log は GitHub で確認",
    commitLog: "↗ commit log を GitHub で見る",
  },
  /** 2026-10-01 監査 F-2: 自動処理 (cron) の最終実行と成否。 */
  cronStatus: {
    title: "自動処理",
    description:
      "毎日・毎時に動く自動処理の、最後の実行と結果です。失敗が続いていないか、止まっていないかをここで確かめられます (この機能を入れた後の実行から記録します)。",
    job: (job: string): string =>
      job === "import-discord"
        ? "Discord 取り込み"
        : job === "fflogs-sync"
          ? "FFLogs 同期"
          : job === "snapshot-schedule"
            ? "スケジュールのスナップショット"
            : job === "attendance-reminder"
              ? "出欠の催促"
              : "開催確定の通知",
    schedule: (job: string): string =>
      job === "import-discord"
        ? "毎日 01:00"
        : job === "fflogs-sync"
          ? "毎日 04:00"
          : job === "snapshot-schedule"
            ? "毎日 21:50"
            : "毎時",
    never: "まだ記録がありません",
    lastRun: (at: string): string => `最終実行 ${at}`,
    outcome: (o: string): string =>
      o === "ok"
        ? "成功"
        : o === "partial"
          ? "一部 (残りは次回)"
          : o === "skipped"
            ? "何もせず終了"
            : "失敗",
    lastError: (at: string, reason: string): string =>
      `最後の失敗 ${at}${reason ? ` — ${reason}` : ""}`,
    consecutive: (n: number): string => `${n} 回続けて失敗`,
    stale:
      "予定の間隔を過ぎても実行されていません。呼び出し側 (Vercel Cron / pg_cron) が止まっている可能性があります。",
    alertLabel: "失敗したら Discord に知らせる",
    alertHint:
      "失敗に変わった最初の 1 回だけ、Discord 通知と同じチャンネルに投稿します。同じ失敗が続く間は再通知しません。",
    alertNoChannel:
      "Discord 通知のチャンネルが未設定なので、ON にしても投稿されません。",
    toastAlertOn: "失敗の通知を ON にしました",
    toastAlertOff: "失敗の通知を OFF にしました",
    badgeError: (n: number): string => `${n} 件失敗`,
    badgeStale: (n: number): string => `${n} 件止まっている?`,
    // 2026-10-05: 設定で止めている自動処理 (既定 ON のもの)。
    badgeDisabled: (n: number): string => `${n} 件停止中`,
    disabledBySetting:
      "設定で止まっています (FFLogs 連携の「日次自動連動 (cron)」が OFF)。FFLogs の紐づけ・pull の取り込み・解析・通知・週のまとめが動きません。",
    badgeOk: "正常",
    badgeEmpty: "記録なし",
    // 2026-12-14 (監査 RJ-5): 認証で弾いた呼び出し。
    authRefused: (at: string, kind: string): string =>
      kind === "not-configured"
        ? `${at} の呼び出しを受け付けませんでした。サーバーに CRON_SECRET が設定されていません。`
        : `${at} に、合言葉 (CRON_SECRET) の合わない呼び出しを断りました。呼び出し側 (Vercel の環境変数 / Supabase の vault) の値がサーバーと同じか確かめてください。外部からの試行でも出ます。次に通った実行で消えます。`,
    loadFailed: "読み込めませんでした。「読み直す」で取り直してください。",
    reload: "読み直す",
  },
  /** 2026-12-14: 画面のエラーの記録 (エラー画面が出たときにブラウザが送ったもの)。 */
  clientErrors: {
    title: "画面のエラー",
    description:
      "エラー画面が出たときに、そのページ・エラーの内容・直前に開いたページの順を残します。新しい順に最大 30 件で、30 日たつと消えます。誰の画面で起きたかは記録しません。",
    badgeCount: (n: number): string => `${n} 件`,
    badgeEmpty: "記録なし",
    empty: "記録はありません。",
    trail: (steps: string): string => `直前の移動: ${steps}`,
    build: (client: string, server: string): string =>
      `画面の版 ${client} / サーバーの版 ${server}`,
    skewed:
      "画面とサーバーの版が違います (更新の前から開いたままの画面で起きた可能性があります)。",
    stack: "スタックを見る",
    loadFailed: "読み込めませんでした。「読み直す」で取り直してください。",
    reload: "読み直す",
    copy: "全部コピー",
    clear: "記録を消す",
    toastCopied: "コピーしました",
    toastCopyFailed: "コピーできませんでした",
    toastCleared: "記録を消しました",
    clearConfirmTitle: "画面のエラーの記録を消しますか？",
    clearConfirmDescription: (n: number): string =>
      `${n} 件の記録を消します。元には戻せません。`,
    clearConfirmButton: "消す",
  },
  /** 外部連携 (読み取り専用 API キー)。admin のみ。Muse に限らず、同じキー方式で他サービスからも接続できる。 */
  externalIntegrations: {
    title: "外部連携",
    description:
      "外部サービス (AI エージェントや自作ツールなど) がポータルのデータを読み取るための API キーを発行・管理します。既定は読み取り専用で、書き込み (メモの追加・分析メモの送信など) は明示的に選んだキーだけができます。連携先ごとに 1 つ発行し、不要になったら失効させてください。キーは、作った人が Discord サーバーの管理者でいる間だけ使え、その人が画面で見られるコンテンツだけを返します。",
    badgeCount: (n: number): string => `${n} 件有効`,
    badgeEmpty: "キーなし",
    loadFailed: "読み込めませんでした。「読み直す」で取り直してください。",
    reload: "読み直す",
    empty: "使えるキーはありません。下のフォームから発行できます。",
    endedTitle: (n: number): string => `使えなくなったキー ${n} 件`,
    endedHint:
      "失効したキーと、期限が切れたキーです。もう使えません。どのキーを最後にいつ使ったかを確かめられるように残しています。",
    labelFallback: "(名前なし)",
    statusActive: "有効",
    statusRevoked: "失効済み",
    statusExpired: "期限切れ",
    statusOwnerStopped: "停止中 (作った人が管理者でない)",
    owner: (name: string): string => `作った人 ${name}`,
    ownerSelf: "自分",
    ownerIdOnly: (id: string): string => `Discord ID ${id}`,
    createdAt: (at: string): string => `作成 ${at}`,
    lastUsedAt: (at: string): string => `最終使用 ${at}`,
    lastUsedNever: "未使用",
    expiresAt: (at: string): string => `期限 ${at}`,
    expiresNever: "期限なし",
    revoke: "失効",
    revokeConfirmTitle: "この API キーを失効しますか？",
    revokeConfirmDescription: (label: string, prefix: string): string =>
      `「${label}」(${prefix}…) を失効します。このキーを使っている連携はすぐに止まります。元には戻せません。`,
    revokeConfirmButton: "失効する",
    toastRevoked: "キーを失効しました",
    toastRevokeFailed: (reason: string): string => `失効できませんでした: ${reason}`,
    revokeNotConfirmed: "失効したことを確かめられませんでした",
    approvalTitle: "AI の分析の公開",
    approvalLabel: (mode: "auto" | "manual"): string =>
      mode === "auto" ? "届いたら自動で公開する" : "管理者が承認してから公開する",
    approvalHint: (mode: "auto" | "manual"): string =>
      mode === "auto"
        ? "メンバーの名前が入っているもの、前に却下・取り下げ・削除をした日や週のもの、公開中の文を管理者が直しているものは、公開せずに承認待ちに残します。メンバーの名簿が空のときは、名前を確かめられないので、全部が承認待ちになります。"
        : "練習ログの画面で承認するまで、メンバーには見えません。",
    approvalNote: "切り替えても、もう承認待ちになっている分は、そのままでは公開されません。",
    approvalSaved: "分析の公開の決め方を変えました",
    issueTitle: "新しいキーを発行",
    labelField: "連携先の名前",
    labelPlaceholder: "例: Muse / 自作ダッシュボード",
    scopesField: "許可する範囲",
    scopePractice: "練習ログ・進捗 (read:practice)",
    scopeSchedule: "スケジュール・出席 (read:schedule)",
    scopeMitigation: "軽減表 (read:mitigation)",
    scopeLoot: "ロット履歴 (read:loot)",
    scopeVideos: "動画集積 (read:videos)",
    scopeDocs: "攻略ドキュメント・メモ (read:docs)",
    scopeWriteMemo: "メモ書き込み (write:memo)",
    scopeWriteMemoWarning:
      "注意: これは書き込み権限です。このキーを持つ連携先は、スケジュールにある日の日付メモを、あなたのメモとして追加できます (編集・削除はできません。件数の上限は画面と同じです)。信頼できる連携先にだけ付けてください。",
    scopeWriteVideos: "動画タグ書き込み (write:videos)",
    scopeWriteVideosWarning:
      "注意: これは書き込み権限です。このキーを持つ連携先は、動画集積のタグを付け外しできます。信頼できる連携先にだけ付けてください。",
    scopeWriteAnalysis: "分析メモを送る (write:analysis)",
    scopeWriteAnalysisWarning:
      "注意: これは書き込み権限です。このキーを持つ連携先は、練習ログに分析メモを送れます。届いたらすぐメンバーに見せるか、管理者の承認を待つかは、上の「AI の分析の公開」で決めます。公開中のメモを読ませるには read:docs も付けてください。",
    scopeWriteAnalysisTaken:
      "分析メモを書けるキーが、もう 1 本あります。2 つの AI に配ると、片方の公開中のメモをもう片方が置き換えることがあります。作り直すときは、古いキーを失効させ、連携先の名前を同じにしてください (前の下書きを続けて更新できます)。",
    expiryField: "有効期限 (任意)",
    expiryHint: "空欄なら期限なし。指定した日の終わりまで有効です。",
    issue: "発行する",
    toastIssued: "キーを発行しました",
    toastIssueFailed: (reason: string): string => `発行できませんでした: ${reason}`,
    scopeRequired: "許可する範囲を 1 つ以上選んでください。",
    issuedTitle: "発行したキー (この画面でのみ表示)",
    issuedWarning:
      "このキーは再表示できません。今すぐコピーして、連携先の安全な保管場所に入れてください。閉じると二度と見られません。",
    copy: "コピー",
    toastCopied: "キーをコピーしました",
    toastCopyFailed: "コピーできませんでした。文字列を選んで手でコピーしてください。",
    dismissIssued: "コピーしたので閉じる",
    howToTitle: "連携方法",
    howToRest:
      "REST: GET /api/v1/* に Authorization: Bearer <キー> を付けて呼びます (categories / practice-sessions / progress-summary / schedule / mitigation / loot / videos / docs / memos / analysis-memos)。write:memo を付けたキーは POST /api/v1/memos で日付メモを追加、write:videos を付けたキーは POST / DELETE /api/v1/videos/tags で動画タグを付け外し、write:analysis を付けたキーは POST /api/v1/analysis-memos で分析メモを送れます。",
    howToMcp:
      "MCP: /api/mcp (Streamable HTTP) に同じ Bearer キーで接続します。使えるツールはキーの範囲で決まります。",
    howToDocs:
      "詳しい仕様はリポジトリの docs/muse-integration.md にあります。Muse 以外のサービスや自作スクリプトからも、同じキー方式で接続できます。",
  },
  // ---- maintenance-menu.tsx ----
  // ---- confirm-dialog.tsx (既定ラベル) ----
  // ---- maintenance/*-panel.tsx (メンテナンス結果パネル) ----
} as const;

type SettingsMessages = DeepWiden<typeof ja>;

export const en: SettingsMessages = {
  settingsDialog: {
    toastOauthConnected: "FFLogs OAuth connected",
    toastOauthError: (reason) => `FFLogs OAuth: ${reason}`,
    oauthErrors: {
      denied: "FFLogs declined the connection",
      missing_params: "FFLogs returned without the required values. Please connect again",
      state_mismatch: "The verification value did not match (it may have expired, or you returned from another tab). Please connect again",
      not_configured: "The OAuth client is not configured (FFLOGS_OAUTH_CLIENT_ID / FFLOGS_OAUTH_CLIENT_SECRET on Vercel)",
      client_auth: "OAuth client authentication failed. Check the client_id / client_secret at fflogs.com/api/clients/ and that Public Client is not checked",
      exchange_failed: "Token exchange failed (see the Vercel logs for details)",
      bad_response: "The token response had an unexpected format",
      persist_failed: "Could not store the tokens encrypted (check SECRET_ENCRYPTION_KEY and SUPABASE_SERVICE_ROLE_KEY)",
      network: "Could not reach FFLogs. Please try again later",
    },
    oauthErrorUnknown: "The connection failed. Please connect again",
    toastChannelError: (reason) => `Channel ID: ${reason}`,
    toastSaved: "Settings saved (shared with everyone)",
  },
  scheduleSourceMode: {
    title: "Schedule source mode",
    legend: "Schedule source mode",
    syncLabel: "Sync (legacy)",
    syncDescription:
      "Register a character-sheets.appspot.com URL and sync from it. Same behavior as before.",
    nativeLabel: "Built-in",
    nativeDescription:
      "Add candidate dates, enter attendance and confirm sessions inside the portal. Supports FFLogs linking and Discord notifications.",
    disabledLabel: "Off",
    disabledDescription:
      "Disables the schedule feature. The home page shows a notice only. Switch back to restore it.",
    toastSaveError: (reason) => `Mode save: ${reason}`,
    toastSaved: "Source mode saved",
    adminRequired: "Changing the mode requires the ADMIN role.",
  },
  scheduleSource: {
    title: "Schedule source",
    urlLabel: "Add a schedule",
    listLabel: "Registered schedules",
    loading: "Loading…",
    refreshingNames: "Checking names…",
    toastNamesRefreshed: (count) => `Updated ${count} schedule ${plural(count, "name")}`,
    emptyHint:
      "Nothing registered yet. Paste a schedule page URL below to add one.",
    unnamed: "(no name)",
    activeBadge: "In use",
    useThis: (name) => `Show ${name}`,
    addButton: "Add",
    urlRequired: "Enter a URL",
    duplicate: "This URL is already registered",
    limitReached: (max) => `You can register up to ${max} schedules`,
    renameLabel: "Edit name",
    renameSave: "Save name",
    renameCancel: "Cancel editing",
    refetchName: "Fetch the name from the source page again",
    removeLabel: "Remove from the list",
    activeCannotRemove: "The schedule in use cannot be removed",
    nameNotFound: "Could not read the name (you can type one)",
    removeConfirmTitle: "Remove this registration?",
    removeConfirmDescription: (name) =>
      `Removes "${name}" from the list. The schedule page itself and the past dates already saved are not deleted.`,
    removeConfirmButton: "Remove",
    toastAdded: "Schedule added",
    toastRemoved: "Registration removed",
    toastRenamed: "Name updated",
    toastSwitched: (name) => `Switched to "${name}"`,
    toastNameFetched: (name) => `Name fetched: ${name}`,
    openSiteTitle: "Open character-sheets.appspot.com",
    openSite: "Open character-sheets",
    formatBefore: "Use the character-sheets.appspot.com",
    formatAfter: "format.",
    helpSummary: "How to get the URL",
    step1Suffix: "Open",
    step2: "Go to the schedule page your static uses",
    step3Before: "Copy the URL from the browser address bar (it ends with ",
    step3After: ")",
    step4: "Paste it into the field above and click Add",
    delayBefore: "Changes on the source site take",
    delayStrong: "about a minute",
    delayAfter:
      "to appear. If nobody has opened the page for a while, reload once more to see the latest.",
  },
  nativeSchedules: {
    title: "Schedules",
    description:
      "Sessions and attendance are per schedule. Members, default times, recurring days, the legend and date memos are shared across all schedules. Notifications, reminders and the attendance summary cover every schedule, and notifications and reminders include the schedule name.",
    loading: "Loading…",
    activeBadge: "In use",
    useThis: (name) => `Show ${name}`,
    addLabel: "Add a schedule",
    namePlaceholder: "e.g. Savage (Wed/Fri)",
    addButton: "Add",
    nameRequired: "Enter a name",
    limitReached: (max) => `You can register up to ${max} schedules`,
    renameLabel: "Edit name",
    renameSave: "Save name",
    renameCancel: "Cancel editing",
    removeLabel: "Delete",
    activeCannotRemove: "The schedule in use cannot be deleted",
    defaultCannotRemove: "The default schedule cannot be deleted",
    deleteHint:
      "A schedule that still has sessions cannot be deleted — use “Clear sessions” first (the default schedule and the one in use cannot be cleared).",
    removeConfirmTitle: "Delete this schedule?",
    removeConfirmDescription: (name) =>
      `Deletes "${name}". It cannot be deleted while any session remains.`,
    removeConfirmButton: "Delete",
    clearLabel: "Clear sessions",
    clearLabelFor: (name) => `Clear the sessions of ${name}`,
    activeCannotClear: "The sessions of the schedule in use cannot be cleared",
    defaultCannotClear: "The sessions of the default schedule cannot be cleared",
    clearCheckFailed: "Could not read the sessions",
    clearNothing: (name) => `"${name}" has no sessions (you can delete it as is)`,
    clearConfirmTitle: "Delete all sessions?",
    clearConfirmDescription: (p) =>
      [
        `Deletes every session of "${p.name}".`,
        `• ${p.sessions} ${plural(p.sessions, "session")} (${p.confirmed} confirmed)`,
        ...(p.first && p.last
          ? [p.first === p.last ? `• Date: ${p.first}` : `• From ${p.first} to ${p.last}`]
          : []),
        `• ${p.attendances} attendance ${plural(p.attendances, "answer")}`,
        `• ${p.logs} linked log ${plural(p.logs, "URL")}`,
        "Deleted sessions and attendance cannot be restored (export “Schedule, attendance, members, date memos” under “Export and import data” first if you may need them back). Confirmed sessions also drop out of the attendance summary and the list of days missing a log. The schedule itself stays.",
      ].join("\n"),
    clearConfirmButton: (n) => `Delete ${n} ${plural(n, "session")}`,
    toastCleared: (n) =>
      `Deleted ${n} ${plural(n, "session")} (the schedule is still there)`,
    toastAdded: "Schedule added",
    toastRemoved: "Schedule deleted",
    toastRenamed: "Name updated",
    toastSwitched: (name) => `Switched to "${name}"`,
  },
  pastSessions: {
    title: "Past sessions",
    channelLabel: "Schedule notification channel ID (optional)",
    channelPlaceholder: "e.g. 1234567890123456789",
    channelHelpBefore:
      "The channel where the daily session notices are posted. When set, past session dates are read from messages in the format “",
    channelHelpStrong: "本日YYYY/MM/DD(曜) HH:MM~HH:MM",
    channelHelpAfter: "”.",
    botAccessNote:
      "The bot needs access to this channel (View Channels + Read Message History).",
    importTitleNeedChannel: "Enter a channel ID first (and save)",
    importTitle: "Import past sessions from Discord history",
    importing: "Importing…",
    importButton: "Import from Discord history",
    snapshotTitle:
      "Snapshot the current attendance now (automatic: daily at 21:50 JST)",
    snapshotting: "Saving…",
    snapshotButton: "Snapshot attendance now",
    countTitle: "Check how many rows schedule_past_sessions currently holds (debug)",
    countButton: "Rows in DB",
    excludedTitle: "List / restore dates removed from past sessions",
    excludedButton: "Dates excluded from past sessions",
    closeImportResultAria: "Close import result",
    closeSnapshotResultAria: "Close snapshot result",
    closeExcludedAria: "Close excluded dates",
    closeCountAria: "Close row count",
    importSummary: (r) =>
      `scanned ${r.scanned} / parsed ${r.parsed} / new ${r.inserted} / duplicates ${r.duplicates}`,
    importSkippedFuture: (n) => ` / future dates skipped ${n}`,
    importCleanedFuture: (n) => ` / future dates cleaned up ${n}`,
    importNote:
      "Discord returns at most the latest 100 messages (run again later if needed). Notices with future dates are excluded and cleaned up automatically so they never mix into past sessions.",
    errorPrefix: (reason) => `Error: ${reason}`,
    unknownReason: "unknown reason",
    snapshotTarget: (n) => `${n} scanned / new`,
    snapshotUpdated: "/ updated",
    snapshotCleanup: "/ removed dates cleaned up",
    snapshotFailedSheets: (n) =>
      `${n} registered ${plural(n, "sheet")} could not be read. They are read again at the next automatic save (daily at 21:50 JST).`,
    snapshotKept: (n) =>
      `${n} ${plural(n, "date")} had no attendance on the sheet, so the attendance saved earlier was kept (the attendance cells may not be readable; compare with the table on the home page).`,
    snapshotNote:
      "Saves the confirmed dates of every registered sheet, including attendance (candidate dates are not saved). Dates that were set back to candidate, and upcoming dates that were moved or deleted on the sheet, are removed from the saved history as well.",
    excludedCountBefore: "Excluded:",
    excludedCountAfter: "",
    restoreAria: (rawDate) => `Restore ${rawDate}`,
    restoreTitle: "Restore to past sessions",
    excludedNote:
      "Dates removed from the past-session log with the trash icon on the schedule page (sessions that did not take place). Their attendance snapshot and FFLogs URL are kept, so ↺ restores them. Sessions cancelled in built-in mode are restored from the “Cancelled sessions” section instead.",
    storedCount: "Rows in DB:",
    recentRows: (n) => `Latest ${n} (newest first / deletable):`,
    deleteRowAria: (rawDate) => `Delete ${rawDate}`,
    deleteRowTitle: "Delete this row from schedule_past_sessions",
    excludedBadge: "excluded",
    storedNote:
      "This is the number of candidates merged into “Past” on the schedule page (excluded rows are not merged). If a date that never took place slipped in, delete it individually with the × button. 0 means nothing is stored, or the SELECT was rejected by RLS.",
    toastImportFailed: (reason) => `Import failed: ${reason}`,
    toastImported: (n) => `Added ${n} past sessions`,
    toastNoNew: "Nothing new (all already imported)",
    toastNoMessages: "No notification messages found",
    toastCountFailed: (reason) => `Count failed: ${reason}`,
    confirmDeleteTitle: "Delete past session",
    confirmDeleteDescription: (rawDate) =>
      `Delete this date?\n${rawDate}\n\nIt disappears from past sessions. If you import from Discord again and the message for this raw_date is still within the latest 100, it will be inserted again.`,
    toastDeleteFailed: (reason) => `Delete failed: ${reason}`,
    toastDeleted: (rawDate) => `Deleted: ${rawDate}`,
    toastExcludedFailed: (reason) => `Fetch failed: ${reason}`,
    toastNoExcluded: "No excluded dates",
    confirmRestoreTitle: "Restore excluded date",
    confirmRestoreDescription: (rawDate) =>
      `Restore “${rawDate}” to past sessions.\n\nIts attendance snapshot and FFLogs URL are still on the row, so it comes back as it was.`,
    confirmRestoreButton: "Restore",
    toastRestoreFailed: (reason) => `Restore failed: ${reason}`,
    toastRestored: (rawDate) => `Restored to past sessions: ${rawDate}`,
    toastSnapshotFailed: (reason) => `Snapshot failed: ${reason}`,
    toastSnapshotSaved: (scanned, inserted, updated) =>
      `Saved ${scanned} (new ${inserted} / updated ${updated})`,
    toastSnapshotNone: "No sessions to save",
    toastSnapshotCleanup: (base, n) => `${base} / candidate cleanup ${n}`,
  },
  nativeMembers: {
    title: "Members",
    keyReason:
      "Enter a Discord ID (17–20 digits) or a local key (local_<alphanumeric>, 3–32 chars)",
    errDisplayName: "Enter a display name",
    errSortOrder: "Sort order must be a number",
    toastAdded: (name) => `Added member “${name}”`,
    toastUpdated: (name) => `Updated “${name}”`,
    toastActivated: (name) => `Enabled “${name}”`,
    toastDeactivated: (name) => `Disabled “${name}”`,
    confirmDeleteTitle: "Delete member",
    confirmDeleteDescription: (name, key) =>
      `Delete “${name}” (${key}).\n` +
      `Their attendance data is deleted as well (cannot be undone).\n` +
      `Continue?`,
    toastDeleted: (name) => `Deleted “${name}”`,
    purgeConfirmTitle: "Also remove this person's personal data?",
    purgeConfirmDescription: (name, lines) =>
      `“${name}” will be deleted next. The following data stays in the DB unless you remove it.\n` +
      `${lines}\n` +
      `Team notes, date memos and analysis memos are kept; only the author ID is removed (date memos keep the name). ` +
      `Removed data cannot be restored.`,
    purgeItem: (id, n) =>
      `- ${
        id === "linkReads"
          ? "Link read marks"
          : id === "lootWeekly"
            ? "Weekly loot checks"
            : id === "onboarding"
              ? "Getting-started progress"
              : id === "analysisMemoViews"
                ? "How far they have seen the AI analysis"
                : id === "attendanceActuals"
                  ? "Attendance from logs"
                  : id === "selfNotes"
                    ? "Personal pull notes"
                    : id === "apiKeys"
                      ? "External integration API keys (they stop working)"
                      : id === "teamNotesAuthor"
                        ? "Team pull notes (author ID removed)"
                        : id === "analysisMemoOwner"
                          ? "Analysis memos (key owner ID removed)"
                          : id === "analysisMemoReviewer"
                            ? "Analysis memos (approver ID removed)"
                            : "Date memos (author ID removed)"
      }: ${n}`,
    purgeConfirmButton: "Remove personal data too",
    purgeKeepButton: "Keep it",
    toastPurged: (n) => `Cleaned up ${n} related rows`,
    description:
      "Members shown as attendance columns in the schedule table. Identified by Discord ID or a local key and ordered left to right by sort order (ascending). Disabled members disappear from the table, but their attendance history stays in the DB.",
    descriptionOtherModes:
      "Your static's member list. My page, BiS, the who-wants-what matrix, “my role” in mitigation tables and the attendance summary use it to decide whose row is whose. Register members by Discord ID (add their log name for attendance matching). The schedule table's attendance columns still come from the external sheet and are not affected by this list.",
    localKeyNoteBefore: "Members registered with a local key (",
    localKeyNoteAfter:
      ") cannot enter their own attendance (an admin enters it for them).",
    empty: "No members yet. Add one with the form below.",
    displayNamePlaceholder: "Display name",
    dcLabel: "DC",
    dcPlaceholder: "e.g. Elemental",
    roleLabel: "Role",
    roleUnset: "Not set",
    charNameLabel: "Log name",
    charNamePlaceholder: "Log name (e.g. Taro Yamada)",
    charNameHint:
      "The character name that appears in FFLogs. Leave it empty when it matches the display name (that is tried too). Used only for attendance reconciliation.",
    aliasLabel: "Former names on the sheet",
    aliasPlaceholder: "Former names on the sheet (e.g. Lym, makiton)",
    aliasHint:
      "Names this member used before on the schedule sheet (comma separated, up to 5). Answers saved before a sheet switch or rename are linked to this member in past logs and the attendance summary. Leave empty if the name never changed.",
    aliasError: (code) =>
      code === "too-long"
        ? "Each former name must be 40 characters or fewer"
        : code === "control"
          ? "A former name contains characters that cannot be used"
          : "Up to 5 former names",
    sortLabel: "Sort",
    sortPlaceholder: "Sort",
    active: "Active",
    deleteAria: (name) => `Delete “${name}”`,
    keyPlaceholder: "Discord ID or local_xxx",
    generateKeyAria: "Generate a local key",
    generateKeyTitle: "Generate a local key for a member without a Discord account",
    unresolvedTitle: (n) => `Names in logs that match no member (${n})`,
    unresolvedHint:
      "These names appeared in FFLogs but did not match any member. Pick a member to put the name into their \"Log name\" (press Save on the row). After saving, the next sync counts them using logs from the last 14 days. Days where nobody was linked can be recounted with \"Refetch\" in the attendance summary on the schedule page. Names of people outside the static can be ignored.",
    unresolvedMeta: (pulls, date) =>
      date ? `${pulls} ${plural(pulls, "pull")} · last ${date}` : `${pulls} ${plural(pulls, "pull")}`,
    unresolvedAssign: "Assign to member…",
    unresolvedAssignAria: (name) => `Assign "${name}" as a member's log name`,
  },
  nativeChoices: {
    title: "Attendance legend",
    toastSaved: (n) => `Legend saved (${n} ${plural(n, "item")})`,
    toastReset: "Legend reset to default",
    confirmResetTitle: "Reset legend to default",
    confirmResetDescription:
      "Reset the legend to the default (○,×,△,⏰,－). Continue?",
    confirmResetButton: "Reset",
    description:
      "The symbols selectable in the attendance columns of the schedule table, as a comma-separated list. Saving an empty value restores the default (○, ×, △, ⏰, －).",
    defaultBadge: "(default)",
    resetButton: "Reset to default",
  },
  nativeCancelled: {
    title: "Cancelled candidate dates",
    decisionLabel: "confirmed (DECISION)",
    candidateLabel: "candidate (CANDIDATE)",
    confirmTitle: "Restore status",
    confirmDescription: (label, nextLabel) =>
      `Set “${label}” back to ${nextLabel}. Continue?`,
    confirmButton: "Restore",
    toastRestored: (label, nextLabel) => `Set “${label}” back to ${nextLabel}`,
    description:
      "Cancelled candidate dates. They are hidden from the schedule table; restoring them to candidate or confirmed here brings them back.",
    empty: "No cancelled candidate dates.",
    restoreCandidate: "Back to candidate",
    restoreDecision: "Back to confirmed",
  },
  nativeRaidTime: {
    title: "Default raid time",
    errSameTime: "Start and end time are the same",
    errFormat: "Enter times as HH:MM",
    toastDetail: (updated, deletedSuffix) =>
      ` (updated ${updated} candidate dates${deletedSuffix})`,
    toastDeleted: (n) => ` / deleted ${n} (conflicted with manual rows)`,
    toastSaved: (start, end, detail) =>
      `Default time changed to ${start}–${end}${detail}`,
    description:
      "Default raid start / end time used when the current month's dates are auto-filled. On save, future candidate dates (today onward) are updated to the new time as well. Where a candidate for the same date was added by hand, the conflicting auto-generated row is deleted and the manual row kept.",
    startAria: "Start time",
    endAria: "End time",
    jstNoteBefore: "JST. Ranges past midnight (e.g.",
    jstNoteAfter: ") are allowed.",
  },
  nativeDiscordNotify: {
    title: "Discord notifications",
    toastOnDecisionOn: "Notify on confirmation turned ON",
    toastOnDecisionOff: "Notify on confirmation turned OFF",
    errTemplateTooLong: "Template must be 2000 characters or fewer",
    toastTemplateSaved: "Notification template saved",
    toastTemplateCleared: "Notification template removed (back to default)",
    toastHourChanged: (hour) => `Notification time changed to ${hour}:00 JST`,
    toastDailyOn: "Same-day notification turned ON",
    toastDailyOff: "Same-day notification turned OFF",
    errChannelId: "Channel ID must be 17–20 digits",
    toastChannelSaved: "Notification channel ID saved",
    toastChannelCleared: "Notification channel ID removed",
    errRoleId: "Role ID must be 17–20 digits",
    toastRoleSaved: "Mention role ID saved",
    toastRoleCleared: "Mention role ID removed (posting plain text without a mention)",
    description:
      "Posts a “today is a raid day” notice to Discord automatically at the chosen time (JST). The manual button (bell icon in the confirmed column) always works regardless of this setting.",
    dailyLabel: "Same-day notification",
    dailyOn: (hh) => `ON (cron runs at ${hh}:00 JST)`,
    dailyOff: "OFF (cron stopped)",
    hourLabel: "Notification time (JST)",
    hourDescription: "The cron fires hourly and posts only at the selected hour",
    channelLabel: "Notification channel ID",
    roleLabel: "Mention role ID (optional)",
    rolePlaceholder: "123456789012345678 (empty = no mention)",
    roleFound: (name) => `Current role: @${name}`,
    roleMissing:
      "This role ID was not found on the Discord server (it may have been deleted). Notifications will mention no one until you enter a new ID, or clear it and save.",
    onDecisionLabel: "Notify on confirmation",
    onDecisionDescription:
      "Posts to Discord once the moment a date is switched to “confirmed” (re-sends for the same session are suppressed via last_notified_at)",
    templateLabel: "Notification message template (optional)",
    placeholdersLabel: "Available placeholders:",
    placeholderNote1Before: "",
    placeholderNote1After:
      "are rendered in the reader's own time zone, e.g. “Sep 8 (Tue) 21:00” or “in 3 hours”.",
    placeholderNote2:
      "is the relative form in parentheses; the parentheses are dropped when the date cannot be read.",
    placeholderNote3: "Saving an empty template restores the built-in default format.",
    placeholderNote4: "appears or disappears as a whole line depending on whether a note exists.",
    placeholderNoteSchedule:
      "becomes “【schedule name】” when there are two or more schedules (empty with one). If the template has neither {schedule} nor {schedule_block}, it is added at the top automatically so you can tell which schedule a notification is for.",
    fillDefaultTitle: "Fill the textarea with the default template (not saved yet)",
    fillDefault: "Fill with default",
    clearTitle: "Clear the textarea (saving removes it from the DB and restores the default)",
  },
  dataExport: {
    title: "Export and import data",
    description:
      "Download your static's data as JSON, one file per kind. Private / Unlisted FFLogs reports, attendance from logs and pull notes cannot be rebuilt, so keep a copy before \"Reset all data\" and at milestones.",
    partLabel: (id) =>
      id === "schedule"
        ? "Schedule, attendance, members, date memos"
        : id === "logs"
          ? "Practice log ledger, videos, notes, attendance from logs"
          : id === "fights"
            ? "Practice log pulls"
            : id === "loot"
              ? "Loot, weekly checks, BiS"
              : id === "content"
                ? "Content, links, mitigation, strategy, macros"
                : "Settings",
    partHint: (id) =>
      id === "fights"
        ? "Grows with the number of pulls (several MB to tens of MB for thousands of pulls)"
        : id === "settings"
          ? "Secrets such as tokens and cookies are not included"
          : "",
    note: "Exports never include secrets such as tokens or cookies (set up FFLogs and similar integrations again after restoring). To restore, use “Import data” below.",
  },
  dataImport: {
    heading: "Import data (restore from an export)",
    description:
      "Choose an exported JSON file: rows with the same ID are overwritten and missing rows are added. Rows not in the file are never deleted. Rows that already match the current data are not written (their update time stays as it is). Before writing, “Check counts” shows how many rows each table will add and overwrite, and how many of the overwritten rows actually change (a difference in the update time alone is not counted).",
    orderHint: (order) => `Tables reference each other, so import in this order: ${order}.`,
    chooseFile: "Choose file",
    invalidJson: "The file could not be read as JSON",
    invalidFile: (reason) =>
      reason === "version"
        ? "The export format version is different"
        : reason === "part"
          ? "Unknown kind of export"
          : "This is not an export from this app",
    exportedAt: (when) => `(exported ${when} JST)`,
    exportErrors: (tables) => `Some tables could not be read when exporting: ${tables}`,
    ignoredTables: (tables) => `Tables outside this kind are not read: ${tables}`,
    rows: (n) => `${n} ${plural(n, "row")}`,
    skipped: (n) => `${n} skipped`,
    counts: (add, changed, same) =>
      `→ add ${add} / overwrite ${changed + same} (${changed} changed, ${same} unchanged)`,
    resultOk: (n, unchanged) =>
      unchanged > 0 ? `imported ${n} (${unchanged} unchanged, not written)` : `imported ${n}`,
    resultFailed: (written, unchanged, failed, reason) =>
      unchanged > 0
        ? `imported ${written} (${unchanged} unchanged, not written), ${failed} batch(es) failed (${reason})`
        : `imported ${written}, ${failed} batch(es) failed (${reason})`,
    progress: (done, total) => `${done} / ${total}`,
    checkButton: "Check counts (no writes)",
    importButton: "Overwrite and import",
    importNeedsCheck: "Press “Check counts” first",
    checkFailed: (table, reason) => `Checking ${table} failed: ${reason}`,
    confirmTitle: "Import this data?",
    confirmDescription: (part, add, changed, same) =>
      add === 0 && changed === 0
        ? `All ${same} ${plural(same, "row")} in the “${part}” file match the current data. Importing writes nothing.`
        : `Import “${part}”: add ${add} ${plural(add, "row")} and overwrite ${changed + same} ${plural(changed + same, "row")} (${changed} will change, ${same} already match). Rows that already match are not written. Rows that change cannot be restored (export the current data first to be safe).`,
    confirmButton: "Overwrite and import",
    importDone: "Imported",
    importPartial: "Some batches failed to import (check the results)",
    note: "Secrets such as tokens and cookies are not in the file, so set up FFLogs and similar integrations again after importing. The date memo limit (10 per person per date) also applies to imports.",
  },
  logsNotify: {
    title: "Practice log notifications",
    description:
      "Posts what happened in the practice log to Discord after each sync. Too many notifications get ignored, so **everything is off by default** — turn on only what you need.",
    label: (kind) =>
      kind === "newReport"
        ? "New reports imported"
        : kind === "bestUpdate"
          ? "Best progress updated"
          : kind === "weeklySummary"
            ? "Weekly summary"
            : kind === "analysisMemo"
              ? "AI analysis published"
              : "First kill",
    hint: (kind) =>
      kind === "newReport"
        ? "Posts the count when a sync imports new reports (the most frequent notification)"
        : kind === "bestUpdate"
          ? "Posts when the reached phase advances, or when HP left drops within the same phase"
          : kind === "weeklySummary"
            ? "On Tuesday morning (after the 04:00 sync), posts last week's practice (Tue–Mon practice days): volume, best progress, new floors / phases and kills — one message per content. Contents with no practice get nothing. The message is in Japanese"
            : kind === "analysisMemo"
              ? "When an external AI's analysis is published (automatically on arrival, or by an admin), posts its title, summary and a link to the practice log. Updates to a day or week that was already published, periods that ended more than a week ago, and contents limited to certain roles are not posted. The message is in Japanese"
              : "Posts once, the first time the content is killed",
    weeklyPreview: "Preview the weekly summary (does not post)",
    weeklyPreviewLoading: "Building…",
    weeklyPreviewWeek: (range) => `Week of ${range} (the latest finished week)`,
    weeklyPreviewEmpty: "No practice logs that week (nothing to post)",
    channelHint:
      "Posts to the same Discord channel as the schedule notifications (set above). No mentions are used.",
    toastOn: (label) => `Turned on notifications for ${label}`,
    toastOff: (label) => `Turned off notifications for ${label}`,
    guildIdLabel: "FFLogs guild ID (optional)",
    guildIdPlaceholder: "e.g. 123456",
    guildIdHint:
      "Your static's FFLogs guild ID. Used when “From the guild” above is on — the sync then reads that guild's report list. Digits only (not a URL — it is the number in the guild page's URL).",
    guildIdSaved: "Saved the guild ID",
    badgeOn: (n) => `${n} on`,
    badgeOff: "OFF",
    loadFailed: (reason) =>
      `Could not load these settings (${reason}). The values shown are defaults — reload before saving.`,
    reload: "Reload",
    sourceMovedHint:
      "“Report discovery” (whether the guild or your own account is read in addition to pasted URLs) moved to FFLogs integration below.",
    sourceLabel: "Automatic report discovery",
    sourceAlwaysOn:
      "Pasted URLs are always imported (FFLogs URLs on videos or date notes). That cannot be turned off — it is the portal's baseline path. The two options below decide whether reports with no pasted URL are also looked up automatically.",
    routeLabels: {
      guild: "From the guild",
      user: "From your account",
    },
    routeHints: {
      guild:
        "Also reads the report list of your static (guild) on FFLogs. ⚠ Two preconditions: (1) the reports must belong to the guild — membership is decided at upload time, so reports uploaded to personal logs return nothing (existing history cannot be moved). (2) Whether the list returns Unlisted reports is unverified (the list field takes no visibility argument, and every path we measured returned Public only). Requires the guild ID.",
      user:
        "Also reads the report list of the connected FFLogs account. ⚠ This reads the **same listing** as the sync above (OAuth / display name), so it does not widen which reports can be fetched — only what happens to them. The sync only links reports whose date matches a video or date note; turning this on also files reports with **no matching date** into the ledger as unclassified. Meant as a safety net for groups without a guild (the log runner uploads from a personal account). The API only returns Public reports, so Unlisted uploads are not picked up.",
    },
    sourceUnlistedWarning:
      "⚠ Unlisted reports do not appear in either listing. While you keep uploading as Unlisted, turning these on still finds nothing — pasting URLs is the reliable path (the FFLogs section has a bookmarklet that collects URLs from a report list).",
    sourceSaved: "Saved the discovery source",
    sourceNeedsGuildId:
      "The guild ID is not set. This path stays off until you enter it below.",
  },
  lootWindow: {
    title: "Weekly lockout window",
    description:
      "How many weeks stay editable in the loot “weekly check”. Patch 8.0 moves Allagan tomestones to a two-week window where the previous week can still be claimed — switch to “this week + last week” then.",
    oneWeek: "This week only",
    twoWeeks: "This week + last week",
    oneWeekHint:
      "The previous week closes at the Tuesday 17:00 JST reset (behavior up to 7.x).",
    twoWeeksHint:
      "The previous week stays open so it can be claimed retroactively (8.0 onward).",
    saved: (weeks) =>
      weeks === 1 ? "Set to this week only" : "Set to this week + last week",
  },
  nativeAutoConfirm: {
    toastOn: "Auto-confirm turned ON",
    toastOff: "Auto-confirm turned OFF",
    toastMinSaved: "Required headcount saved",
    title: "Auto-confirm when everyone has answered",
    descriptionBefore:
      "When every active member has answered for a candidate date and the number of available members reaches the count below, that date is automatically switched to ",
    descriptionStrong: "confirmed",
    descriptionAfter: ". Off by default.",
    countNote:
      "\"Available members\" is counted the same way as the headcount shown on each event row (○, late and time-slot answers). △ (undecided) and × are not counted. If you replaced the legend with your own symbols, those are not counted either.",
    toggleLabel: "Auto-confirm",
    toggleAria: "Toggle auto-confirm when everyone has answered",
    minLabel: "Required available members",
  },
  attendanceReminder: {
    toastOn: "Reminders turned ON",
    toastOff: "Reminders turned OFF",
    buttonsLabel: "Answer with Discord buttons (self-hosted schedule only)",
    buttonsHint:
      "Adds answer buttons for each event to the reminder (your attendance choices, up to 5, excluding the unanswered mark). Pressing one records that person's attendance in the portal and replies only to them. Set the Bot application's Interactions Endpoint URL (…/api/discord/interactions) in the Discord Developer Portal and put DISCORD_PUBLIC_KEY on the server before turning this on.",
    buttonsNotReady:
      "DISCORD_PUBLIC_KEY is not set on the server, so no buttons are added even when this is on.",
    buttonsToastOn: "Answer buttons turned on",
    buttonsToastOff: "Answer buttons turned off",
    toastBasicsSaved: "Sending settings saved",
    cadenceLabel: "Reminder frequency",
    cadenceOption: (cadence) =>
      cadence === "once"
        ? "Once, on the deadline"
        : cadence === "once_plus_day_of"
          ? "Deadline + day of"
          : "Once a day",
    cadenceHint: (cadence) =>
      cadence === "once"
        ? "Sends a single reminder the configured number of days ahead (the previous behavior)."
        : cadence === "once_plus_day_of"
          ? "Sends one the configured number of days ahead, plus one on the day itself."
          : "Sends one per day from the configured lead time until the session day, while anyone is still missing.",
    cadenceSaved: (label) => `Reminder frequency set to “${label}”`,
    toastMembersSaved: "Mentions / exclusions saved",
    toastSendFailed: (reason) => `Send failed: ${reason}`,
    toastSent: "Reminder sent",
    toastNotSent: (reason) => `Not sent (${reason})`,
    noTargets: "no targets",
    title: "Attendance reminders",
    descriptionBefore:
      "Mentions only the people who still have not answered a set number of days before a session, in one Discord message.",
    descriptionStrong: "Off by default",
    descriptionAfter: " — nothing is sent until you turn it on.",
    cronLabel: "Automatic reminder (cron)",
    cronOn: (leadDays, hour) =>
      `ON (sent ${leadDays} ${plural(leadDays, "day")} before, from ${hour}:00 JST)`,
    cronOff: "OFF (nothing is sent)",
    toggleAria: "Toggle automatic reminders",
    leadLabel: "Days before",
    hourLabel: "Time (JST)",
    channelLabel: "Channel ID",
    channelPlaceholder: "Empty = same as regular notices",
    saveBasics: "Save sending settings",
    membersDescriptionBefore:
      "Discord user IDs (17–20 digits) to mention. People without an ID appear by name only. ",
    membersDescriptionStrong: "Exclude",
    membersDescriptionAfter: " removes a person from both reminders and the tally.",
    noMembers:
      "Could not load members (check the schedule settings)",
    userIdPlaceholder: "Discord user ID",
    userIdAria: (name) => `Discord user ID for ${name}`,
    excludeAria: (name) => `Exclude ${name} from reminders`,
    exclude: "Exclude",
    saveMembers: "Save mentions / exclusions",
    previewTitle: "See who would be mentioned with the current settings (nothing is sent)",
    previewButton: "Preview recipients",
    sendNowTitle: "Sends right now, ignoring ON/OFF, the time and the already-sent check",
    sendNowButton: "Send now (test)",
    previewEmpty: (leadDays) =>
      `No upcoming session to remind about (nothing scheduled ${leadDays} ${plural(Number(leadDays), "day")} from now, or the schedule could not be loaded)`,
    previewAnswered: (answered, total) => `— answered ${answered}/${total}`,
    previewTargetsBefore: "Recipients:",
    previewTargetsAfter: "",
    previewNone: "none (everyone has answered)",
    willMention: "Will be mentioned",
    noIdNameOnly: "No ID set — shown by name only",
    previewExcluded: (names) => `Excluded: ${names}`,
    templateLabel: "Reminder message template (optional)",
    templatePlaceholdersLabel: "Available placeholders:",
    templateHint:
      "{mentions} mentions the people who have not answered, {names} lists their names only, {count} is how many have not answered, and {answered} / {total} are the answered and total counts. {discord_time} / {discord_relative} are rendered by Discord in each reader's time zone (a date and time, and “in 3 hours”). {schedule_block} becomes “【schedule name】” only when there are two or more schedules; if the template has neither {schedule} nor {schedule_block}, the name is added at the top automatically. Saving an empty box restores the default message.",
    templateFillDefault: "Insert default",
    templateFillDefaultTitle: "Put the default message into the box (not saved yet)",
    templateClearTitle: "Empty the box (saving restores the default message)",
    saveTemplate: "Save message",
    errTemplateTooLong: "The message must be 2000 characters or fewer",
    toastTemplateSaved: "Reminder message saved",
    toastTemplateCleared: "Reminder message cleared (back to the default)",
  },
  fflogsSync: {
    title: "FFLogs integration",
    toastCronOn: "Daily auto-sync turned ON",
    toastCronOff: "Daily auto-sync turned OFF",
    toastLinkFailed: (reason) => `FFLogs sync failed: ${reason}`,
    unknownReason: "unknown reason",
    toastLinked: (videos, sessions) =>
      `Linked Logs URLs to ${videos} ${plural(videos, "video")} / ${sessions} past ${plural(sessions, "session")}`,
    toastBridged: (n) => ` · filled ${n} ${plural(n, "video")} from date-registered Logs`,
    toastNothingToLink: "No videos / past sessions without logs_url",
    toastNoMatch: (reports, videos, sessions) =>
      `No matching reports (reports ${reports} / videos ${videos} / sessions ${sessions})`,
    toastDedupeFailed: (reason) => `Duplicate Logs cleanup failed: ${reason}`,
    toastDeduped: (removed, dup, conflict) =>
      `Removed ${removed} duplicate Logs (same-report duplicates ${dup} / auto rows conflicting with same-day videos ${conflict})`,
    toastNoDupes: "No duplicate Logs to remove",
    usernameLabel: "FFLogs display name (basic)",
    profileTitle: "Open your profile page",
    usernamePlaceholder: "e.g. Ascian_Emet-Selch",
    toastUsernameFailed: (reason) => `Display name save failed: ${reason}`,
    toastUsernameSaved: "Display name saved",
    basicStrong: "Basic setup",
    basicPart1: ": your display name plus the server's",
    basicPart2: "env var (v1 Public Key) fetches ",
    basicStrong2: "Public reports",
    basicPart3:
      ". To fetch Private/Unlisted reports automatically as well, open the option below and set a",
    basicStrong3: "Session Cookie",
    basicPart4: ".",
    oauthSummary: "OAuth (v2 API, optional)",
    connected: "Connected",
    oauthTitle: "OAuth (v2 API)",
    connectedAsSuffix: "connected",
    connectedGeneric: "Connected to FFLogs",
    tokenExpiry: (when) =>
      `access_token expires: ${when} (refreshed automatically via refresh_token)`,
    toastDisconnectFailed: (reason) => `Disconnect failed: ${reason}`,
    toastDisconnected: "FFLogs OAuth disconnected",
    disconnecting: "Disconnecting…",
    disconnect: "Disconnect",
    oauthDescription:
      "Sign in to FFLogs and authorize to link your own reports — including Public / Unlisted / Private — to videos and past sessions automatically.",
    oauthConnect: "Connect FFLogs via OAuth",
    oauthEnvBefore: "Requires",
    oauthEnvAnd: "and",
    oauthEnvRequired: "on the server (create an OAuth client at",
    oauthEnvCreate: "). Register the current domain plus",
    oauthEnvRegister: "as the redirect URI.",
    cookieSummary: "Session Cookie (for Private/Unlisted, optional)",
    cookieSet: "Set (consumed on next sync)",
    cookieDescStrong: "Only needed if you want Private / Unlisted reports too",
    cookieDescAfter:
      ". An opt-in feature: the cookie from a browser signed in to fflogs.com is stored here temporarily and used on the next “Link FFLogs to videos” run.",
    cookieWarnStrong: "⚠ Security warning",
    cookieWarnPart1:
      ": the cookie carries full access to your FFLogs account. If it leaks, anyone can use that account. To minimize the risk it is ",
    cookieWarnStrong2: "deleted automatically right after the sync runs",
    cookieWarnPart2:
      " (one-time use). You will need to paste it again before the next sync.",
    cookieHowSummary: "▸ How to get the cookie (copy it from the Network tab — recommended)",
    cookieStep1Before: "Open fflogs.com and ",
    cookieStep1Strong: "sign in",
    cookieStep2Before: "Go to your profile",
    cookieStep2After: "",
    cookieStep3Before: "Press F12 for DevTools → open the",
    cookieStep3After: "tab",
    cookieStep4Before: "",
    cookieStep4Strong: "Reload with F5",
    cookieStep4After: "→ click the first request in the list (the HTML document)",
    cookieStep5Before: "In the",
    cookieStep5Mid1: "tab on the right →",
    cookieStep5Mid2: "section →",
    cookieStep5After: "select the whole value on the right (a long string) and copy it",
    cookieStep6: "Paste it into the field below → Save → run “Link” right away",
    cookieNote1Before:
      "Cookie names may change with FFLogs' implementation, so rather than looking for a specific cookie, use the",
    cookieNote1Strong: "entire Cookie header",
    cookieNote1After: "as is.",
    cookieNote2Before: "The value is one line of text in the form",
    cookieNote2After: ". Remove any line breaks.",
    cookiePlaceholder: "name1=value1; name2=value2; ... (entire Cookie header)",
    toastCookieSaveFailed: (reason) => `Cookie save failed: ${reason}`,
    toastCookieSaved:
      "Cookie saved — it will be used on the next sync and then deleted automatically",
    cookieSave: "Save cookie",
    toastCookieDeleteFailed: (reason) => `Cookie delete failed: ${reason}`,
    toastCookieDeleted: "Cookie deleted",
    cookieDeleteNow: "Delete now",
    cronLabel: "Daily auto-sync (cron)",
    cronOn: "ON (runs daily at 04:00 JST, right after a Discord import adds videos, and right after Logs are registered on a date)",
    cronOff:
      "OFF — stops the 04:00 daily sync and the automatic sync right after Discord imports and Logs registration (FFLogs linking, pull import, analysis, notifications and the weekly summary do not run). To catch up by hand, press “Link FFLogs to videos”, then “Sync logs” on the practice log",
    linkTitleNeedSource:
      "Save an FFLogs display name or connect via OAuth first",
    linkTitle: "Link FFLogs reports to videos / past sessions automatically",
    linking: "Linking…",
    linkButton: "Link FFLogs to videos",
    dedupeTitle:
      "Cleans up days with more than one imported Logs entry (removes duplicates of the same report and auto rows that disagree with the same-day video)",
    deduping: "Cleaning up…",
    dedupeButton: "Clean up duplicate Logs",
    conflictsRemaining: (n) =>
      `⚠ ${n} ${plural(n, "day has", "days have")} conflicts that could not be resolved automatically — remove the unwanted URLs from the date's memo by hand`,
    conflictItem: (label, n) => `${label} — ${n} Logs`,
    conflictsMore: (n) => `and ${n} more ${plural(n, "day")}`,
    closeResultAria: "Close result",
    resultVideos: "Videos",
    resultSessions: "past sessions",
    resultLinkedSuffix: (reports) => `linked · reports ${reports}`,
    limitReachedTitle:
      "Reached the FFLogs v2 API pagination limit (25 pages × 25). Older reports beyond that may not have been fetched",
    limitReached: "Limit reached",
    bridgedBefore: "Filled",
    bridgedAfter: "videos from date-registered Logs",
    candidates: (videos, sessions) =>
      `Candidates: videos ${videos} / past sessions ${sessions}`,
    noMatchTitle: "⚠ Nothing matched — the date ranges may not overlap",
    queriedUsername: "Queried user name:",
    reportsRange: "Report range:",
    videosRange: "Unlinked video range:",
    sessionsRange: "Unlinked past-session range:",
    causeTitle: "Likely cause — FFLogs API limitations:",
    causePart1: "The FFLogs v2 API only returns reports set to",
    causeStrongPublic: "Public",
    causePart2: "(even with OAuth,",
    causeStrongPrivate: "Private",
    causeStrongUnlisted: "Unlisted",
    causePart3: "reports are not exposed by the API). If the report range",
    causeStrongOld: " skews toward old dates",
    causePart4:
      ", recent reports are most likely set to a visibility other than Public. Fallback fetching via session cookie (scrape) may also be blocked (403) now that FFLogs has tightened its bot protection —",
    causeStrongFix:
      "to fetch reliably, set the uploader's default visibility to Public",
    causePart5: ".",
    remedyTitle: "Remedies:",
    remedy1Strong: "Change the report to Public on fflogs.com",
    remedy1After: "→ run “Link FFLogs to videos” again",
    remedy2Strong: "Link by hand",
    remedy2Mid: "— click the date on the schedule and paste the report URL into the",
    remedy2Strong2: "FFLogs URL field",
    remedy2After: " at the bottom of the memo popover",
    remedy3Strong: "The display name / API key may belong to someone else",
    remedy3After:
      "— open “Diagnostics” below and check that “v2 currentUser” is the expected user",
    reportSamplesSummary: (n) => `Fetched reports (newest first, top ${n})`,
    untitledReport: "(untitled report)",
    diagSummary: "Diagnostics (v2 / HTML scrape results)",
    dateMismatchTitle: "Video date and report date differ",
    dateMatchTitle: "Matches the video date",
    detailsMore: (n) => `…and ${n} more`,
    errorPrefix: (reason) => `Error: ${reason}`,
  },
  fflogsDiagnostics: {
    empty: "(empty)",
    none: "(n/a)",
    ownerFilterPassed: " / passed owner-filter: ",
    ownersSample: "Top owners in v2 results:",
    htmlScrape: "HTML scrape: page1 size=",
    codesFound: " bytes / codes found=",
    reportsFetched: " / reports fetched=",
    cookieLabel: "Session Cookie:",
    yes: "set",
    no: "not set",
    cookieDeleted: "(scrape succeeded → deleted automatically)",
    cookieKept: "(kept because the scrape failed / did not run — used on the next sync too)",
    scrapeError: (err) => `HTML scrape error: ${err}`,
    skippedNoDate: "⚠ Skipped (no date in title):",
    countSuffix: "",
    skippedNoDateNote:
      "Since 1.9.9, videos without a raid date in the title are excluded from auto-matching (to prevent false matches). Set the FFLogs URL by hand from the video edit dialog.",
    titleDateLabel: "Title date extraction:",
    success: " ok ",
    failure: " / failed ",
    failureNote: "(failed = excluded from auto-matching)",
    missSampleSummary: (n) => `Titles where date extraction failed (top ${n})`,
    htmlSampleSummary: "HTML sample (around the first report code)",
    userFieldsSummary: (n) => `User type fields (introspect, ${n})`,
  },
  dangerZone: {
    title: "Data reset",
    clearLogsDescription:
      "Removes every FFLogs report URL linked to videos / past sessions (both automatic and manual links). Use it to reset past mislinks.",
    confirmClearTitle: "Clear all logs URLs?",
    confirmClearDescription:
      "Both automatic and manual links on videos / past sessions are affected.",
    toastClearFailed: (reason) => `Clear failed: ${reason}`,
    unknownReason: "unknown reason",
    toastCleared: (videos, sessions) =>
      `Cleared logs URLs on ${videos} ${plural(videos, "video")} / ${sessions} past ${plural(sessions, "session")}`,
    clearLogsTitle:
      "Remove all logs URLs at once (resets links made by mistake by the old v1 fallback)",
    clearing: "Clearing…",
    clearLogsButton: "Clear all logs URLs",
    initDescription:
      "Deletes all site data and resets it. Every content entry / video / guide / past schedule is erased (the next screen lets you choose whether to delete app settings and a few other items). This cannot be undone.",
    initButton: "Reset all data",
  },
  dataInit: {
    toastDone: (total) => `Data reset complete — ${total} ${plural(total, "row")} deleted in total`,
    toastFailed: (reason) => `Reset failed: ${reason}`,
    title: "Reset all data",
    description: "This cannot be undone. All content on the site will be deleted.",
    targetsLabel: "What gets deleted",
    target1:
      "Content and related data (videos / guides / macros / waymarks / recruitment posts / loot / mitigation sheets / BiS links / weekly clears)",
    target2: "Practice logs (FFLogs pull records / sync ledger / video offsets / analysis memos)",
    target3: "Past schedules / date memos / tags",
    optionsLabel: "Optional",
    optionSettings: "Also delete app settings",
    optionSettingsHint:
      "Removes the schedule URL / FFLogs username / Discord channel ID, as well as the schedule mode and notification toggles. Uncheck to keep the settings as they are.",
    optionLogExtras: "Also delete excluded reports and attendance matching",
    optionLogExtrasHint:
      "If excluded reports are deleted, those reports come back on the next sync. If attendance matching (the record of who actually showed up) is deleted, past entries disappear from the attendance history.",
    summarySettingsDelete: "App settings: delete",
    summarySettingsKeep: "App settings: keep",
    summaryLogExtrasDelete: "Excluded reports and attendance matching: delete",
    summaryLogExtrasKeep: "Excluded reports and attendance matching: keep",
    keepNote:
      "Credentials, FFLogs OAuth tokens, and the self-hosted schedule (events, members, attendance) are kept.",
    finalQuestion: "Really reset all data?",
    typeBefore: "To proceed, type",
    typeAfter: "in the field below.",
    inputLabel: "Confirmation",
    next: "Next",
    running: "Running…",
    execute: "Run reset",
  },
  changelogFooter: {
    loadFailed: "Failed to load",
    toggleTitle: "Show / hide release notes",
    hideChangelog: "Hide release notes",
    showChangelog: "Release notes",
    githubTitle: "Open the GitHub repository in a new tab",
    lodestoneTitle: "Open FFXIV Lodestone (official) in a new tab",
    signInTitle: "Sign in with Discord",
    confirmSignOutTitle: "Sign out?",
    signOut: "Sign out",
    heading: "Release Notes",
    noRecords: "No entries",
    loadArchive: "↓ Show older release notes",
    commitLogTitle: "Older commit history is on GitHub",
    commitLog: "↗ View the commit log on GitHub",
  },
  cronStatus: {
    title: "Automation",
    description:
      "The last run and result of each daily / hourly automated job. Check here whether a job keeps failing or has stopped running (runs are recorded from the release that added this).",
    job: (job) =>
      job === "import-discord"
        ? "Discord import"
        : job === "fflogs-sync"
          ? "FFLogs sync"
          : job === "snapshot-schedule"
            ? "Schedule snapshot"
            : job === "attendance-reminder"
              ? "Attendance reminder"
              : "Session confirmed notice",
    schedule: (job) =>
      job === "import-discord"
        ? "Daily 01:00 JST"
        : job === "fflogs-sync"
          ? "Daily 04:00 JST"
          : job === "snapshot-schedule"
            ? "Daily 21:50 JST"
            : "Hourly",
    never: "No runs recorded yet",
    lastRun: (at) => `Last run ${at}`,
    outcome: (o) =>
      o === "ok"
        ? "Succeeded"
        : o === "partial"
          ? "Partly done (rest next run)"
          : o === "skipped"
            ? "Nothing to do"
            : "Failed",
    lastError: (at, reason) => `Last failure ${at}${reason ? ` — ${reason}` : ""}`,
    consecutive: (n) => `Failed ${n} ${plural(n, "time")} in a row`,
    stale:
      "It has not run within its expected interval. The caller (Vercel Cron / pg_cron) may have stopped.",
    alertLabel: "Notify Discord on failure",
    alertHint:
      "Posts once, to the same channel as the Discord notifications, when a job starts failing. It does not repeat while the same failure continues.",
    alertNoChannel:
      "The Discord notification channel is not set, so nothing will be posted even when this is on.",
    toastAlertOn: "Failure notifications turned on",
    toastAlertOff: "Failure notifications turned off",
    badgeError: (n) => `${n} failing`,
    badgeStale: (n) => `${n} stopped?`,
    badgeDisabled: (n) => `${n} turned off`,
    disabledBySetting:
      "Turned off in settings (“Daily auto-sync (cron)” under FFLogs integration is OFF). FFLogs linking, pull import, analysis, notifications and the weekly summary do not run.",
    badgeOk: "OK",
    badgeEmpty: "No records",
    authRefused: (at, kind) =>
      kind === "not-configured"
        ? `A call at ${at} was not accepted. CRON_SECRET is not set on the server.`
        : `A call at ${at} was refused because its secret (CRON_SECRET) did not match. Check that the caller (Vercel environment variable / Supabase vault) holds the same value as the server. An outside attempt also shows up here. This line goes away after the next accepted run.`,
    loadFailed: "Could not load. Press Reload to try again.",
    reload: "Reload",
  },
  clientErrors: {
    title: "Screen errors",
    description:
      "When the error screen appears, the page, the error and the pages opened just before it are kept here. Newest first, up to 30 entries, removed after 30 days. Who saw the error is not recorded.",
    badgeCount: (n) => `${n} ${plural(n, "entry", "entries")}`,
    badgeEmpty: "No records",
    empty: "Nothing recorded.",
    trail: (steps) => `Navigation before it: ${steps}`,
    build: (client, server) => `Page build ${client} / server build ${server}`,
    skewed:
      "The page and the server were on different builds (the page may have been left open since before an update).",
    stack: "Show stack",
    loadFailed: "Could not load. Press Reload to try again.",
    reload: "Reload",
    copy: "Copy all",
    clear: "Clear records",
    toastCopied: "Copied",
    toastCopyFailed: "Could not copy",
    toastCleared: "Records cleared",
    clearConfirmTitle: "Clear the screen error records?",
    clearConfirmDescription: (n) =>
      `This removes ${n} ${plural(n, "record")}. It cannot be undone.`,
    clearConfirmButton: "Clear",
  },
  externalIntegrations: {
    title: "External integrations",
    description:
      "Issue and manage API keys that let external services (AI agents, your own tools, and so on) read portal data. Keys are read-only by default; writing (adding memos, sending analysis memos, and so on) is only possible for keys where you explicitly enable it. Issue one key per service and revoke it when it is no longer needed. A key works only while the person who issued it is an admin of the Discord server, and it only returns content that person can see on screen.",
    badgeCount: (n) => `${n} active`,
    badgeEmpty: "No keys",
    loadFailed: "Could not load. Press Reload to try again.",
    reload: "Reload",
    empty: "No usable keys. Use the form below to issue one.",
    endedTitle: (n) => `Keys no longer in use (${n})`,
    endedHint:
      "Revoked and expired keys. They no longer work and are kept so you can check when each one was last used.",
    labelFallback: "(unnamed)",
    statusActive: "Active",
    statusRevoked: "Revoked",
    statusExpired: "Expired",
    statusOwnerStopped: "Stopped (issuer is no longer an admin)",
    owner: (name) => `Issued by ${name}`,
    ownerSelf: "you",
    ownerIdOnly: (id) => `Discord ID ${id}`,
    createdAt: (at) => `Created ${at}`,
    lastUsedAt: (at) => `Last used ${at}`,
    lastUsedNever: "Never used",
    expiresAt: (at) => `Expires ${at}`,
    expiresNever: "No expiry",
    revoke: "Revoke",
    revokeConfirmTitle: "Revoke this API key?",
    revokeConfirmDescription: (label, prefix) =>
      `This revokes “${label}” (${prefix}…). Any integration using this key stops immediately. This cannot be undone.`,
    revokeConfirmButton: "Revoke",
    toastRevoked: "Key revoked",
    toastRevokeFailed: (reason) => `Could not revoke: ${reason}`,
    revokeNotConfirmed: "could not confirm that the key was revoked",
    approvalTitle: "Publishing AI analysis",
    approvalLabel: (mode) =>
      mode === "auto" ? "Publish automatically on arrival" : "Publish after an admin approves",
    approvalHint: (mode) =>
      mode === "auto"
        ? "Memos that contain member names, memos for a day or week whose memo was rejected, withdrawn or deleted before, and memos that would replace text an admin edited are not published and wait for approval. If the member list is empty, names cannot be checked, so every memo waits."
        : "Members see nothing until an admin approves the memo on the practice log screen.",
    approvalNote: "Switching does not publish memos that are already waiting for approval.",
    approvalSaved: "Changed how AI analysis is published",
    issueTitle: "Issue a new key",
    labelField: "Service name",
    labelPlaceholder: "e.g. Muse / my dashboard",
    scopesField: "What it can access",
    scopePractice: "Practice logs and progress (read:practice)",
    scopeSchedule: "Schedule and attendance (read:schedule)",
    scopeMitigation: "Mitigation sheets (read:mitigation)",
    scopeLoot: "Loot history (read:loot)",
    scopeVideos: "Video collection (read:videos)",
    scopeDocs: "Strategy docs and memos (read:docs)",
    scopeWriteMemo: "Write memos (write:memo)",
    scopeWriteMemoWarning:
      "Warning: this is a write permission. A service holding this key can add date memos, as your own memos, to sessions in the schedule (it cannot edit or delete them, and the same limits as the screen apply). Only grant it to services you trust.",
    scopeWriteVideos: "Write video tags (write:videos)",
    scopeWriteVideosWarning:
      "Warning: this is a write permission. A service holding this key can add and remove tags on videos in the collection. Only grant it to services you trust.",
    scopeWriteAnalysis: "Send analysis memos (write:analysis)",
    scopeWriteAnalysisWarning:
      "Warning: this is a write permission. A service holding this key can send analysis memos to the practice log. “Publishing AI analysis” above decides whether members see them on arrival or after an admin approves them. Add read:docs as well if the service should read published memos.",
    scopeWriteAnalysisTaken:
      "Another active key can already write analysis memos. If two AIs share this permission, one can replace the other's published memo. When reissuing, revoke the old key and keep the same service name (so existing drafts can still be updated).",
    expiryField: "Expiry date (optional)",
    expiryHint: "Leave empty for no expiry. The key stays valid through the end of the chosen day.",
    issue: "Issue key",
    toastIssued: "Key issued",
    toastIssueFailed: (reason) => `Could not issue: ${reason}`,
    scopeRequired: "Choose at least one scope.",
    issuedTitle: "Your new key (shown only here)",
    issuedWarning:
      "This key cannot be shown again. Copy it now and put it in the service's secure storage. Once you close this, it is gone.",
    copy: "Copy",
    toastCopied: "Key copied",
    toastCopyFailed: "Could not copy. Select the text and copy it manually.",
    dismissIssued: "Copied, close",
    howToTitle: "How to connect",
    howToRest:
      "REST: call GET /api/v1/* with Authorization: Bearer <key> (categories / practice-sessions / progress-summary / schedule / mitigation / loot / videos / docs / memos / analysis-memos). Keys with write:memo can add date memos via POST /api/v1/memos, keys with write:videos can add and remove video tags via POST / DELETE /api/v1/videos/tags, and keys with write:analysis can send analysis memos via POST /api/v1/analysis-memos.",
    howToMcp:
      "MCP: connect to /api/mcp (Streamable HTTP) with the same Bearer key. Available tools depend on the key's scopes.",
    howToDocs:
      "Full details are in docs/muse-integration.md in the repository. Services other than Muse, and your own scripts, can connect with the same key scheme.",
  },
};
