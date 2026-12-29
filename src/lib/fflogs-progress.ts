/**
 * 練習ログの集計 (TODO #94 / A-1)。純関数のみ。
 *
 * 集計するのは **PT としての到達度** だけ — pull 数 / クリア数 /
 * 到達フェーズ / ボス残 HP% / PT 合計 DPS / 死亡数。個人の火力は集計対象に
 * 入れない (調査ノート §1-F: 公式が DPS メーターを実装しない方針で、晒し
 * 行為はハラスメント。固定内の空気を壊す実害の方が大きい)。PT 合計 DPS は
 * 「PT として削れているか」の指標であり個人を序列化しないので扱う。
 */

import { jstYmdString } from "./jst-date";
import { normalizeSessionDate } from "./session-date";
import type { PhaseSpan, WipeSummary } from "./fflogs-fight-detail";
import { isIntermissionPhase, phaseLabel } from "./fflogs-phase";
import { PERF_TEXT, perfForRemainingPercent } from "./perf-tone";
import { BREAK_CAP_MS, cappedBreakIntervals, unionLengthMs } from "./fflogs-session";
import { duplicatePulls, pullKey } from "./fflogs-duplicate-pulls";
import {
  manualSegmentPercentage,
  type ManualDay,
  type ManualSegment,
} from "./practice-log-manual";
// 区間の和集合は fflogs-session.ts へ移した (拘束とログ合計で共通)。ここからも使えるよう再公開する。
export { unionLengthMs } from "./fflogs-session";

/**
 * FFLogs の % (`fightPercentage` / `bossPercentage`) を「0-100 のパーセント」に正規化する。
 *
 * v1 系の `boss_percentage` は 100 倍値 (3421 = 34.21%) で返っていた歴史が
 * あり、v2 の `fightPercentage` も環境によって 100 倍値が観測される。
 * パーセントが 100 を超えることは定義上あり得ないので、100 超なら 100 倍値
 * とみなして戻す。取り違えても「表示が 100 倍ズレる」だけで済まないため
 * (順位付けが逆転する) 、読み出し側の 1 箇所でまとめて吸収する。
 */
export function normalizePercentage(raw: number | null): number | null {
  if (raw === null || !Number.isFinite(raw)) return null;
  if (raw < 0) return null;
  return raw > 100 ? raw / 100 : raw;
}

export type FightRow = {
  reportCode: string;
  fightId: number;
  sessionDate: string | null;
  name: string | null;
  kill: boolean;
  /**
   * 終了時点の **戦闘全体の残り** (%)。小さいほど深く到達している。kill なら 0。
   * 読み出し時に `normalizePercentage` を通した 0-100 の値。
   *
   * ⚠ フェーズのある戦闘 (絶) では「そのフェーズのボスの残り HP」ではない
   * (2026-12-29 に FFLogs の画面と突き合わせた。絶もうひとつの未来の P5 は全体の
   * 40〜0% なので、P5 のボスが残 68% のとき、この値は 27.3%)。フェーズと並べて
   * 出すのは `bossPercentage` のほう (`shownRemaining`)。
   */
  fightPercentage: number | null;
  /**
   * 終了時点の **そのフェーズのボスの残り HP** (%、2026-12-29)。FFLogs の画面の
   * 「68% P5」の 68%。取れていない pull (この列を足す前に取り込み、まだ取り直して
   * いないもの) は null。
   */
  bossPercentage: number | null;
  /** 到達フェーズの並びの番号 (`fflogs-phase.ts`。P4 の後の幕間は 4.5)。 */
  lastPhase: number | null;
  /** FFLogs の encounter ID。零式ティアでは層ごとに異なる。 */
  encounterId: number | null;
  /**
   * FFLogs の難易度値 (2026-08-30)。コンテンツ種別で値が変わり公開された
   * 対応表が無いため、portal 側は意味づけせず **観測値として表示するだけ**。
   * 取り込みフィルタの下限もこの実測値を見て admin が決める。
   */
  difficulty: number | null;
  /**
   * PT 合計 DPS (2026-09-03)。FFLogs の Summary table の damageDone を
   * **PT 全員分合計** して戦闘時間で割った値。個人の内訳は持たない。
   * 同期時に取得できなかった pull は null (UI は非表示)。
   */
  partyDps: number | null;
  /** その pull での PT の死亡数。未取得なら null。 */
  deaths: number | null;
  /**
   * ワイプ原因の要約 (2026-09-06 W-1)。wipe で死亡イベントが取れた pull
   * のみ。kill / 死亡 0 / 未取得は null。個人名は含まない (ジョブ + 技名)。
   */
  wipe: WipeSummary | null;
  /**
   * フェーズ滞在区間 (2026-09-06 W-2)。フェーズ遷移が取れた pull のみ。
   * 読み出し側でフェーズ管理コンテンツ (絶) に限って埋める (それ以外は
   * 表示に使わないので payload を増やさない)。
   */
  phases: PhaseSpan[] | null;
  startMs: number;
  endMs: number;
  reportStartMs: number | null;
};

/**
 * カテゴリ内の encounter ID → 層番号 (1 始まり) の対応。
 *
 * 零式ティアは 1 ティア = 複数 encounter (M5S〜M8S 等) で、FFLogs の
 * encounter ID は層順の連番になっている。カテゴリに現れた distinct な
 * encounter ID を昇順に並べて 1..N 層と割り当てる。encounter が 1 種類
 * しか無い (絶・討滅) 場合は層の概念が無いので null を返す。
 */
export type FloorMap = {
  /**
   * encounterId → 層 index (1 始まり)。ティアのクラスタに属するもののみ。
   * 最終層が前半/後半に分かれるティアでは前半・後半が別 index になる
   * (進捗バーのセグメントとしてはそれぞれ 1 区間)。表示する層名は
   * `labelByIndex` / `displayFloorByIndex` を参照する。
   */
  byEncounter: Map<number, number>;
  /** 進捗バーのセグメント数 (前半/後半分割時は表示層数 + 1)。 */
  floorCount: number;
  /** 最終 encounter (分割時は後半)。「クリア」の判定対象。 */
  finalEncounterId: number;
  /** 層 index → 表示ラベル (例: "3層" / "4層前半" / "4層後半"、en は "F3" / "F4a" / "F4b")。 */
  labelByIndex: Map<number, string>;
  /** 層 index → 最終層の前半 / 後半 (分割の無い層は載せない)。色分け用。 */
  halfByIndex: Map<number, "first" | "second">;
  /** 層 index → 表示上の層番号 (前半/後半とも 4)。範囲チップ用。 */
  displayFloorByIndex: Map<number, number>;
  /** クリア判定対象の層の表示名 (例: "4層")。クリア回数タイル用。 */
  finalFloorLabel: string;
} | null;

/**
 * 表示言語。辞書 (`@/lib/i18n`) はこのファイルから import しない (純粋関数の
 * まま check スクリプトや server 側からも使えるようにする) — 層ラベルと
 * 「討伐 / 不明」の語だけ locale 引数で選ぶ。既定は日本語。
 */
export type ProgressLocale = "ja" | "en";

/** 層番号だけの短いラベル ("3層" / en "F3")。 */
export function floorNumberLabel(n: number, locale: ProgressLocale = "ja"): string {
  return locale === "en" ? `F${n}` : `${n}層`;
}

/** 層 index の表示ラベル。floors が無い/未知の index は "◯層" にフォールバック。 */
export function floorLabel(
  floors: FloorMap,
  index: number,
  locale: ProgressLocale = "ja",
): string {
  return floors?.labelByIndex.get(index) ?? floorNumberLabel(index, locale);
}

/**
 * 実データのレポートには同日の別コンテンツ (エキスパートダンジョン・
 * 討滅など) の戦闘が混ざる (2026-08-28 実機: これで ID の広がりが閾値を
 * 超え、層表示が丸ごと無効化されていた)。そこで「pull 数が最も多い
 * 幅 8 以内の連続 encounter クラスタ」をティアとみなし、クラスタ外の
 * 戦闘は層判定 (と練習ログの集計) から除外する。
 */
