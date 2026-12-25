/**
 * 出欠の「遅刻 / 早退の予定時刻」(2026-09-06、調査ノート第 4 回 W-13) と
 * Discord のタイムスタンプ表記 (W-14) の純関数。client / server 共用。
 *
 * ○×△ だけでは「出るが 21:30 になる」「23:00 で抜ける」が表現できず、国内の
 * 固定で最も揉める「遅刻」が事前申告になっていなかった。記号はそのまま
 * (凡例マスターは admin が自由に編集できる) で、**到着予定 / 早退予定の
 * HH:MM を出欠行に添える** 形にする。
 */

/** HH:MM (0:00〜23:59)。先頭ゼロ無しも許容し、正規化で 2 桁に揃える。 */
export const ATTENDANCE_TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export type AttendanceTimes = {
  /** 到着予定 (遅刻)。null = 予定どおり。 */
  arriveAt: string | null;
  /** 早退予定。null = 最後まで。 */
  leaveAt: string | null;
};

/**
 * 入力値を `HH:MM` に正規化する。空 / 不正は null。
 * `<input type="time">` は `HH:MM` (稀に `HH:MM:SS`) を返すので秒は落とす。
 */
export function normalizeAttendanceTime(
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  const s = raw.trim().replace(/^(\d{1,2}:\d{2}):\d{2}$/, "$1");
  if (!s) return null;
  const m = ATTENDANCE_TIME_RE.exec(s);
  if (!m) return null;
  return `${m[1]!.padStart(2, "0")}:${m[2]}`;
}

/** 表示用の短いヒント: `21:30〜` / `〜23:00` / `21:30〜23:00`。両方 null は null。 */
export function formatAttendanceTimesHint(
  times: AttendanceTimes | null | undefined,
): string | null {
  if (!times) return null;
  const a = times.arriveAt;
  const l = times.leaveAt;
  if (a && l) return `${a}〜${l}`;
  if (a) return `${a}〜`;
  if (l) return `〜${l}`;
  return null;
}

/** 読み上げ / title 用の説明: `到着予定 21:30 / 早退 23:00`。 */
export function describeAttendanceTimes(
  times: AttendanceTimes | null | undefined,
  locale: "ja" | "en" = "ja",
): string | null {
  if (!times) return null;
  const parts: string[] = [];
  if (times.arriveAt)
    parts.push(
      locale === "en" ? `arrives ${times.arriveAt}` : `到着予定 ${times.arriveAt}`,
    );
  if (times.leaveAt)
    parts.push(
      locale === "en" ? `leaves ${times.leaveAt}` : `早退 ${times.leaveAt}`,
    );
  return parts.length > 0 ? parts.join(" / ") : null;
}

/**
 * 「参加不可」を表す記号。× のときは予定時刻を持たせない (不参加に到着予定は
 * 意味が無い)。自動確定は 2026-12-15 からこの集合を使わない (参加可能の数え方は
 * `attendance-summary.ts` の `isAvailableKind`)。
 */
const UNAVAILABLE_SYMBOLS = new Set(["×", "x", "X", "✕", "✖"]);
export function symbolAllowsTimes(symbol: string | null | undefined): boolean {
  const s = (symbol ?? "").trim();
  if (!s) return false;
  return !UNAVAILABLE_SYMBOLS.has(s);
}

/**
 * セッションの開始時刻を UNIX 秒 (JST 基準) で返す (W-14)。
 * `rawDate` は native / sync 共通の `YYYY/MM/DD(曜) HH:MM~HH:MM` (先頭の
 * 日付部分だけを使う。`YYYY-MM-DD` も許容)。`startTime` は `HH:MM`。
 * どちらかが解釈できなければ null (呼び出し側は表記を省略する)。
 */
