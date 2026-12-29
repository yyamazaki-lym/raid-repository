import { plural } from "../plural";
import type { DeepWiden } from "../widen";

/**
 * UI 文言の辞書 (2026-09-06、第 1 段)。
 *
 * 日本語 (`ja`) を正とし、`en` は同じ形 (`Messages` 型) を満たすことを
 * コンパイラに保証させる。キーは画面単位に寄せる (login / denied / header /
 * nav / schedule / settings)。数や名前を埋め込むものは関数にする。
 *
 * 追加するときは ja に書いてから en を足す (en が欠けると型エラーになる)。
 *
 * 2026-09-07: 画面数が増えたので辞書を分割した。このファイルは第 1〜2 段
 * (ログイン / ヘッダー / スケジュール周辺)。設定ダイアログは `./settings.ts`、
 * 各コンテンツタブ (軽減表 / ロット / 攻略 / 動画 / 練習ログ) は
 * `./content.ts`、練習ログ / サブタブ / カテゴリ一覧は `./logs.ts`。
 * `../messages.ts` が 4 つを合成して `Messages` にする。セクション名は
 * 4 ファイルで重複させない (合成時に後勝ちで潰れる)。
 */
export const ja = {
  common: {
    appName: "RAID REPOSITORY",
    cancel: "キャンセル",
    save: "保存",
    saving: "保存中…",
    settings: "設定",
    language: "表示言語",
    reorderFailed: "並び替えの保存に失敗しました",
    // 並べ替えのキーボード操作の説明と、読み上げへの知らせ (2026-12-10 監査 RI-2)。
    reorderInstructions:
      "スペースキーか Enter キーで掴み、矢印キーで動かします。もう一度スペースキーか Enter キーで置き、Esc キーで取り消します。",
    reorderPickedUp: (pos: number, total: number) =>
      `${total} 件中 ${pos} 番目を掴みました`,
    reorderMoved: (pos: number, total: number) =>
      `${total} 件中 ${pos} 番目へ動かしました`,
    reorderDropped: (pos: number, total: number) =>
      `${total} 件中 ${pos} 番目に置きました`,
    reorderCancelled: "並べ替えを取り消しました",
    // つかむ所の役割の読み (aria-roledescription)。「ボタン」の代わりに読まれる。
    reorderHandleRole: "並べ替えボタン",
    // 第 2 段 (スケジュール画面の popover / dialog 群)
    add: "追加",
    delete: "削除",
    close: "閉じる",
    edit: "編集",
    clear: "クリア",
    open: "開く",
    openInNewTab: "新タブで開く",
    loading: "読み込み中…",
  },
  app: {
    description:
      "FF14レイド固定向けポータル — スケジュール、ロット管理、軽減表、攻略情報を一箇所に。",
    pageErrorText: "ページの描画でエラーが発生しました。リトライしてください。",
    pageErrorTitle: "ページを表示できませんでした",
    retry: "もう一度読み込む",
    // 2026-12-22: 404 のページ (存在しない URL・無効にしたタブ)。
    notFoundTitle: "ページが見つかりません",
    notFoundText:
      "URL が違うか、このページは使われなくなりました。下のリンクから戻れます。",
    notFoundHome: "スケジュールへ",
    notFoundContents: "コンテンツの一覧へ",
    categoriesLoadingAria: "コンテンツ一覧を読み込み中",
    editFrameDescription: "編集後はそのままダイアログを閉じればスケジュールに戻れます",
    editFrameNewTabTitle: "埋め込みが表示されない場合は新しいタブで開いてください",
    editFrameNewTab: "新しいタブ",
    editFrameNoUrl: "URL が設定されていません",
  },
  login: {
    title: "ログイン",
    kicker: "FFXIV STATIC PORTAL",
    taglineLine1: "スケジュール・軽減表・ロット・攻略・",
    taglineLine2: "動画・練習ログを、固定の 8 人で 1 か所に。",
    memberOnlyLine1: "このポータルは Discord サーバーのメンバー限定です。",
    memberOnlyLine2: "参加済みの Discord アカウントでログインしてください。",
    featuresAria: "ポータルに含まれる機能",
    features: {
      schedule: "スケジュール",
      mitigation: "軽減表",
      loot: "ロット",
      guide: "攻略",
      video: "動画",
      logs: "練習ログ",
    },
    button: "Discord でログイン",
    buttonBusy: "Discord へ移動中…",
    errorMissingCode: "認可コードが届きませんでした。もう一度お試しください。",
    errorExchangeFailed: "Supabase とのセッション交換に失敗しました。",
    // 2026-10-07 セキュリティ精査: 知らないコードを画面に出さない (URL に任意の文を
    // 入れて案内文に見せかけられた)。
    errorGeneric: "ログインできませんでした。もう一度お試しください。",
  },
  denied: {
    title: "アクセス権がありません",
    notAdminLine1: "この操作は管理者ロールを持つメンバー限定。",
    notAdminLine2: "サーバー管理者に管理者ロール付与を依頼してください。",
    missingRoleLine1: "このコンテンツは特定の Discord ロールを持つメンバー限定。",
    missingRoleLine2: "サーバー管理者にロール付与を依頼してください。",
    notMemberLine1: "このポータルは指定 Discord サーバーのメンバー限定です。",
    notMemberLine2: "対象サーバーに参加してから、もう一度ログインしてください。",
    backToSchedule: "スケジュールへ戻る",
    loginAsOther: "別アカでログイン",
    backToLogin: "ログインに戻る",
  },
  header: {
    homeAria: "Raid Repository ホーム",
    onlineAria: (n: number) => `オンライン ${n} 人`,
    onlineTitle: (n: number) => `現在 ${n} 人がオンライン`,
    deployTitle:
      "デプロイ識別色: 当日の最新コミットから派生 (7 色サイクル)。日付が変わったら default の cyan にリセット",
    themeAria: "テーマを切り替え",
    // L-9 (2026-09-09): /me はコマンドパレットからしか行けず、
    // 存在に気付けなかった。ヘッダーに常時見える導線を置く。
    myPageAria: "自分のページ",
  },
  // 2026-09-09: ロール名は設定辞書 (`nativeMembers.roleNames`) にしか
  // 無かったが、軽減表と /me という**常時読み込みの画面**からも使う。
  // 設定辞書は設定ダイアログの lazy chunk に移したので、共有の 3 語は
  // こちらに置く (`messages.ts` の docstring 参照)。
  roles: { tank: "タンク", healer: "ヒーラー", dps: "DPS" },
  nav: {
    mainAria: "メインナビゲーション",
    subAria: "コンテンツ内ナビゲーション",
    schedule: "スケジュール",
  },
  /** 日付メモの重要度 (UI-3、2026-09-07)。 */
  memoSeverity: {
    labels: {
      major: "要対応",
      medium: "注意",
      minor: "参考",
      none: "なし",
    },
    title: (label: string): string => `重要度: ${label}`,
    pickerAria: "重要度を選ぶ",
    hideMinor: (n: number): string => `参考 ${n} 件を隠す`,
    showMinor: (n: number): string => `参考 ${n} 件を表示`,
  },
  /** 行ごとの出欠サマリー (UI-9、2026-09-07)。 */
  attendanceSummary: {
    chip: (available: number, required: number): string =>
      `${available}/${required}`,
    unanswered: (n: number): string => `未回答 ${n}`,
    partial: (n: number): string => `時間帯つき参加可 ${n}`,
    unansweredNames: (names: string): string => `未回答: ${names}`,
    other: (n: number): string => `その他 ${n}`,
  },
  schedule: {
    nextLabel: "次回開催日",
    fetchFailed: "取得失敗",
    reasonNoUrl: "NEXT_PUBLIC_SCHEDULE_URL が未設定です",
    reasonFetchFailed: "スケジュールサイトに接続できませんでした",
    reasonParseFailed: "ページ構造の解析に失敗しました",
    undecided: "未確定",
    undecidedSub: "「日程確定」マークが付いた予定が見つかりませんでした",
    decided: "確定",
    decidedAria: "日程確定",
    inSession: "挑戦中",
    today: "本日",
    tomorrow: "明日",
    inDays: (n: number) => `あと ${n} 日`,
    calendarAria: "この予定を Google カレンダーに追加",
    calendarTitle: "Google カレンダーに追加",
    calendarEventTitle: (rawDate: string) => `固定活動 ${rawDate}`,
    countdownTitle: "開始までの残り時間 (30 秒ごとに更新)",
    // 予定表
    listFetchFailed: "スケジュール取得失敗",
    listReasonNoUrl: "NEXT_PUBLIC_SCHEDULE_URL が設定されていません。",
    listReasonFetchFailed: "スケジュールサイトに接続できませんでした。",
    listReasonParseFailed: "ページ構造の解析に失敗しました。",
    emptyTitle: "予定なし",
    emptyDescription: "表示できる予定が見つかりませんでした。",
    colDate: "日程",
    noUpcoming: "今後の予定はありません",
    pastTableScrollHint: "表は横にスクロールできます →",
    pastDetailSub: "· 詳細ログ (出欠表)",
    countAll: (n: number) => `${n} 件`,
    countRecent: (recent: number, all: number) => `直近 ${recent} 件 / 全 ${all} 件`,
    foldOlder: "2 ヶ月以上前を畳む",
    unfoldOlder: (n: number) => `2 ヶ月以上前を表示 (${n} 件)`,
    decidedTitleScroll: (date: string) => `日程確定 — クリックで ${date} の行までスクロール`,
    undecidedTitleScroll: (date: string) => `未確定 — クリックで ${date} の行までスクロール`,
    openSourceRowAria: (date: string) => `スケジュール元サイトの ${date} の行を開く`,
    scheduleRowDialogTitle: (date: string) => `スケジュール (${date} の行へ移動)`,
    editAttendanceDialog: (name: string) => `${name} の出欠を編集`,
    editAttendanceTitle: (name: string) => `${name} の出欠をその場で編集`,
    editAttendanceDialogIncluding: (name: string, date: string) =>
      `${name} の出欠を編集 (${date} を含む)`,
    editAttendanceTitleIncluding: (name: string, date: string) =>
      `${name} の出欠をその場で編集 (${date} を含む全日程)`,
    commentEdit: (name: string) => `${name} のコメントを編集`,
    commentView: (name: string) => `${name} のコメントを表示`,
    // ページ上部のトグル
    pastSimpleShow: "過去の活動 (簡易)",
    pastSimpleHide: "過去の活動 (簡易) を隠す",
    pastSimpleTitleOn: "過去の活動 (簡易) — 表示中",
    pastSimpleTitleOff: "過去の活動 (簡易) — 直近の日付チップ",
    pastDetailShow: "過去の活動 (詳細)",
    pastDetailHide: "過去の活動 (詳細) を隠す",
    pastDetailTitleOn: "過去の活動 (詳細) — 表示中",
    pastDetailTitleOff: "過去の活動 (詳細) — 出席者付きの全件表",
    openSource: "元サイトを開く",
    // UI-10 (2026-09-08): スマホのアジェンダ表示。
    agendaMine: "自分",
  },
  settings: {
    aria: "設定",
    description: "この設定は固定の全員に共有されます",
    readOnlyNotice:
      "スケジュール / FFLogs / DB 編集系の設定は ADMIN ロールを持つユーザーのみ操作できます。閲覧専用モードで表示中です。",
    languageTitle: "表示言語",
    languageDescription:
      "この端末 (ブラウザ) だけの設定です。ログイン画面・ヘッダー・スケジュール画面が切り替わります (他の画面は順次対応)。",
    languageSwitchAria: "表示言語を切り替え",
  },
  // ---- 第 2 段 (2026-09-06): スケジュール画面の popover / dialog / 凡例 ----
  attendance: {
    // 2026-12-09 監査 RI-10: 今の回答 (記号と意味) も名前に入れる。aria-label は
    // ボタンの中身 (記号) を上書きするので、入れないと今の回答が読まれない。
    editAria: (name: string, date: string, hint: string | null, current: string) =>
      `${name} ${date} の出欠を編集 (現在: ${current})` + (hint ? ` (予定 ${hint})` : ""),
    editTitle: (name: string, hint: string | null) =>
      `出欠を編集 (${name})` + (hint ? ` — ${hint}` : ""),
    statusLabel: "参加状況 (クリックで即保存)",
    unanswered: "未回答",
    timesLabel: "遅刻 / 早退の予定 (任意)",
    arrive: "到着",
    leave: "早退",
    arriveAria: "到着予定 (遅刻する場合)",
    leaveAria: "早退予定",
    clearTimes: "消す",
    timesHintEnabled:
      "入力後に欄の外を押すと保存されます。確定通知の名前の横に出ます。",
    timesHintDisabled: "先に参加状況 (○ / △ / ⏰ など) を選ぶと入力できます。",
    commentHint: "コメントは表ヘッダーの自分の名前をクリックして編集できます。",
    errArriveFormat: "到着予定は HH:MM で入力してください",
    errLeaveFormat: "早退予定は HH:MM で入力してください",
    toastReset: (date: string) => `${date} の出欠を未回答に戻しました`,
    toastSaved: (date: string, symbol: string) =>
      `${date} の出欠を「${symbol}」に保存しました`,
    toastTimesSaved: (date: string, hint: string) =>
      `${date} の予定時刻を「${hint}」に保存しました`,
    toastTimesCleared: (date: string) => `${date} の予定時刻を消しました`,
  },
  candidateDate: {
    trigger: "候補日を追加",
    title: "候補日を追加",
    description: "スケジュールに新しい候補日を登録します",
    dateLabel: "日付",
    timeLabel: "時刻",
    startAria: "開始時刻",
    endAria: "終了時刻",
    timeHelpPrefix: "JST 基準。深夜またぎ (例: ",
    timeHelpSuffix: ") も登録できます。",
    noteLabel: "備考（任意）",
    notePlaceholder: "例: アルカディア LH4 練習",
    submit: "追加",
    errDateRequired: "日付を入力してください",
    errDateFormat: "日付の形式が正しくありません",
    errTimeFormat: "時刻は HH:MM 形式で入力してください",
    errSameTime: "開始時刻と終了時刻が同じです",
    toastAdded: (rawDate: string) => `候補日「${rawDate}」を追加しました`,
    // W-15 (2026-09-08): 期間 + 曜日で一括生成。
    modeAria: "追加のしかた",
    modeSingle: "1 日だけ",
    modeRepeat: "繰り返し",
    rangeLabel: "期間",
    rangeFromAria: "開始日",
    rangeToAria: "終了日",
    dowLabel: "曜日",
    dowHelp: "設定画面の「定期枠」で選んだ曜日が最初から入ります。既にある日付は飛ばすので、期間を重ねて実行しても増えません。",
    previewCount: (n: number) => `${n} 件を作成します`,
    previewTruncated: (max: number) => ` (上限 ${max} 件で打ち切り)`,
    submitBulk: (n: number) => `${n} 件を追加`,
    errRangeRequired: "期間を入力してください",
    errDowRequired: "曜日を 1 つ以上選んでください",
    errNoMatch: "その期間に該当する曜日がありません",
    toastBulk: (created: number, skipped: number) =>
      skipped > 0
        ? `候補日 ${created} 件を追加しました (既にある ${skipped} 件はそのまま)`
        : `候補日 ${created} 件を追加しました`,
    toastTruncated: (max: number) => ` / 上限 ${max} 件で打ち切りました`,
  },
  // W-15 (2026-09-08): 定期枠から外れた日の印。
  frameBadge: {
    extra: "臨時",
    extraTitle: "定期枠に無い曜日の候補日です",
    timeOverride: "今回だけ",
    timeOverrideTitle: "定期枠の曜日ですが、この日だけ時刻を変えています",
  },
  /** L-8 (2026-09-08): 本人のジョブ設定 (軽減表タブと /me)。 */
  myJob: {
    label: "自分のジョブ",
    unset: "未設定",
    roleIs: (role: string): string => `ロール: ${role}`,
    saved: "保存しました",
    notRegistered:
      "メンバー一覧にあなたの行がないため保存できません。幹部に追加を依頼してください。",
    hint: "ジョブを設定すると、軽減表を「自分のロール」「自分の担当だけ」に絞れます。",
    // L-10 (2026-09-09): 複数指定 + コンテンツごとの上書き。
    rolesAre: (roles: string): string => `ロール: ${roles}`,
    add: "ジョブを追加",
    // 2026-12-14 (監査 RI-11): キーボードで選んだだけでは追加しない。
    addChosen: (job: string): string => `${job} を追加`,
    addChosenHint: "Enter で追加、Esc で取り消します。",
    remove: (job: string): string => `${job} を外す`,
    none: "未設定",
    scopeDefault: "既定 (すべてのコンテンツ)",
    scopeCategory: (name: string): string => `${name} だけ`,
    scopeLabel: "どこで使うジョブか",
    perCategoryTitle: "コンテンツごとの上書き",
    perCategoryEmpty:
      "上書きはありません。どのコンテンツでも既定のジョブを使います。",
    addOverride: "上書きするコンテンツを選ぶ",
    usingDefault: "既定のジョブを使用中",
    overrideActive: "このコンテンツだけの設定",
    clearOverride: "上書きを消して既定に戻す",
    clearOverrideFailed: (reason: string) => `上書きを消せませんでした: ${reason}`,
    multiHint:
      "複数選べます。層ごとにジョブを変える場合は、そのコンテンツだけの上書きを足してください (上書きがあるコンテンツでは既定は使いません)。",
  },
  // B-5 (2026-09-08): 個人ページ /me。
  mePage: {
    title: "自分のページ",
    // L-9 (2026-09-09): 何のページなのかを最初に言う。実機報告
    // 「どのように使うのかも分かりにくい」への対応。
    lead:
      "あなた専用のページです。ここで設定したジョブは軽減表の絞り込みに使われます。表示される内容はすべてあなたの行だけで、ほかの人のものは出ません。",
    profileTitle: "自分の情報",
    name: "表示名",
    role: "ロール",
    logName: "ログ名",
    unset: "未設定",
    sameAsName: "表示名と同じ (未設定)",
    roleNames: { tank: "タンク", healer: "ヒーラー", dps: "DPS" },
    notRegistered:
      "メンバー一覧にあなたの行がありません。設定のメンバー一覧に Discord ID を登録すると、出席や BiS の残りがここに出ます。",
    bisTitle: "残り BiS",
    bisLead:
      "攻略情報タブの「最適装備 (BiS)」で所有者があなたになっているものを集めています。数字は 取得済 / 全部位。",
    bisEmpty:
      "あなたの BiS が見つかりません。攻略情報タブの「最適装備 (BiS)」に、所有者をあなたの表示名にして登録すると出ます。",
    bisRemaining: (slots: string): string => `残り: ${slots}`,
    onboardingTitle: "学習パス",
    onboardingLead:
      "コンテンツごとのチェックリストの進み具合。コンテンツ名を押すとその攻略情報タブへ移動します。",
    onboardingEmpty:
      "まだチェックがありません。コンテンツの攻略情報タブに順序付きのチェックリストがあります。",
    onboardingNext: (step: string): string => `次: ${step}`,
    mitigationHint:
      "自分の担当軽減は、各コンテンツの軽減表タブでカード表示にして「自分のロール」または「自分の担当だけ」に絞ると見られます (シートが正なのでここには集めていません)。",
  },
  // UI-8 (2026-09-08): コマンドパレット。
  commandPalette: {
    trigger: "コマンドパレット (Ctrl+K / ⌘K)",
    title: "コマンドパレット",
    placeholder: "コンテンツ名や設定の名前で検索…",
    empty: "一致する項目がありません",
    results: "候補",
    groupJump: "ジャンプ",
    groupSettings: "設定",
    contents: "コンテンツ一覧",
    openSettings: "設定",
    sections: {
      members: "メンバー一覧",
      discordNotify: "Discord 通知",
      attendanceReminder: "出欠の催促",
      choiceValues: "出欠の凡例",
      cancelledSessions: "中止した候補日",
      fflogsSync: "FFLogs 連携",
      logsNotify: "練習ログの通知",
      // 2026-12-18: 設定の節の見出し (`settings.ts` の `lootWindow.title`) と同じにした (前は「消化」が無かった)。
      // 11 個とも節の見出しと同じであることを `scripts/check-i18n-settings-dict.mjs` が確かめる。
      lootWindow: "週制限の消化ウィンドウ",
      pastSessions: "過去の活動",
      maintenance: "メンテナンス日程",
      dangerZone: "データの初期化",
    },
  },
  // W-19 (2026-09-08): 出席サマリー (ログとの突合)。
  // ⚠ `attendanceSummary` は行の内訳チップ (UI-9) が既に使っているので別名。
  attendanceHistory: {
    trigger: "出席サマリー (ログとの突合)",
    title: "出席サマリー",
    descriptionLoading: "ログと回答を突き合わせています…",
    // 第 3 引数は「ログが無い日 + 参加者を紐づけられなかった日」の合計。
    // どちらも理由は違うが「突合できなかった」で括るのが正確
    // (内訳は下の unmatchedNote / emptyUnmatched で出す)。
    description: (days: number, sessions: number, skipped: number): string =>
      skipped > 0
        ? `直近 ${days} 日 / 突合できた活動日 ${sessions} 日 (突合できなかった ${skipped} 日は除外)`
        : `直近 ${days} 日 / 突合できた活動日 ${sessions} 日`,
    selfOnlyNote:
      "あなたの分だけを表示しています (全員の集計は幹部のみが見られます)。",
    emptyNoLog:
      "ログのある活動日がまだありません。練習ログを取り込むと、ここに回答との突合が出ます。",
    emptyUnmatched: (n: number): string =>
      `pull はあるのに参加者を 1 人も紐づけられなかった活動日が ${n} 日あります (突合結果が 0 件)。「全員休んだ」ではなく突合が効いていない状態です — 設定のメンバー一覧で「ログ名」を入れてから、ログを取り直してください (幹部はこの画面の「取り直す」から)。`,
    unmatchedNote: (n: number): string =>
      `参加者を紐づけられなかった ${n} 日は集計から外しています (「全員不在」にしないため)。`,
    emptyNoMember:
      "あなたのメンバー行が見つかりませんでした (設定のメンバー一覧に Discord ID が登録されていない可能性があります)。",
    colMember: "メンバー",
    colSaidYes: "参加と回答",
    colAttended: "実際に参加",
    colMismatch: "ズレ",
    mismatchHeading: "回答とのズレ (新しい順)",
    mismatchNote:
      "ログに映っていたかだけを見ています。別アカウントでの参加や、ログ担当が録り忘れた日はズレとして出ます。",
    excludedNote: (n: number): string =>
      `有志練習 / 中止の ${n} 日は集計から外しています。`,
    // L-18 (2026-09-09): 同期式で回答のスナップショットが無い日。
    noAttendanceDataNote: (n: number): string =>
      `${n} 日は出欠の記録が残っていないため集計から外しています (Discord の投稿だけから作られた日)。`,
    kindAbsentThoughYes: "参加と回答したが不在",
    kindPartialThoughYes: (pulls: number, dayPulls: number): string =>
      `参加と回答したが一部のみ (${pulls}/${dayPulls} pull)`,
    kindPresentThoughNo: "不可と回答したが参加",
    kindPresentThoughOther: "未定 / 未回答だが参加",
    // 2026-10-06: 突合できなかった日のレポートを取り直す (幹部のみ)。
    refetchButton: "突合できなかった日のログを取り直す",
    refetchHint:
      "メンバーの「ログ名」を入れた後に押してください。直近 90 日で、まだ誰にも紐づいていないレポートを新しい順に最大 25 件取り直します (1〜2 分かかります)。",
    refetchRunning: "取り直しています…",
    refetchDone: (requested: number, matched: number): string =>
      `${requested} 件のレポートを取り直し、出席を ${matched} 件紐づけました`,
    refetchRemaining: (n: number): string =>
      ` (残り ${n} 件 — もう一度押すと続きを取り直します)`,
    refetchNothing:
      "取り直すレポートはありません (30 分以内に取り直したレポートは選びません)",
    refetchStalled: (n: number): string =>
      `FFLogs の取得枠か時間が足りず、今回は取り直せませんでした (残り ${n} 件 — 時間をおいてもう一度押してください)`,
    refetchFailedSuffix: (n: number): string =>
      ` / 取り直せなかったレポート ${n} 件 (理由はボタンの下)`,
    refetchFailuresTitle: (n: number): string =>
      `取り直せなかったレポート (${n} 件)`,
    // 2026-10-06: 紐づいている日も含めて取り直す (一部の人のログ名を後から入れたとき)。
    refetchAllButton: "紐づいている日も含めて取り直す",
    refetchAllHint:
      "一部のメンバーの「ログ名」を後から入れたときに押してください。直近 90 日のレポートを新しい順に最大 25 件取り直し、その人の古い日も数え直します (30 分以内に取り直したものは飛ばすので、押すたびに続きを取ります)。",
  },
  // W-18 (2026-09-08): 有志練習 (任意参加) の印。
  optionalBadge: {
    label: "有志",
    title: "有志練習 (任意参加)。催促と出席の集計から外れます",
  },
  // W-15 (2026-09-08): 定期枠。
  nativeRecurring: {
    // 2026-12-18: 設定の節の見出し (前は「Recurring Slot」を直書き)。
    title: "定期枠",
    description:
      "毎週どの曜日に活動するかを決めておくと、候補日の自動追加がその曜日だけになります。曜日を 1 つも選ばなければ従来どおり当月の全日付が候補になります。",
    dowAria: "定期枠の曜日",
    currentEvery: (dows: string) => `いまの定期枠: 毎週 ${dows}`,
    currentNone: "いまの定期枠: なし (当月の全日付が候補)",
    keepsExisting:
      "保存しても既にある候補日は消えません (その日の出欠やメモを巻き添えにしないため)。要らない日は「確定」列から中止にしてください。",
    toastSaved: (dows: string) => `定期枠を「毎週 ${dows}」にしました`,
    toastCleared: "定期枠を解除しました (当月の全日付が候補になります)",
  },
  sessionTime: {
    ariaLabel: (date: string, current: string) =>
      `${date} の時刻を編集 (現在: ${current})`,
    currentOverride: (start: string, end: string) => `${start}〜${end} (override)`,
    currentDefault: (start: string, end: string) => `${start}〜${end} (既定)`,
    titleOverride: "個別時刻 (クリックで編集)",
    titleDefault: "既定時刻 (クリックで個別変更)",
    header: (date: string) => `${date} の時刻`,
    rangeLabel: "開始 / 終了",
    defaultPrefix: "既定 (admin で変更):",
    overrideNote: "(現在この日は個別 override)",
    noteLabel: "備考",
    notePlaceholder: "例: アルカディア LH4 練習",
    optionalLabel: "有志練習 (任意参加)",
    optionalHint:
      "この日を「参加できる人だけ」にします。自動確定・未回答の催促・出席の集計から外れます。",
    changedOptionalOn: "有志練習に変更",
    changedOptionalOff: "有志練習を解除",
    resetTitle: "この日の時刻を既定に戻す",
    reset: "既定に戻す",
    errStartFormat: "開始時刻は HH:MM 形式で入力してください",
    errEndFormat: "終了時刻は HH:MM 形式で入力してください",
    errSameTime: "開始時刻と終了時刻が同じです",
    errNoteLength: (max: number) => `備考は ${max} 文字以内で入力してください`,
    changedTime: (start: string, end: string) => `時刻を ${start}〜${end}`,
    changedNoteCleared: "備考をクリア",
    changedNoteUpdated: "備考を更新",
    toastChanged: (date: string, what: string) => `${date} の ${what} に変更しました`,
    toastReset: (date: string) => `${date} の時刻を既定に戻しました`,
  },
  sessionStatus: {
    candidate: "候補",
    decision: "確定",
    cancelled: "中止 (一覧から除外)",
    ariaLabel: (date: string, current: string) =>
      `${date} のステータスを変更 (現在: ${current})`,
    title: (current: string) => `ステータス: ${current} (クリックで変更)`,
    errUpdate: (reason: string) => `status 更新に失敗しました: ${reason}`,
    toastCancelled: (date: string) =>
      `${date} を中止しました (一覧からは非表示になります)`,
    toastChanged: (date: string, label: string) =>
      `${date} のステータスを「${label}」に変更しました`,
  },
  discordNotify: {
    confirmTitle: "Discord に通知",
    confirmDescription: (date: string) =>
      `「${date}」を Discord に通知します。よろしいですか？`,
    confirmButton: "通知",
    errFailed: (reason: string) => `Discord 通知失敗: ${reason}`,
    toastSent: (date: string) => `「${date}」を Discord に通知しました`,
    ariaLabel: (date: string) => `${date} を Discord に通知`,
    title: "Discord に通知",
  },
  autoBadge: {
    title: "placeholder (admin が時刻 / 確定状態を編集可)",
  },
  comment: {
    // native (メンバー全体コメント)
    ofUser: (name: string) => `${name} のコメント`,
    add: "コメントを追加",
    placeholder: "例: 仕事次第、開始時刻 1h 遅れる可能性",
    clearTitle: "textarea をクリア (保存すると DB から削除)",
    errLength: "コメントは 500 文字以内で入力してください",
    toastSaved: "コメントを保存しました",
    toastDeleted: "コメントを削除しました",
    // sync (character-sheets の一言)
    quip: (name: string) => `${name} の一言`,
    updatedAria: (name: string) =>
      `${name} のコメントに更新があります (クリックで確認)`,
    updatedTitle: (name: string) => `${name} のコメントが更新されました`,
  },
  fflogsLink: {
    triggerAria: (date: string) => `${date} に FFLogs URL を追加 / 編集`,
    triggerTitle: "FFLogs URL を追加 / 編集 (admin)",
    header: (date: string) => `${date} の FFLogs URL`,
    count: (n: number) => `· ${n} 件`,
    deleteAria: "この URL を削除",
    confirmDeleteTitle: "この URL を削除しますか？",
    inputAria: "FFLogs URL",
    errHttp: "FFLogs URL は http:// か https:// で始めてください",
    errNotReport:
      "FFLogs レポート URL を入力してください (例: https://www.fflogs.com/reports/aBcD1234efGH5678)",
    errDuplicate: "同じレポートの URL が既に紐付いています",
    errAddFailed: (reason: string) => `Logs URL 追加失敗: ${reason}`,
    errDeleteFailed: (reason: string) => `Logs URL 削除失敗: ${reason}`,
    toastAdded: "Logs URL を追加しました",
    toastAddedBridged: (n: number) =>
      `Logs URL を追加しました (同日の動画 ${n} 件にバッジ表示)`,
    importing: "練習ログに取り込み中…",
    imported: (fights: number) => `練習ログに取り込みました (pull ${fights} 件)`,
    importFailed: (reason: string) => `練習ログへの取り込み失敗: ${reason}`,
    importDeferred:
      "練習ログには、まだ取り込めていません (時間か FFLogs の回数の上限)。次の同期で取り込みます",
    toastDeleted: "Logs URL を削除しました",
    toastDeletedUnbridged: (n: number) =>
      `Logs URL を削除しました (同日の動画 ${n} 件のバッジも解除)`,
  },
  memo: {
    openAria: (date: string) => `${date} のメモを開く`,
    dialogAria: (date: string) => `${date} のメモ`,
    empty: "まだメモはありません",
    authorPlaceholder: "名前（任意）",
    authorPlaceholderNew: "名前（任意・次回も使用）",
    authorAria: "投稿者名",
    bodyAria: "メモ本文",
    bodyPlaceholder: "メモ内容…",
    anonymous: "匿名",
    // L-18 (2026-09-09): 所有者が記録されていない行 (2026-09-09 より前の
    // メモ) は編集できないが削除はできる。ゴミ箱だけが出ている理由を
    // tooltip で説明する (「なぜ鉛筆が無いのか」を黙らせない)。
    deleteOrphanTitle: "削除（投稿者が記録されていないメモ・編集は不可）",
    newMemo: "新規メモ",
    post: "投稿",
    errBodyRequired: "メモ本文を入力してください",
    errBodyRequiredEdit: "本文を入力してください",
    errAddFailed: (reason: string) => `追加失敗: ${reason}`,
    errUpdateFailed: (reason: string) => `更新失敗: ${reason}`,
    errDeleteFailed: (reason: string) => `削除失敗: ${reason}`,
    toastAdded: "メモを追加しました",
    toastUpdated: "更新しました",
    toastDeleted: "削除しました",
    // memo dot
    countAria: (n: number) => `メモ ${n} 件`,
    countOpenAria: (n: number) => `メモ ${n} 件を開く`,
    countOpenTitle: (n: number) => `メモ ${n} 件（クリックで開く）`,
    // 削除確認モーダル
    deleteDialogAria: "メモ削除の確認",
    deleteTitle: "メモを削除",
    noBody: "（本文なし）",
    irreversible: "この操作は元に戻せません",
  },
  legend: {
    legendsTitle: "絶コンテンツをクリアした「Legends」称号で表示中",
    membersTitle: "通常のメンバー表示 (絶クリアでLegends称号に切替)",
    dedupeAria: "重複している Logs を整理",
    dedupeTitle: "同じ日に複数の Logs が並んでいるときに整理します",
    dedupeButton: "Logs 整理",
    dedupeFailed: (reason: string) => `重複 Logs 整理失敗: ${reason}`,
    dedupeRemoved: (n: number) => `重複 Logs を ${n} 件削除しました`,
    dedupeRemainingSuffix: (n: number) =>
      ` (自動判断できない競合が ${n} 日分 — 設定画面で確認できます)`,
    dedupeNoneRemaining: (n: number) =>
      `削除対象はありませんでした (要確認の競合が ${n} 日分)`,
    dedupeNone: "重複 Logs はありませんでした",
    dedupeConfirmTitle: "重複している Logs を整理しますか？",
    dedupeConfirmDescription:
      "同じレポートの表記違いの重複と、同じ日の動画と食い違う自動取り込みの行を削除します。削除した行は元に戻せません。",
    dedupeConfirmButton: "整理する",
    rulesAria: "運用ルール / 注意事項を表示",
    rulesTitle: "運用ルール / 注意事項",
    rulesButton: "ルール",
    overrideDotTitle: "編集済み (override 設定中)",
    viewSwitchAria: "表示するテキストを切替",
    originalTitle: "元サイトから取り込んだ最新のテキスト",
    original: "オリジナル",
    editedTitle: "ポータル側で編集したカスタム版 (同期で上書きされない)",
    edited: "編集後",
    editAria: "運用ルール / 注意事項を編集 (override に保存)",
    editTitle:
      "override として編集 (元サイトには影響しない、同期でも上書きされない)",
    clearConfirmTitle: "編集後テキストを削除しますか？",
    clearConfirmDescription: "元サイトのテキスト表示に戻ります。",
    clearFailed: (reason: string) => `削除失敗: ${reason}`,
    clearSuccess: "override を削除し、元サイトの表示に戻しました",
    clearAria: "override を削除して元サイトの表示に戻す",
    clearTitle: "override を削除",
    saveFailed: (reason: string) => `保存失敗: ${reason}`,
    saveSuccess: "override を保存しました",
    noText: "（テキストなし）",
    refreshLabel: "スケジュールを最新の状態に更新",
  },
  pastRemove: {
    descriptionNative: (date: string) =>
      `「${date}」を未実施 (中止) として過去ログから外します。\n\n出欠の記録は残るので、設定ダイアログの「中止した日程」から元に戻せます。`,
    descriptionSync: (date: string) =>
      `「${date}」を未実施として過去ログから外します。\n\n出欠のスナップショットと FFLogs URL は残したまま非表示にするので、設定ダイアログの「過去ログから除外中の日程」から元に戻せます。自動取り込み / スナップショットで復活することもありません。`,
    confirmTitle: "この日を過去ログから消す",
    confirmButton: "過去ログから消す",
    errFailed: (reason: string) => `削除できませんでした: ${reason}`,
    toastCancelled: (date: string) =>
      `「${date}」を中止にしました (過去ログから消えます)`,
    toastExcluded: (date: string) => `「${date}」を過去ログから外しました`,
    ariaLabel: (date: string) => `${date} を過去ログから消す`,
    title: "実施しなかった日を過去ログから消す (admin)",
  },
  actionIcons: {
    videosPickAria: (date: string, n: number) => `${date} の動画 ${n} 件から選択`,
    videosPickTitle: (n: number) => `動画 ${n} 件 — クリックで選択`,
    videoTitle: (category: string, title: string, external: boolean) =>
      `${category}/動画 → 「${title}」${external ? " (外部リンク)" : ""}`,
    videoOpenExternalAria: (category: string, title: string) =>
      `${category}/動画「${title}」を新規タブで開く`,
    videoOpenAria: (category: string, title: string) =>
      `${category}/動画「${title}」を開く`,
    sessionLogsAuto: "セッション登録分 (auto)",
    sessionLogs: "セッション登録分",
    fflogsOpenAria: (date: string) => `${date} の FFLogs を開く`,
    fflogsPickAria: (date: string, n: number) =>
      `${date} の FFLogs ${n} 件から選択`,
    fflogsPickTitle: (n: number) => `FFLogs ${n} 件 — クリックで選択`,
  },
  pastSimple: {
    subtitle: "· 簡易ログ (日付チップ)",
    recentCount: (n: number) => `直近 ${n} 件`,
    chipDate: (month: number, day: number, dow: string) =>
      `${month}月${day}日（${dow}）`,
    tipDecided: " · 確定",
    tipHoliday: " · 祝日",
    holidayMark: "祝",
    holidayFallback: "祝日",
    tipVideos: (n: number) => ` · 動画 ${n} 件`,
  },
  onboarding: {
    title: "Schedule Source 未設定",
    descLine1:
      "外部スケジュールサイトのURLを登録すると、ここに日程一覧と次回開催日が表示されます。",
    descLine2Prefix: "登録した URL は",
    descLine2Strong: "固定の全員に共有",
    descLine2Suffix: "されます。",
    // 2026-12-24: 登録できない人 (管理者でない人) に出す案内。
    readOnly:
      "スケジュールはまだ登録されていません。管理者が外部スケジュールサイトの URL を登録すると、ここに日程一覧と次回開催日が表示されます。",
    urlLabel: "スケジュールページの URL",
    helpPrefix: "character-sheets.appspot.com の",
    helpSuffix: "形式のURLを指定してください。",
    createHintPrefix: "character-sheets でスケジュールを未作成の場合は",
    createHintSuffix: "から作成 → 払い出された URL をここに登録してください。",
    saveFailed: "保存に失敗しました",
    toastSaved: "スケジュールURLを保存しました（全員共有）",
    submit: "URL を登録",
  },
  disabledNotice: {
    title: "Schedule 機能停止中",
    line1: "スケジュール機能は現在無効化されています。",
    line2Prefix: "再開するには、ヘッダー右上の ",
    line2Settings: "設定",
    line2Middle: " ダイアログからソースモードを ",
    line2Sync: "同期式",
    line2Or: " または ",
    line2Native: "自前作成式",
    line2Suffix: "に切り替えてください (ADMIN ロール必須)。",
  },
  recruitment: {
    pickAria: (n: number) => `PT募集文を選択してコピー (${n} 件)`,
    pickTitle: (n: number) => `PT募集文 ${n} 件 — クリックで一覧`,
    defaultLabel: "通常募集",
    copied: (label: string) => `「${label}」をコピーしました`,
    copyFailed: "コピー失敗",
    copyAria: (label: string) => `「${label}」を募集文としてコピー`,
    copyTitle: (label: string) => `${label} をコピー`,
    copiedButton: "コピー済み",
    button: "募集",
    // W-28 (2026-09-07): 募集文の変数差し込み。
    fillTitle: "募集文の差し込み",
    fillDescription:
      "この募集文が使っている項目を入れてください。コンテンツ名や次回の日時は自動で入ります。未入力のままだと {項目名} が残るので、貼る前に気付けます。",
    fillPreview: "貼られる文面",
    placeholderLabel: (name: string): string =>
      name === "phase"
        ? "練習中のフェーズ / 層"
        : name === "weapon"
          ? "希望の武器 / ジョブ"
          : name === "dc"
            ? "データセンター"
            : name,
    placeholderExample: (name: string): string =>
      name === "phase"
        ? "例: P3 / 4層後半"
        : name === "weapon"
          ? "例: 零式武器 / 占星"
          : name === "dc"
            ? "例: Elemental"
            : "",
  },
  categories: {
    trigger: "コンテンツ",
    empty: "コンテンツがまだ登録されていません",
    subPagesAria: (name: string) => `${name} のサブページ`,
    all: "全コンテンツ一覧",
    tabs: {
      mitigation: "軽減表",
      loot: "ロット管理",
      strategy: "攻略情報",
      videos: "動画",
      macros: "マクロ",
      logs: "練習ログ",
    },
  },
} as const;