export function buildFloorMap(
  // 2026-10-02: 読むのは encounterId だけ。サーバー側で列を絞って読んだ行
  // (タイトルの録画時刻からのオフセット計算) も同じ関数に通せるようにする。
  fights: ReadonlyArray<Pick<FightRow, "encounterId">>,
  /**
   * コンテンツ種別から分かる期待層数 (零式 = 4)。クラスタの encounter 数が
   * 期待 + 1 のときは「最終層が前半/後半に分かれるティア」とみなし、
   * 末尾 2 つを「◯層前半 / ◯層後半」として同じ表示層番号に割り当てる
   * (2026-08-28 実機: M8S 型のティアが「5層」扱いになっていた)。
   * null なら分割検出をしない。
   */
  expectedFloorCount: number | null = null,
  /** ラベルの言語 (既定 ja)。server 側の呼び出しは省略 = 日本語。 */
  locale: ProgressLocale = "ja",
): FloorMap {
  const counts = new Map<number, number>();
  for (const f of fights) {
    if (f.encounterId === null || !Number.isFinite(f.encounterId)) continue;
    counts.set(f.encounterId, (counts.get(f.encounterId) ?? 0) + 1);
  }
  const ids = [...counts.keys()].sort((a, b) => a - b);
  if (ids.length <= 1) return null;

  // 幅 8 のウィンドウで pull 数最大のクラスタを選ぶ。
  let best: number[] = [];
  let bestWeight = -1;
  for (let i = 0; i < ids.length; i++) {
    const start = ids[i]!;
    const cluster = ids.filter((id) => id >= start && id <= start + 7);
    const weight = cluster.reduce((acc, id) => acc + (counts.get(id) ?? 0), 0);
    if (weight > bestWeight) {
      bestWeight = weight;
      best = cluster;
    }
  }
  // クラスタ内の encounter が 1 種類なら層の概念なし (絶・討滅 + 混入ゴミ)。
  if (best.length <= 1) return null;

  const min = best[0]!;
  const max = best[best.length - 1]!;
  // FFLogs のティア encounter は連番なので、層 index は「クラスタ最小 ID
  // からのオフセット」で出す (出現順だと未挑戦の層を飛ばして番号がずれる)。
  const floorCount = max - min + 1;

  // 最終層の前半/後半分割の検出: 期待層数 (零式 = 4) より encounter が
  // ちょうど 1 つ多ければ、末尾 2 つ = 最終層の前半/後半 (FFLogs は前半に
  // 若い ID を振る)。表示層番号は両方とも期待層数 (例: 4) に畳む。
  const split =
    expectedFloorCount !== null && floorCount === expectedFloorCount + 1;
  const labelByIndex = new Map<number, string>();
  const displayFloorByIndex = new Map<number, number>();
  const halfByIndex = new Map<number, "first" | "second">();
  for (let idx = 1; idx <= floorCount; idx++) {
    if (split && idx >= floorCount - 1) {
      const half = idx === floorCount - 1 ? "first" : "second";
      const halfLabel =
        locale === "en"
          ? half === "first"
            ? "a"
            : "b"
          : half === "first"
            ? "前半"
            : "後半";
      labelByIndex.set(idx, `${floorNumberLabel(expectedFloorCount, locale)}${halfLabel}`);
      displayFloorByIndex.set(idx, expectedFloorCount);
      halfByIndex.set(idx, half);
    } else {
      labelByIndex.set(idx, floorNumberLabel(idx, locale));
      displayFloorByIndex.set(idx, idx);
    }
  }

  return {
    byEncounter: new Map(best.map((id) => [id, id - min + 1])),
    floorCount,
    finalEncounterId: max,
    labelByIndex,
    displayFloorByIndex,
    halfByIndex,
    finalFloorLabel: floorNumberLabel(split ? expectedFloorCount : floorCount, locale),
  };
}

/**
 * 層クラスタが決まっているとき、クラスタ外 (別コンテンツ) の戦闘を
 * 練習ログの集計・表示から除外する。
 */
export function filterToFloorCluster<T extends Pick<FightRow, "encounterId">>(
  fights: T[],
  floors: FloorMap,
): T[] {
  if (!floors) return fights;
  return fights.filter(
    (f) => f.encounterId !== null && floors.byEncounter.has(f.encounterId),
  );
}

/**
 * レポートごとの最初と最後の pull の戦闘開始 (2026-10-02)。
 *
 * 動画オフセット (「動画上で pull #1 の戦闘開始が何秒か」) の pull #1 は、
 * 練習ログ画面と同じく **層クラスタ内の pull** (`filterToFloorCluster` の後。
 * 絶はフェーズ管理なので絞らない) のうち最も早いもの。画面
 * (`logs-view.tsx` の `firstPullStartByReport`) と、タイトルの録画時刻から
 * オフセットを出すサーバー側 (`seedReportVideosFromLinks`) で同じ関数を
 * 使う — 片方だけ基準がずれると、自動で入れた秒数が画面のリンクと合わない。
 */
export function pullSpanByReport(
  fights: ReadonlyArray<Pick<FightRow, "reportCode" | "startMs">>,
): Map<string, { firstStartMs: number; lastStartMs: number }> {
  const out = new Map<string, { firstStartMs: number; lastStartMs: number }>();
  for (const f of fights) {
    if (!Number.isFinite(f.startMs)) continue;
    const cur = out.get(f.reportCode);
    if (!cur) {
      out.set(f.reportCode, { firstStartMs: f.startMs, lastStartMs: f.startMs });
      continue;
    }
    if (f.startMs < cur.firstStartMs) cur.firstStartMs = f.startMs;
    if (f.startMs > cur.lastStartMs) cur.lastStartMs = f.startMs;
  }
  return out;
}

/** ログの開始を最初の pull より前へ遡らせる上限 (`totalLogMs`)。 */
export const MAX_LOG_LEAD_MS = 30 * 60 * 1000;

/**
 * ログの合計時間 (ms、2026-10-06 実機要望「練習日数に戦闘時間でなく Logs の
 * 総合計時間を入れたい」)。
 *
 * レポートごとに「ログの開始 (`reportStartMs`) 〜 最初の pull」と、pull の
 * 時間と pull の間の休憩 (1 回 `BREAK_CAP_MS` = 60 分まで) を区間にし、
 * **重なる区間は 1 回だけ数えて**合計する (同じ時間帯を 2 人が上げたログ・
 * 分割したログを二重に数えない)。日ごとに出して足し合わせないのは、日を
 * またいだレポートの開始が両方の日に入って二重になるため。
 *
 * - FFLogs のレポートの長さ (endTime − startTime) にほぼ近い。違いは最後の
 *   pull の後にログを止めるまでの時間と、60 分を超える休憩の超えた分 (終了
 *   時刻は保存していない)
 * - 戦闘時間 (`DaySummary.fightSeconds`) と違い、pull の間の休憩・作戦会議を含む
 * - `reportStartMs` が無い (古い行) か最初の pull より後なら、最初の pull の
 *   開始を使う
 * - 入力は呼び出し側の絞り込みのまま (練習日数と同じ `tierFights`)。区間の
 *   終わりは**渡された pull の**最後なので、層クラスタ外の戦闘は数えない
 * - ⚠ **ログの開始は最初の pull の `MAX_LOG_LEAD_MS` 前までしか遡らない。**
 *   `reportStartMs` はレポート全体の開始で、1 本のログに別コンテンツ (同じ日の
 *   ダンジョン・別の零式や絶) が先に入っていると、その時間と空き時間がこの
 *   コンテンツの合計に入ってしまう (1 本に複数コンテンツが混ざるのは実機で
 *   何度も起きている。v2.10 / v2.16 のリリースノート)。ACT の 1 日分の
 *   ファイルを上げた場合も同じ。準備・集合の時間は入れ、混ざる時間は最大
 *   30 分に抑える (PR のレビューで検出)
 * - ⚠ **pull の間の休憩は 1 回 60 分まで** (2026-10-07 ユーザーの選択)。以前は
 *   「3 時間以上空いたら区切る」で、休憩が 3 時間の前後で値が約 3 時間跳ねて
 *   いた。上限で切ると跳ねず、複数日分を 1 本で上げたログ (本番の行の
 *   `session_date` はレポートにつき 1 つなので日付では分けられない) でも夜の
 *   分は 60 分だけ入る。休憩はレポートの中だけで数える (別のレポートとの間の
 *   空きはログが動いていなかった時間なので数えない)
 */
