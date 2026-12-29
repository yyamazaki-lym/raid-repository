import { plural } from "../plural";
import type { DeepWiden } from "../widen";

/**
 * 練習ログ (logs-view) / サブタブ / カテゴリ一覧の文言 (第 3 段、2026-09-07)。
 * 書き方は `./core.ts` と同じ: ja を正 (`as const`)、en は同じ形を型で強制。
 * セクション名は core / settings / content と重複させない。
 *
 * - `logs`           練習ログ本体 (見出し / タイル / 到達度 / 振り返り / pull 行)
 * - `logsEmpty`      練習ログの空状態
 * - `logsSync`       同期ボタン / 同期結果 toast / レポート削除
 * - `logsImport`     URL 貼り付けインポートのダイアログ
 * - `logsDifficulty` 取り込み難易度の下限ダイアログ
 * - `logsOffset`     動画オフセットのダイアログ
 * - `logsAnalysis`   外部の AI の分析メモ (承認の操作を含む)
 * - `categoryStatus` ステータスバッジ (DB の値 → 表示名)
 * - `categoryList`   /category のカード一覧
 *
 * 層 / フェーズ / ワイプ原因の「不明」など、純粋関数側で組み立てるラベルは
 * 辞書を import せず locale 引数で切り替える (`fflogs-progress.ts` /
 * `fflogs-fight-detail.ts` / `duration-format.ts` / `sub-tab-defs.ts`)。
 * 複数行 JSX から移した文は、JSX の空白畳み込み後の描画結果と同じ文字列に
 * してある (行の継ぎ目の半角スペースは元の描画通り)。
 */