export function sessionStartUnixSeconds(
  rawDate: string,
  startTime: string | null | undefined,
): number | null {
  const dm = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(rawDate.trim());
  if (!dm) return null;
  const time = normalizeAttendanceTime(startTime);
  if (!time) return null;
  const [hh, mm] = time.split(":").map((v) => Number.parseInt(v, 10));
  const y = Number.parseInt(dm[1]!, 10);
  const mo = Number.parseInt(dm[2]!, 10);
  const d = Number.parseInt(dm[3]!, 10);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  // JST (UTC+9) の壁時計を UTC エポックへ。Date.UTC は月が 0 起点。
  const ms = Date.UTC(y, mo - 1, d, hh! - 9, mm!, 0, 0);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
}

/**
 * 自前作成式の予定の開始の瞬間 (2026-12-23)。画面と外部連携で共用する。
 *
 * `parsed_date` は **予定を作った時の** 時刻で、後から時刻を変えても (日ごとの
 * 時刻の編集・既定の時刻の変更) 書き換わらない。そのまま使うと、行の表示は新しい
 * 時刻なのに、残り時間・「挑戦中」・カレンダーへの登録だけが古い時刻になる。
 * 日付 (`raw_date`) は動かないので、日付といまの開始時刻から組み立てる
 * (通知の `<t:…>` と同じ関数)。読めない形のときだけ保存した値に戻す。
 */
export function nativeSessionStart(
  s: { raw_date: string; parsed_date: string; start_time: string | null },
  defaultStartTime: string,
): Date {
  const sec = sessionStartUnixSeconds(s.raw_date, s.start_time ?? defaultStartTime);
  return sec === null ? new Date(s.parsed_date) : new Date(sec * 1000);
}

/**
 * Discord の文面に出す日付 (`{date}`)。`rawDate` の末尾の時刻を、**いまの**
 * 開始・終了の時刻に合わせる (2026-12-10)。
 *
 * 自前作成式の `raw_date` は作った時の時刻を焼き込んだ文字列
 * (`2026/12/10(木) 21:00~23:00`) で、メモや Logs の紐づけのキーでもあるので、
 * 予定の時刻を変えても (個別の時刻の編集・既定の時刻の変更) 保存値は
 * 書き換えない。以前はそのまま文面に出していたため、時刻を変えた予定の
 * 通知に「📅 2026/12/10(木) 21:00~23:00」(古い) と「🕘 22:00 〜 24:00」(新しい)
 * が並んだ。保存値は変えず、出す直前にだけ差し替える。
 *
 * 時刻が同じなら何もしない (同期式の `22:00~0:00` のような表記を
 * `00:00` に書き直さない)。時刻の付いていない形・解釈できない時刻もそのまま。
 */
export function rawDateWithTimes(
  rawDate: string,
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): string {
  const m = /^(.*\S)\s+(\d{1,2}:\d{2})\s*[~〜]\s*(\d{1,2}:\d{2})$/.exec(rawDate.trim());
  if (!m) return rawDate;
  const start = normalizeAttendanceTime(startTime);
  const end = normalizeAttendanceTime(endTime);
  if (!start || !end) return rawDate;
  const same =
    normalizeAttendanceTime(m[2]) === start && normalizeAttendanceTime(m[3]) === end;
  return same ? rawDate : `${m[1]} ${start}~${end}`;
}

/**
 * Discord の文面に出す日付 (`{date}`) を、**時刻を必ず含む形**で返す (2026-12-18)。
 *
 * 時刻の付いた形は `rawDateWithTimes` と同じ (いまの時刻に合わせる)。時刻の
 * 付いていない形 (古い行・手で入れた行) には、開始〜終了を ` 21:00~23:00` の形で
 * 足す。時刻が解釈できなければ日付の文字のまま。
 *
 * 既定の文面は、時刻を `{date}` の 1 か所だけで出す (以前は「📅 … 21:30~0:00」の
 * 次に「🕘 21:30 〜 0:00」の行もあり、時刻が 2 回出ていた)。時刻の無い形でも
 * 時刻が消えないよう、この関数を通す。
 */