export function totalLogMs(
  fights: ReadonlyArray<Pick<FightRow, "reportCode" | "startMs" | "endMs" | "reportStartMs">>,
): number {
  const byReport = new Map<
    string,
    { pulls: Array<{ start: number; end: number }>; reportStart: number | null }
  >();
  for (const f of fights) {
    if (!Number.isFinite(f.startMs) || !Number.isFinite(f.endMs)) continue;
    const reportStart =
      f.reportStartMs !== null && Number.isFinite(f.reportStartMs)
        ? f.reportStartMs
        : null;
    const pull = { start: f.startMs, end: Math.max(f.startMs, f.endMs) };
    const cur = byReport.get(f.reportCode);
    if (!cur) {
      byReport.set(f.reportCode, { pulls: [pull], reportStart });
      continue;
    }
    cur.pulls.push(pull);
    if (reportStart !== null && (cur.reportStart === null || reportStart < cur.reportStart)) {
      cur.reportStart = reportStart;
    }
  }
  const spans: Array<{ start: number; end: number }> = [];
  for (const r of byReport.values()) {
    const firstStart = Math.min(...r.pulls.map((p) => p.start));
    // ログの開始 (最初の pull の 30 分前まで) 〜 最初の pull。
    if (r.reportStart !== null) {
      const leadStart = Math.max(Math.min(r.reportStart, firstStart), firstStart - MAX_LOG_LEAD_MS);
      spans.push({ start: leadStart, end: firstStart });
    }
    // pull と、pull の間の休憩 (1 回 60 分まで)。
    spans.push(...cappedBreakIntervals(r.pulls, BREAK_CAP_MS));
  }
  return unionLengthMs(spans);
}

/**
 * 「クリア」の判定 (2026-08-28 実機フィードバック)。
 * 零式ティアでは消化で全層の kill が付き「討伐」バッジが情報にならない。
 * 複数層のカテゴリでは **最終層の kill のみ** をクリアとして扱う。
 * 絶・討滅 (encounter 1 種) は従来どおり kill = クリア。
 */
export function isClearFight(f: FightRow, floors: FloorMap): boolean {
  if (!f.kill) return false;
  if (!floors) return true;
  return f.encounterId === floors.finalEncounterId;
}

/**
 * 手動の記録 (2026-11-08、`practice-log-manual.ts`) の区間の index。零式は層
 * index (encounter から `floors` で引く)、絶はフェーズ、どちらも無ければ null。
 * pull の `segmentOf` (層 / フェーズ) と同じ物差し。
 */
export function manualSegmentIndex(
  s: Pick<ManualSegment, "encounterId" | "phase">,
  floors: FloorMap,
  phaseModel: boolean,
): number | null {
  if (floors) return s.encounterId !== null ? (floors.byEncounter.get(s.encounterId) ?? null) : null;
  return phaseModel ? s.phase : null;
}

/** 手動の記録の区間のクリア数 (`isClearFight` と同じ: 零式は最終層の討伐だけ)。 */
export function manualSegmentClears(s: ManualSegment, floors: FloorMap): number {
  if (s.kills <= 0) return 0;
  if (!floors) return s.kills;
  return s.encounterId === floors.finalEncounterId ? s.kills : 0;
}

/**
 * 手動の記録を、層 / フェーズの絞り込みに合わせて区間ごとに絞る (UI-5 の絞り込み)。
 * 区間が残らない日は落とす。
 */
export function filterManualToSegment(
  manual: ReadonlyArray<ManualDay>,
  floors: FloorMap,
  phaseModel: boolean,
  segment: number,
): ManualDay[] {
  return manual.flatMap((d) => {
    const segments = d.segments.filter(
      (s) => manualSegmentIndex(s, floors, phaseModel) === segment,
    );
    return segments.length === 0 ? [] : [{ ...d, segments }];
  });
}

/**
 * 絶のフェーズが、戦闘全体の残りのどこに当たるか (2026-12-29)。
 *
 * FFLogs は 1 本の pull に 2 つの % を持つ。`bossPercentage` = そのフェーズの
 * ボスの残り HP、`fightPercentage` = 戦闘全体の残り。同じフェーズの中では 2 つは
 * 直線の関係になる (絶もうひとつの未来の P5 は 全体 = 0.4 × ボス)。フェーズごとの
 * 重みは FFLogs が公開していないので、**両方の値がある pull から直線を当てて**出す
 * (絶もうひとつの未来・絶オメガ・絶竜詩で、当てた直線と実際の値の差は 0.01 以内)。
 *
 * ⚠ 幕間の印 (`last_phase_intermission`) がまだ取れていない pull は、幕間で終わっていても
 * 番号が 1 で入っている。絶竜詩の P4 と P5 の間 (全体の 30〜25%) が「P1」になり、混ぜると
 * P1 の直線が大きくずれる。後のフェーズで終わった pull より全体の残りが少ないものは、
 * そのフェーズの pull ではないので計算に入れない (2026-12-29)。
 *
 * 使うのは 3 か所: フェーズの境目の縦線 / 手動の記録 (フェーズのボスの残り HP しか
 * 分からない) を pull と同じ物差しに直す / 一覧のカードの SQL
 * (`category_progress_by_day` の phase_scale が同じ計算をする。片方だけ変えないこと)。
 */
export type PhaseScale = ReadonlyMap<
  number,
  {
    /** 全体 = `intercept` + `slope` × ボス。両方の値がある pull が足りなければ null。 */
    slope: number | null;
    intercept: number | null;
    /** このフェーズで終わった pull の、戦闘全体の残りの最大 (= いちばん手前)。 */
    max: number | null;
    /** 同じく最小 (= いちばん奥)。 */
    min: number | null;
  }
>;

export function phaseScale(
  fights: ReadonlyArray<Pick<FightRow, "kill" | "lastPhase" | "fightPercentage" | "bossPercentage">>,
): PhaseScale {
  const byPhase = new Map<number, Array<{ whole: number; boss: number | null }>>();
  const wipes = fights.filter((f) => !f.kill && f.lastPhase !== null && f.fightPercentage !== null);
  const phaseMax = new Map<number, number>();
  for (const f of wipes) {
    phaseMax.set(f.lastPhase!, Math.max(phaseMax.get(f.lastPhase!) ?? 0, f.fightPercentage!));
  }
  for (const f of wipes) {
    if (f.lastPhase === null || f.fightPercentage === null) continue;
    const { lastPhase, fightPercentage } = f;
    // 境目は 2 つのフェーズで同じ値になるので、丸めのぶん (0.05) は許す。
    if ([...phaseMax].some(([p, max]) => p > lastPhase && fightPercentage < max - 0.05)) continue;
    const list = byPhase.get(f.lastPhase) ?? [];
    list.push({ whole: f.fightPercentage, boss: f.bossPercentage ?? null });
    byPhase.set(f.lastPhase, list);
  }
  const out = new Map<number, { slope: number | null; intercept: number | null; max: number | null; min: number | null }>();
  for (const [phase, list] of byPhase) {
    // 最小二乗法 (Postgres の regr_slope / regr_intercept と同じ式)。
    const both = list.filter((p): p is { whole: number; boss: number } => p.boss !== null);
    const n = both.length;
    const meanBoss = both.reduce((acc, p) => acc + p.boss, 0) / Math.max(1, n);
    const meanWhole = both.reduce((acc, p) => acc + p.whole, 0) / Math.max(1, n);
    const sxx = both.reduce((acc, p) => acc + (p.boss - meanBoss) ** 2, 0);
    const sxy = both.reduce((acc, p) => acc + (p.boss - meanBoss) * (p.whole - meanWhole), 0);
    const slope = sxx > 0 ? sxy / sxx : null;
    out.set(phase, {
      slope,
      intercept: slope === null ? null : meanWhole - slope * meanBoss,
      max: maxOrNull(list.map((p) => p.whole)),
      min: minOrNull(list.map((p) => p.whole)),
    });
  }
  return out;
}