export const ja = {
  logs: {
    title: "練習ログ",
    notFound: "コンテンツが見つかりませんでした。",
    savingDots: "保存中...",
    saveFailed: (reason: string) => `保存失敗: ${reason}`,
    pulls: (n: number) => `${n} pull`,
    // サマリータイル
    statTotalPulls: "総 pull",
    statRecentShown: (n: number) => `直近 ${n} 件を表示`,
    statPracticeDays: "練習日数",
    daysValue: (n: number) => `${n} 日`,
    // 2026-10-06: 練習日数の下にログの合計時間 (戦闘時間ではない)。
    // ⚠ 数え方 (`totalLogMs`) の 30 分・3 時間を変えたら、この説明 (ja / en) も直す。
    statLogTotal: (dur: string): string => `ログ合計 ${dur}`,
    statLogTotalTitle:
      "各ログの開始から最後の pull の終わりまでの合計 (pull の間の休憩を含む。ログの開始は最初の pull の 30 分前まで数える。pull の間の休憩は 1 回 60 分まで数える。同じ時間帯に重なるログは 1 回だけ数える)",
    statBest: "最深到達",
    kill: "討伐",
    hpLeft: (pct: string) => `残 ${pct}`,
    hpLeftCompact: (pct: string) => `残${pct}`,
    // 2026-12-29: 絶でフェーズと並べる「残」は、そのフェーズのボスの残り HP (FFLogs の
    // 画面と同じ)。取れていない pull は戦闘全体の残りだと分かるように書き分ける。
    // ⚠ 幅は残の列 (4.25rem) に収まる長さにする。
    hpLeftWhole: (pct: string): string => `全体の残 ${pct}`,
    hpLeftWholeCompact: (pct: string): string => `全体${pct}`,
    hpLeftBossTitle: (whole: string): string =>
      `そのフェーズのボスの残り HP (戦闘全体では残 ${whole})`,
    hpLeftWholeTitle:
      "戦闘全体の残り (そのフェーズのボスの残り HP は、ログから取れていないか、手動の記録に入っていません)",
    statClear: "クリア",
    statFloorClear: (floor: string) => `${floor}クリア`,
    clearCount: (n: number) => `${n} 回`,
    fastestClear: (dur: string) => `最速 ${dur}`,
    firstClear: (date: string) => `初クリア ${date}`,
    // 日ごとの到達度
    timelineTitle: "日ごとの到達度",
    timelineLegend: "バー = ベスト到達度 / 右端の旗 = 記録更新",
    recordFlagTitle: "この日にそれまでの自己ベストを更新しました",
    firstKillFlagTitle: "この日が初討伐です",
    phaseFirstReachTitle: "初到達まで",
    phaseFirstReachHint:
      "各フェーズに初めて到達した pull までの累計戦闘時間 (その pull を含む)。カッコ内は何本目の pull か",
    phaseFirstReachAria: "各フェーズへの初到達",
    // L-1 (2026-09-08): 零式の層ごとの初討伐。絶の「初到達まで」の層版。
    floorClearTitle: "各層の初討伐",
    floorClearHint:
      "その層を初めて討伐した pull までの、その層だけの累計戦闘時間 (その pull を含む)。「N pull」はその層で何本目か、「通算 N」はティア開始から数えて何本目か。初討伐の日時は各行の hover で表示",
    floorClearAria: "各層の初討伐",
    floorClearOverall: (n: number) => `通算 ${n}`,
    floorClearHover: (date: string, time: string, overall: number) =>
      `初討伐 ${date} ${time} 開始の pull (ティア通算 ${overall} pull 目)`,
    timelineLegendFloors: " / 縦線 = 層の境目",
    timelineLegendPhases: " / 縦線 = フェーズの境目",
    openDayTitle: (date: string) => `${date} のセッション振り返りを開く`,
    dayBestTitle: "その日のベスト到達",
    firstKillAria: "初討伐",
    recordAria: "自己ベスト更新",
    showRecentOnly: "直近 10 日だけ表示",
    showRemainingDays: (n: number) => `残り ${n} 日を表示`,
    pullNotListed: (n: number): string => `#${n} の行は、この練習ログの一覧にありません`,
    // UI-1 (2026-09-08): プル・ボックス列 (1 pull = 1 小箱)。
    pullBoxAria: "この日の pull を 1 つずつ並べた列",
    pullBoxLegendFloor: "数字 = 層 / ✓ = 討伐",
    pullBoxLegendPhase: "数字 = フェーズ / ✓ = 討伐",
    pullBoxLegendIntermission: "数字 = フェーズ / 幕 = 幕間 / ✓ = 討伐",
    pullBoxUnknownSegment: "区間不明",
    pullBoxTitle: (o: {
      index: number;
      clock: string;
      segment: string;
      result: string;
      duration: string;
      deaths: number | null;
    }) =>
      `${o.index} 本目 ${o.clock} / ${o.segment} / ${o.result} / 戦闘 ${o.duration}` +
      (o.deaths === null ? "" : ` / 死亡 ${o.deaths}`),
    // セッション振り返り
    sessionsTitle: "セッション振り返り",
    allFloors: "全層",
    floorFilterTitle: (floor: string) => `${floor}の pull だけ表示`,
    // UI-5 (2026-09-08): 区間の絞り込みセグメント。選択は URL に載る。
    floorFilterAria: "層で絞り込む",
    floorFilterAllTitle: "すべての層の pull を表示 (URL の ?floor= を外す)",
    phaseFilterAria: "フェーズで絞り込む",
    phaseFilterAllTitle: "すべてのフェーズの pull を表示 (URL の ?phase= を外す)",
    phaseFilterTitle: (phase: string) => `${phase} まで到達した pull だけ表示`,
    floorShort: (n: number) => `${n}層`,
    floorRange: (from: number, to: number) => `${from}-${to}層`,
    // 日の行
    combatTime: (dur: string) => `戦闘 ${dur}`,
    dayDeathsTitle: "この日の死亡数 (取得済みの pull の合計)",
    dayDeathsMissing: "この日の死亡数は未取得です",
    difficultyTitle: "コンテンツの難易度 (コンテンツ編集で変更できます)",
    videoOffset: "動画オフセット",
    setVideoOffsetTitle: "この report の動画とオフセットを設定",
    editVideoTitle: "この動画の URL とオフセットを編集",
    // 2026-10-05 (F-6 の C-2): YouTube のチャプター。
    chapters: "チャプター",
    chaptersTitle: (name: string): string =>
      `${name} の YouTube チャプターをコピー (説明欄に貼るとチャプターになります)`,
    chaptersIntro: "開始前",
    chaptersNone:
      "チャプターを作れません (動画に映っている pull が足りないか、オフセットが合っていません)",
    chaptersCopied: (n: number): string => `チャプターをコピーしました (${n} 件)`,
    chaptersCopyFailed: "コピーできませんでした (ブラウザがクリップボードを許可していません)",
    addVideo: "動画を追加",
    addVideoTitle: "この report にもう 1 本の動画を紐づける (オフセットは動画ごと)",
    videoNth: (n: number) => `動画 ${n}`,
    deleteReport: "ログ削除",
    deleteReportAria: (code: string) => `レポート ${code} を練習ログから削除`,
    deleteReportTitle: "このレポートを練習ログから削除 (以後も取り込まない)",
    dayWipeCausesTitle:
      "この日の wipe で最初に落ちた人の致命の一撃 (技名) を数えたもの。「環境」は敵の技でない死亡 (落下・外周の壁など)",
    wipeCauses: "ワイプ原因",
    // pull 行
    // UI-14 (2026-09-08): pull の構造化リキャップ (展開パネル)。
    pullDetailToggleNth: (n: number): string =>
      `この日の ${n} 番目の pull — 押すと死亡の一覧を開く`,
    // 2026-10-07 C-3: 同じ夜を 2 人が上げたログの、数えない側の pull。
    duplicatePull: "別のログと同じ pull (数えない)",
    duplicatePullTitle:
      "同じ夜を別の人も FFLogs に上げていて、この pull はもう一方のログにも入っています。pull 数・クリア数・ワイプ原因などの集計では 1 回だけ数えます (同じ日の行に出ているときは番号も同じ。別の日にあるときは番号を「—」にしています)",
    pullDetailNoDeaths: "この pull に死亡はありません",
    pullDetailMissing:
      "この pull の死亡イベントは取得できていません (代替経路で取り込んだレポート、または同期の時間切れ)。同期をもう一度実行すると入ることがあります。",
    // W-10 (2026-09-08): 軽減表の雛形 (ボスの被ダメージ時系列)。
    mitDraftLoad: "軽減表の雛形を作る",
    mitDraftHint:
      "この pull でボスが撃った大きい技を 時刻 / 技名 / 対象人数 / ダメージ の表にします。Sheets に貼れる形でコピーできます (押したときだけ取得。保存はしません)",
    mitDraftLoading: "FFLogs から取得中…",
    mitDraftEmpty:
      "大きい被弾が見つかりませんでした (継続ダメージだけの pull か、代替経路で取り込んだレポートです)",
    mitDraftCount: (n: number): string => `${n} 行`,
    mitDraftTruncated: "上限で打ち切り (大きい技は前半に出そろいます)",
    mitDraftCopy: "貼り付け用にコピー",
    mitDraftCopied: (n: number): string =>
      `${n} 行をコピーしました (Sheets にそのまま貼れます)`,
    mitDraftColTime: "時刻",
    mitDraftColAbility: "技名",
    mitDraftColTargets: "対象",
    mitDraftColTotal: "合計",
    mitDraftColMax: "最大",
    mitDraftNote:
      "軽減の判定と軽減率の計算はしていません (パッチごとに変わるため)。実測値だけを並べています。",
    // W-8 (2026-09-08): 死亡の直前 (FFLogs から押されたときだけ取る)。
    leadUpLoad: "死亡の直前を読む",
    leadUpHint:
      "FFLogs から、それぞれの死亡の直前 (致命の一撃を受ける前) の HP / シールドと、そのときかかっていた効果を取ります (押したときだけ取得。保存はしません)",
    leadUpLoading: "FFLogs から取得中…",
    leadUpEmpty: "死亡時点の情報は取れませんでした",
    // 2026-12-15: 時刻しか返らなかったとき (本番の実データがこの形だった)。
    leadUpTimeOnly:
      "FFLogs からは死亡の時刻しか返りませんでした。HP・シールド・かかっていた効果は取れていません (時刻は上の一覧のとおりです)。",
    leadUpHp: (hp: string): string => `HP ${hp}`,
    leadUpShield: (n: number): string => `シールド ${n}%`,
    leadUpDamageDown: "ダメージダウン",
    leadUpAuras: (names: string): string => `効果: ${names}`,
    // 2026-12-17: 既定は軽減・防御と弱体だけ。ほか (攻撃用のバフ・食事など) は数だけ。
    leadUpDefense: (names: string): string => `軽減: ${names}`,
    leadUpDebuffs: (names: string): string => `弱体: ${names}`,
    leadUpNoDefense: "軽減なし",
    leadUpOthers: (n: number): string => `ほか ${n}`,
    leadUpShowAll: "攻撃用などの効果も出す",
    leadUpShowDefense: "軽減と弱体だけにする",
    leadUpNote:
      "致命の一撃を受けたときの、軽減・防御の効果と弱体だけを出しています (攻撃用のバフ・食事などは「ほか」の数だけ。名前はマウスを載せると出ます)。軽減率の計算はしていません。シールドは最大 HP に対する割合です。",
    leadUpNoteAll:
      "軽減率の計算はしていません (パッチごとに変わるため)。致命の一撃を受けたときにかかっていた効果をそのまま並べています。シールドは最大 HP に対する割合です。",
    // W-7 (2026-09-08): ミス注釈 (pull ごとの「なぜ崩れたか」)。
    pullNoteEmpty: "注釈なし",
    pullNoteAdd: "注釈",
    pullNoteDelete: "この注釈を削除",
    pullNoteDeleteConfirmTitle: "この注釈を削除しますか？",
    pullNoteDeleteConfirmDescription: "削除した注釈は元に戻せません。",
    pullNoteScopeTeam: "チーム",
    pullNoteScopeSelf: "自分",
    pullNoteSelfMark: "●",
    pullNoteTagAria: "注釈のタグ",
    pullNotePlaceholder: "一言 (任意)",
    pullNoteTags: {
      "aoe-hit": "AoE 被弾",
      "mit-missing": "軽減不足",
      "switch-late": "スイッチ遅れ",
      position: "散開 / 位置",
      knockback: "ノックバック",
      "add-handling": "雑魚処理",
      "heal-timing": "回復が間に合わず",
      "call-missed": "コール漏れ",
      downtime: "火力不足 / 時間切れ",
      other: "その他",
      // 2026-12-16: ミスの理由ではなく、ワイプ原因の集計から外す印。
      discard: "数えない (捨て・リセット)",
    },
    // 傾向カード + Discord 用の本文。
    pullNoteTrendTitle: "ミス注釈の傾向",
    pullNoteTrendSubtitle: (n: number): string => `チーム帰属 ${n} 件`,
    pullNoteTrendEmpty:
      "まだ注釈がありません。pull の番号を押して開くと、その pull に注釈を付けられます。",
    pullNoteTrendTruncated: "直近 400 件まで",
    pullNoteDigestCopy: "振り返りをコピー",
    pullNoteDigestCopied: "振り返りをコピーしました (Discord に貼れます)",
    pullNoteDigestHeader: (name: string): string => `${name} の振り返り`,
    pullNoteDigestSelf: (n: number): string => `(個人メモ ${n} 件は本文に出していません)`,
    pullNoteDigestEmpty: "- チーム帰属の注釈はありません",
    // 2026-10-06: 傾向の行の hover (注釈 1 件 = 1 行)。日時と通算の書き方は
    // 初討伐カードの floorClearHover に揃える。
    pullNoteHoverLine: (
      date: string | null,
      time: string | null,
      overall: number | null,
      note: string | null,
    ): string =>
      (date && time
        ? `${date} ${time} 開始の pull` + (overall ? ` (ティア通算 ${overall} pull 目)` : "")
        : "日時の分からない pull (明細の範囲外)") + (note ? `: ${note}` : ""),
    pullNoteHoverMore: (n: number): string => `ほか ${n} 件`,
    pullDetailUnknownAbility: "技名不明",
    pullDetailSincePrev: (sec: number): string => `+${sec}s`,
    // 2026-12-24: 敵の技でない死亡に添える、最後に受けた技。
    lastHitHint:
      "「推定」は、落ちる前の 10 秒以内に最後に受けた敵の技です。死因ではなく、どの場面で落ちたかの手がかりです (通常攻撃と継続ダメージは飛ばします)",
    lastHitGap: (sec: number): string => ` (${sec} 秒前)`,
    lastHitBreakdown: (
      hits: Array<{ ability: string; count: number }>,
      rest: number,
      none: number,
    ): string =>
      `推定: ${hits.map((h) => `${h.ability} ×${h.count}`).join("・")}` +
      (rest > 0 ? `・ほか ×${rest}` : "") +
      (none > 0 ? ` (手がかりなし ×${none})` : ""),
    startTimeTitle: "戦闘開始時刻 (JST)",
    durationTitle: "戦闘時間",
    partyDpsTitle: "PT 合計 DPS (個人の内訳は保存していません)",
    partyDpsMissing: "PT 合計 DPS は未取得です",
    // L-6 (2026-09-08): 練習 pull の DPS は「途中で落ちた分だけ低い」だけで
    // 判断材料にならないため、クリア pull だけに出す。
    partyDpsClearOnly:
      "PT 合計 DPS はクリアした pull だけに出します (練習中の pull は途中で落ちた分だけ低くなり、比較の意味がありません)",
    deathsTitle: "死亡数",
    deathsMissing: "死亡数は未取得です",
    wipeFirstDeath: (t: string) => `最初の死亡: ${t}`,
    wipeCluster: (n: number) => ` / 10 秒以内に ${n} 人`,
    wipeDeaths: (n: number) => ` / 死亡 ${n}`,
    openFflogsTitle: "FFLogs でこの pull を開く",
    deathsViewTitle: "この pull の死亡一覧 (死亡直前の被ダメ / 回復) を開く",
    deathsViewAria: "死亡一覧を開く",
    damageTakenTitle: "この pull の被ダメージ (何で削られたか) を開く",
    damageTakenAria: "被ダメージを開く",
    xivAnalysisTitle: "XIVAnalysis でこの pull を解析する",
    videoMomentTitle: "動画のこの瞬間から再生",
    videoMomentTitleNamed: (name: string) => `${name} のこの瞬間から再生`,
    // L-6 (2026-09-08): 動画チップを 1 グループに畳んだので、2 本目以降は
    // 番号しか出ない。時刻は title 側に入れる。
    videoMomentTitleNamedAt: (name: string, clock: string) =>
      `${name} の ${clock} から再生 (この pull の開始)`,
    // 2026-10-02: 録画開始より前に始まった pull (動画上の秒が負)。リンクは
    // 動画の先頭に丸まるので、押しても開始の場面には飛べないことを書く。
    videoMomentOutsideTitle: (name: string, gap: string) =>
      `${name} に開始の場面は映っていません (この pull は録画開始の ${gap} 前に始まっています)。押すと動画の先頭を開きます`,
    video: "動画",
    // 総 pull の内訳チップ
    breakdownAria: "pull 数の内訳",
    breakdownTitleTruncated: "表示中の明細の内訳 (古い pull は含まれません)",
    breakdownTitle: "層 / フェーズごとの pull 数",
    // ワイプ原因カード
    wipeCausesHint:
      "各 wipe で最初に落ちた人の致命の一撃 (killing blow) を技名で数えています。DoT や遅れて倒れた場合は真因と一致しないことがあります。「環境」は敵の技でない死亡 (落下・外周の壁など) で、FFLogs にも技名がありません。「推定」はその直前に受けた技で、死因ではありません",
    wipeCausesSub: (n: number) => `初死亡の技 / ${n} wipe`,
    shownOnly: " (表示中の分)",
    wipeCausesAria: "ワイプ原因の内訳",
    wipePhaseAria: "初死亡が起きたフェーズ",
    wipePhaseTitle: "最初の死亡が起きたフェーズごとの wipe 数",
    // 2026-12-17: 初死亡のフェーズを、右のカードと同じ形の表にした。
    wipePhaseSection: "初死亡のフェーズ",
    wipePhaseCount: "wipe",
    // 2026-12-17: 手動の記録の pull はフェーズ・死亡が無いので数えない (母数に出す)。
    manualPullsExcluded: (n: number): string => `手動の記録 ${n} pull は含まない`,
    // 技ごとの推移カード (2026-12-24)
    wipeWeeksTitle: "技ごとの推移",
    wipeWeeksSub: "初死亡の技を週ごとに (火〜月)",
    wipeWeeksAria: "初死亡の技の、週ごとの回数の表",
    wipeWeeksAbility: "技",
    wipeWeeksRecent: (md: string, wipes: number): string =>
      `直近 2 週 (${md} から、wipe ${wipes} 回) で多い技:`,
    wipeWeeksTimes: (n: number): string => `${n} 回`,
    wipeWeeksQuiet: "直近 2 週は 0 回:",
    wipeWeeksJoin: "・",
    wipeWeeksRange: (start: string, end: string): string => `${start} 〜 ${end}`,
    wipeWeeksRowTitle: (ability: string, n: number): string => `${ability} / 合計 ${n} 回`,
    wipeWeeksCell: (
      ability: string,
      from: string,
      to: string,
      n: number,
      wipes: number,
      pct: number,
    ): string => `${ability} / ${from} 〜 ${to}: ${n} 回 (その週の wipe ${wipes} 回の ${pct}%)`,
    wipeWeeksOthers: "その他",
    wipeWeeksOthersTitle: "上に載せていない技の合計",
    wipeWeeksTotal: "wipe の数",
    wipeWeeksLegend:
      "数字は回数、色の濃さはその週の wipe のうちの割合。上から戦闘の早い順。技は 1 週に 2 回以上のものから、割合の高い 8 つまで。環境は敵の技でない死亡 (落下・外周の壁など)。",
    wipeWeeksLegendGroups: "太字の行は、載せていない技も入れた合計。",
    wipeWeeksLevels: ["5% 未満", "5〜10%", "10〜20%", "20〜35%", "35〜60%", "60% 以上"],
    // フェーズ滞在時間カード
    phaseTimeTitle: "フェーズ滞在時間",
    phaseTimeTotal: (t: string) => `合計 ${t}`,
    // 2026-12-17: 見出しの横から下の 1 行へ移した (2 行に折り返していた)。
    phaseTimeCoverage: (n: number, manual: number, missing: number): string =>
      `${n} pull の集計` +
      (manual > 0 ? ` · 手動の記録 ${manual} pull は含まない` : "") +
      (missing > 0 ? ` · フェーズの分からない ${missing} pull を除く` : ""),
    phaseTimeStay: "滞在",
    phaseTimeUnknownTitle: "滞在時間はまだ取れていません (フェーズの切り替わりが無い古い pull だけで到達しています)",
    phaseTimeShare: "割合",
    phaseTimePartialTitle:
      "フェーズ遷移は 2026-09-06 以降に FFLogs v2 (OAuth) 経路で取得した pull にだけ入ります。古い pull は同期の取り直し (1 回 40 レポート) で順に埋まりますが、unlisted / private で v1 経路になったレポートには入りません (同期結果の「経路」を参照)",
    phaseTimeAria: "フェーズごとの滞在時間",
    // 2026-12-16 (調査 第 5 回): 直近 2 週の「どのフェーズで止まっているか」。
    phaseFunnelTitle: "直近 2 週の突破",
    // 2026-12-17: 列の名前を直し (「そこで終了 / 次へ」が直感的でない)、範囲は
    // マウスを載せなくても見える形 (`phaseFunnelRange`) にした。
    phaseFunnelHint:
      "ログのある最後の日から 2 週の pull を、到達した最も遠いフェーズで数えます (手動の記録は入りません)。到達 = そのフェーズまで来た pull / ここで全滅 = そのフェーズで終わった pull / 突破率 = 到達のうち次のフェーズへ進んだ割合 (最後のフェーズは討伐の数)",
    phaseFunnelRange: (from: string, to: string, n: number): string =>
      `${from}〜${to} · ${n} pull`,
    phaseFunnelAria: "フェーズごとの到達・ここで全滅・突破率",
    phaseFunnelPhase: "フェーズ",
    phaseFunnelReached: "到達",
    phaseFunnelEnded: "ここで全滅",
    phaseFunnelNext: "突破率",
    phaseFunnelKills: (n: number): string => `討伐 ${n}`,
    phaseSpanAria: (label: string) => `フェーズ滞在: ${label}`,
    // 取り込めていないレポート
    failedTitle: "取り込めていないレポート",
    unassigned: "コンテンツ未割当",
  },
  logsEmpty: {
    title: "練習ログがまだありません",
    intro:
      "FFLogs のレポートを取り込むと、pull 数・到達度・残 HP% がここに並びます。取り込み方は 2 つです。",
    syncStrong: "「ログを同期」を押す",
    syncText:
      "— 動画に FFLogs の URL が紐づいているか、コンテンツ編集で zone ID / マッチワードを設定してあるか、レポートの zone 名が 一致すれば、このコンテンツのログとして取り込まれます。",
    importStrong: "「URL から取り込む」に貼る",
    importText:
      "— 一覧に出てこない unlisted (限定公開) のレポートは、URL を直接貼れば取り込めます。",
    privateNote:
      "private (非公開) のレポートだけは、FFLogs の公開設定を unlisted 以上に変えるか、本人の FFLogs 連携が必要です。",
    dataSource: "データ元:",
    analysis: " / 解析: ",
  },
  logsSync: {
    button: "ログを同期",
    buttonBusy: "同期中...",
    toastDone: (reports: number, pulls: number) =>
      `同期完了 — ${reports} レポート / ${pulls} pull`,
    reattributed: (n: number) => ` / 再分類 ${n}`,
    videosBridged: (n: number) => ` / 動画に紐づけ ${n}`,
    failedSuffix: (n: number) => ` (失敗 ${n} — 理由は下に表示)`,
    // 2026-10-05: 詳細 (PT DPS・死亡数・ワイプ原因) を取れなかった pull。
    detailsMissingSuffix: (n: number) =>
      ` / 詳細を取れなかった pull ${n} (次の同期で取り直します)`,
    // 2026-10-06: FFLogs が古いレポートを保管扱いにしていて詳細を返さない。
    detailsArchivedSuffix: (n: number) =>
      ` / FFLogs の保管扱いで詳細が無い pull ${n} (古いレポートのため取り直しません)`,
    truncatedSuffix: " ※途中まで",
    routeSuffix: (v2: number, fallback: number) =>
      ` / 経路: v2 ${v2} 件・代替 ${fallback} 件 (代替経路はフェーズ・死亡情報なし)`,
    remainingSuffix: (n: number) =>
      ` ※残り ${n} レポートは次回 — もう一度「ログを同期」を押すと続きを取得します`,
    // W-5 (2026-09-07): 自動発見の結果。
    discovered: (n: number): string => `自動発見: 新しいレポート ${n} 件を候補に追加しました`,
    discoveryNote: (reason: string): string => `自動発見: ${reason}`,
    // W-6 (2026-09-08): 出席の自動突合。
    attendanceMatched: (rows: number): string =>
      `出席の突合: ${rows} 件をメンバーに紐づけました`,
    attendanceUnresolved: (rows: number, names: string): string =>
      `出席の突合: ${rows} 件を紐づけ / 対応表に無い名前: ${names} — 設定のメンバー一覧で「ログ名」に入れてください`,
    // 2026-10-06: 詳細は取れたのに参加者名を 1 人も読めなかった (取得側の問題)。
    attendanceNoNames: (reports: number): string =>
      `出席の突合: ${reports} 件のレポートで参加者名を読めませんでした (FFLogs の応答の形が変わった可能性。ログ名の設定では直りません)`,
    failuresTitle: (n: number) =>
      `今回の同期で取得できなかったレポート (${n} 件)`,
    // レポート削除
    deleteConfirmTitle: (code: string) =>
      `レポート ${code} を練習ログから削除しますか？`,
    deleteConfirmDescription:
      "このレポートの pull をすべて削除し、以後の同期でも取り込まないようにします (「URL から取り込む」の「除外しているレポート」から解除できます)。",
    deleteFailed: (reason: string) => `削除失敗: ${reason}`,
    deleted: (n: number) => `${n} pull を削除し、今後は取り込みません`,
  },
  logsImport: {
    button: "URL から取り込む",
    title: "レポート URL から取り込む",
    descA:
      "unlisted (限定公開) レポートは一覧からの自動発見ができないため、 URL を貼り付けて取り込みます (1 回につき最大 25 件)。",
    descLink: "FFLogs",
    descB:
      "の一覧ページはリンク文字にしか名前が出ず、通常のコピーでは URL が 取れないため、下の",
    descStrong: "抽出ブックマークレット",
    descC: "を使うのが 最短です。",
    bookmarkletTitle: "一覧から URL を一括コピーする (初回のみ設定)",
    step1: "下のボタンで抽出コードをコピー",
    step2:
      "ブラウザで新しいブックマークを作り、URL 欄に貼り付けて保存 (名前は「FFLogs URL 抽出」など)",
    step3: "FFLogs のレポート一覧ページを開いた状態でそのブックマークをクリック",
    step4: "「N 件のレポート URL をコピーしました」と出たら、下の欄に貼り付け",
    copyBookmarklet: "抽出ブックマークレットをコピー",
    toastCopied: "抽出ブックマークレットをコピーしました",
    toastCopyFailed: "コピー失敗（ブラウザの権限を確認してください）",
    pasteLabel: "貼り付け",
    pastePlaceholder: "https://www.fflogs.com/reports/... (改行区切りで複数可)",
    detected: (n: number) => `${n} 件のレポートを検出しました`,
    notDetected: "レポート URL が未検出です",
    submit: (n: number) => `${n} 件を取り込む`,
    submitBusy: "取り込み中...",
    // 2026-09-07: 診断 / 手動割り当て
    diagnose: "診断",
    diagnosing: "診断中...",
    diagHint:
      "取り込んだのに出ないときは「診断」で、台帳 (取得できたか / zone) と pull の保存先を確認できます。",
    diagNotInLedger: "台帳に無い — まだ取り込まれていません (このダイアログから取り込んでください)",
    diagBlocked: "除外リストに入っています (誤取り込みとして削除済み)",
    diagFailed: (reason: string) => `取得失敗: ${reason}`,
    diagOk: (zone: string, title: string, cat: string) =>
      `取得済み — zone: ${zone} / タイトル: ${title} / 台帳のカテゴリ: ${cat}`,
    diagZoneCategory: (cat: string) => `zone から決まるコンテンツ: ${cat}`,
    diagNone: "(なし)",
    diagFights: (total: number, here: number, other: number, none: number) =>
      `pull ${total} 件 — このコンテンツ ${here} / 別コンテンツ ${other} / 未分類 ${none}`,
    diagName: (name: string, count: number, resolved: string) =>
      `${name} × ${count} → 分類器: ${resolved}`,
    diagProgress: (kills: number, noPct: number, noPhase: number) =>
      `到達度: クリア ${kills} / 残 HP% 未取得 ${noPct} / フェーズ未取得 ${noPhase}`,
    diagProgressRaw: (min: number, max: number) => ` · 残 HP% の生値 ${min}〜${max}`,
    diagDates: (dates: string) => `日付: ${dates}`,
    diagUnresolved: "決められない",
    diagUnnamed: "(名前なし)",
    recategorize: "いまの分類器で再分類",
    recategorizeBusy: "再分類中...",
    recategorized: (moved: number, unchanged: number) =>
      moved > 0
        ? `${moved} pull を正しいコンテンツへ移しました (${unchanged} pull は変更なし)`
        : `移動が必要な pull はありませんでした (${unchanged} pull を確認)`,
    assign: (n: number) => `残り ${n} pull をこのコンテンツに割り当て`,
    assignBusy: "割り当て中...",
    assigned: (reports: number, fights: number) =>
      `${reports} レポート / ${fights} pull をこのコンテンツに割り当てました`,
    toastDone: (reports: number, pulls: number) =>
      `取り込み完了 — ${reports} レポート / ${pulls} pull`,
    // 2026-12-29: 時間か FFLogs の回数の上限で、取りに行けなかった分。
    remainingSuffix: (n: number, rateLimited: boolean) =>
      rateLimited
        ? ` ※残り ${n} レポートは取り込めていません (FFLogs の回数の上限)。1 時間ほど待ってから、もう一度取り込んでください`
        : ` ※残り ${n} レポートは取り込めていません (時間切れ)。もう一度取り込むと、続きから取得します`,
    // 2026-12-09 監査 RF-4: 除外しているレポートの一覧と解除
    blockedTitle: (n: number) => `除外しているレポート (${n})`,
    blockedHint:
      "誤取り込みとして削除したレポートです。除外を解いても pull は自動では戻りません — 上の欄に URL を貼って取り込み直してください (動画や日付に紐づいていれば、次の同期でも戻ります)。",
    blockedOn: (date: string) => `${date} に除外`,
    unblock: "除外を解く",
    unblocking: "解除中...",
    unblockLabel: (code: string) => `レポート ${code} の除外を解く`,
    unblocked: "除外を解きました",
  },
  logsDifficulty: {
    button: "取り込み設定",
    buttonTitle: "取り込む難易度の下限を設定 (ノーマル混入の防止)",
    title: "取り込む難易度の下限",
    descA:
      "ノーマルなど別難易度のレポートを取り込まないようにできます。 FFLogs の難易度は数値で、コンテンツ種別によって値が変わります (公開された対応表がありません)。",
    descStrong: "下の実測値を見て",
    descB: "、残したい難易度の最小値を 入れてください。空にすると制限なしに戻ります。",
    observedTitle: "取り込み済みの難易度",
    observedEmpty: "難易度が記録された pull がまだありません",
    minLabel: "下限 (空 = 制限なし)",
    minPlaceholder: "例: 101",
    hint:
      "既に取り込んだ pull はこの設定では消えません。個別のレポートは 日ごとの一覧にあるゴミ箱から削除してください。",
    errNotNumber: "数値で入力してください",
    toastCleared: "難易度の制限を解除しました",
    toastSet: (value: number) => `難易度 ${value} 未満を取り込まないようにしました`,
  },
  /** W-3 セッションサマリー (2026-09-07)。 */
  sessionSummary: {
    label: "セッション",
    // 2026-10-07: 練習の時間は pull の時間 + 休憩 (1 回 60 分まで)。ログ合計と同じ数え方。
    // 2026-12-17: 「拘束」を「練習」に、「平均」を「1 pull 平均」に (分かりにくいとの声)。
    title:
      "この日の練習の時間・実戦闘時間・1 pull の平均の長さ (練習 = 最初の pull から最後の pull まで。pull の間の休憩は 1 回 60 分まで数える)",
    span: (dur: string) => `練習 ${dur}`,
    fight: (dur: string) => `戦闘 ${dur}`,
    downtime: (dur: string, pct: number) => `戦闘外 ${dur} (${pct}%)`,
    downtimeTitle:
      "練習の時間から実戦闘時間を引いた値です。休憩・解説・作戦会議・リセット待ちを含みます (「無駄な時間」ではありません)。",
    avgPull: (dur: string) => `1 pull 平均 ${dur}`,
    killWipe: (kills: number, wipes: number) => `討伐 ${kills} / ワイプ ${wipes}`,
  },
  /** W-31 チーム実績バッジ (2026-09-07)。 */
  teamBadges: {
    title: "チーム実績",
    label: (kind: string): string =>
      kind === "firstClear"
        ? "初討伐"
        : kind === "flawless"
          ? "ノーデス討伐"
          : kind === "fastestClear"
            ? "最速討伐"
            : "討伐回数",
    hint: (kind: string): string =>
      kind === "firstClear"
        ? "最初に討伐した日 (登録ログのうち時系列で最初の討伐)"
        : kind === "flawless"
          ? "誰も倒れずに討伐した回があります (死亡数を取得できた討伐のみ判定)"
          : kind === "fastestClear"
            ? "討伐のうち戦闘時間が最短だったもの"
            : "登録ログに入っている討伐の回数",
    times: (n: number) => `${n} 回`,
  },
  /** W-4 進行トレンド (2026-09-07)。 */
  trend: {
    title: "進行トレンド",
    sessions: (n: number) => `${n} セッション`,
    cumulative: (n: number) => `累計 ${n} pull`,
    truncated: "表示中の明細のみ",
    chartAria: (sessions: number, best: number) =>
      `${sessions} セッションの到達度の推移 (最高 ${best}%)`,
    bestProgress: (pct: number) => `最高到達 ${pct}%`,
    pace: (sessions: number, pulls: number) =>
      `この調子ならあと ${sessions} セッション / ${pulls} pull (目安)`,
    paceTitle:
      "直近 5 セッションの伸びをそのまま延長した目安です。到達度は線形に伸びないので (最後のフェーズで止まるのが普通)、あくまで参考値として見てください。",
    noPace: "ペースの目安は出せません",
    noPaceTitle:
      "直近のセッションで最高到達が伸びていない (または既にクリア済み / セッションが 3 回未満) ため、延長する意味のある数字が出せません。",
    // 2026-09-08 実機要望: 目盛りと凡例。線の意味が画面に出ていなかった。
    axisPercent: (pct: number) => `${pct}%`,
    legendBest: "濃い線 = 最高到達 (下がらない)",
    legendDaily: "薄い線 = その日の到達度 (調子で上下する)",
    legendClear: "初討伐",
  },
  logsOffset: {
    title: "動画オフセットの設定",
    descA: "動画上で",
    descStrong: "最初の pull (一覧の #1) の戦闘が始まる時刻 (秒)",
    descB:
      "を 1 回だけ入れておくと、以降その日の全 pull の動画内 時刻が自動計算されます。例: 動画の 0:56 で #1 が始まるなら 「56」。",
    videoUrlLabel: "動画 URL",
    autofill: "自動入力",
    offsetLabel: "オフセット（秒）",
    offsetPlaceholder: "例: 56（動画の 0:56 で #1 の戦闘が始まる）",
    errOffset: "オフセットは秒数で入力してください",
    toastSaved: "保存しました",
    errNoVideo: "この report に紐づいた動画が見つかりませんでした",
    titleAdd: "動画の追加",
    multiHint:
      "同じ日に複数の動画 (前半/後半・視点違いなど) を紐づけられます。オフセットは動画ごとに別なので、投稿ごとに入れてください。",
    labelLabel: "表示名（任意）",
    labelPlaceholder: "例: 前半 / ヒラ視点",
    deleteVideo: "この動画を外す",
    deleteVideoConfirmTitle: "この動画の紐づけを外しますか？",
    deleteVideoConfirmDescription:
      "pull 側のログはそのまま残ります。開始位置の調整は消えるので、あとで紐づけ直すときは合わせ直しになります。動画側の Logs リンクも外れます (外さないと次の同期で自動で戻ります)。",
    toastDeleted: "動画の紐づけを外しました",
    // W-11 動画で合わせる (2026-09-07)。
    syncTitle: "動画を見ながら合わせる",
    syncHint:
      "動画を再生して、基準にする pull の戦闘開始の瞬間で止めてから「いまの位置を基準にする」を押すと、オフセットを秒数を数えずに決められます。",
    syncAnchorLabel: "基準にする pull",
    // 前半が映っていない動画では #1 を基準にできないため、映っている pull を選べる。
    // 番号は出さない (レポート内連番と pull 行の日単位連番が食い違うため)。
    syncAnchorOption: (clock: string): string => `${clock} の戦闘開始`,
    syncPick: "いまの位置を基準にする",
    syncSeek: "推定位置へ移動",
    syncCurrent: (clock: string): string => `動画の現在位置 ${clock}`,
    syncWaiting: "プレーヤーの再生位置を待っています (一度再生すると取れます)",
    syncUnavailable:
      "この動画では再生位置を読み取れません。オフセットは手入力してください。",
    syncYoutubeOnly:
      "動画を見ながらの調整は YouTube の URL のときだけ使えます (Google フォト / ニコニコ動画は再生位置を外から読めません)。",
    syncNoAnchor: "このレポートに pull がまだありません",
    syncNudgeMinus: "1 秒戻す",
    syncNudgePlus: "1 秒進める",
    syncPicked: (seconds: number): string => `オフセットを ${seconds} 秒にしました`,
    // 2026-10-02: タイトルが録画開始の時刻 (録画ソフトのファイル名) の動画から秒数を出す。
    fromTitle: "タイトルの録画時刻から計算",
    fromTitleHelp:
      "動画のタイトルが録画を始めた時刻 (例: 2025 05 27 22 00 57) なら、最初の pull との差を秒数にします。入れるだけなので、確かめてから保存してください",
    titleNoPulls: "このレポートの pull が無いので計算できません",
    titleNotFound: "この動画のタイトルが動画タブに見つかりません",
    titleNoTime: (title: string): string =>
      `タイトルに録画開始の時刻 (年 月 日 時 分 秒) がありません: ${title}`,
    titleTimeMismatch: (title: string): string =>
      `タイトルの時刻がこのレポートの pull と合いません (別の日の動画かもしれません): ${title}`,
    titlePicked: (seconds: number): string =>
      `タイトルの録画時刻からオフセットを ${seconds} 秒にしました (保存で確定)`,
    // 2026-09-07 実機: 数字だけでは正しいか判断できず、基準の pull を
    // 取り違えたまま保存されていた。意味を実時刻で言い直す。
    explainFirst: (clock: string, videoClock: string): string =>
      `この値は「最初の pull (${clock}) が動画の ${videoClock}」という意味です`,
    explainFirstMissing: (clock: string, gap: string): string =>
      `この値は「動画が最初の pull (${clock}) の ${gap} 後から始まる」という意味です — 最初の pull は映っていません`,
    explainVisible: (index: number, clock: string, videoClock: string): string =>
      `動画に最初に映る pull: #${index} (${clock}) = 動画の ${videoClock}`,
    explainNoneVisible: "この値ではどの pull も動画に映らないことになります",
  },
  // 2026-11-08: 手動の記録 (ACT が使えず FFLogs にログが無い日の分)。
  // ⚠ 何に入る / 入らないか (`practice-log-manual.ts` の docstring) を変えたら desc も直す。
  logsManual: {
    button: "手動で記録",
    buttonTitle: "FFLogs にログが無い日の分を手動で足す",
    titleNew: "手動の記録を足す",
    titleEdit: "手動の記録を直す",
    desc: "ACT が使えず FFLogs にログが無い日の分を、日の要約で足します。総 pull・層ごとの pull・練習日数・ログ合計・到達度・討伐数に入ります。戦闘時間・ワイプ原因・最速討伐・ノーデスには入りません。残% は、その層・フェーズのボスの残り HP を入れます。",
    dateLabel: "練習日",
    segmentsLabel: "区間ごとの pull",
    segmentFloor: "層",
    segmentPhase: "フェーズ",
    segmentUnknown: "不明",
    pullsLabel: "pull",
    killsLabel: "討伐",
    bestLabel: "最良の残%",
    // 欄が 4.25rem と狭いので「例:」を付けない (375px でも切れない長さ)。
    bestPlaceholder: "12.5",
    addSegment: "区間を足す",
    removeSegment: (label: string): string => `${label} の行を消す`,
    totalPulls: (n: number): string => `合計 ${n} pull`,
    minutesLabel: "練習時間 (分)",
    minutesHint: "ログ合計に足します。例: 150 = 2 時間 30 分",
    noteLabel: "メモ (任意)",
    notePlaceholder: "例: ACT が起動しなかった",
    saving: "保存中...",
    delete: "この記録を消す",
    deleteConfirmTitle: (date: string): string => `${date} の手動の記録を消しますか？`,
    deleteConfirmDescription:
      "練習ログの集計からその日の手動の分が外れます。FFLogs のログには影響しません。",
    toastSaved: "手動の記録を保存しました",
    toastDeleted: "手動の記録を消しました",
    errNoPulls: "pull 数を 1 以上入れてください",
    errNoPullsInRow: (label: string): string =>
      `${label} の行は討伐数か残% があるのに pull 数が空です。pull 数を入れるか、行を消してください`,
    errNumber: "数は半角の数字で入れてください",
    // 日の行
    badge: "手動",
    badgeTitle:
      "この日には手動の記録があります (pull 数・到達・討伐に入っています。戦闘時間には入りません)",
    panelTitle: "手動の記録",
    killsValue: (n: number): string => `討伐 ${n}`,
    bestValue: (pct: string): string => `残 ${pct}`,
    minutesValue: (dur: string): string => `練習 ${dur}`,
    edit: "直す",
    // 到達度の推移・サマリー
    timelineMarkTitle: "手動の記録を含む日",
    statIncluded: (n: number): string => `うち手動 ${n}`,
    // 層の初討伐 / フェーズの初到達
    milestonePartialTitle: "手動の記録の pull を含みます。時間はログの分だけです",
    milestoneFirstTitle: (date: string): string =>
      `${date} の手動の記録で初めて達成 (時間は分かりません。pull はその日までの合計)`,
  },
  // 2026-11-08: ログが欠けている日 (ユーザーの選択「開催日でどこにもログ無し」)。
  // ⚠ 判定 (`missingPracticeDays`) を変えたら hint も直す。
  logsMissing: {
    title: "ログが欠けている日",
    count: (n: number): string => `${n} 日`,
    hint: "スケジュールの開催日 (確定したもの。中止と有志練習は除く) のうち、どのコンテンツにもログも手動の記録も無い日です。範囲はこのコンテンツの最初の練習日から、別のコンテンツに移ったあとはこのコンテンツの最後の練習日まで。前日の分は毎朝の同期の前は欠けて見えることがあります。練習が中止になった日は、admin が「中止だった」でスケジュールの日程を中止にすると消えます。",
    record: "記録する",
    recordTitle: (date: string): string => `${date} の分を手動で記録する`,
    // 2026-11-08: 練習が中止になった日 (ユーザーの選択「カードから中止にする」)。
    cancel: "中止だった",
    cancelTitle: (date: string): string => `${date} は練習しなかった (スケジュールの日程を中止にする)`,
    cancelConfirmTitle: (date: string): string => `${date} を中止にしますか？`,
    cancelConfirmDescription:
      "スケジュールでこの日の確定した日程を中止にします (同期式では過去ログから除外します)。欠けている日と出席サマリーの集計から外れます。出欠の記録は残り、設定ダイアログの「中止した日程」(同期式は「過去ログから除外中の日程」) から元に戻せます。",
    cancelConfirmButton: "中止にする",
    toastCancelled: (date: string): string => `${date} を中止にしました`,
    showAll: (n: number): string => `残り ${n} 日を表示`,
    showLess: "直近だけ表示",
  },
  // 2026-12-23: 外部の AI が作った分析メモ (`analysis-memos-card.tsx`)。
  logsAnalysis: {
    title: "AI の分析",
    hint: "外部の AI が練習ログから作った分析です。「自動で公開」の印があるものは、人の確認を通っていません。",
    latest: "最新",
    close: "AI の分析を閉じる",
    autoPublished: "自動で公開",
    waiting: (n: number): string => `承認待ち ${n} 件`,
    // 日次が届いていない日の知らせ (管理者だけ) と、練習日の行からのリンク (2026-12-25)
    missingDaily: (n: number): string => `日次が未着 ${n} 日`,
    missingDailyTitle: "日次の分析が届いていない練習日",
    missingDailyHint: (days: number): string =>
      `管理者にだけ見えています。ログを取り込んだ後の昼 12 時を過ぎても、日次の分析が届いていない日です。分析を送る AI の側で、毎朝の実行が止まっていないかを確かめてください。${days} 日より前の日は出しません。`,
    fromDay: "この日の AI の分析",
    fromDayTitle: (date: string): string => `${date} の日次の分析を、上の「AI の分析」で開く`,
    newCount: (n: number): string => `新着 ${n} 件`,
    newMark: "新着",
    groupWeekly: "週次",
    groupDaily: "日次",
    count: (n: number): string => `${n} 件`,
    showAll: (n: number): string => `残り ${n} 件を表示`,
    showLess: "新しいものだけ表示",
    loadOlder: (n: number): string => `もっと読む (残り ${n} 件)`,
    loadFailed: "分析メモを読み込めませんでした。時間をおいて画面を読み直してください。",
    loading: "読み込み中...",
    retry: "もう一度読み込む",
    // 1 件の中身
    source: (generator: string, asOf: string): string => `AI の分析 (${generator}) · データは ${asOf} 時点`,
    edited: "管理者が一部を直しています",
    typeProblem: "課題",
    typeProgress: "良くなった点",
    typeNext: "次に試すこと",
    relationNew: "今回から",
    relationContinuing: "前回から継続",
    relationResolved: "前回から解消",
    countOf: (hit: number, of: number): string => `${of} 回中 ${hit} 回`,
    /** 前回との割合の差 (ポイント)。0 は変わらない。 */
    countDelta: (points: number): string =>
      points === 0 ? "前回と同じ" : `${points > 0 ? "+" : "−"}${Math.abs(points)} ポイント`,
    previousCount: (hit: number, of: number, pct: number): string =>
      `前回 ${of} 回中 ${hit} 回 (${pct}%)`,
    evidence: "根拠の pull",
    /** 練習日が分からないログの見出し。 */
    evidenceLog: (nth: number): string => `ログ ${nth}`,
    evidenceShowTitle: (fight: number): string => `#${fight} の行を、下の練習ログで見る`,
    evidenceLinkTitle: (code: string, fight: number): string => `FFLogs で開く (${code} の ${fight} 番)`,
    evidenceVideoTitle: (fight: number, name: string, at: string): string =>
      `#${fight} が始まる場面から動画を開く (${name} · ${at})`,
    // 技名などで探す欄 (2026-12-24)
    searchLabel: "技名などで過去の分析を探す",
    searchPlaceholder: "技名などで過去の分析を探す",
    search: "探す",
    searchClear: "一覧に戻る",
    searchFound: (q: string, n: number): string => `「${q}」は ${n} 件の分析に出てきます (新しい順)。`,
    searchLimited: (n: number): string => `新しい方から ${n} 件だけを出しています。`,
    searchNone: (q: string): string =>
      `「${q}」が出てくる分析はありません。分析の技名は略さない元の名前なので、名前の一部でも探せます。`,
    searchBodyOnly: "補足の長文に出てきます。押すと開きます。",
    noFindings: "表示できる項目がありません",
    readMore: "続きを表示",
    readLess: "折りたたむ",
    showBody: (n: number): string => `補足の長文を表示 (${n} 字)`,
    hideBody: "補足の長文を閉じる",
    // 横に並べる、ポータルの側の数字
    statsTitle: "同じ期間のポータルの集計",
    statsLine: (days: number, pulls: number, kills: number): string =>
      `${days} 日 / ${pulls} pull / 討伐 ${kills}`,
    statsPhase: (phase: number, pulls: number): string => `P${phase} 到達 ${pulls}`,
    statsPhasesShow: "フェーズごとの到達を表示",
    statsPhasesHide: "フェーズごとの到達を隠す",
    statsUnavailable: "集計を読み込めませんでした",
    pullsChanged: (then: number, now: number): string =>
      `このメモが届いた後に、同じ期間のログが変わっています (届いたとき ${then} pull → 今 ${now} pull)`,
    // 管理者
    draftsTitle: "承認待ちの下書き",
    draftsHint:
      "管理者にだけ見えています。項目ごとに採用するかを選び、文を直してから承認できます。自動で公開する設定でも、メンバーの名前が入っているもの、前に却下・取り下げ・削除をした日や週のもの、公開中の文を管理者が直しているものは、ここに残ります。",
    archivedTitle: "公開していないメモ",
    archivedHint: "却下・取り下げたもの。新しい方から 30 件まで、管理者にだけ見えます。",
    replacedTitle: "置き換わった前の版",
    replacedHint: "同じ日・週の新しい版が公開されて、入れ替わったもの。新しい方から 30 件まで、管理者にだけ見えます。",
    reasonRejected: "却下",
    reasonWithdrawn: "取り下げ",
    reasonReplaced: "新しい版に置き換え",
    fieldTitle: "題名",
    fieldSummary: "要約",
    adopt: "採用する",
    findingText: (n: number): string => `項目 ${n} の文`,
    adoptAria: (n: number): string => `項目 ${n} を採用する`,
    includeBody: "補足の長文も載せる",
    namesFound: (names: string): string =>
      `メンバーの名前に当たる語があります: ${names}。ジョブ名に直すか、その項目を外してください (機械の確かめなので、ほかの呼び名は見つけられません)。`,
    namesInBody: "補足の長文は直せません。名前があるときは載せないでください。",
    namesInGenerator: (names: string): string =>
      `出力元の名前に、メンバーの名前に当たる語があります: ${names}。出力元の名前はここでは直せません。公開したくないときは却下してください。`,
    namesUnchecked: "メンバーの名前が混ざっていないかを、機械で確かめられませんでした。文を読んで確かめてください。",
    approve: "承認して公開",
    approveBlocked: "採用する項目を 1 つ以上選び、題名・要約・文を空にしないでください",
    toastApproved: "分析メモを公開しました",
    reject: "却下する",
    rejectHint: "同じ内容がもう一度届いても、下書きには戻りません。理由は、送った AI が次に読んで直せます。",
    toastRejected: "下書きを却下しました",
    withdraw: "取り下げる",
    withdrawHint: "メンバーから見えなくなります。同じ内容がもう一度届いても、下書きには戻りません。",
    toastWithdrawn: "分析メモを取り下げました",
    reasonLabel: "理由 (任意)",
    reasonPlaceholder: "例: 4 本目のログが抜けている",
    reviewNote: (note: string): string => `理由: ${note}`,
    delete: "完全に消す",
    deleteConfirmTitle: "この分析メモを完全に消しますか？",
    deleteConfirm:
      "文は全部消えて、元に戻せません。同じ日・週の分析がまた届いたときに自動で公開しないように、対象の日と消したことだけを「公開していないメモ」に残します。公開をやめるだけなら、却下か取り下げを使ってください。",
    deleteReplacedConfirm: "新しい版に置き換わった旧版を、記録ごと消します。元に戻せません。",
    deleteErasedConfirm:
      "残っていた記録も消します。元に戻せません。この日・週の分析がまた届くと、自動で公開する設定では、承認なしで公開されるようになります。",
    erasedTitle: "中身を消した分析",
    erasedHint:
      "文は残っていません。この日・週の分析がまた届いても自動で公開しないように、消したことだけを残しています。",
    toastDeleted: "分析メモを消しました",
    actionFailed: (reason: string): string => `操作できませんでした: ${reason}`,
  },
  categoryStatus: {
    labels: {
      未着手: "未着手",
      練習中: "練習中",
      クリア済: "クリア済",
      休止中: "休止中",
    },
    changeAria: (label: string) => `ステータス: ${label} (クリックして変更)`,
  },
  categoryList: {
    pageTitle: "コンテンツ",
    pageDescription: "レイドコンテンツ単位で、軽減・ロット・攻略情報・動画などを切り替えます。",
    dbErrorTitle: "Supabase に接続できませんでした",
    dbErrorHint: "を Supabase Dashboard の SQL Editor で実行してください。詳細:",
    emptyTitle: "コンテンツがありません",
    emptyDescription: "右上の「コンテンツ追加」ボタンから登録できます。",
    statusUpdateFailed: (reason: string) => `ステータス更新失敗: ${reason}`,
    deleteConfirmTitle: (name: string) => `「${name}」を削除しますか？`,
    // 2026-12-09 監査 RG-7: 実際に一緒に消えるもの (schema の ON DELETE CASCADE) を
    // 並べる。以前は「ロット管理・軽減表・攻略情報」だけで、動画やミス注釈も消える
    // ことが伝わらなかった。練習ログの pull は消えずに「未分類」へ戻る (SET NULL)。
    deleteConfirmDescription:
      "このコンテンツの動画・攻略情報・画像・マクロ・マーカー・BiS・軽減表の設定・ロット管理 (消化チェックを含む)・練習ログのミス注釈と手動の記録と分析メモ・コンテンツごとのジョブ設定もすべて削除され、元に戻せません。FFLogs から取り込んだ pull は消えず、未分類に戻ります。",
    deleteFailed: (reason: string) => `削除失敗: ${reason}`,
    deleted: (name: string) => `「${name}」を削除しました`,
    dragHint: "· ドラッグで並び替え",
    timeToClear: "クリアまでの累計時間",
    timeSpent: "コンテンツ挑戦時間",
    dragHandleAria: (name: string) => `${name} の並び替えハンドル`,
    lockedTitle: (n: number) =>
      `このコンテンツは ${n} 個のロールに制限されています (あなたは閲覧不可)`,
    firstClearTitle: (date: string) =>
      `初クリア: ${date} (クリックでクリア日の動画へジャンプ)`,
    manualSuffix: " (手動入力)",
    recentImportsTitle: (n: number) => `過去7日で Discord から ${n} 件取り込み`,
    // UI-2 (2026-09-08): カードの日別到達度スパークライン。
    sparkCleared: "討伐",
    sparkBest: (pct: number) => `最高 ${pct}%`,
    sparkTitle: (days: number, pulls: number, best: string) =>
      `直近 ${days} 日の到達度の推移 (${pulls} pull / ${best})`,
    shortcutsAria: "サブページへのショートカット",
    menuAria: "コンテンツメニュー",
  },
} as const;