/** ja と同じ形。関数の引数も揃える。 */
type CoreMessages = DeepWiden<typeof ja>;

/** 英語表示用の曜日略称 (rawDate の曜日 1 文字 → 英語)。 */
const DOW_EN: Record<string, string> = {
  日: "Sun",
  月: "Mon",
  火: "Tue",
  水: "Wed",
  木: "Thu",
  金: "Fri",
  土: "Sat",
};

export const en: CoreMessages = {
  common: {
    appName: "RAID REPOSITORY",
    cancel: "Cancel",
    save: "Save",
    saving: "Saving…",
    settings: "Settings",
    language: "Language",
    reorderFailed: "Failed to save the new order",
    reorderInstructions:
      "Press Space or Enter to pick up, use the arrow keys to move, press Space or Enter again to drop, and press Escape to cancel.",
    reorderPickedUp: (pos, total) => `Picked up item ${pos} of ${total}`,
    reorderMoved: (pos, total) => `Moved to position ${pos} of ${total}`,
    reorderDropped: (pos, total) => `Dropped at position ${pos} of ${total}`,
    reorderCancelled: "Reordering cancelled",
    reorderHandleRole: "reorder button",
    add: "Add",
    delete: "Delete",
    close: "Close",
    edit: "Edit",
    clear: "Clear",
    open: "Open",
    openInNewTab: "Open in new tab",
    loading: "Loading…",
  },
  app: {
    description:
      "A portal for FFXIV raid statics — schedule, loot, mitigation sheets and guides in one place.",
    pageErrorText: "Something went wrong while rendering this page. Please retry.",
    pageErrorTitle: "Page could not be shown",
    retry: "Retry",
    notFoundTitle: "Page not found",
    notFoundText:
      "The URL is wrong, or this page is no longer used. Use the links below to get back.",
    notFoundHome: "Go to schedule",
    notFoundContents: "Go to contents",
    categoriesLoadingAria: "Loading contents",
    editFrameDescription: "Close this dialog when you are done editing to return to the schedule",
    editFrameNewTabTitle: "If the embed does not show, open it in a new tab",
    editFrameNewTab: "New tab",
    editFrameNoUrl: "No URL is set",
  },
  login: {
    title: "Sign in",
    kicker: "FFXIV STATIC PORTAL",
    taglineLine1: "Schedule, mitigation sheets, loot, guides,",
    taglineLine2: "videos and practice logs, in one place.",
    memberOnlyLine1: "This portal is for members of the Discord server only.",
    memberOnlyLine2: "Sign in with the Discord account that has joined the server.",
    featuresAria: "What's inside the portal",
    features: {
      schedule: "Schedule",
      mitigation: "Mitigation",
      loot: "Loot",
      guide: "Guides",
      video: "Videos",
      logs: "Practice logs",
    },
    button: "Sign in with Discord",
    buttonBusy: "Redirecting to Discord…",
    errorMissingCode: "No authorization code was received. Please try again.",
    errorExchangeFailed: "Failed to exchange the session with Supabase.",
    errorGeneric: "Could not sign in. Please try again.",
  },
  denied: {
    title: "Access denied",
    notAdminLine1: "This action is limited to members with the admin role.",
    notAdminLine2: "Ask a server administrator to grant you the admin role.",
    missingRoleLine1: "This content is limited to members with a specific Discord role.",
    missingRoleLine2: "Ask a server administrator to grant you the role.",
    notMemberLine1: "This portal is limited to members of the designated Discord server.",
    notMemberLine2: "Join the server, then sign in again.",
    backToSchedule: "Back to schedule",
    loginAsOther: "Sign in with another account",
    backToLogin: "Back to sign-in",
  },
  header: {
    homeAria: "Raid Repository home",
    onlineAria: (n) => `${n} online`,
    onlineTitle: (n) => `${n} member${n === 1 ? "" : "s"} online now`,
    deployTitle:
      "Deploy color: derived from today's latest commit (7-color cycle). Resets to the default cyan the next day",
    themeAria: "Switch theme",
    myPageAria: "My page",
  },
  roles: { tank: "Tank", healer: "Healer", dps: "DPS" },
  nav: {
    mainAria: "Main navigation",
    subAria: "Section navigation",
    schedule: "Schedule",
  },
  memoSeverity: {
    labels: {
      major: "Action",
      medium: "Caution",
      minor: "FYI",
      none: "None",
    },
    title: (label) => `Severity: ${label}`,
    pickerAria: "Pick a severity",
    hideMinor: (n) => `Hide ${n} FYI`,
    showMinor: (n) => `Show ${n} FYI`,
  },
  attendanceSummary: {
    chip: (available, required) => `${available}/${required}`,
    unanswered: (n) => `${n} not answered`,
    partial: (n) => `${n} available for part of the day`,
    unansweredNames: (names) => `Not answered: ${names}`,
    other: (n) => `Other ${n}`,
  },
  schedule: {
    nextLabel: "Next session",
    fetchFailed: "Fetch failed",
    reasonNoUrl: "NEXT_PUBLIC_SCHEDULE_URL is not set",
    reasonFetchFailed: "Could not reach the schedule site",
    reasonParseFailed: "Could not parse the page structure",
    undecided: "Not decided",
    undecidedSub: "No session is marked as decided yet",
    decided: "Decided",
    decidedAria: "Date decided",
    inSession: "In progress",
    today: "Today",
    tomorrow: "Tomorrow",
    inDays: (n) => `in ${n} day${n === 1 ? "" : "s"}`,
    calendarAria: "Add this session to Google Calendar",
    calendarTitle: "Add to Google Calendar",
    calendarEventTitle: (rawDate) => `Static raid ${rawDate}`,
    countdownTitle: "Time until start (updates every 30 s)",
    listFetchFailed: "Failed to load the schedule",
    listReasonNoUrl: "NEXT_PUBLIC_SCHEDULE_URL is not set.",
    listReasonFetchFailed: "Could not reach the schedule site.",
    listReasonParseFailed: "Could not parse the page structure.",
    emptyTitle: "No sessions",
    emptyDescription: "There are no sessions to show.",
    colDate: "Date",
    noUpcoming: "No upcoming sessions",
    pastTableScrollHint: "Scroll the table sideways →",
    pastDetailSub: "· attendance table",
    countAll: (n) => `${n} session${n === 1 ? "" : "s"}`,
    countRecent: (recent, all) => `recent ${recent} / all ${all}`,
    foldOlder: "Hide sessions older than 2 months",
    unfoldOlder: (n) => `Show sessions older than 2 months (${n})`,
    decidedTitleScroll: (date) => `Decided — click to scroll to the ${date} row`,
    undecidedTitleScroll: (date) => `Not decided — click to scroll to the ${date} row`,
    openSourceRowAria: (date) => `Open the ${date} row on the schedule source site`,
    scheduleRowDialogTitle: (date) => `Schedule (jump to ${date})`,
    editAttendanceDialog: (name) => `Edit ${name}'s attendance`,
    editAttendanceTitle: (name) => `Edit ${name}'s attendance in place`,
    editAttendanceDialogIncluding: (name, date) =>
      `Edit ${name}'s attendance (including ${date})`,
    editAttendanceTitleIncluding: (name, date) =>
      `Edit ${name}'s attendance in place (all dates, including ${date})`,
    commentEdit: (name) => `Edit ${name}'s comment`,
    commentView: (name) => `Show ${name}'s comment`,
    pastSimpleShow: "Past sessions (compact)",
    pastSimpleHide: "Hide past sessions (compact)",
    pastSimpleTitleOn: "Past sessions (compact) — shown",
    pastSimpleTitleOff: "Past sessions (compact) — recent date chips",
    pastDetailShow: "Past sessions (detailed)",
    pastDetailHide: "Hide past sessions (detailed)",
    pastDetailTitleOn: "Past sessions (detailed) — shown",
    pastDetailTitleOff: "Past sessions (detailed) — full table with attendees",
    openSource: "Open the source site",
    agendaMine: "You",
  },
  settings: {
    aria: "Settings",
    description: "These settings are shared with everyone in the static",
    readOnlyNotice:
      "Schedule / FFLogs / database settings can only be changed by users with the ADMIN role. Showing read-only mode.",
    languageTitle: "Language",
    languageDescription:
      "Applies to this device (browser) only. Switches the sign-in page, header and schedule page (other pages will follow).",
    languageSwitchAria: "Switch language",
  },
  attendance: {
    editAria: (name, date, hint, current) =>
      `Edit ${name}'s attendance for ${date} (now: ${current})` +
      (hint ? ` (planned ${hint})` : ""),
    editTitle: (name, hint) =>
      `Edit attendance (${name})` + (hint ? ` — ${hint}` : ""),
    statusLabel: "Availability (click to save)",
    unanswered: "No answer",
    timesLabel: "Late arrival / early leave (optional)",
    arrive: "Arrive",
    leave: "Leave",
    arriveAria: "Planned arrival (if late)",
    leaveAria: "Planned leave",
    clearTimes: "Clear",
    timesHintEnabled:
      "Saved when you click outside the field. Shown next to your name in the decision notice.",
    timesHintDisabled: "Pick an availability (○ / △ / ⏰ …) first to enter times.",
    commentHint: "Click your name in the table header to edit your comment.",
    errArriveFormat: "Enter the planned arrival as HH:MM",
    errLeaveFormat: "Enter the planned leave as HH:MM",
    toastReset: (date) => `Reset attendance for ${date} to no answer`,
    toastSaved: (date, symbol) => `Saved attendance for ${date} as "${symbol}"`,
    toastTimesSaved: (date, hint) => `Saved planned times for ${date} as "${hint}"`,
    toastTimesCleared: (date) => `Cleared planned times for ${date}`,
  },
  candidateDate: {
    trigger: "Add candidate date",
    title: "Add candidate date",
    description: "Register a new candidate date on the schedule",
    dateLabel: "Date",
    timeLabel: "Time",
    startAria: "Start time",
    endAria: "End time",
    timeHelpPrefix: "JST. Sessions past midnight (e.g. ",
    timeHelpSuffix: ") are allowed.",
    noteLabel: "Note (optional)",
    notePlaceholder: "e.g. Arcadion LH4 practice",
    submit: "Add",
    errDateRequired: "Enter a date",
    errDateFormat: "Invalid date format",
    errTimeFormat: "Enter times as HH:MM",
    errSameTime: "Start and end time are the same",
    toastAdded: (rawDate) => `Added candidate date "${rawDate}"`,
    modeAria: "How to add",
    modeSingle: "One day",
    modeRepeat: "Repeat",
    rangeLabel: "Range",
    rangeFromAria: "Start date",
    rangeToAria: "End date",
    dowLabel: "Days of the week",
    dowHelp: "Pre-selected from the recurring slot in settings. Existing dates are skipped, so re-running over the same range adds nothing.",
    previewCount: (n) => `Will create ${n}`,
    previewTruncated: (max) => ` (capped at ${max})`,
    submitBulk: (n) => `Add ${n}`,
    errRangeRequired: "Enter a range",
    errDowRequired: "Pick at least one day of the week",
    errNoMatch: "No matching days in that range",
    toastBulk: (created, skipped) =>
      skipped > 0
        ? `Added ${created} candidate ${plural(created, "date")} (${skipped} already existed)`
        : `Added ${created} candidate ${plural(created, "date")}`,
    toastTruncated: (max) => ` / capped at ${max}`,
  },
  frameBadge: {
    extra: "Extra",
    extraTitle: "A candidate date on a weekday outside the recurring slot",
    timeOverride: "One-off",
    timeOverrideTitle:
      "A recurring-slot weekday, but the time was changed just for this day",
  },
  /** L-8 (2026-09-08): the viewer's own job (mitigation tab and /me). */
  myJob: {
    label: "My job",
    unset: "Not set",
    roleIs: (role) => `Role: ${role}`,
    saved: "Saved",
    notRegistered:
      "You have no row in the member list, so this cannot be saved. Ask an officer to add you.",
    hint: 'Set your job to filter the mitigation table by "My role" or "Only mine".',
    rolesAre: (roles) => `Roles: ${roles}`,
    add: "Add a job",
    addChosen: (job) => `Add ${job}`,
    addChosenHint: "Press Enter to add, Esc to cancel.",
    remove: (job) => `Remove ${job}`,
    none: "Not set",
    scopeDefault: "Default (all contents)",
    scopeCategory: (name) => `${name} only`,
    scopeLabel: "Where this job applies",
    perCategoryTitle: "Per-content overrides",
    perCategoryEmpty:
      "No overrides. Your default jobs are used for every content.",
    addOverride: "Pick a content to override",
    usingDefault: "Using your default jobs",
    overrideActive: "Set for this content only",
    clearOverride: "Remove the override and use the default",
    clearOverrideFailed: (reason) => `Could not remove the override: ${reason}`,
    multiHint:
      "You can pick more than one. To play something else in a specific content, add an override for it (a content with an override does not use your defaults).",
  },
  mePage: {
    title: "My page",
    lead:
      "This page is yours alone. The job you set here is what the mitigation table filters by. Everything shown is your own row — nobody else's.",
    profileTitle: "About you",
    name: "Display name",
    role: "Role",
    logName: "Log name",
    unset: "Not set",
    sameAsName: "same as display name (not set)",
    roleNames: { tank: "Tank", healer: "Healer", dps: "DPS" },
    notRegistered:
      "You are not in the member list. Register your Discord ID in the settings member list and your attendance and BiS progress will show up here.",
    bisTitle: "BiS remaining",
    bisLead:
      'Collected from "Best in slot" entries on strategy tabs where you are the owner. The numbers are obtained / total slots.',
    bisEmpty:
      "No BiS set found for you. Add one under \"Best in slot\" on a content's strategy tab with your display name as the owner.",
    bisRemaining: (slots) => `Remaining: ${slots}`,
    onboardingTitle: "Learning path",
    onboardingLead:
      "How far you are through each content's checklist. Click a content name to jump to its strategy tab.",
    onboardingEmpty:
      "No checks yet. Each content's strategy tab has an ordered checklist.",
    onboardingNext: (step) => `Next: ${step}`,
    mitigationHint:
      "Your mitigation assignments live in each content's mitigation tab — switch to cards and filter by \"My role\" or \"Only my assignments\" (the sheet is the source of truth, so we do not aggregate it here).",
  },
  commandPalette: {
    trigger: "Command palette (Ctrl+K / ⌘K)",
    title: "Command palette",
    placeholder: "Search contents or settings…",
    empty: "No matching entries",
    results: "Results",
    groupJump: "Jump",
    groupSettings: "Settings",
    contents: "All contents",
    openSettings: "Settings",
    sections: {
      members: "Members",
      discordNotify: "Discord notifications",
      attendanceReminder: "Attendance reminders",
      choiceValues: "Attendance legend",
      cancelledSessions: "Cancelled candidate dates",
      fflogsSync: "FFLogs integration",
      logsNotify: "Practice log notifications",
      lootWindow: "Weekly lockout window",
      pastSessions: "Past sessions",
      // 2026-12-18: 節の見出し (`content.ts` の `maintenanceSchedule.title`) と同じにした (前は「Maintenance windows」)。
      maintenance: "Maintenance schedule",
      dangerZone: "Data reset",
    },
  },
  attendanceHistory: {
    trigger: "Attendance summary (log reconciliation)",
    title: "Attendance summary",
    descriptionLoading: "Reconciling logs with answers…",
    description: (days, sessions, skipped) =>
      skipped > 0
        ? `Last ${days} days / ${sessions} reconciled ${plural(sessions, "day")} (${skipped} could not be reconciled)`
        : `Last ${days} days / ${sessions} reconciled ${plural(sessions, "day")}`,
    selfOnlyNote:
      "Showing only your own rows (the team-wide summary is visible to leads).",
    emptyNoLog:
      "No days with logs yet. Import practice logs and the reconciliation shows up here.",
    emptyUnmatched: (n) =>
      `${n} ${plural(n, "day has", "days have")} pulls but no participant could be linked (zero reconciled rows). That means the reconciliation is not working, not that everybody was away — fill in "Log name" in the member list, then refetch the logs (leads can use "Refetch" on this screen).`,
    unmatchedNote: (n) =>
      `${n} ${plural(n, "day")} with no linked participants ${plural(n, "is", "are")} excluded (so they do not read as "everyone absent").`,
    emptyNoMember:
      "Could not find your member row (your Discord ID may not be registered in the member list).",
    colMember: "Member",
    colSaidYes: "Said yes",
    colAttended: "Attended",
    colMismatch: "Mismatch",
    mismatchHeading: "Mismatches (newest first)",
    mismatchNote:
      "This only checks whether you appear in the logs. Joining on another account, or a night nobody recorded, shows up as a mismatch.",
    excludedNote: (n) =>
      `${n} optional/cancelled ${plural(n, "day is", "days are")} excluded from the totals.`,
    noAttendanceDataNote: (n) =>
      `${n} ${plural(n, "day")} excluded because no attendance snapshot was stored (created from Discord posts only).`,
    kindAbsentThoughYes: "said yes but absent",
    kindPartialThoughYes: (pulls, dayPulls) =>
      `said yes but only part of the night (${pulls}/${dayPulls} pulls)`,
    kindPresentThoughNo: "said no but attended",
    kindPresentThoughOther: "attended with no yes on record",
    refetchButton: "Refetch logs for unreconciled days",
    refetchHint:
      "Press this after filling in members' \"Log name\". Refetches up to 25 reports from the last 90 days that are not linked to anyone yet, newest first (takes 1–2 minutes).",
    refetchRunning: "Refetching…",
    refetchDone: (requested, matched) =>
      `Refetched ${requested} ${plural(requested, "report")} and linked ${matched} attendance ${plural(matched, "row")}`,
    refetchRemaining: (n) => ` (${n} left — press again to continue)`,
    refetchNothing:
      "Nothing to refetch (reports refetched within the last 30 minutes are skipped)",
    refetchStalled: (n) =>
      `Could not refetch this time (FFLogs quota or time ran out; ${n} left — try again later)`,
    refetchFailedSuffix: (n) => ` / ${n} ${plural(n, "report")} could not be refetched (reasons under the button)`,
    refetchFailuresTitle: (n) => `Reports that could not be refetched (${n})`,
    refetchAllButton: "Refetch including linked days",
    refetchAllHint:
      "Use this after adding some members' \"Log name\" later. Refetches up to 25 reports from the last 90 days, newest first, so their older days are recounted (reports refetched within 30 minutes are skipped, so each press continues).",
  },
  optionalBadge: {
    label: "Optional",
    title: "Optional practice (join if you can). Excluded from reminders and attendance stats",
  },
  nativeRecurring: {
    title: "Recurring slot",
    description:
      "Set which weekdays you normally raid, and candidate dates are auto-added only on those days. Pick none to keep the previous behaviour (every day of the month).",
    dowAria: "Recurring weekdays",
    currentEvery: (dows) => `Current slot: every ${dows}`,
    currentNone: "Current slot: none (every day of the month is a candidate)",
    keepsExisting:
      "Saving never deletes existing candidate dates (that would take their attendance and notes with them). Cancel the ones you don't need from the status column.",
    toastSaved: (dows) => `Recurring slot set to every ${dows}`,
    toastCleared: "Recurring slot cleared (every day of the month is a candidate)",
  },
  sessionTime: {
    ariaLabel: (date, current) => `Edit the time for ${date} (current: ${current})`,
    currentOverride: (start, end) => `${start}–${end} (override)`,
    currentDefault: (start, end) => `${start}–${end} (default)`,
    titleOverride: "Custom time (click to edit)",
    titleDefault: "Default time (click to set a custom time)",
    header: (date) => `Time for ${date}`,
    rangeLabel: "Start / end",
    defaultPrefix: "Default (set by admin):",
    overrideNote: "(this day uses a custom override)",
    noteLabel: "Note",
    notePlaceholder: "e.g. Arcadion LH4 practice",
    optionalLabel: "Optional practice (join if you can)",
    optionalHint:
      "Marks this day as join-if-you-can. It is excluded from auto-confirm, unanswered reminders and attendance stats.",
    changedOptionalOn: "marked as optional practice",
    changedOptionalOff: "optional practice cleared",
    resetTitle: "Reset this day's time to the default",
    reset: "Reset to default",
    errStartFormat: "Enter the start time as HH:MM",
    errEndFormat: "Enter the end time as HH:MM",
    errSameTime: "Start and end time are the same",
    errNoteLength: (max) => `Keep the note within ${max} characters`,
    changedTime: (start, end) => `time → ${start}–${end}`,
    changedNoteCleared: "note cleared",
    changedNoteUpdated: "note updated",
    toastChanged: (date, what) => `${date}: ${what}`,
    toastReset: (date) => `Reset the time for ${date} to the default`,
  },
  sessionStatus: {
    candidate: "Candidate",
    decision: "Decided",
    cancelled: "Cancelled (hidden from list)",
    ariaLabel: (date, current) => `Change the status of ${date} (current: ${current})`,
    title: (current) => `Status: ${current} (click to change)`,
    errUpdate: (reason) => `Failed to update status: ${reason}`,
    toastCancelled: (date) => `Cancelled ${date} (hidden from the list)`,
    toastChanged: (date, label) => `Changed the status of ${date} to "${label}"`,
  },
  discordNotify: {
    confirmTitle: "Notify Discord",
    confirmDescription: (date) => `Send a Discord notification for "${date}"?`,
    confirmButton: "Notify",
    errFailed: (reason) => `Discord notification failed: ${reason}`,
    toastSent: (date) => `Sent a Discord notification for "${date}"`,
    ariaLabel: (date) => `Notify Discord about ${date}`,
    title: "Notify Discord",
  },
  autoBadge: {
    title: "placeholder (admins can edit the time / decision status)",
  },
  comment: {
    ofUser: (name) => `${name}'s comment`,
    add: "Add a comment",
    placeholder: "e.g. Depends on work, may start 1h late",
    clearTitle: "Clear the text (saving removes it from the DB)",
    errLength: "Keep the comment within 500 characters",
    toastSaved: "Comment saved",
    toastDeleted: "Comment deleted",
    quip: (name) => `${name}'s note`,
    updatedAria: (name) => `${name}'s comment has changed (click to view)`,
    updatedTitle: (name) => `${name}'s comment was updated`,
  },
  fflogsLink: {
    triggerAria: (date) => `Add / edit FFLogs URLs for ${date}`,
    triggerTitle: "Add / edit FFLogs URLs (admin)",
    header: (date) => `FFLogs URLs for ${date}`,
    count: (n) => `· ${n}`,
    deleteAria: "Delete this URL",
    confirmDeleteTitle: "Delete this URL?",
    inputAria: "FFLogs URL",
    errHttp: "The FFLogs URL must start with http:// or https://",
    errNotReport:
      "Enter an FFLogs report URL (e.g. https://www.fflogs.com/reports/aBcD1234efGH5678)",
    errDuplicate: "A URL for the same report is already linked",
    errAddFailed: (reason) => `Failed to add the Logs URL: ${reason}`,
    errDeleteFailed: (reason) => `Failed to delete the Logs URL: ${reason}`,
    toastAdded: "Logs URL added",
    toastAddedBridged: (n) =>
      `Logs URL added (badge shown on ${n} video${n === 1 ? "" : "s"} from the same day)`,
    importing: "Importing into the practice log…",
    imported: (fights) => `Imported into the practice log (${fights} pulls)`,
    importFailed: (reason) => `Practice log import failed: ${reason}`,
    importDeferred:
      "Not in the practice log yet (time or FFLogs rate limit). The next sync will import it",
    toastDeleted: "Logs URL deleted",
    toastDeletedUnbridged: (n) =>
      `Logs URL deleted (badge removed from ${n} video${n === 1 ? "" : "s"} from the same day)`,
  },
  memo: {
    openAria: (date) => `Open memos for ${date}`,
    dialogAria: (date) => `Memos for ${date}`,
    empty: "No memos yet",
    authorPlaceholder: "Name (optional)",
    authorPlaceholderNew: "Name (optional, remembered for next time)",
    authorAria: "Author name",
    bodyAria: "Memo body",
    bodyPlaceholder: "Memo…",
    anonymous: "Anonymous",
    deleteOrphanTitle: "Delete (no author recorded — cannot be edited)",
    newMemo: "New memo",
    post: "Post",
    errBodyRequired: "Enter the memo text",
    errBodyRequiredEdit: "Enter the text",
    errAddFailed: (reason) => `Failed to add: ${reason}`,
    errUpdateFailed: (reason) => `Failed to update: ${reason}`,
    errDeleteFailed: (reason) => `Failed to delete: ${reason}`,
    toastAdded: "Memo added",
    toastUpdated: "Updated",
    toastDeleted: "Deleted",
    countAria: (n) => `${n} memo${n === 1 ? "" : "s"}`,
    countOpenAria: (n) => `Open ${n} memo${n === 1 ? "" : "s"}`,
    countOpenTitle: (n) => `${n} memo${n === 1 ? "" : "s"} (click to open)`,
    deleteDialogAria: "Confirm memo deletion",
    deleteTitle: "Delete memo",
    noBody: "(no text)",
    irreversible: "This cannot be undone",
  },
  legend: {
    legendsTitle: 'Showing the "Legends" title for clearing an Ultimate',
    membersTitle: "Regular member label (becomes Legends after an Ultimate clear)",
    dedupeAria: "Clean up duplicate Logs",
    dedupeTitle: "Cleans up days that have several Logs entries",
    dedupeButton: "Clean up Logs",
    dedupeFailed: (reason) => `Failed to clean up duplicate Logs: ${reason}`,
    dedupeRemoved: (n) => `Removed ${n} duplicate Logs entr${n === 1 ? "y" : "ies"}`,
    dedupeRemainingSuffix: (n) =>
      ` (${n} day${n === 1 ? "" : "s"} with conflicts need manual review — see Settings)`,
    dedupeNoneRemaining: (n) =>
      `Nothing to remove (${n} day${n === 1 ? "" : "s"} with conflicts need review)`,
    dedupeNone: "No duplicate Logs found",
    dedupeConfirmTitle: "Clean up duplicate Logs?",
    dedupeConfirmDescription:
      "Removes duplicates of the same report and auto-imported rows that disagree with that day's video. Removed rows cannot be restored.",
    dedupeConfirmButton: "Clean up",
    rulesAria: "Show the rules / notes",
    rulesTitle: "Rules / notes",
    rulesButton: "Rules",
    overrideDotTitle: "Edited (override in effect)",
    viewSwitchAria: "Switch the text to show",
    originalTitle: "Latest text imported from the source site",
    original: "Original",
    editedTitle: "Custom version edited in the portal (not overwritten by sync)",
    edited: "Edited",
    editAria: "Edit the rules / notes (saved as an override)",
    editTitle:
      "Edit as an override (does not affect the source site, not overwritten by sync)",
    clearConfirmTitle: "Delete the edited text?",
    clearConfirmDescription: "The text from the source site will be shown again.",
    clearFailed: (reason) => `Failed to delete: ${reason}`,
    clearSuccess: "Override deleted; showing the source site's text again",
    clearAria: "Delete the override and show the source site's text",
    clearTitle: "Delete override",
    saveFailed: (reason) => `Failed to save: ${reason}`,
    saveSuccess: "Override saved",
    noText: "(no text)",
    refreshLabel: "Refresh the schedule",
  },
  pastRemove: {
    descriptionNative: (date) =>
      `Removes "${date}" from the past log as not held (cancelled).\n\nAttendance records are kept, so you can restore it from "Cancelled sessions" in the settings dialog.`,
    descriptionSync: (date) =>
      `Removes "${date}" from the past log as not held.\n\nThe attendance snapshot and FFLogs URLs are kept but hidden, so you can restore it from "Sessions excluded from the past log" in the settings dialog. It will not come back through automatic import / snapshots.`,
    confirmTitle: "Remove this day from the past log",
    confirmButton: "Remove from past log",
    errFailed: (reason) => `Could not remove: ${reason}`,
    toastCancelled: (date) => `Cancelled "${date}" (removed from the past log)`,
    toastExcluded: (date) => `Removed "${date}" from the past log`,
    ariaLabel: (date) => `Remove ${date} from the past log`,
    title: "Remove a day that was not held from the past log (admin)",
  },
  actionIcons: {
    videosPickAria: (date, n) => `Choose from ${n} videos for ${date}`,
    videosPickTitle: (n) => `${n} videos — click to choose`,
    videoTitle: (category, title, external) =>
      `${category} / Videos → "${title}"${external ? " (external link)" : ""}`,
    videoOpenExternalAria: (category, title) =>
      `Open ${category} / Videos "${title}" in a new tab`,
    videoOpenAria: (category, title) => `Open ${category} / Videos "${title}"`,
    sessionLogsAuto: "Linked to this session (auto)",
    sessionLogs: "Linked to this session",
    fflogsOpenAria: (date) => `Open FFLogs for ${date}`,
    fflogsPickAria: (date, n) => `Choose from ${n} FFLogs reports for ${date}`,
    fflogsPickTitle: (n) => `${n} FFLogs reports — click to choose`,
  },
  pastSimple: {
    subtitle: "· compact log (date chips)",
    recentCount: (n) => `last ${n}`,
    chipDate: (month, day, dow) => `${month}/${day} (${DOW_EN[dow] ?? dow})`,
    tipDecided: " · decided",
    tipHoliday: " · holiday",
    holidayMark: "Hol",
    holidayFallback: "Holiday",
    tipVideos: (n) => ` · ${n} video${n === 1 ? "" : "s"}`,
  },
  onboarding: {
    title: "Schedule source not set",
    descLine1:
      "Register the URL of the external schedule site to show the session list and the next session here.",
    descLine2Prefix: "The registered URL is ",
    descLine2Strong: "shared with everyone in the static",
    descLine2Suffix: ".",
    readOnly:
      "The schedule has not been set up yet. Once an admin registers the URL of the external schedule site, the session list and the next session will be shown here.",
    urlLabel: "Schedule page URL",
    helpPrefix: "Use a character-sheets.appspot.com URL of the form",
    helpSuffix: ".",
    createHintPrefix:
      "If you have not created a schedule on character-sheets yet, create one at",
    createHintSuffix: "and register the URL it gives you here.",
    saveFailed: "Failed to save",
    toastSaved: "Schedule URL saved (shared with everyone)",
    submit: "Register URL",
  },
  disabledNotice: {
    title: "Schedule disabled",
    line1: "The schedule feature is currently disabled.",
    line2Prefix: "To re-enable it, open the ",
    line2Settings: "Settings",
    line2Middle: " dialog in the header and switch the source mode to ",
    line2Sync: "Sync",
    line2Or: " or ",
    line2Native: "Native",
    line2Suffix: " (ADMIN role required).",
  },
  recruitment: {
    pickAria: (n) => `Pick a recruitment text to copy (${n})`,
    pickTitle: (n) => `${n} recruitment text${n === 1 ? "" : "s"} — click to list`,
    defaultLabel: "Default recruitment",
    copied: (label) => `Copied "${label}"`,
    copyFailed: "Copy failed",
    copyAria: (label) => `Copy "${label}" as the recruitment text`,
    copyTitle: (label) => `Copy ${label}`,
    copiedButton: "Copied",
    button: "Recruit",
    fillTitle: "Fill in the recruitment text",
    fillDescription:
      "Fill in what this template needs. The content name and next session time are filled automatically. Anything left blank stays as {name}, so you notice before pasting.",
    fillPreview: "What will be copied",
    placeholderLabel: (name) =>
      name === "phase"
        ? "Phase / floor in progress"
        : name === "weapon"
          ? "Wanted weapon / job"
          : name === "dc"
            ? "Data center"
            : name,
    placeholderExample: (name) =>
      name === "phase"
        ? "e.g. P3 / F4 second half"
        : name === "weapon"
          ? "e.g. Savage weapon / Astrologian"
          : name === "dc"
            ? "e.g. Elemental"
            : "",
  },
  categories: {
    trigger: "Contents",
    empty: "No contents registered yet",
    subPagesAria: (name) => `${name} sub-pages`,
    all: "All contents",
    tabs: {
      mitigation: "Mitigation",
      loot: "Loot",
      strategy: "Strategy",
      videos: "Videos",
      macros: "Macros",
      logs: "Practice logs",
    },
  },
};