/**
 * フェーズとボスの残り HP から、戦闘全体の残り (%) を出す。ボスの残りが分からなければ
 * そのフェーズに着いたところ (ボス 100%) とみなす (過大より過小に倒す)。
 *
 * 直線を当てられないフェーズは、そこで終わった pull のいちばん手前の値、1 本も無い
 * フェーズ (手動の記録の日に初めて着いた) は、それより前のフェーズのいちばん奥の値。
 */
export function wholeRemaining(
  scale: PhaseScale,
  phase: number | null,
  boss: number | null,
): number | null {
  if (phase === null) return null;
  const line = scale.get(phase);
  const raw =
    line && line.slope !== null && line.intercept !== null
      ? line.intercept + line.slope * (boss ?? 100)
      : (line?.max ??
        minOrNull([...scale.entries()].filter(([p]) => p < phase).map(([, v]) => v.min)));
  return raw === null ? null : Math.max(0, Math.min(100, raw));
}

/**
 * 到達度のバー (0-100、左から) の上での、フェーズの境目の位置。直線を当てられず
 * 位置が分からない境目は返さない (縦線を引かない)。
 */
export function phaseBoundaries(scale: PhaseScale | null, phaseCount: number | null): number[] {
  if (!scale || phaseCount === null) return [];
  const out: number[] = [];
  // 幕間 (4.5 など) は、そこで終わった pull があるときだけ境目になる。
  const phases = [
    ...Array.from({ length: Math.floor(phaseCount) }, (_, i) => i + 1),
    ...[...scale.keys()].filter((p) => isIntermissionPhase(p) && p > 1 && p <= phaseCount),
  ].sort((a, b) => a - b);
  for (let i = 0; i + 1 < phases.length; i++) {
    const cur = scale.get(phases[i]!);
    const next = scale.get(phases[i + 1]!);
    // 次のフェーズに着いたところ (そのボスが 100%)。無ければ、このフェーズのボスが 0% の
    // ところ。先に次を見るのは、1 つのフェーズの中でボスが替わると (絶竜詩の P1)、
    // このフェーズの直線の終わりが実際の終わりとずれるため。
    const whole =
      next && next.slope !== null && next.intercept !== null
        ? next.intercept + next.slope * 100
        : (cur?.intercept ?? null);
    if (whole === null) continue;
    out.push(Math.max(0, Math.min(100, 100 - whole)));
  }
  return out;
}

/** 到達 1 件。区間 (零式の層 / 絶のフェーズ) と、戦闘全体の残り・そのフェーズのボスの残り。 */
export type Reach = {
  segment: number | null;
  /** 戦闘全体の残り (%)。比べるのはこの値。討伐は 0。 */
  pct: number | null;
  /** そのフェーズのボスの残り HP (%)。絶だけ。討伐は 0。 */
  boss: number | null;
};

export function fightReach(f: FightRow, floors: FloorMap, phaseModel: boolean): Reach {
  const segment = floors
    ? f.encounterId !== null
      ? (floors.byEncounter.get(f.encounterId) ?? null)
      : null
    : phaseModel
      ? f.lastPhase
      : null;
  if (f.kill) return { segment, pct: 0, boss: phaseModel ? 0 : null };
  return {
    segment,
    pct: f.fightPercentage,
    boss: phaseModel ? (f.bossPercentage ?? null) : null,
  };
}

/**
 * 手動の記録の区間の到達。絶の手動の記録の残% は **そのフェーズのボスの残り HP**
 * (ログの無い日に分かるのは、ゲームの画面に出ていたボスの HP だけ) なので、戦闘全体の
 * 残りに直してから pull と比べる。
 */
export function manualReach(
  s: ManualSegment,
  floors: FloorMap,
  scale: PhaseScale | null,
): Reach {
  const phaseModel = scale !== null;
  const segment = manualSegmentIndex(s, floors, phaseModel);
  const best = manualSegmentPercentage(s);
  if (!scale) return { segment, pct: best, boss: null };
  return {
    segment,
    pct: s.kills > 0 ? 0 : wholeRemaining(scale, s.phase, best),
    boss: best,
  };
}

/**
 * いちばん先の区間だけに絞る。区間が 1 つも分からなければ全部。
 *
 * 層モデルがあるとき、下層の kill (消化) を 0% として混ぜると消化日が常に「残0%」に
 * なり数字が意味を失う (2026-08-28 実機報告)。
 */
export function deepestScope<T extends { segment: number | null }>(
  list: ReadonlyArray<T>,
): { segment: number | null; items: T[] } {
  const segment = maxOrNull(list.map((r) => r.segment));
  return {
    segment,
    items: segment === null ? [...list] : list.filter((r) => r.segment === segment),
  };
}

/**
 * いちばん先まで進んだ 1 件 (戦闘全体の残りが最小のもの)。同じ値ならボスの残りが
 * 少ないほう (1 本もログの無いフェーズの、手動の記録どうし)。
 */
export function bestReachOf(list: ReadonlyArray<Reach>): { pct: number | null; boss: number | null } {
  let best: Reach | null = null;
  for (const r of deepestScope(list).items) {
    if (r.pct === null || !Number.isFinite(r.pct)) continue;
    if (
      best === null ||
      r.pct < best.pct! ||
      (r.pct === best.pct && (r.boss ?? Infinity) < (best.boss ?? Infinity))
    ) {
      best = r;
    }
  }
  return { pct: best?.pct ?? null, boss: best?.boss ?? null };
}

/**
 * 画面・投稿に「残」として出す値 (2026-12-29)。
 *
 * 絶はフェーズ (P5) と並べて出すので、FFLogs の画面と同じ「そのフェーズのボスの残り
 * HP」。取れていない pull は戦闘全体の残りになるので、`whole` を立てて文言を分ける
 * (同じ「残」で出すと、また別の数字に見える)。零式・討滅は区間 (層) = 1 つの戦闘
 * なので、今までどおり戦闘全体の残り。
 */
export function shownRemaining(
  phaseModel: boolean,
  whole: number | null,
  boss: number | null | undefined,
): { pct: number | null; whole: boolean } {
  if (!phaseModel) return { pct: whole, whole: false };
  if (boss !== null && boss !== undefined) return { pct: boss, whole: false };
  return { pct: whole, whole: whole !== null };
}

