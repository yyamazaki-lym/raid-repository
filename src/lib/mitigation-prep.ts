/**
 * 軽減表の予習モード (2026-12-16、調査 第 5 回) の純粋ロジック。
 *
 * 動画タブの YouTube を再生しながら、シートの時刻 (戦闘開始からの秒) に当たる
 * 軽減のカードを目立たせる。国内の総合サイト (FFXIV Party Matching) の軽減表に
 * ある「予習モード」(動画の再生に合わせて表を送る) にならった。
 *
 * 戦闘開始の秒 (動画の何秒で戦闘が始まるか) は人が画面で合わせ、**この端末の
 * localStorage にだけ**覚える (DB の表は変えない。コンテンツごとに 1 つ)。
 *
 * import を持たない (`scripts/check-mitigation-prep.mjs` が単独でコンパイルする)。
 */

/** 時刻を持つカード (秒が読めなければ null)。 */
export type PrepCard = { seconds: number | null };

/**
 * いまのカード = 時刻が `t` 以下のうち最も遅いもの (同じ時刻なら先の方)。
 * 最初のカードより前・時刻のあるカードが無ければ null。
 */
export function activeCardIndex(
  cards: ReadonlyArray<PrepCard>,
  t: number,
): number | null {
  if (!Number.isFinite(t)) return null;
  let best: number | null = null;
  for (let i = 0; i < cards.length; i++) {
    const s = cards[i]!.seconds;
    if (s === null || s > t) continue;
    if (best === null || s > cards[best]!.seconds!) best = i;
  }
  return best;
}

/** 次のカード = 時刻が `t` より後のうち最も早いもの (同じ時刻なら先の方)。 */
export function nextCardIndex(
  cards: ReadonlyArray<PrepCard>,
  t: number,
): number | null {
  if (!Number.isFinite(t)) return null;
  let best: number | null = null;
  for (let i = 0; i < cards.length; i++) {
    const s = cards[i]!.seconds;
    if (s === null || s <= t) continue;
    if (best === null || s < cards[best]!.seconds!) best = i;
  }
  return best;
}

/** 端末に覚える設定 (コンテンツごと)。 */
export type PrepSetting = {
  /** YouTube の動画 ID。 */
  videoId: string;
  /** 動画の何秒で戦闘が始まるか。未設定なら null。 */
  startSeconds: number | null;
};

/** localStorage のキー。コンテンツの ID を後ろに付ける。 */
export const PREP_STORAGE_PREFIX = "raid-repo:mitigation-prep:";

/** YouTube の動画 ID の形 (11 文字)。 */
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** 戦闘開始の秒の上限 (12 時間)。これを超える値は壊れた値として捨てる。 */
const START_MAX_SECONDS = 12 * 60 * 60;

/** 覚えた設定を読む。形が違えば null (壊れた値で画面を壊さない)。 */
export function parsePrepSetting(raw: string | null): PrepSetting | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.videoId !== "string" || !VIDEO_ID_RE.test(r.videoId)) return null;
  const s = r.startSeconds;
  const startSeconds =
    typeof s === "number" && Number.isFinite(s) && s >= 0 && s <= START_MAX_SECONDS
      ? Math.round(s * 10) / 10
      : null;
  return { videoId: r.videoId, startSeconds };
}

/** 設定を覚える形にする。 */
export function serializePrepSetting(s: PrepSetting): string {
  return JSON.stringify({ videoId: s.videoId, startSeconds: s.startSeconds });
}

/**
 * 戦闘開始の秒をずらす (0 未満にはしない。0.1 秒単位に丸める)。
 */
export function nudgeStart(start: number, delta: number): number {
  return Math.max(0, Math.round((start + delta) * 10) / 10);
}

/** 秒 → `m:ss` (1 時間以上は `h:mm:ss`)。負の値は `-m:ss`。 */
export function formatPrepClock(seconds: number): string {
  const neg = seconds < 0;
  const s = Math.floor(Math.abs(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const body =
    h > 0
      ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
      : `${m}:${String(sec).padStart(2, "0")}`;
  return neg ? `-${body}` : body;
}