export function dateLabelWithTimes(
  rawDate: string,
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): string {
  if (TIME_RANGE_AT_END_RE.test(rawDate.trim())) {
    return rawDateWithTimes(rawDate, startTime, endTime);
  }
  const start = normalizeAttendanceTime(startTime);
  const end = normalizeAttendanceTime(endTime);
  if (!start || !end) return rawDate;
  return `${rawDate.trim()} ${start}~${end}`;
}

/** 日付の文字の末尾に `21:30~0:00` の形の時刻があるか (`rawDateWithTimes` と同じ形)。 */
const TIME_RANGE_AT_END_RE = /^(.*\S)\s+(\d{1,2}:\d{2})\s*[~〜]\s*(\d{1,2}:\d{2})$/;

/**
 * 日付の文字から、末尾の時刻 (`21:30~0:00`) を外した部分を返す (2026-12-22)。
 * 時刻が付いていなければそのまま。
 *
 * 画面で「日付」と「いまの時刻」を別々に出す所 (TOP の次回開催日のカード) で使う。
 * `raw_date` は作った時の時刻を含むので、そのまま出して横にいまの時刻を並べると、
 * 時刻が 2 回出る。時刻を変えた予定では、古い時刻と新しい時刻が並んでいた。
 */
export function dateLabelWithoutTimes(rawDate: string): string {
  const m = TIME_RANGE_AT_END_RE.exec(rawDate.trim());
  return m ? m[1]! : rawDate;
}

/** 日付の文字に、括弧つきの曜日 (`(土)`・`（土）`・英語表示の `(Sat)`) が入っているか。 */
const WEEKDAY_IN_PARENS_RE = /[(（](?:[月火水木金土日]|Mon|Tue|Wed|Thu|Fri|Sat|Sun)[)）]/;

/**
 * 日付の文字に曜日を添える。**既に括弧つきの曜日が入っていれば何もしない** (2026-12-18)。
 *
 * `raw_date` は自前作成式でも同期式でも `2026/12/19(土) 21:30~0:00` の形で曜日を
 * 含む。以前は催促のプレビュー・開催通知の既定の行・既定の文面が、その後ろに
 * `(土)` をもう一度足していて、「2026/12/19(土) 21:30~0:00 (土)」と曜日が 2 回
 * 出ていた。曜日の無い形 (古い行・手で入れた行) のときだけ ` (土)` を足す。
 * 曜日が空なら日付の文字のまま。
 */
export function withWeekday(dateLabel: string, dayOfWeek: string | null | undefined): string {
  const dow = (dayOfWeek ?? "").trim();
  if (!dow || WEEKDAY_IN_PARENS_RE.test(dateLabel)) return dateLabel;
  return `${dateLabel} (${dow})`;
}

/**
 * Discord のタイムスタンプ表記。閲覧者のタイムゾーンとロケールで描画される
 * (`<t:unix:F>` = 曜日込みの日時、`<t:unix:R>` = 「3 時間後」などの相対)。
 * unix が null なら空文字 (テンプレートの placeholder がそのまま消える)。
 */
export function discordTimestamp(
  unix: number | null,
  style: "F" | "R" | "t" | "f" = "F",
): string {
  if (unix === null || !Number.isFinite(unix)) return "";
  return `<t:${Math.floor(unix)}:${style}>`;
}

/**
 * 開始までの残り時間ラベル (Web のカウントダウン用)。開始済み / 24 時間より
 * 先は null (カードの「本日 / 明日 / あと N 日」表記に任せる)。
 */
export function formatCountdown(
  startMs: number,
  nowMs: number,
  locale: "ja" | "en" = "ja",
): string | null {
  const diff = startMs - nowMs;
  if (diff <= 0) return null;
  if (diff > 24 * 60 * 60 * 1000) return null;
  const totalMin = Math.ceil(diff / 60_000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (locale === "en") {
    if (h === 0) return `starts in ${m} min`;
    if (m === 0) return `starts in ${h} h`;
    return `starts in ${h} h ${m} min`;
  }
  if (h === 0) return `開始まで ${m} 分`;
  if (m === 0) return `開始まで ${h} 時間`;
  return `開始まで ${h} 時間 ${m} 分`;
}