export type DaySummary = {
  /** JST 暦日 `YYYY-MM-DD`。 */
  date: string;
  pulls: number;
  /** kill の総数 (層問わず)。 */
  kills: number;
  /** 最終層クリア (絶なら kill) の数。 */
  clears: number;
  /** その日のベストの pull の、戦闘全体の残り (%)。取得できない場合は null。 */
  bestPercentage: number | null;
  /** 同じ pull の、そのフェーズのボスの残り HP (%)。絶だけ (ほかは null)。 */
  bestBossPercentage: number | null;
  /** その日の最深到達フェーズ。 */
  bestPhase: number | null;
  /** その日に挑んだ最高層 (層の概念が無いカテゴリでは null)。 */
  bestFloor: number | null;
  /** 戦闘時間の合計 (秒)。休憩は含まない = 「実戦闘時間」。 */
  fightSeconds: number;
  /**
   * その日の pull (時刻順)。**別のログと同じ pull も含む** (2026-10-07 C-3):
   * 振り返りでは両方の行を出す。見出しの数・戦闘時間などはすべて
   * `countedFights` から出している。
   */
  fights: FightRow[];
  /** 集計に数える pull (別のログと同じ pull を除く、時刻順)。 */
  countedFights: FightRow[];
  /**
   * 別のログと同じ pull → 数える側の `pullKey` (`fflogs-duplicate-pulls.ts`)。
   * `summarize` に渡した pull 全体の表なので、ほかの日の pull も載っている。
   */
  duplicateOf: ReadonlyMap<string, string>;
  /**
   * その日の手動の記録 (2026-11-08)。`pulls` / `kills` / `clears` / 到達は
   * これも足した値。`fightSeconds` と `fights` には入らない (pull の時刻が無い)。
   */
  manual: ManualDay | null;
  /** 手動の記録の pull 数 (`pulls` の内数)。 */
  manualPulls: number;
};

export type ProgressSummary = {
  /** 総 pull (手動の記録を含む)。 */
  totalPulls: number;
  /** 最終層クリア (絶なら kill) の数 (手動の記録を含む)。 */
  totalClears: number;
  /** ベストの pull の、戦闘全体の残り (%)。 */
  bestPercentage: number | null;
  /** 同じ pull の、そのフェーズのボスの残り HP (%)。絶だけ (ほかは null)。 */
  bestBossPercentage: number | null;
  bestPhase: number | null;
  /**
   * 絶のフェーズごとの、戦闘全体に対する位置 (2026-12-29、`phaseScale`)。フェーズで
   * 管理しないコンテンツは null。
   */
  phaseScale: PhaseScale | null;
  /** 初クリアの pull (時系列で最初の最終層 kill)。**ログの pull だけ**。 */
  firstKill: FightRow | null;
  /**
   * 初クリアの日 (2026-11-08)。手動の記録の討伐がログより前の日にあれば
   * その日。無ければ null。
   */
  firstClearDate: string | null;
  /** クリア pull の最短戦闘時間 (秒)。クリアが無ければ null。 */
  fastestClearSeconds: number | null;
  days: DaySummary[];
};

/**
 * fight の属する日 (session_date があればそれ、無ければ JST 暦日)。
 * 2026-10-05: session_date は `YYYY-MM-DD` にそろえて読む (日程の rawDate の
 * まま入っていた行への保険。書き込み側と schema の書き換えでそろえてある)。
 */
export function fightDate(f: FightRow): string {
  return normalizeSessionDate(f.sessionDate) ?? jstYmdString(new Date(f.startMs));
}

export function summarize(
  fights: FightRow[],
  floors: FloorMap = buildFloorMap(fights),
  /**
   * フェーズ管理コンテンツ (絶) か (2026-09-03)。true のときベストを
   * **最深フェーズ内** に限定して選び、そのフェーズのボスの残り HP も返す
   * (`bestBossPercentage`)。
   *
   * 2026-12-29: ここには「`fightPercentage` は到達フェーズのボス残 HP」と書いて
   * あったが、実際は戦闘全体の残り (型の説明を参照)。最深フェーズに絞るのは、
   * ボスの残り HP がフェーズの中でしか比べられないため。
   */
  phaseModel = false,
  /**
   * 別のログと同じ pull (2026-10-07 C-3)。数・クリア・ベスト・戦闘時間は
   * これを除いて数え、日の `fights` には残す。呼び出し側が全体で求めた表を
   * 渡せる (層で絞った pull を渡すときも、絞る前の表で同じ印になる)。
   */
  duplicateOf: ReadonlyMap<string, string> = duplicatePulls(fights),
  /**
   * 手動の記録 (2026-11-08、`practice-log-manual.ts`)。数・クリア・到達に日単位で
   * 足す。ログの無い日は手動の記録だけの日になる。戦闘時間と `fights` には入らない。
   * 層で絞るときは呼び出し側が `filterManualToSegment` で絞って渡す。
   */
  manual: ReadonlyArray<ManualDay> = [],
  /**
   * フェーズの位置 (2026-12-29)。フェーズで絞った pull を渡すときに、絞る前の
   * `summarize` の `phaseScale` を渡す (絞った pull だけだと直線を当てられない)。
   */
  knownScale: PhaseScale | null = null,
): ProgressSummary {
  const isCounted = (f: FightRow) => !duplicateOf.has(pullKey(f));
  const counted = duplicateOf.size === 0 ? fights : fights.filter(isCounted);
  const byDay = new Map<string, FightRow[]>();
  for (const f of fights) {
    const d = fightDate(f);
    let list = byDay.get(d);
    if (!list) {
      list = [];
      byDay.set(d, list);
    }
    list.push(f);
  }
  const manualByDay = new Map<string, ManualDay>();
  for (const m of manual) {
    if (m.segments.length === 0) continue;
    manualByDay.set(m.date, m);
    if (!byDay.has(m.date)) byDay.set(m.date, []);
  }

  const floorOf = (f: FightRow): number | null =>
    floors && f.encounterId !== null
      ? (floors.byEncounter.get(f.encounterId) ?? null)
      : null;
  // 「最深区間でのベスト」(区間 = 零式なら層、絶ならフェーズ。`bestReachOf`)。
  // 2026-11-08: 手動の記録の区間も同じ物差しで並べる (区間 + 戦闘全体の残り)。
  const scale = !floors && phaseModel ? (knownScale ?? phaseScale(counted)) : null;
  const bestOf = (pulls: FightRow[], segs: ManualSegment[]) =>
    bestReachOf([
      ...pulls.map((f) => fightReach(f, floors, scale !== null)),
      ...segs.map((s) => manualReach(s, floors, scale)),
    ]);
  const manualSegs = (list: ReadonlyArray<ManualDay>): ManualSegment[] =>
    list.flatMap((d) => d.segments);
  const sumOf = (segs: ManualSegment[], f: (s: ManualSegment) => number) =>
    segs.reduce((acc, s) => acc + f(s), 0);
  // 絶 (と区間の無いコンテンツ) の「最深フェーズ」に手動の記録のフェーズを足す。
  // 零式の手動の記録は phase を持たない (null)。
  const manualPhases = (segs: ManualSegment[]) => segs.map((s) => s.phase);

  const days: DaySummary[] = [];
  for (const [date, list] of byDay) {
    const sorted = [...list].sort((a, b) => a.startMs - b.startMs);
    const dayCounted = duplicateOf.size === 0 ? sorted : sorted.filter(isCounted);
    const md = manualByDay.get(date) ?? null;
    const segs = md?.segments ?? [];
    const manualPulls = sumOf(segs, (s) => s.pulls);
    const dayBest = bestOf(dayCounted, segs);
    days.push({
      date,
      pulls: dayCounted.length + manualPulls,
      kills: dayCounted.filter((f) => f.kill).length + sumOf(segs, (s) => s.kills),
      clears:
        dayCounted.filter((f) => isClearFight(f, floors)).length +
        sumOf(segs, (s) => manualSegmentClears(s, floors)),
      bestPercentage: dayBest.pct,
      bestBossPercentage: dayBest.boss,
      bestPhase: maxOrNull([...dayCounted.map((f) => f.lastPhase), ...manualPhases(segs)]),
      bestFloor: maxOrNull([
        ...dayCounted.map(floorOf),
        ...(floors ? segs.map((s) => manualSegmentIndex(s, floors, false)) : []),
      ]),
      fightSeconds: Math.round(
        dayCounted.reduce((acc, f) => acc + Math.max(0, f.endMs - f.startMs), 0) /
          1000,
      ),
      fights: sorted,
      countedFights: dayCounted,
      duplicateOf,
      manual: md,
      manualPulls,
    });
  }
  // 新しい日が上。
  days.sort((a, b) => b.date.localeCompare(a.date));

  const chronological = [...counted].sort((a, b) => a.startMs - b.startMs);
  const clears = counted.filter((f) => isClearFight(f, floors));
  const allManual = manualSegs([...manualByDay.values()]);
  const firstKill = chronological.find((f) => isClearFight(f, floors)) ?? null;
  // 初クリアの日: ログの初クリアの日と、討伐のある手動の記録の日の早い方。
  const firstManualClear =
    [...manualByDay.values()]
      .filter((d) => d.segments.some((s) => manualSegmentClears(s, floors) > 0))
      .map((d) => d.date)
      .sort()[0] ?? null;
  const firstLoggedClear = firstKill ? fightDate(firstKill) : null;
  const firstClearDate =
    firstManualClear !== null && (firstLoggedClear === null || firstManualClear < firstLoggedClear)
      ? firstManualClear
      : firstLoggedClear;
  const best = bestOf(counted, allManual);
  return {
    totalPulls: counted.length + sumOf(allManual, (s) => s.pulls),
    totalClears: clears.length + sumOf(allManual, (s) => manualSegmentClears(s, floors)),
    bestPercentage: best.pct,
    bestBossPercentage: best.boss,
    bestPhase: maxOrNull([...counted.map((f) => f.lastPhase), ...manualPhases(allManual)]),
    phaseScale: scale,
    firstKill,
    firstClearDate,
    fastestClearSeconds:
      clears.length > 0
        ? Math.round(
            Math.min(...clears.map((f) => Math.max(0, f.endMs - f.startMs))) /
              1000,
          )
        : null,
    days,
  };
}

