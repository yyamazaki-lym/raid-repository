/**
 * FFLogs のフェーズの番号を、1 つの並びにそろえる (2026-12-29)。
 *
 * FFLogs は 1 本の pull に 2 通りの番号を付ける。フェーズの間に幕間のある戦闘 (絶竜詩・
 * 絶アレキサンダー) では、この 2 つが食い違う。
 *
 * | 絶竜詩 | FFLogs の画面 | `lastPhase` | `phaseTransitions[].id` |
 * |---|---|---|---|
 * | P4 | P4 | 4 | 4 |
 * | P4 と P5 の間 | I1 (Intermission) | **1** (幕間だけの通し番号) | 5 |
 * | P5 | P5 | 5 | **6** (幕間も数えた通し番号) |
 *
 * 前はどちらも「P◯」と読んでいたので、幕間の全滅が「P1」に、滞在時間の P5 が「P6」に
 * なっていた。ここで **「P4 の後の幕間」= 4.5** という 1 つの並びの番号に直す。大小で
 * 比べるとそのまま進んだ順になる (P4 < 幕間 < P5)。
 *
 * - DB には FFLogs の値に近い形で持つ (`last_phase` = 手前のフェーズ +
 *   `last_phase_intermission`、`phase_transitions` は通し番号のまま +
 *   `phase_intermissions`)。並びの番号に直すのは読むとき (`phaseOfRow` /
 *   `asPhaseTransitions`)
 * - 画面・文面で「P◯」と書くときは、必ず `phaseLabel` / `phaseName` を通す
 *   (`P${n}` と書くと、幕間が「P4.5」になる)
 *
 * ⚠ `@/` を import しない (検査のスクリプトが単体でコンパイルする)。
 */

type Locale = "ja" | "en";

/** 並びの番号が幕間か。 */
export function isIntermissionPhase(phase: number | null | undefined): boolean {
  return typeof phase === "number" && Number.isFinite(phase) && !Number.isInteger(phase);
}

/** 通し番号 (幕間も数える) → 並びの番号。幕間の番号が分からなければ、そのまま返す。 */
export function phaseOfId(id: number, intermissions: readonly number[] | null): number {
  if (!intermissions || intermissions.length === 0) return id;
  const before = intermissions.filter((i) => i < id).length;
  return intermissions.includes(id) ? id - before - 0.5 : id - before;
}

/** jsonb `phase_intermissions` (幕間の通し番号) の防御的パース。取れていなければ null。 */
export function asIntermissions(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  return v.filter((n): n is number => Number.isInteger(n) && n >= 1).sort((a, b) => a - b);
}

/** DB の行の到達フェーズ → 並びの番号。 */
export function phaseOfRow(row: {
  last_phase?: unknown;
  last_phase_intermission?: unknown;
}): number | null {
  const raw = row.last_phase;
  if (raw === null || raw === undefined || raw === "") return null;
  const phase = Number(raw);
  if (!Number.isFinite(phase)) return null;
  return row.last_phase_intermission === true ? phase + 0.5 : phase;
}

/**
 * FFLogs の到達フェーズの 3 つの欄 → DB に入れる 2 列。
 *
 * 幕間のとき `lastPhase` は幕間だけの通し番号なので、手前のフェーズの番号に直す
 * (絶竜詩の 1 つ目の幕間は通し番号 5 = その前にフェーズが 4 つ)。通し番号は、幕間の一覧が
 * あればそこから、無ければ `lastPhaseAsAbsoluteIndex` (0 始まり) から出す。どちらも
 * 無ければ直せないので、印を付けずにそのまま入れる (前と同じ表示)。
 */
export function storedLastPhase(
  f: {
    lastPhase?: number | null;
    lastPhaseIsIntermission?: boolean | null;
    lastPhaseAsAbsoluteIndex?: number | null;
  },
  intermissions: readonly number[] | null,
): { last_phase: number | null; last_phase_intermission: boolean | null } {
  const raw = typeof f.lastPhase === "number" ? f.lastPhase : null;
  if (f.lastPhaseIsIntermission !== true || raw === null) {
    return {
      last_phase: raw,
      last_phase_intermission: raw !== null && f.lastPhaseIsIntermission === false ? false : null,
    };
  }
  const index = f.lastPhaseAsAbsoluteIndex;
  const id = intermissions?.[raw - 1] ?? (typeof index === "number" ? index + 1 : null);
  if (id === null || id < raw) return { last_phase: raw, last_phase_intermission: null };
  return { last_phase: id - raw, last_phase_intermission: true };
}

/** 短い表示 (チップ・表・絞り込み)。`P4` / `幕間`。 */
export function phaseLabel(phase: number, locale: Locale = "ja"): string {
  if (!isIntermissionPhase(phase)) return `P${phase}`;
  return locale === "en" ? "Interm." : "幕間";
}

/** 狭い列の表示 (死亡の一覧・範囲)。英語の幕間だけ、FFLogs と同じ `I` に縮める。 */
export function phaseShortLabel(phase: number, locale: Locale = "ja"): string {
  return isIntermissionPhase(phase) && locale === "en" ? "I" : phaseLabel(phase, locale);
}

/** 1 文字の表示 (箱列)。`4` / `幕`。 */
export function phaseMark(phase: number, locale: Locale = "ja"): string {
  if (!isIntermissionPhase(phase)) return String(phase);
  return locale === "en" ? "I" : "幕";
}

/** 省略しない表示 (hover・投稿・動画の目次)。`P4` / `P4 の後の幕間`。 */
export function phaseName(phase: number, locale: Locale = "ja"): string {
  if (!isIntermissionPhase(phase)) return `P${phase}`;
  const before = Math.floor(phase);
  if (before < 1) return locale === "en" ? "Intermission" : "幕間";
  return locale === "en" ? `Intermission after P${before}` : `P${before} の後の幕間`;
}

/** 範囲の表示 (その日に挑んだフェーズ)。`P2-4` / `P2-幕間`。 */
export function phaseRangeLabel(from: number, to: number, locale: Locale = "ja"): string {
  if (from === to) return phaseLabel(to, locale);
  if (!isIntermissionPhase(from) && !isIntermissionPhase(to)) return `P${from}-${to}`;
  return `${phaseShortLabel(from, locale)}-${phaseShortLabel(to, locale)}`;
}