type LogsMessages = DeepWiden<typeof ja>;

export const en: LogsMessages = {
  logs: {
    title: "Practice logs",
    notFound: "Content not found.",
    savingDots: "Saving...",
    saveFailed: (reason) => `Save failed: ${reason}`,
    pulls: (n) => `${n} ${plural(n, "pull", "pulls")}`,
    statTotalPulls: "Total pulls",
    statRecentShown: (n) => `Showing the last ${n}`,
    statPracticeDays: "Practice days",
    daysValue: (n) => `${n} ${plural(n, "day", "days")}`,
    statLogTotal: (dur) => `Logs total ${dur}`,
    statLogTotalTitle:
      "Sum of each log from its start to the end of its last pull (includes breaks between pulls; the log start counts up to 30 minutes before the first pull; each break between pulls counts up to 60 minutes; overlapping logs are counted once)",
    statBest: "Best progress",
    kill: "Kill",
    hpLeft: (pct) => `HP ${pct}`,
    hpLeftCompact: (pct) => `HP ${pct}`,
    hpLeftWhole: (pct) => `HP ${pct} overall`,
    hpLeftWholeCompact: (pct) => `all ${pct}`,
    hpLeftBossTitle: (whole) => `Boss HP left in that phase (${whole} left of the whole fight)`,
    hpLeftWholeTitle:
      "HP left of the whole fight (the boss HP of that phase is missing from the log or the manual record)",
    statClear: "Clears",
    statFloorClear: (floor) => `${floor} clears`,
    clearCount: (n) => `${n}`,
    fastestClear: (dur) => `Fastest ${dur}`,
    firstClear: (date) => `First clear ${date}`,
    timelineTitle: "Progress by day",
    timelineLegend: "Bar = best progress / flag = new record",
    recordFlagTitle: "A new personal best was set on this day",
    firstKillFlagTitle: "First clear was on this day",
    phaseFirstReachTitle: "First reached in",
    phaseFirstReachHint:
      "Cumulative fight time up to and including the pull that first reached each phase. The number in brackets is which pull it was",
    phaseFirstReachAria: "First time each phase was reached",
    floorClearTitle: "First clear per floor",
    floorClearHint:
      "Fight time spent on that floor up to and including the pull that first cleared it. \"N pull\" is which pull it was on that floor, \"total N\" counts from the start of the tier. Hover for the date and time",
    floorClearAria: "First clear of each floor",
    floorClearOverall: (n) => `total ${n}`,
    floorClearHover: (date, time, overall) =>
      `First cleared on the pull that started ${date} ${time} JST (pull ${overall} of the tier)`,
    timelineLegendFloors: " / lines = floor boundaries",
    timelineLegendPhases: " / lines = phase boundaries",
    openDayTitle: (date) => `Open the session review for ${date}`,
    dayBestTitle: "Best progress that day",
    firstKillAria: "First kill",
    recordAria: "New personal best",
    showRecentOnly: "Show only the last 10 days",
    showRemainingDays: (n) => `Show ${n} more ${plural(n, "day", "days")}`,
    pullNotListed: (n) => `Row #${n} is not in this practice log list`,
    pullBoxAria: "Every pull of this day as one box each",
    pullBoxLegendFloor: "number = floor / ✓ = clear",
    pullBoxLegendPhase: "number = phase / ✓ = clear",
    pullBoxLegendIntermission: "number = phase / I = intermission / ✓ = clear",
    pullBoxUnknownSegment: "unknown",
    pullBoxTitle: (o) =>
      `Pull ${o.index} ${o.clock} / ${o.segment} / ${o.result} / fight ${o.duration}` +
      (o.deaths === null ? "" : ` / ${o.deaths} ${plural(o.deaths, "death", "deaths")}`),
    sessionsTitle: "Session review",
    allFloors: "All floors",
    floorFilterTitle: (floor) => `Show only ${floor} pulls`,
    floorFilterAria: "Filter by floor",
    floorFilterAllTitle: "Show pulls from every floor (drops ?floor= from the URL)",
    phaseFilterAria: "Filter by phase",
    phaseFilterAllTitle: "Show pulls from every phase (drops ?phase= from the URL)",
    phaseFilterTitle: (phase) => `Show only pulls that reached ${phase}`,
    floorShort: (n) => `F${n}`,
    floorRange: (from, to) => `F${from}-${to}`,
    combatTime: (dur) => `Combat ${dur}`,
    dayDeathsTitle: "Deaths that day (sum of fetched pulls)",
    dayDeathsMissing: "Deaths not fetched for this day",
    difficultyTitle: "Content difficulty (change it in the content editor)",
    videoOffset: "Video offset",
    setVideoOffsetTitle: "Set the video and offset for this report",
    editVideoTitle: "Edit this video's URL and offset",
    chapters: "Chapters",
    chaptersTitle: (name: string): string =>
      `Copy YouTube chapters for ${name} (paste them into the description)`,
    chaptersIntro: "Before the first pull",
    chaptersNone:
      "Cannot make chapters (too few pulls appear in the video, or the offset is off)",
    chaptersCopied: (n: number): string => `Copied ${n} ${plural(n, "chapter")}`,
    chaptersCopyFailed: "Could not copy (the browser did not allow clipboard access)",
    addVideo: "Add video",
    addVideoTitle:
      "Link another video to this report (each video keeps its own offset)",
    videoNth: (n) => `Video ${n}`,
    deleteReport: "Remove log",
    deleteReportAria: (code) => `Remove report ${code} from practice logs`,
    deleteReportTitle:
      "Remove this report from practice logs (and skip it in future syncs)",
    dayWipeCausesTitle:
      "Counts the killing blow (ability) on the first death of each wipe that day. \"Environment\" is a death not caused by an enemy ability (falls, arena walls)",
    wipeCauses: "Wipe causes",
    pullDetailToggleNth: (n) =>
      `Pull #${n} of the day — click to list its deaths`,
    duplicatePull: "Same pull as another log (not counted)",
    duplicatePullTitle:
      "Someone else also uploaded this night to FFLogs, so this pull is in the other log too. Totals such as pulls, clears and wipe causes count it once (it shares its number with the other row on the same day, or shows \"—\" when that row is on another day)",
    pullDetailNoDeaths: "No deaths in this pull",
    pullDetailMissing:
      "Death events were not captured for this pull (imported through a fallback route, or the sync ran out of time). Running the sync again may fill it in.",
    mitDraftLoad: "Draft a mitigation table",
    mitDraftHint:
      "Turns the boss's big hits in this pull into time / ability / targets / damage rows you can paste into Sheets (fetched only when you click; nothing is stored)",
    mitDraftLoading: "Fetching from FFLogs…",
    mitDraftEmpty:
      "No big hits found (a pull with only damage-over-time, or a report imported through a fallback route)",
    mitDraftCount: (n) => `${n} ${plural(n, "row")}`,
    mitDraftTruncated: "cut off at the limit (the big hits come first)",
    mitDraftCopy: "Copy for pasting",
    mitDraftCopied: (n) => `Copied ${n} ${plural(n, "row")} — paste straight into Sheets`,
    mitDraftColTime: "Time",
    mitDraftColAbility: "Ability",
    mitDraftColTargets: "Targets",
    mitDraftColTotal: "Total",
    mitDraftColMax: "Max",
    mitDraftNote:
      "No mitigation detection or percentages (they change every patch). Only measured values are listed.",
    leadUpLoad: "Read the moment of death",
    leadUpHint:
      "Fetches, from FFLogs, the HP / shield right before each death (before the killing blow) and the effects active at that moment (only when you click; nothing is stored)",
    leadUpLoading: "Fetching from FFLogs…",
    leadUpEmpty: "Could not read the state at death",
    leadUpTimeOnly:
      "FFLogs returned only the time of each death. HP, shield and active effects could not be read (the times are in the list above).",
    leadUpHp: (hp) => `HP ${hp}`,
    leadUpShield: (n) => `Shield ${n}%`,
    leadUpDamageDown: "Damage down",
    leadUpAuras: (names) => `Effects: ${names}`,
    leadUpDefense: (names) => `Mitigation: ${names}`,
    leadUpDebuffs: (names) => `Debuffs: ${names}`,
    leadUpNoDefense: "No mitigation",
    leadUpOthers: (n) => `${n} other${n === 1 ? "" : "s"}`,
    leadUpShowAll: "Also show offensive and other effects",
    leadUpShowDefense: "Show mitigation and debuffs only",
    leadUpNote:
      "Only mitigation / defensive effects and debuffs active when the fatal hit landed are shown (offensive buffs, food and the like are counted under “others”; hover to see their names). Mitigation percentages are not computed. Shields are shown as a percentage of max HP.",
    leadUpNoteAll:
      "Mitigation percentages are not computed (they change every patch). The effects active when the fatal hit landed are listed as-is. Shields are shown as a percentage of max HP.",
    pullNoteEmpty: "No notes",
    pullNoteAdd: "Note",
    pullNoteDelete: "Delete this note",
    pullNoteDeleteConfirmTitle: "Delete this note?",
    pullNoteDeleteConfirmDescription: "A deleted note cannot be restored.",
    pullNoteScopeTeam: "Team",
    pullNoteScopeSelf: "Me",
    pullNoteSelfMark: "●",
    pullNoteTagAria: "Note tag",
    pullNotePlaceholder: "One line (optional)",
    pullNoteTags: {
      "aoe-hit": "Took an AoE",
      "mit-missing": "Missing mitigation",
      "switch-late": "Late swap",
      position: "Spread / position",
      knockback: "Knockback",
      "add-handling": "Add handling",
      "heal-timing": "Heal too late",
      "call-missed": "Missed call",
      downtime: "Damage / timer",
      other: "Other",
      discard: "Don't count (throwaway / reset)",
    },
    pullNoteTrendTitle: "Mistake notes",
    pullNoteTrendSubtitle: (n) => `${n} team ${plural(n, "note")}`,
    pullNoteTrendEmpty:
      "No notes yet. Click a pull number to open it and add notes there.",
    pullNoteTrendTruncated: "latest 400",
    pullNoteDigestCopy: "Copy recap",
    pullNoteDigestCopied: "Recap copied (paste it into Discord)",
    pullNoteDigestHeader: (name) => `${name} recap`,
    pullNoteDigestSelf: (n) => `(${n} personal ${plural(n, "note")} not included)`,
    pullNoteDigestEmpty: "- No team notes",
    pullNoteHoverLine: (date, time, overall, note) =>
      (date && time
        ? `Pull started ${date} ${time} JST` + (overall ? ` (pull ${overall} of the tier)` : "")
        : "Pull outside the loaded range (time unknown)") + (note ? `: ${note}` : ""),
    pullNoteHoverMore: (n) => `and ${n} more`,
    pullDetailUnknownAbility: "Unknown ability",
    pullDetailSincePrev: (sec) => `+${sec}s`,
    lastHitHint:
      "\"Last hit\" is the last enemy ability taken within 10 seconds before the death. It is not the cause of death, only a hint about where in the fight it happened (auto-attacks and damage over time are skipped)",
    lastHitGap: (sec) => ` (${sec} s before)`,
    lastHitBreakdown: (hits, rest, none) =>
      `Last hit: ${hits.map((h) => `${h.ability} ×${h.count}`).join(", ")}` +
      (rest > 0 ? `, others ×${rest}` : "") +
      (none > 0 ? ` (no hint ×${none})` : ""),
    startTimeTitle: "Start time (JST)",
    durationTitle: "Combat time",
    partyDpsTitle: "Party DPS (individual breakdown is not stored)",
    partyDpsMissing: "Party DPS not fetched",
    partyDpsClearOnly:
      "Party DPS is shown for cleared pulls only (on a wipe it is just lower by however early the party died, so it is not comparable)",
    deathsTitle: "Deaths",
    deathsMissing: "Deaths not fetched",
    wipeFirstDeath: (t) => `First death: ${t}`,
    wipeCluster: (n) => ` / ${n} within 10 s`,
    wipeDeaths: (n) => ` / ${n} ${plural(n, "death", "deaths")}`,
    openFflogsTitle: "Open this pull in FFLogs",
    deathsViewTitle:
      "Open the deaths for this pull (damage taken / healing right before death)",
    deathsViewAria: "Open deaths",
    damageTakenTitle: "Open damage taken for this pull (what chipped you down)",
    damageTakenAria: "Open damage taken",
    xivAnalysisTitle: "Analyze this pull in XIVAnalysis",
    videoMomentTitle: "Play the video from this moment",
    videoMomentTitleNamed: (name) => `Play ${name} from this moment`,
    videoMomentTitleNamedAt: (name, clock) =>
      `Play ${name} from ${clock} (start of this pull)`,
    videoMomentOutsideTitle: (name, gap) =>
      `The start of this pull is not in ${name} (it began ${gap} before the recording). Opens the start of the video`,
    video: "Video",
    breakdownAria: "Pull breakdown",
    breakdownTitleTruncated:
      "Breakdown of the shown pulls (older pulls not included)",
    breakdownTitle: "Pulls per floor / phase",
    wipeCausesHint:
      "Counts the killing blow on the first person to die in each wipe, by ability. With DoTs or delayed deaths it may not match the real cause. \"Environment\" is a death not caused by an enemy ability (falls, arena walls); FFLogs has no ability name for it either. \"Last hit\" is the ability taken just before, not the cause",
    wipeCausesSub: (n) => `First-death ability / ${n} ${plural(n, "wipe", "wipes")}`,
    shownOnly: " (shown pulls only)",
    wipeCausesAria: "Wipe cause breakdown",
    wipePhaseAria: "Phase of the first death",
    wipePhaseTitle: "Wipes per phase in which the first death happened",
    wipePhaseSection: "Phase of first death",
    wipePhaseCount: "Wipes",
    manualPullsExcluded: (n) =>
      `${n} manual ${plural(n, "pull", "pulls")} not included`,
    wipeWeeksTitle: "Wipe causes by week",
    wipeWeeksSub: "First-death ability per week (Tue–Mon)",
    wipeWeeksAria: "Table of first-death abilities per week",
    wipeWeeksAbility: "Ability",
    wipeWeeksRecent: (md, wipes) =>
      `Most common in the last 2 weeks (from ${md}, ${wipes} ${plural(wipes, "wipe", "wipes")}):`,
    wipeWeeksTimes: (n) => `×${n}`,
    wipeWeeksQuiet: "None in the last 2 weeks:",
    wipeWeeksJoin: ", ",
    wipeWeeksRange: (start, end) => `${start} – ${end}`,
    wipeWeeksRowTitle: (ability, n) => `${ability} / ${n} in total`,
    wipeWeeksCell: (ability, from, to, n, wipes, pct) =>
      `${ability} / ${from} – ${to}: ${n} (${pct}% of ${wipes} ${plural(wipes, "wipe", "wipes")} that week)`,
    wipeWeeksOthers: "Other",
    wipeWeeksOthersTitle: "Abilities not listed above",
    wipeWeeksTotal: "Wipes",
    wipeWeeksLegend:
      "Numbers are counts; the shade is the share of that week's wipes. Rows follow the order of the fight. Up to 8 abilities with 2 or more in a week, highest share first. Environment means deaths not caused by an enemy ability (falls, arena walls).",
    wipeWeeksLegendGroups: " Bold rows are totals, including unlisted abilities.",
    wipeWeeksLevels: ["under 5%", "5–10%", "10–20%", "20–35%", "35–60%", "60% or more"],
    phaseTimeTitle: "Time in phase",
    phaseTimeTotal: (t) => `Total ${t}`,
    phaseTimeCoverage: (n, manual, missing) =>
      `${n} ${plural(n, "pull", "pulls")}` +
      (manual > 0 ? ` · ${manual} manual ${plural(manual, "pull", "pulls")} not included` : "") +
      (missing > 0 ? ` · ${missing} without phase data excluded` : ""),
    phaseTimeStay: "Time",
    phaseTimeUnknownTitle: "No time yet (only reached on older pulls without phase transitions)",
    phaseTimeShare: "Share",
    phaseTimePartialTitle:
      "Phase transitions exist only for pulls fetched via the FFLogs v2 (OAuth) route since 2026-09-06. Older pulls fill in as sync re-fetches them (40 reports per run), but reports that fell back to the v1 route (unlisted / private) never get them (see the route breakdown in the sync result)",
    phaseTimeAria: "Time spent per phase",
    phaseFunnelTitle: "Last 2 weeks by phase",
    phaseFunnelHint:
      "Pulls from the 2 weeks before the last day with logs, counted at the furthest phase each reached (manual records are not included). Reached = pulls that got to the phase / Wiped here = pulls that ended in it / Pass rate = share of those that reached it and moved on (the last phase shows clears)",
    phaseFunnelRange: (from, to, n) => `${from}–${to} · ${n} ${plural(n, "pull", "pulls")}`,
    phaseFunnelAria: "Reached, wiped here and pass rate per phase",
    phaseFunnelPhase: "Phase",
    phaseFunnelReached: "Reached",
    phaseFunnelEnded: "Wiped here",
    phaseFunnelNext: "Pass rate",
    phaseFunnelKills: (n) => `${n} clear${n === 1 ? "" : "s"}`,
    phaseSpanAria: (label) => `Time in phase: ${label}`,
    failedTitle: "Reports not imported",
    unassigned: "Unassigned",
  },
  logsEmpty: {
    title: "No practice logs yet",
    intro:
      "Import FFLogs reports and pull counts, progress and boss HP% will show up here. There are two ways to import.",
    syncStrong: "Press “Sync logs”",
    syncText:
      "— reports are imported for this content when a video has an FFLogs URL linked, a zone ID / match word is set in the content editor, or the report's zone name matches.",
    importStrong: "Paste into “Import from URL”",
    importText:
      "— unlisted reports don't show up in listings; paste their URLs directly to import them.",
    privateNote:
      "Only private reports need their FFLogs visibility changed to unlisted or above, or the uploader's FFLogs account linked.",
    dataSource: "Data:",
    analysis: " / analysis: ",
  },
  logsSync: {
    button: "Sync logs",
    buttonBusy: "Syncing...",
    toastDone: (reports, pulls) => `Synced — ${reports} ${plural(reports, "report")} / ${pulls} ${plural(pulls, "pull")}`,
    reattributed: (n) => ` / reclassified ${n}`,
    videosBridged: (n) => ` / linked to videos ${n}`,
    failedSuffix: (n) => ` (${n} failed — reasons below)`,
    detailsMissingSuffix: (n) =>
      ` / details missing for ${n} ${plural(n, "pull")} (retried on the next sync)`,
    detailsArchivedSuffix: (n) =>
      ` / no details for ${n} ${plural(n, "pull")} archived by FFLogs (old reports, not retried)`,
    truncatedSuffix: " (partial)",
    routeSuffix: (v2, fallback) =>
      ` / routes: v2 ${v2}, fallback ${fallback} (fallback route has no phase / death data)`,
    remainingSuffix: (n) =>
      ` — ${n} ${plural(n, "report")} left for next time; press "Sync logs" again to continue`,
    discovered: (n) => `Auto-discovery: added ${n} new ${plural(n, "report")} as candidates`,
    discoveryNote: (reason) => `Auto-discovery: ${reason}`,
    attendanceMatched: (rows) => `Attendance: linked ${rows} ${plural(rows, "row")} to members`,
    attendanceUnresolved: (rows, names) =>
      `Attendance: linked ${rows} ${plural(rows, "row")} / unmapped names: ${names} — add them as "Log name" in the member list`,
    attendanceNoNames: (reports) =>
      `Attendance: could not read participant names in ${reports} ${plural(reports, "report")} (the FFLogs response may have changed; "Log name" will not fix this)`,
    failuresTitle: (n) => `Reports that failed in this sync (${n})`,
    deleteConfirmTitle: (code) => `Remove report ${code} from practice logs?`,
    deleteConfirmDescription:
      "Deletes every pull from this report and skips it in future syncs (you can undo this under “Excluded reports” in “Import from URL”).",
    deleteFailed: (reason) => `Delete failed: ${reason}`,
    deleted: (n) =>
      `Removed ${n} ${plural(n, "pull", "pulls")}; the report will no longer be imported`,
  },
  logsImport: {
    button: "Import from URL",
    title: "Import from report URLs",
    descA:
      "Unlisted reports can't be discovered from listings, so paste their URLs here to import them (up to 25 at a time). ",
    descLink: "FFLogs",
    descB:
      " listing pages only show names as link text, so a plain copy doesn't give you the URLs — the ",
    descStrong: "extractor bookmarklet",
    descC: " below is the quickest way.",
    bookmarkletTitle: "Copy all URLs from a listing (one-time setup)",
    step1: "Copy the extractor code with the button below",
    step2:
      "Create a new bookmark in your browser, paste the code into its URL field and save (name it e.g. “FFLogs URL extractor”)",
    step3: "Open an FFLogs report listing page and click that bookmark",
    step4: "When it reports that N report URLs were copied, paste them into the field below",
    copyBookmarklet: "Copy extractor bookmarklet",
    toastCopied: "Extractor bookmarklet copied",
    toastCopyFailed: "Copy failed (check your browser permissions)",
    pasteLabel: "Paste",
    pastePlaceholder: "https://www.fflogs.com/reports/... (one per line for multiple)",
    detected: (n) => `${n} ${plural(n, "report", "reports")} detected`,
    notDetected: "No report URLs detected",
    submit: (n) => `Import ${n}`,
    submitBusy: "Importing...",
    diagnose: "Diagnose",
    diagnosing: "Diagnosing...",
    diagHint:
      "If imported reports do not show up, use Diagnose to see the ledger (fetched? zone) and where the pulls were stored.",
    diagNotInLedger: "Not in the ledger — not imported yet (import from this dialog)",
    diagBlocked: "On the exclusion list (deleted as a wrong import)",
    diagFailed: (reason) => `Fetch failed: ${reason}`,
    diagOk: (zone, title, cat) => `Fetched — zone: ${zone} / title: ${title} / ledger category: ${cat}`,
    diagZoneCategory: (cat) => `Content implied by the zone: ${cat}`,
    diagNone: "(none)",
    diagFights: (total, here, other, none) =>
      `${total} ${plural(total, "pull")} — this content ${here} / other content ${other} / unassigned ${none}`,
    diagName: (name, count, resolved) => `${name} × ${count} → classifier: ${resolved}`,
    diagProgress: (kills, noPct, noPhase) =>
      `Progress: clears ${kills} / HP% missing ${noPct} / phase missing ${noPhase}`,
    diagProgressRaw: (min, max) => ` · stored HP% values ${min}-${max}`,
    diagDates: (dates) => `Dates: ${dates}`,
    diagUnresolved: "undecided",
    diagUnnamed: "(unnamed)",
    recategorize: "Re-classify with the current rules",
    recategorizeBusy: "Re-classifying...",
    recategorized: (moved, unchanged) =>
      moved > 0
        ? `Moved ${moved} ${plural(moved, "pull")} to the right content (${unchanged} unchanged)`
        : `No pulls needed moving (${unchanged} checked)`,
    assign: (n) => `Assign the remaining ${n} ${plural(n, "pull")} to this content`,
    assignBusy: "Assigning...",
    assigned: (reports, fights) =>
      `Assigned ${reports} ${plural(reports, "report")} / ${fights} ${plural(fights, "pull")} to this content`,
    toastDone: (reports, pulls) =>
      `Imported — ${reports} ${plural(reports, "report")} / ${pulls} ${plural(pulls, "pull")}`,
    remainingSuffix: (n, rateLimited) =>
      rateLimited
        ? ` — ${n} ${plural(n, "report")} not imported (FFLogs rate limit); wait about an hour and import again`
        : ` — ${n} ${plural(n, "report")} not imported (out of time); import again to continue`,
    blockedTitle: (n) => `Excluded reports (${n})`,
    blockedHint:
      "Reports deleted as wrong imports. Removing the exclusion does not bring the pulls back by itself — paste the URL above to import it again (if a video or a date still points to it, the next sync also restores it).",
    blockedOn: (date) => `excluded on ${date}`,
    unblock: "Remove exclusion",
    unblocking: "Removing...",
    unblockLabel: (code) => `Remove the exclusion for report ${code}`,
    unblocked: "Exclusion removed",
  },
  logsDifficulty: {
    button: "Import settings",
    buttonTitle: "Set the minimum difficulty to import (keeps Normal out)",
    title: "Minimum difficulty to import",
    descA:
      "Keep reports of other difficulties (e.g. Normal) from being imported. FFLogs difficulty is a number whose values vary by content type (there is no published mapping).",
    descStrong: "Check the observed values below",
    descB:
      " and enter the lowest difficulty you want to keep. Leave it empty to remove the limit.",
    observedTitle: "Imported difficulties",
    observedEmpty: "No pulls with a recorded difficulty yet",
    minLabel: "Minimum (empty = no limit)",
    minPlaceholder: "e.g. 101",
    hint:
      "Pulls already imported are not removed by this setting. Delete individual reports with the trash icon in the daily list.",
    errNotNumber: "Enter a number",
    toastCleared: "Difficulty limit removed",
    toastSet: (value) => `Pulls below difficulty ${value} will no longer be imported`,
  },
  sessionSummary: {
    label: "Session",
    title:
      "Practice time, time in combat and average pull length for this day (practice = from the first pull to the last; each break between pulls counts up to 60 minutes)",
    span: (dur) => `Practice ${dur}`,
    fight: (dur) => `Combat ${dur}`,
    downtime: (dur, pct) => `Out of combat ${dur} (${pct}%)`,
    downtimeTitle:
      "Practice time minus time in combat. Includes breaks, explanations, planning and waiting for resets — it is not “wasted” time.",
    avgPull: (dur) => `Avg pull ${dur}`,
    killWipe: (kills, wipes) => `${kills} kill / ${wipes} wipe`,
  },
  teamBadges: {
    title: "Team achievements",
    label: (kind) =>
      kind === "firstClear"
        ? "First kill"
        : kind === "flawless"
          ? "Deathless kill"
          : kind === "fastestClear"
            ? "Fastest kill"
            : "Kills",
    hint: (kind) =>
      kind === "firstClear"
        ? "The first kill in the stored logs"
        : kind === "flawless"
          ? "A kill with nobody dying (only kills with fetched death counts are considered)"
          : kind === "fastestClear"
            ? "The kill with the shortest combat time"
            : "How many kills are in the stored logs",
    times: (n) => `${n}x`,
  },
  trend: {
    title: "Progress trend",
    sessions: (n) => `${n} ${plural(n, "session")}`,
    cumulative: (n) => `${n} ${plural(n, "pull")} total`,
    truncated: "shown pulls only",
    chartAria: (sessions, best) =>
      `Progress over ${sessions} ${plural(sessions, "session")} (best ${best}%)`,
    bestProgress: (pct) => `Best ${pct}%`,
    pace: (sessions, pulls) =>
      `At this rate: ~${sessions} more ${plural(sessions, "session")} / ${pulls} ${plural(pulls, "pull")}`,
    paceTitle:
      "Extrapolated from the last 5 sessions. Progress is not linear (runs usually stall on the final phase), so treat it as a rough guide only.",
    noPace: "No pace estimate",
    noPaceTitle:
      "Best progress has not improved over the recent sessions (or the content is already cleared / there are fewer than 3 sessions), so extrapolating would be meaningless.",
    axisPercent: (pct) => `${pct}%`,
    legendBest: "Bold line = best progress (never drops)",
    legendDaily: "Faint line = that day's progress (varies)",
    legendClear: "First kill",
  },
  logsOffset: {
    title: "Video offset",
    descA: "Enter once the ",
    descStrong: "time (in seconds) in the video where the first pull (#1 in the list) starts",
    descB:
      ", and the video timestamp of every pull that day is computed automatically. E.g. if #1 starts at 0:56 in the video, enter “56”.",
    videoUrlLabel: "Video URL",
    autofill: "Auto-fill",
    offsetLabel: "Offset (seconds)",
    offsetPlaceholder: "e.g. 56 (pull #1 starts at 0:56 in the video)",
    errOffset: "Enter the offset in seconds",
    toastSaved: "Saved",
    errNoVideo: "No video linked to this report was found",
    titleAdd: "Add a video",
    multiHint:
      "You can link several videos to the same day (part 1 / part 2, different POVs). Each video keeps its own offset, so enter it per upload.",
    labelLabel: "Display name (optional)",
    labelPlaceholder: "e.g. Part 1 / Healer POV",
    deleteVideo: "Unlink this video",
    deleteVideoConfirmTitle: "Unlink this video?",
    deleteVideoConfirmDescription:
      "The pull logs stay. The start offset is removed, so you will need to set it again if you re-link the video. The video's Logs link is removed too (otherwise the next sync would re-add it).",
    toastDeleted: "Unlinked the video",
    syncTitle: "Set it while watching",
    syncHint:
      "Play the video, pause at the moment the chosen pull starts, then press “Use current position” — no counting seconds.",
    syncAnchorLabel: "Reference pull",
    syncAnchorOption: (clock) => `Combat start at ${clock}`,
    syncPick: "Use current position",
    syncSeek: "Jump to estimate",
    syncCurrent: (clock: string): string => `Video position ${clock}`,
    syncWaiting: "Waiting for the player position (start playback once)",
    syncUnavailable:
      "The player position cannot be read for this video. Enter the offset manually.",
    syncYoutubeOnly:
      "Setting it while watching only works for YouTube URLs (Google Photos and Niconico do not expose the player position).",
    syncNoAnchor: "This report has no pulls yet",
    syncNudgeMinus: "Back 1 second",
    syncNudgePlus: "Forward 1 second",
    syncPicked: (seconds: number): string => `Offset set to ${seconds}s`,
    fromTitle: "Calculate from the title's recording time",
    fromTitleHelp:
      "If the video title is the time recording started (e.g. 2025 05 27 22 00 57), the offset becomes its difference from the first pull. It only fills the field — check it, then save",
    titleNoPulls: "This report has no pulls to calculate from",
    titleNotFound: "This video's title was not found in the Videos tab",
    titleNoTime: (title: string): string =>
      `The title has no recording start time (year month day hour minute second): ${title}`,
    titleTimeMismatch: (title: string): string =>
      `The title's time doesn't match this report's pulls (it may be a video from another day): ${title}`,
    titlePicked: (seconds: number): string =>
      `Offset set to ${seconds}s from the title's recording time (save to apply)`,
    explainFirst: (clock: string, videoClock: string): string =>
      `This means “the first pull (${clock}) is at ${videoClock} in the video”`,
    explainFirstMissing: (clock: string, gap: string): string =>
      `This means “the video starts ${gap} after the first pull (${clock})” — the first pull is not in this video`,
    explainVisible: (index: number, clock: string, videoClock: string): string =>
      `First pull visible in the video: #${index} (${clock}) at ${videoClock}`,
    explainNoneVisible: "With this value, no pull would appear in the video",
  },
  logsManual: {
    button: "Add manually",
    buttonTitle: "Add a day that has no log on FFLogs",
    titleNew: "Add a manual record",
    titleEdit: "Edit the manual record",
    desc: "For a day you couldn't run ACT and have no FFLogs log, add a summary of the day. It counts toward total pulls, pulls per floor, practice days, log total, progress and clears. It does not count toward combat time, wipe causes, fastest clear or deathless clears. For HP%, enter the HP left on the boss of that floor or phase.",
    dateLabel: "Practice day",
    segmentsLabel: "Pulls per segment",
    segmentFloor: "Floor",
    segmentPhase: "Phase",
    segmentUnknown: "Unknown",
    pullsLabel: "Pulls",
    killsLabel: "Kills",
    bestLabel: "Best HP%",
    bestPlaceholder: "12.5",
    addSegment: "Add a segment",
    removeSegment: (label) => `Remove the ${label} row`,
    totalPulls: (n) => `${n} ${plural(n, "pull", "pulls")} in total`,
    minutesLabel: "Practice time (minutes)",
    minutesHint: "Added to the log total. e.g. 150 = 2 h 30 min",
    noteLabel: "Note (optional)",
    notePlaceholder: "e.g. ACT wouldn't start",
    saving: "Saving...",
    delete: "Delete this record",
    deleteConfirmTitle: (date) => `Delete the manual record for ${date}?`,
    deleteConfirmDescription:
      "The manual part of that day is removed from the practice log totals. FFLogs logs are not affected.",
    toastSaved: "Manual record saved",
    toastDeleted: "Manual record deleted",
    errNoPulls: "Enter at least 1 pull",
    errNoPullsInRow: (label) =>
      `The ${label} row has kills or an HP% but no pulls. Enter the pulls or remove the row`,
    errNumber: "Enter numbers using half-width digits",
    badge: "Manual",
    badgeTitle:
      "This day has a manual record (counted in pulls, progress and clears, not in combat time)",
    panelTitle: "Manual record",
    killsValue: (n) => `${n} ${plural(n, "kill", "kills")}`,
    bestValue: (pct) => `${pct} left`,
    minutesValue: (dur) => `practice ${dur}`,
    edit: "Edit",
    timelineMarkTitle: "Includes a manual record",
    statIncluded: (n) => `${n} manual`,
    milestonePartialTitle: "Includes pulls from manual records. The time covers logs only",
    milestoneFirstTitle: (date) =>
      `First reached on ${date} by a manual record (time unknown; pulls are the total up to that day)`,
  },
  logsMissing: {
    title: "Days missing a log",
    count: (n) => `${n} ${plural(n, "day", "days")}`,
    hint: "Scheduled days (confirmed; cancelled and optional practice excluded) that have no log and no manual record in any content. The range starts at this content's first practice day and, once you have moved on to other content, ends at this content's last practice day. Yesterday may look missing until the morning sync. If practice was cancelled, an admin can press “Cancelled” to cancel the day in the schedule and it disappears from here.",
    record: "Record",
    recordTitle: (date) => `Record ${date} manually`,
    cancel: "Cancelled",
    cancelTitle: (date) => `No practice on ${date} (cancel the day in the schedule)`,
    cancelConfirmTitle: (date) => `Cancel ${date}?`,
    cancelConfirmDescription:
      "Cancels the confirmed session of this day in the schedule (in sync mode, excludes it from the past log). It is removed from the missing days and the attendance summary. Answers are kept, and you can restore it from “Cancelled sessions” (sync mode: “Dates excluded from past sessions”) in the settings dialog.",
    cancelConfirmButton: "Cancel the day",
    toastCancelled: (date) => `Cancelled ${date}`,
    showAll: (n) => `Show ${n} more ${plural(n, "day", "days")}`,
    showLess: "Show recent only",
  },
  logsAnalysis: {
    title: "AI analysis",
    hint: "Analysis an external AI made from the practice logs. Memos marked “Auto-published” have not been checked by a person.",
    latest: "Latest",
    close: "Close AI analysis",
    autoPublished: "Auto-published",
    waiting: (n) => `${n} waiting for approval`,
    missingDaily: (n) => `Daily missing: ${n} ${plural(n, "day", "days")}`,
    missingDailyTitle: "Practice days without a daily analysis",
    missingDailyHint: (days) =>
      `Only admins see this. The logs were imported, but no daily analysis had arrived by noon (JST) after that. Check that the AI that sends the analysis still runs every morning. Days more than ${days} days ago are not listed.`,
    fromDay: "AI analysis of this day",
    fromDayTitle: (date) => `Open the daily analysis of ${date} in “AI analysis” above`,
    newCount: (n) => `${n} new`,
    newMark: "New",
    groupWeekly: "Weekly",
    groupDaily: "Daily",
    count: (n) => `${n} ${plural(n, "memo", "memos")}`,
    showAll: (n) => `Show ${n} more`,
    showLess: "Show recent only",
    loadOlder: (n) => `Load older (${n} left)`,
    loadFailed: "Could not load the analysis memos. Reload the page in a moment.",
    loading: "Loading...",
    retry: "Try again",
    source: (generator, asOf) => `AI analysis (${generator}) · data as of ${asOf}`,
    edited: "Partly edited by an admin",
    typeProblem: "Problem",
    typeProgress: "Progress",
    typeNext: "Try next",
    relationNew: "New",
    relationContinuing: "Continuing",
    relationResolved: "Resolved",
    countOf: (hit, of) => `${hit} of ${of}`,
    countDelta: (points) =>
      points === 0
        ? "same as before"
        : `${points > 0 ? "+" : "−"}${Math.abs(points)} ${plural(Math.abs(points), "point", "points")}`,
    previousCount: (hit, of, pct) => `previously ${hit} of ${of} (${pct}%)`,
    evidence: "Evidence pulls",
    evidenceLog: (nth) => `Log ${nth}`,
    evidenceShowTitle: (fight) => `Show #${fight} in the practice log below`,
    evidenceLinkTitle: (code, fight) => `Open in FFLogs (${code}, fight ${fight})`,
    evidenceVideoTitle: (fight, name, at) => `Open the video where #${fight} starts (${name} · ${at})`,
    searchLabel: "Search past analysis by ability name or other words",
    searchPlaceholder: "Search by ability name, etc.",
    search: "Search",
    searchClear: "Back to the list",
    searchFound: (q, n) => `“${q}” appears in ${n} ${plural(n, "memo", "memos")} (newest first).`,
    searchLimited: (n) => `Showing the newest ${n} only.`,
    searchNone: (q) =>
      `No memo mentions “${q}”. Memos use full, unabbreviated ability names, so part of the name works too.`,
    searchBodyOnly: "It appears in the long notes. Press to open.",
    noFindings: "No findings to show",
    readMore: "Show more",
    readLess: "Show less",
    showBody: (n) => `Show the long notes (${n} characters)`,
    hideBody: "Hide the long notes",
    statsTitle: "Portal figures for the same period",
    statsLine: (days, pulls, kills) =>
      `${days} ${plural(days, "day", "days")} / ${pulls} ${plural(pulls, "pull", "pulls")} / ${kills} ${plural(kills, "clear", "clears")}`,
    statsPhase: (phase, pulls) => `P${phase} reached ${pulls}`,
    statsPhasesShow: "Show pulls per phase",
    statsPhasesHide: "Hide pulls per phase",
    statsUnavailable: "Could not load the figures",
    pullsChanged: (then, now) =>
      `Logs for this period changed after the memo arrived (${then} ${plural(then, "pull", "pulls")} then, ${now} now)`,
    draftsTitle: "Drafts waiting for approval",
    draftsHint:
      "Only admins see these. Choose which findings to keep, edit the text, then approve. Even with automatic publishing, memos that contain member names, memos for a day or week whose memo was rejected, withdrawn or deleted before, and memos that would replace text an admin edited stay here.",
    archivedTitle: "Unpublished memos",
    archivedHint: "Rejected or withdrawn. The latest 30 at most, visible to admins only.",
    replacedTitle: "Previous versions",
    replacedHint: "Replaced when a newer version for the same day or week was published. The latest 30 at most, visible to admins only.",
    reasonRejected: "Rejected",
    reasonWithdrawn: "Withdrawn",
    reasonReplaced: "Replaced",
    fieldTitle: "Title",
    fieldSummary: "Summary",
    adopt: "Keep",
    findingText: (n) => `Text of finding ${n}`,
    adoptAria: (n) => `Keep finding ${n}`,
    includeBody: "Publish the long notes too",
    namesFound: (names) =>
      `The text contains words that match member names: ${names}. Change them to job names or drop the finding (this is an automatic check and cannot find other nicknames).`,
    namesInBody: "The long notes cannot be edited. Leave them out if they contain names.",
    namesInGenerator: (names) =>
      `The source name contains words that match member names: ${names}. It cannot be edited here; reject the memo if it should not be published.`,
    namesUnchecked: "Could not check automatically whether member names are included. Read the text yourself before approving.",
    approve: "Approve and publish",
    approveBlocked: "Keep at least one finding, and leave no title, summary or text empty",
    toastApproved: "Published the analysis memo",
    reject: "Reject",
    rejectHint: "The same content will not come back as a draft. The AI that sent it can read the reason and correct it next time.",
    toastRejected: "Rejected the draft",
    withdraw: "Withdraw",
    withdrawHint: "Members will no longer see it. The same content will not come back as a draft.",
    toastWithdrawn: "Withdrew the analysis memo",
    reasonLabel: "Reason (optional)",
    reasonPlaceholder: "e.g. the fourth log is missing",
    reviewNote: (note) => `Reason: ${note}`,
    delete: "Delete permanently",
    deleteConfirmTitle: "Delete this analysis memo permanently?",
    deleteConfirm:
      "All of its text is removed and cannot be restored. Only the day or week and the fact that it was deleted stay under “Unpublished memos”, so that a new memo for the same period is not published automatically. To only stop publishing it, reject or withdraw it instead.",
    deleteReplacedConfirm: "This removes the record of an older version that was replaced. It cannot be restored.",
    deleteErasedConfirm:
      "This removes the remaining record too. It cannot be restored. If a new memo for this day or week arrives, automatic publishing will publish it without approval.",
    erasedTitle: "Deleted analysis",
    erasedHint:
      "No text is left. Only the fact that it was deleted is kept, so that a new memo for this day or week is not published automatically.",
    toastDeleted: "Deleted the analysis memo",
    actionFailed: (reason) => `Could not complete the action: ${reason}`,
  },
  categoryStatus: {
    labels: {
      未着手: "Not started",
      練習中: "In progress",
      クリア済: "Cleared",
      休止中: "On hold",
    },
    changeAria: (label) => `Status: ${label} (click to change)`,
  },
  categoryList: {
    pageTitle: "Contents",
    pageDescription: "Switch between raid contents — mitigation, loot, guides, videos and more.",
    dbErrorTitle: "Could not connect to Supabase",
    dbErrorHint: "in the Supabase Dashboard SQL Editor. Details:",
    emptyTitle: "No contents yet",
    emptyDescription: "Add one with the “Add content” button at the top right.",
    statusUpdateFailed: (reason) => `Status update failed: ${reason}`,
    deleteConfirmTitle: (name) => `Delete “${name}”?`,
    deleteConfirmDescription:
      "Its videos, strategy links, images, macros, waymarks, BiS links, mitigation sheet settings, loot data (including weekly checks), pull notes, manual practice records, analysis memos and per-content job settings will all be deleted and cannot be restored. Pulls imported from FFLogs are kept and become uncategorized.",
    deleteFailed: (reason) => `Delete failed: ${reason}`,
    deleted: (name) => `Deleted “${name}”`,
    dragHint: "· drag the handle to reorder",
    timeToClear: "Total time to clear",
    timeSpent: "Time spent on this content",
    dragHandleAria: (name) => `Reorder handle for ${name}`,
    lockedTitle: (n) =>
      `This content is restricted to ${n} ${plural(n, "role", "roles")} (you can't view it)`,
    firstClearTitle: (date) =>
      `First clear: ${date} (click to jump to the clear-day videos)`,
    manualSuffix: " (manual)",
    sparkCleared: "Cleared",
    sparkBest: (pct) => `best ${pct}%`,
    sparkTitle: (days, pulls, best) =>
      `Progress over the last ${days} ${plural(days, "day", "days")} (${pulls} ${plural(pulls, "pull", "pulls")} / ${best})`,
    recentImportsTitle: (n) =>
      `${n} ${plural(n, "link", "links")} imported from Discord in the last 7 days`,
    shortcutsAria: "Sub-page shortcuts",
    menuAria: "Content menu",
  },
};