/**
 * 「その日までで最良だった残 HP%」の推移。日ごとの棒グラフ用。
 * 初到達した日 (前日までの最良を更新した日) には `isRecord` が立つ。
 */
export type ProgressPoint = {
  date: string;
  pulls: number;
  /** ベストの pull の、戦闘全体の残り (%)。 */
  bestPercentage: number | null;
  /** 同じ pull の、そのフェーズのボスの残り HP (%)。絶だけ。 */
  bestBossPercentage: number | null;
  bestPhase: number | null;
  /** その日に挑んだ最高層 (層の概念が無いカテゴリでは null)。 */
  bestFloor: number | null;
  /**
   * バー用の到達度 (0-100)。層 (零式) のあるカテゴリでは全体に対する進捗 =
   * (突破済みの層数 + いまの層の削り) / 層数。絶とそれ以外は 100 − 戦闘全体の
   * 残り。クリア日は 100。
   */
  progress: number;
  isRecord: boolean;
  /** その日が「初めてクリアした日」か (フラグの説明文で区別する)。 */
  isFirstClear: boolean;
  /** 最終層クリア (絶なら kill) があった日。 */
  hasClear: boolean;
  /** 手動の記録を含む日 (2026-11-08)。到達度の推移で印を付ける。 */
  manual: boolean;
};

/**
 * 到達度 (0-100) の計算式 (2026-09-08 に `progressTimeline` から切り出し)。
 *
 * 「区間」= 零式の層。層のあるコンテンツでは **突破済みの層数 + いまの層の削り**
 * を全部の層で割る。無ければ (絶・討滅) 100 − 戦闘全体の残り。
 *
 * 2026-12-29: 絶もフェーズの数で割っていたのをやめた。`remainingPercent` は戦闘全体の
 * 残りなので、フェーズの中の削りとして足すと大きく出る (P5 のボスが残 68% = 全体の
 * 残 27.3% の pull が 95% になっていた。正しくは 73%)。零式は 1 層 = 1 つの戦闘なので、
 * 戦闘全体の残り = その層の残りで、今までどおり。
 *
 * UI-1 (プル・ボックス列) が pull 単位で同じ値を要るので関数にした。
 * 日単位 (`progressTimeline`) と pull 単位 (`pullProgress`) で式が分かれると、
 * 同じ日のバーと箱の色が食い違う。
 */
export function progressValue(opts: {
  /** クリア (最終区間の討伐)。true なら無条件で 100。 */
  hasClear: boolean;
  /** 到達した層 (1 始まり)。取れなければ null。 */
  segment: number | null;
  /** 層の総数。null なら層の無いコンテンツ (絶・討滅)。 */
  segmentCount: number | null;
  /** 戦闘全体の残り (0-100)。取れなければ null。 */
  remainingPercent: number | null;
}): number {
  if (opts.hasClear) return 100;
  if (opts.segmentCount !== null) {
    const inSegment =
      opts.remainingPercent !== null
        ? Math.max(0, Math.min(1, 1 - opts.remainingPercent / 100))
        : 0;
    // 層のあるコンテンツで層が取れない場合は **最も浅い層** に置く。バー全体に
    // 対する 100 − 残% として描くと、1 層の pull が「ほぼ討伐」に見えてしまう
    // (過大より過小に倒す)。
    const seg = opts.segment ?? 1;
    return Math.max(
      0,
      Math.min(100, ((seg - 1 + inSegment) / opts.segmentCount) * 100),
    );
  }
  if (opts.remainingPercent !== null) {
    return Math.max(0, Math.min(100, 100 - opts.remainingPercent));
  }
  return 0;
}

/**
 * 1 pull の到達度 (0-100)。UI-1 のプル・ボックス列の色に使う
 * (2026-09-08)。
 *
 * 層モデルでは「最終層の討伐」だけを 100 にする — 消化で 1 層を倒した pull
 * を 100 にすると、箱列が毎週の消化で緑に埋まって練習の伸びが読めなくなる
 * (`isClearFight` と同じ判断)。下層の討伐はその層を突破した扱い
 * (= 区間 1 つぶん) になる。
 */
export function pullProgress(
  f: FightRow,
  floors: FloorMap,
  segmentCount: number | null,
): number {
  const segment =
    floors && f.encounterId !== null
      ? (floors.byEncounter.get(f.encounterId) ?? null)
      : f.lastPhase;
  return progressValue({
    hasClear: isClearFight(f, floors),
    segment,
    // 絶はフェーズの数で割らない (`progressValue` の説明)。
    segmentCount: floors ? segmentCount : null,
    // 討伐した pull は残 0% (FFLogs が値を返さないことがある)。
    remainingPercent: f.kill ? 0 : f.fightPercentage,
  });
}

export function progressTimeline(
  days: DaySummary[],
  floors: FloorMap = null,
  /**
   * フェーズ管理コンテンツ (絶) の区間数 (`observedPhaseCount`)。
   * 記録更新 (旗) を「フェーズが進んだか、同じフェーズで先へ進んだか」で決めるのに
   * 使う。バーの長さは戦闘全体の残りで決まり、フェーズの数では割らない
   * (2026-12-29。境目の縦線は `phaseBoundaries`)。
   */
  phaseCount: number | null = null,
): ProgressPoint[] {
  // 古い順に走査して記録更新を判定する。
  // 2026-10-07 C-3: 数える pull が無い日 (別のログと同じ pull だけの日。2 本の
  // レポートで練習日の付き方が違ったとき) は点にしない。
  const asc = days
    .filter((d) => d.pulls > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  // 零式の層と絶のフェーズを同じ「区間」として扱う (以降 segment)。
  const segmentCount = floors ? floors.floorCount : phaseCount;
  const segmentOf = (d: DaySummary): number | null =>
    floors ? d.bestFloor : phaseCount !== null ? d.bestPhase : null;
  let best: number | null = null; // その区間内の残% (区間が無い場合は全体)
  let bestSegmentSeen: number | null = null;
  let bestPhase: number | null = null;
  let seenClear = false;
  const out: ProgressPoint[] = [];
  for (const d of asc) {
    const segment = segmentOf(d);
    const improvedSegment =
      segment !== null &&
      (bestSegmentSeen === null || segment > bestSegmentSeen);
    // 区間が上がったら残% の記録はリセット (新しい層 / フェーズの削りが始まる)。
    if (improvedSegment) {
      bestSegmentSeen = segment;
      best = null;
    }
    const sameSegment = segment === bestSegmentSeen;
    const improvedPct =
      d.bestPercentage !== null &&
      (segmentCount === null || sameSegment) &&
      (best === null || d.bestPercentage < best);
    const improvedPhase =
      d.bestPhase !== null && (bestPhase === null || d.bestPhase > bestPhase);
    if (improvedPct) best = d.bestPercentage;
    if (improvedPhase) bestPhase = d.bestPhase;

    const hasClear = d.clears > 0;
    // 式は `progressValue` に集約 (2026-09-08)。pull 単位の箱色
    // (`pullProgress`) と同じ計算にしないと、同じ日のバーと箱が食い違う。
    const progress = progressValue({
      hasClear,
      segment,
      segmentCount: floors ? segmentCount : null,
      remainingPercent: d.bestPercentage,
    });

    // 2026-08-30 実機報告「討伐済みなのにフラグが出ていないことがある」。
    //
    // 原因: 最終層が前半/後半に分かれるティアでは、**4層前半を討伐した日**
    // も (その日の最深層スコープで) 残 0% になる。すると `best` が先に 0 に
    // なり、後日の本当の初クリアで `improvedPct` が成立せず、到達層も既に
    // 更新済みなら `improvedFloor` も false → 初討伐にフラグが立たなかった。
    //
    // 「初めてクリアした日」は定義上いちばん大きな記録更新なので、残% の
    // 比較とは独立に記録として扱う。2 回目以降の討伐は記録ではない。
    const isFirstClear = hasClear && !seenClear;
    if (hasClear) seenClear = true;

    out.push({
      date: d.date,
      pulls: d.pulls,
      bestPercentage: d.bestPercentage,
      bestBossPercentage: d.bestBossPercentage,
      bestPhase: d.bestPhase,
      bestFloor: d.bestFloor,
      progress,
      isRecord: improvedPct || improvedPhase || improvedSegment || isFirstClear,
      isFirstClear,
      hasClear,
      manual: d.manual !== null,
    });
  }
  return out;
}

/**
 * 総 pull の内訳 (2026-09-03 実機要望「総 Pull に各層やフェイズの内訳を
 * UI が崩れない程度に入れてほしい」)。
 *
 * - 層モデル (零式): 層 index ごとの pull 数 (消化の kill も その層の pull)。
 * - フェーズ管理 (絶): wipe を到達フェーズ (P1〜) ごとに数え、討伐は
 *   別バケットにする (討伐は「最終フェーズの wipe」ではないので)。
 * - どちらも無い (討滅など) → 内訳は出さない (空配列)。
 * 表示側は 1 バケットしか無いときも出さない (総数と同じ数字を並べるだけ)。
 */
export type PullBreakdownItem = {
  /** 表示ラベル (例: "3層" / "4層後半" / "P3" / "討伐")。 */
  label: string;
  count: number;
  kind: "floor" | "phase" | "clear" | "unknown";
  /** 層モデルのときの表示層番号 (色分け用)。層以外は null。 */
  displayFloor: number | null;
  /** フェーズモデルのときのフェーズ番号 (色分け用)。それ以外は null。 */
  phase: number | null;
  /** 最終層の前半/後半 (色分け用)。 */
  half: "first" | "second" | null;
};

export function pullBreakdown(
  fights: FightRow[],
  floors: FloorMap,
  showPhase: boolean,
  locale: ProgressLocale = "ja",
  /**
   * 手動の記録 (2026-11-08)。区間ごとの pull 数を同じバケットに足す。層 /
   * フェーズが分からない区間は「不明」に入れる。
   */
  manual: ReadonlyArray<ManualDay> = [],
): PullBreakdownItem[] {
  const unknownItem = (count: number): PullBreakdownItem => ({
    label: locale === "en" ? "Unknown" : "不明",
    count,
    kind: "unknown",
    displayFloor: null,
    phase: null,
    half: null,
  });
  const segs = manual.flatMap((d) => d.segments);
  if (floors) {
    const counts = new Map<number, number>();
    for (const f of fights) {
      if (f.encounterId === null) continue;
      const idx = floors.byEncounter.get(f.encounterId);
      if (idx === undefined) continue;
      counts.set(idx, (counts.get(idx) ?? 0) + 1);
    }
    let manualUnknown = 0;
    for (const s of segs) {
      const idx = manualSegmentIndex(s, floors, false);
      if (idx === null) manualUnknown += s.pulls;
      else counts.set(idx, (counts.get(idx) ?? 0) + s.pulls);
    }
    const out: PullBreakdownItem[] = [...counts.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([idx, count]) => ({
        label: floorLabel(floors, idx, locale),
        count,
        kind: "floor" as const,
        displayFloor: floors.displayFloorByIndex.get(idx) ?? idx,
        phase: null,
        half: floorHalf(floors, idx),
      }));
    if (manualUnknown > 0) out.push(unknownItem(manualUnknown));
    return out;
  }
  if (!showPhase) return [];
  const byPhase = new Map<number, number>();
  let clears = 0;
  let unknown = 0;
  for (const f of fights) {
    if (f.kill) {
      clears += 1;
    } else if (f.lastPhase !== null && Number.isFinite(f.lastPhase)) {
      byPhase.set(f.lastPhase, (byPhase.get(f.lastPhase) ?? 0) + 1);
    } else {
      unknown += 1;
    }
  }
  // 手動の記録: 討伐は「討伐」、残り (ワイプ) は到達フェーズに入れる (pull と同じ)。
  for (const s of segs) {
    clears += s.kills;
    const wipes = s.pulls - s.kills;
    if (wipes <= 0) continue;
    if (s.phase !== null) byPhase.set(s.phase, (byPhase.get(s.phase) ?? 0) + wipes);
    else unknown += wipes;
  }
  const out: PullBreakdownItem[] = [...byPhase.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([phase, count]) => ({
      label: phaseLabel(phase, locale),
      count,
      kind: "phase" as const,
      displayFloor: null,
      phase,
      half: null,
    }));
  if (clears > 0) {
    out.push({
      label: locale === "en" ? "Kill" : "討伐",
      count: clears,
      kind: "clear",
      displayFloor: null,
      phase: null,
      half: null,
    });
  }
  if (unknown > 0) {
    out.push({
      label: locale === "en" ? "Unknown" : "不明",
      count: unknown,
      kind: "unknown",
      displayFloor: null,
      phase: null,
      half: null,
    });
  }
  return out;
}

/**
 * PT 合計 DPS の表示 (`84.2k` / `9,800`)。零式・絶の PT DPS は数万の桁なので
 * 1 桁小数の k 表記に畳み、行の幅を固定する。null は "—"。
 */
export function formatPartyDps(dps: number | null): string {
  if (dps === null || !Number.isFinite(dps)) return "—";
  if (dps >= 10_000) return `${(dps / 1000).toFixed(1)}k`;
  return Math.round(dps).toLocaleString("en-US");
}

/** 残 HP% の表示 (`12.3%`)。null は "—"。 */
export function formatPercentage(p: number | null): string {
  if (p === null) return "—";
  if (p <= 0) return "0%";
  // 1% 未満を 1 桁丸めすると「0.0%」になり討伐 (0%) と区別できないため
  // 2 桁で出す (惜しい wipe ほど小数が意味を持つ)。
  if (p < 1) return `${p.toFixed(2)}%`;
  return `${p.toFixed(1)}%`;
}

/**
 * 残りの文字色。**戦闘全体の残り** (`fightPercentage`) を渡す — フェーズのボスの残り HP を
 * 渡すと、P1 のボスを残 2% まで削っただけの pull が「討伐寸前」の色になる (2026-12-29)。
 * 2026-09-06 (UI-12) から共通の 5 段階スケール
 * (`perf-tone.ts`: 良い = emerald → lime → amber → orange → rose = 悪い) に
 * 乗せる。旧実装 (2026-08-30) は「残りが少ないほど暖色」の熱量色で、
 * rose が「討伐寸前」と「死亡」の両方を意味していた。数値は必ず併記する
 * (色だけで意味を伝えない)。
 */
export function percentageToneClass(p: number | null): string {
  return PERF_TEXT[perfForRemainingPercent(p)];
}

/**
 * 表示層番号 (1..4) ごとのチップ配色。null / 範囲 (複合、例「1-4層」) は
 * cyan。4層前半/後半はどちらも表示層 4 なので同じ rose 系になる。
 * クリア表示は別途 emerald を使うため、ここは「どの層か」の識別色に徹する。
 */
export function floorToneClass(
  displayFloor: number | null,
  /**
   * 最終層が前半/後半に分かれるティア用 (2026-08-30 実機要望
   * 「4層前半と後半の色も分けてほしい」)。`labelByIndex` のラベルに
   * 「前半」「後半」が含まれるかで渡す。
   */
  half?: "first" | "second" | null,
): string {
  switch (displayFloor) {
    case 1:
      return "border-sky-400/45 bg-sky-400/10 text-sky-200";
    case 2:
      return "border-teal-400/45 bg-teal-400/10 text-teal-200";
    case 3:
      return "border-violet-400/45 bg-violet-400/10 text-violet-200";
    case 4:
      // 前半 = rose、後半 = fuchsia。同じ「4層」でも到達点として意味が
      // 違うので、ひと目で区別できるよう色相を分ける。
      return half === "second"
        ? "border-fuchsia-400/45 bg-fuchsia-400/10 text-fuchsia-200"
        : "border-rose-400/45 bg-rose-400/10 text-rose-200";
    default:
      return "border-[var(--neon-cyan)]/40 bg-[var(--neon-cyan)]/10 text-[var(--neon-cyan)]";
  }
}

/**
 * 層ラベルの文字色 (2026-08-30)。`floorToneClass` と同じ色相の text のみ版
 * (枠線 / 背景を持たない、文字だけ色を付けたい箇所用)。
 *
 * 4 層は前半 / 後半で色相を分けたいが、この関数を使う箇所 (日ごとの到達度
 * タイル・pull 内訳チップ) は日単位の最深層 (表示層番号) しか持たないため、
 * 前半 / 後半の区別は行内の層チップ (`floorToneClass`) 側で付ける。
 *
 * 2026-09-07: `logs-view.tsx` のローカル定数 (FLOOR_TEXT_TONE) だったが、
 * ファイル分割で 3 つの部品から参照されるようになったため、色相の対に
 * なっている `floorToneClass` の隣へ移した。
 */
export function floorTextToneClass(displayFloor: number | null): string {
  switch (displayFloor) {
    case 1:
      return "text-sky-200";
    case 2:
      return "text-teal-200";
    case 3:
      return "text-violet-200";
    case 4:
      return "text-rose-200";
    default:
      return "text-foreground/70";
  }
}

/**
 * フェーズ (P1〜) の文字色 (2026-09-03)。`phaseToneClass` と同じ色相の
 * text のみ版で、層の `floorTextToneClass` と対になる。8 以降 / 不明は
 * 既定色 (呼び出し側で薄さを変えたいので `text-foreground/75`)。
 */
export function phaseTextToneClass(phase: number | null): string {
  // 幕間はどのフェーズの色でもない (2026-12-29)。
  if (isIntermissionPhase(phase)) return "text-slate-300";
  switch (phase) {
    case 1:
      return "text-sky-200";
    case 2:
      return "text-teal-200";
    case 3:
      return "text-indigo-200";
    case 4:
      return "text-violet-200";
    case 5:
      return "text-fuchsia-200";
    case 6:
      return "text-rose-200";
    case 7:
      return "text-amber-200";
    default:
      return "text-foreground/75";
  }
}

/**
 * フェーズの帯 (滞在時間バー) の背景色 (2026-09-06)。`phaseToneClass` と
 * 同じ色相の bg のみ版。8 以降 / 不明は cyan。
 */
export function phaseBarToneClass(phase: number | null): string {
  if (isIntermissionPhase(phase)) return "bg-slate-400/70";
  switch (phase) {
    case 1:
      return "bg-sky-400/70";
    case 2:
      return "bg-teal-400/70";
    case 3:
      return "bg-indigo-400/70";
    case 4:
      return "bg-violet-400/70";
    case 5:
      return "bg-fuchsia-400/70";
    case 6:
      return "bg-rose-400/70";
    case 7:
      return "bg-amber-400/70";
    default:
      return "bg-[var(--neon-cyan)]/60";
  }
}

/**
 * フェーズ管理コンテンツ (絶) の区間数 = 観測できた最深フェーズ (2026-09-03)。
 *
 * 零式の層数を「実データに現れた encounter の連番の幅」から出しているのと
 * 同じ考え方で、フェーズ数も **観測値** から決める (コンテンツごとの正しい
 * 総フェーズ数を portal は知らないし、持つと FF14 側の知識を抱えることに
 * なる)。したがって新しいフェーズに初到達した日にバーの分母が増え、
 * 過去の日のバーは相対的に短くなる — 層モデルと同じ挙動。
 *
 * 1 フェーズしか観測できていないうちは区間分割しない (null)。
 */
export function observedPhaseCount(fights: FightRow[]): number | null {
  const max = maxOrNull(fights.map((f) => f.lastPhase));
  return max !== null && max >= 2 ? max : null;
}

/**
 * フェーズ (P1〜) のチップ配色 (2026-09-03)。
 *
 * 層と違って数がコンテンツ次第 (絶は 5〜7) なので、`floorToneClass` の並び
 * (sky → teal → violet → rose/fuchsia) を踏襲しつつ「深いほど暖色」に
 * 伸ばした 7 段のランプにする。emerald はクリア表示の専用色なので使わない。
 * 範囲 (複数フェーズに挑んだ日) と 8 以降は cyan。
 */
export function phaseToneClass(phase: number | null): string {
  if (isIntermissionPhase(phase)) return "border-slate-400/45 bg-slate-400/10 text-slate-200";
  switch (phase) {
    case 1:
      return "border-sky-400/45 bg-sky-400/10 text-sky-200";
    case 2:
      return "border-teal-400/45 bg-teal-400/10 text-teal-200";
    case 3:
      return "border-indigo-400/45 bg-indigo-400/10 text-indigo-200";
    case 4:
      return "border-violet-400/45 bg-violet-400/10 text-violet-200";
    case 5:
      return "border-fuchsia-400/45 bg-fuchsia-400/10 text-fuchsia-200";
    case 6:
      return "border-rose-400/45 bg-rose-400/10 text-rose-200";
    case 7:
      return "border-amber-400/45 bg-amber-400/10 text-amber-200";
    default:
      return "border-[var(--neon-cyan)]/40 bg-[var(--neon-cyan)]/10 text-[var(--neon-cyan)]";
  }
}

/**
 * 層 index が最終層の前半 / 後半か (分割の無い層・floors 無しは null)。
 * 旧 `floorHalfOf(label)` はラベル文字列に「前半 / 後半」が含まれるかで
 * 判定していたが、ラベルが言語で変わるので index から直接引く。
 */
export function floorHalf(
  floors: FloorMap,
  index: number,
): "first" | "second" | null {
  return floors?.halfByIndex.get(index) ?? null;
}

/** 戦闘時間 (秒) を `3:21` 形式に。 */
export function formatFightDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

function minOrNull(values: Array<number | null>): number | null {
  let out: number | null = null;
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    if (out === null || v < out) out = v;
  }
  return out;
}

function maxOrNull(values: Array<number | null>): number | null {
  let out: number | null = null;
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    if (out === null || v > out) out = v;
  }
  return out;
}
