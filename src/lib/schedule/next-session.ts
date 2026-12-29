/**
 * Server-side fetch + parse of the character-sheets schedule page.
 *
 * Combined entry point — exposes both the full schedule (users + sessions)
 * for the native list view, and a derived "next confirmed session".
 *
 * **キャッシュ (2026-12-10)**: 取得した HTML は、共有の保存先 (Upstash) に置く
 * 自前の stale-while-revalidate (`redis-swr.ts`) に載せる。60 秒までは保存した
 * HTML をそのまま使い、過ぎたら古い HTML を返しつつ応答の後に取り直す。
 * 編集ダイアログを閉じたときは Server Action `invalidateScheduleCache` が
 * `invalidateScheduleHtml()` で保存した HTML に印を付け、次の描画がその場で取り直す
 * (自分の編集がすぐ見える)。取り直せないとき (相手が落ちている) は、前の HTML を出す。ポータルを通さない character-sheets の直接の編集は、
 * これまでどおり最大 60 秒遅れる。
 *
 * 以前は Next の Data Cache (`fetch` の `next.revalidate` / `next.tags` と
 * `updateTag`) に載せていた。Data Cache を保つには素の `fetch` を使うしかなく、
 * 「解決先を確かめる → もう一度解決して接続する」の 2 段になり、確かめた後に
 * 解決先が内部へ変わる窓が残っていた (2026-10-01 監査 S-2、2026-12-09 に覚える
 * 時間を 60 秒へ)。キャッシュを自前にしたので、ほかの外への取得と同じく、
 * 確かめたアドレスにそのまま接続する `safeFetch` (`fetchWithSafeRedirect`) を使える。
 *
 * ⚠ Upstash の env が無い環境 (手元の dev・fork) では保存先がプロセス内になり、
 *   捨てられるのは Server Action を受けたインスタンスの分だけ。別のインスタンスは
 *   最大 60 秒古い HTML を返す。
 * ⚠ 別のインスタンスが取り直しの途中だと、編集の前の HTML が捨てた後に書かれる
 *   ことがある (次の取り直しで追いつく)。
 */

import { unstable_rethrow } from "next/navigation";
import {
  parseSchedule,
  attachUsersToSessions,
  type ParsedSchedule,
  type ScheduleSession,
} from "./parse";
import { getScheduleSourceUrl } from "./source-url";
import { isMissingSchedulePage } from "./source-title";
import {
  fetchExcludedPastSessions,
  fetchMemberNameAliases,
  fetchStoredPastSessions,
} from "@/lib/server/discord-schedule";
import { buildSheetAttendanceMapper } from "./attendance-sync-symbols";
import { planPastSessionMerge } from "./past-session-dedup";
import { isPublicHttpUrl } from "@/lib/url-safe";
import { fetchWithSafeRedirect, readBodyWithLimit } from "@/lib/server/page-title";
import { createRedisSwr, type SwrFetched } from "@/lib/server/redis-swr";
import { hashArg, nextSwrDeps } from "@/lib/server/redis-swr-next";
import { SWR_NAMESPACE } from "@/lib/server/redis-swr-store";
import { scheduleSheetKey } from "@/lib/server/schedule-sheet-key";

export type {
  ScheduleSession,
  ScheduleUser,
  Attendance,
  ScheduleComment,
  ScheduleAttendanceOptions,
  NativeScheduleMeta,
} from "./parse";

export type ScheduleFetchResult =
  | { ok: true; data: ParsedSchedule }
  | { ok: false; reason: "no-url" | "fetch-failed" | "parse-failed" };

export type NextSessionResult =
  | { ok: true; session: ScheduleSession | null }
  | { ok: false; reason: "no-url" | "fetch-failed" | "parse-failed" };

/** "Still relevant" = up to 6 hours past the start time. */
const STILL_RELEVANT_MS = 6 * 60 * 60 * 1000;

/**
 * character-sheets fetch の上限 (2026-07-12 監査)。保存した HTML があれば
 * 待たないが、保存が無いとき (初回・捨てた直後) だけは取得をそのまま待つ。
 * 外部サイトが「遅いが生きている」状態のとき TOP 描画が関数タイムアウトまで
 * 張り付くのを防ぐ。8s 超は fetch-failed カードに落ち、失敗は 30 秒覚える
 * (その間は取りに行かない)。リダイレクトを辿る分と本文の読み込みも、この
 * 8 秒の中に入る。
 */
const SCHEDULE_FETCH_TIMEOUT_MS = 8_000;

/** 保存した HTML をそのまま使う時間。過ぎたら応答の後に取り直す。 */
const SCHEDULE_FRESH_MS = 60_000;

/**
 * 読む HTML の上限。保存先 (Upstash) に 1 件として置くので、際限なく大きい
 * 応答は受けない (Data Cache の頃の 1 件の上限と同じ 2MB)。
 */
const SCHEDULE_HTML_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 過去セッション merge の読み込み窓 (2026-07-12 監査 A-4、ユーザー決定)。
 *
 * `schedule_past_sessions` は追記のみで無制限成長するため、全件 merge だと
 * DB 読み・RSC ペイロード・過去詳細表の DOM が年単位で線形に重くなる。
 * 直近 12 ヶ月に絞る (それより古い行は DB に残る — 削除はしない。表示が
 * 必要になったら「もっと見る」の遅延取得を別途足す)。副次効果として
 * `buildSessionVideoLinkMap` の posted_at 窓 (セッション日付範囲 ±7d) も
 * 全履歴の min に引きずられなくなり、video クエリが有界になる。
 */
const PAST_MERGE_WINDOW_MONTHS = 12;

/**
 * Fetch + parse character-sheets WITHOUT merging stored past sessions.
 *
 * Used by the snapshot action to get raw upstream data (the merge would
 * create a feedback loop where snapshotted attendance keeps re-saving
 * itself, and complicates "what just changed" logic).
 */
/**
 * `/schedule/list?key=...` URL から `/schedule/edit?key=...` を派生。
 * 凡例 (出欠選択肢マスター) は edit ページのフォーム input にしか
 * 載っていないので、list と並列に取得する。失敗時は null。
 */
function deriveEditUrl(listUrl: string): string | null {
  try {
    const u = new URL(listUrl);
    if (!/\/list(\b|$)/.test(u.pathname)) return null;
    u.pathname = u.pathname.replace(/\/list(\b|$)/, "/edit");
    return u.toString();
  } catch {
    return null;
  }
}

/** リダイレクトを手で辿る最大段数 (http → https の 1 段 + 余裕)。 */
const SCHEDULE_MAX_REDIRECT_HOPS = 3;

/**
 * character-sheets から HTML を 1 本取る (キャッシュの中身を作る側)。
 *
 * - SSRF: schedule_url は admin が設定する DB の値だが、内部 IP / loopback /
 *   link-local へは取りに行かない。入口の `isPublicHttpUrl` (スキーマと IP
 *   リテラル) と、`fetchWithSafeRedirect` → `safeFetch` (解決先を確かめて、その
 *   アドレスにそのまま接続する。リダイレクト先も 1 段ずつ同じ検査) の二層
 * - 投げずに `SwrFetched` で返す。失敗はどれも一時的 (transient) として扱い、
 *   保存してある HTML は残す (相手が落ちている間も、最後に取れた表を出す)
 * - ⚠ ログに URL を出さない (URL の `key` がスケジュールの編集の鍵)。
 *   `detail` には状態コードと例外の名前だけ
 */
async function loadScheduleHtml(target: string): Promise<SwrFetched<string>> {
  if (!isPublicHttpUrl(target)) {
    return { ok: false, kind: "transient", reason: "blocked", detail: "non-public url" };
  }
  try {
    const res = await fetchWithSafeRedirect(
      target,
      {
        headers: { "User-Agent": "RaidRepository/0.1" },
        signal: AbortSignal.timeout(SCHEDULE_FETCH_TIMEOUT_MS),
      },
      SCHEDULE_MAX_REDIRECT_HOPS,
    );
    if (!res) {
      return { ok: false, kind: "transient", reason: "blocked", detail: "redirect" };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, kind: "transient", reason: "http", detail: `HTTP ${res.status}` };
    }
    const html = await readBodyWithLimit(res, SCHEDULE_HTML_MAX_BYTES);
    if (html === null) {
      return { ok: false, kind: "content", reason: "too-large" };
    }
    return { ok: true, value: html };
  } catch (err) {
    // 例外の名前だけ出す (文には相手のホスト名が入ることがある)。undici は
    // 接続の失敗を `TypeError` に包むので、中の原因 (`BlockedAddressError`・
    // `TimeoutError` など) の名前も添える。
    const cause = err instanceof Error ? err.cause : undefined;
    const name = err instanceof Error ? err.name : typeof err;
    return {
      ok: false,
      kind: "transient",
      reason: "fetch-error",
      detail: cause instanceof Error ? `${name} (${cause.name})` : name,
    };
  }
}

/**
 * 取得した HTML の置き場。キーは URL のハッシュ (URL そのものをキーにもログにも
 * 出さない)。list と edit は別の URL なので別のキーになる。
 */
const scheduleHtmlSwr = createRedisSwr<string>(nextSwrDeps("schedule-swr"), {
  storeKey: (url) => `schedule:v1:${SWR_NAMESPACE}:html:${hashArg(url)}`,
  fetch: loadScheduleHtml,
  freshMs: SCHEDULE_FRESH_MS,
  ttlSeconds: 86_400,
  failTtlMs: 30_000,
  timedOutReason: "timeout",
});

async function fetchHtmlOrNull(target: string): Promise<string | null> {
  // 保存が無いときは取得の終わりまで待つ (上限は取得の側の 8 秒)。
  const r = await scheduleHtmlSwr.get(target, Infinity);
  return r.ok ? r.value : null;
}

/**
 * 保存した HTML (list と edit) を、次の `fetchScheduleRaw` にその場で取り直させる。
 * ⚠ 書き込みの Server Action (`invalidateScheduleCache`) から、返る前に await して
 * 呼ぶ。描画中には呼ばない (`redis-swr.ts` の `expire`)。
 *
 * 2026-12-29: 消さずに印だけを付ける。消していた間は、character-sheets が落ちている
 * ときにメンバーが出欠の枠を開いて閉じると、最後に取れた表まで無くなり、相手が戻る
 * まで全員の TOP が「スケジュール取得失敗」になっていた。
 */
export async function invalidateScheduleHtml(): Promise<void> {
  const url = await getScheduleSourceUrl();
  if (!url) return;
  const editUrl = deriveEditUrl(url);
  await Promise.all([
    scheduleHtmlSwr.expire(url),
    editUrl ? scheduleHtmlSwr.expire(editUrl) : Promise.resolve(),
  ]);
}

export async function fetchScheduleRaw(): Promise<ScheduleFetchResult> {
  const url = await getScheduleSourceUrl();
  if (!url) return { ok: false, reason: "no-url" };

  const editUrl = deriveEditUrl(url);
  // list と edit を並列 fetch。edit 失敗は致命的でない (parse 側で
  // sessions 由来 fallback / 固定凡例にデグレする) ので Promise.all
  // でなく allSettled 相当の null 許容で受ける。
  const [listHtml, editHtml] = await Promise.all([
    fetchHtmlOrNull(url),
    editUrl ? fetchHtmlOrNull(editUrl) : Promise.resolve(null),
  ]);

  if (listHtml === null) return { ok: false, reason: "fetch-failed" };

  try {
    const data = attachUsersToSessions(parseSchedule(listHtml, editHtml));
    return { ok: true, data };
  } catch (err) {
    console.warn("[schedule] parse error:", err);
    return { ok: false, reason: "parse-failed" };
  }
}

/**
 * シートを 1 枚、保存済みの HTML を使わずにその場で取って読む (2026-12-23)。
 *
 * `fetchScheduleRaw` は描画のためのもので、古くなった HTML も先に返す (最長 24 時間)。
 * スナップショットと催促は 1 日に 1 回ほどしか走らず、その前に誰も開いていなければ
 * 昼の表を「今の表」として使っていた — 出欠を古いまま保存し、回答済みの人に
 * メンションを飛ばしうる (取り消せない)。こちらは取れなければ失敗を返す。
 *
 * 無効な `key` でも HTTP 200 のエラーページが返る (`source-title.ts`) ので、それも
 * 失敗にする。凡例は使わないので edit ページは読まない。
 */
export async function fetchScheduleSheetFresh(url: string): Promise<ScheduleFetchResult> {
  const r = await loadScheduleHtml(url);
  return r.ok ? parseSheetHtml(r.value) : { ok: false, reason: "fetch-failed" };
}

/** list ページだけを読む (無効な `key` のエラーページは失敗にする)。 */
function parseSheetHtml(html: string): ScheduleFetchResult {
  if (isMissingSchedulePage(html)) return { ok: false, reason: "fetch-failed" };
  try {
    return { ok: true, data: attachUsersToSessions(parseSchedule(html, null)) };
  } catch (err) {
    console.warn("[schedule] parse error:", err);
    return { ok: false, reason: "parse-failed" };
  }
}

/** 表示中のシートを、保存済みの HTML を使わずに読む (`fetchScheduleSheetFresh`)。 */
export async function fetchScheduleFresh(): Promise<ScheduleFetchResult> {
  const url = await getScheduleSourceUrl();
  return url ? fetchScheduleSheetFresh(url) : { ok: false, reason: "no-url" };
}

/**
 * 表示中のシートと、それを取った時刻 (外部連携用、2026-12-29)。
 *
 * `fetchScheduleRaw` は古い表を先に返して裏で取り直すので、1 日に 1 回しか読まない
 * 外の AI には、いつも前の晩の表が返っていた。こちらは 60 秒より古ければ取り直して
 * 待つ。取り直せないときは前の表を返し、`asOf` (取った時刻) で古さが分かるようにする。
 */
export async function fetchScheduleRecent(): Promise<{
  result: ScheduleFetchResult;
  asOf: string | null;
}> {
  const url = await getScheduleSourceUrl();
  if (!url) return { result: { ok: false, reason: "no-url" }, asOf: null };
  const r = await scheduleHtmlSwr.getRecent(url, Infinity, SCHEDULE_FRESH_MS);
  if (!r.ok) return { result: { ok: false, reason: "fetch-failed" }, asOf: null };
  const result = parseSheetHtml(r.value);
  return { result, asOf: result.ok ? new Date(r.fetchedAt).toISOString() : null };
}

export async function fetchSchedule(): Promise<ScheduleFetchResult> {
  const result = await fetchScheduleRaw();
  if (!result.ok) return result;
  // Merge in past sessions stored from Discord notifications + snapshot
  // mechanism. Stored sessions appear at the bottom of the list (sorted
  // into past); snapshotted ones carry their original attendance.
  try {
    const url = await getScheduleSourceUrl();
    const merged = await mergeStoredPastSessions(
      result.data,
      url ? scheduleSheetKey(url) : null,
    );
    return { ok: true, data: merged };
  } catch (err) {
    // 2026-10-05: Next.js の合図は投げ直す (mergeStoredPastSessions の catch を参照)。
    unstable_rethrow(err);
    console.warn("[schedule] merge error:", err);
    return result; // best-effort: live data alone is still useful
  }
}

/**
 * Merge `schedule_past_sessions` rows into the parsed schedule.
 *
 * 設計方針 (TODO #24): 過去日程は Discord 取り込み / snapshot を
 * authoritative source とする。character-sheets HTML は実際は流した
 * 日でも DECISION マーカーが残っていることがあり (固定メンバーが
 * source page を手動で更新しないため)、それを信用すると未開催日が
 * past に紛れ込む。Discord 通知 (本日YYYY/MM/DD...) は実開催の証拠
 * なので、これと snapshot 由来行のみを「実開催」とみなす。
 *
 * - **未来 (date >= cutoff)**: char-sheets をそのまま採用 (出欠表は
 *   live ソースが正)。Discord/snapshot は past 専用なので考慮外。
 * - **過去 (date < cutoff)**: stored (Discord/snapshot) 由来行のみ
 *   採用。char-sheets 由来の過去行は破棄。char-sheets と stored で
 *   rawDate が一致した場合は char-sheets の attendance データを保持
 *   (出欠記号が live data の方が正確) しつつ「verified by import」と
 *   して past に残す。
 *
 * 2026-10-05: 「一致」を rawDate の完全一致から **同じ JST 暦日で時間帯が
 * 重なる** に広げた (`planPastSessionMerge`)。開催時刻を後から変える
 * (22:00 → 21:30) と、スナップショット / Discord 取り込みの古い時刻の行が
 * 残り、同じ日が 2 行並んでいた (本番の 10/02・10/04)。まとめた rawDate は
 * `rawDateAliases` で返し、Logs・メモの付け先を残した行に寄せる。
 *
 * 2026-12-23: 別のシートから保存した行 (`sheet_key` が表示中のシートと違う) は、
 * 表示中のシートの行の証拠にしない。シートを切り替えて使うとき、前のシートで
 * 開催した日が、今のシートの同じ日時の (候補のままの) 出欠で出ないようにする。
 */
async function mergeStoredPastSessions(
  parsed: ParsedSchedule,
  sheetKey: string | null,
): Promise<ParsedSchedule> {
  let stored: Awaited<ReturnType<typeof fetchStoredPastSessions>>;
  let excluded: Awaited<ReturnType<typeof fetchExcludedPastSessions>>;
  let memberAliases: Awaited<ReturnType<typeof fetchMemberNameAliases>>;
  try {
    const since = new Date();
    since.setUTCMonth(since.getUTCMonth() - PAST_MERGE_WINDOW_MONTHS);
    // 2026-10-06: 除外した行も読む。除外した行と同じ開催 (時刻違いの重複) も
    // 表示から外すため (`planPastSessionMerge` の `excluded`)。読めなければ
    // 空として扱う (従来どおり除外した rawDate の行だけが消える)。
    // メンバーのシートでの旧名も読む (名前が変わる前の日の回答を結びつける)。
    [stored, excluded, memberAliases] = await Promise.all([
      fetchStoredPastSessions({ sinceIso: since.toISOString() }),
      fetchExcludedPastSessions({ sinceIso: since.toISOString() }),
      fetchMemberNameAliases(),
    ]);
  } catch (e) {
    // 2026-10-05: ビルド時の静的描画の試行で cookies() が投げる Next.js の合図
    // (DYNAMIC_SERVER_USAGE) は握らずに投げ直す。DB の失敗だけを best-effort で吸う。
    unstable_rethrow(e);
    return parsed; // best-effort merge — return raw on DB failure
  }

  // Index current users by name so snapshot attendance (which is
  // name-keyed for stability across userId changes) can be mapped
  // into the parsed user table.
  // 2026-10-06: 今のシートの名前と一致しなければ、メンバーのシートでの旧名で
  // 引く (9/11 まで「Lym」、9/18 から「Lym.sln」のように名前が変わった場合)。
  // 今のシートの名前と完全一致した回答が優先 (旧名の回答は、その人の回答が
  // 無いときだけ使う)。
  const mapSheetAttendances = buildSheetAttendanceMapper(parsed.users, memberAliases);

  const nowMs = Date.now();
  const cutoffMs = nowMs - 6 * 60 * 60 * 1000;

  // 未来日時の stored 行は概念的に schedule_past_sessions に居るべき
  // ではない (importer 側のバリデーション不足で混入したケース)。past
  // 化してから表示されると「実開催してない日」が紛れ込むので merge
  // 時にもう一度ガード。
  const validStored = stored.filter((s) => {
    const dateMs = new Date(s.parsedDate).getTime();
    return Number.isFinite(dateMs) && dateMs <= nowMs;
  });
  const toCandidate = (x: {
    rawDate: string;
    startMs: number;
    startTime: string;
    endTime: string;
  }) => ({ rawDate: x.rawDate, startMs: x.startMs, startTime: x.startTime, endTime: x.endTime });
  // 同じ開催 (同じ JST 暦日 + 時間帯が重なる) を 1 つにまとめる計画。char-sheets
  // の行が残す側の最優先 (未来の行も含めて渡す — 未来の行に重なる stored の
  // スナップショット行を、表示に二重に足さないため)。
  const plan = planPastSessionMerge({
    sheet: parsed.sessions.map((s) =>
      toCandidate({ ...s, startMs: s.date.getTime() }),
    ),
    stored: validStored.map((s) => ({
      ...toCandidate({ ...s, startMs: new Date(s.parsedDate).getTime() }),
      hasAttendances: s.attendances !== null && Object.keys(s.attendances).length > 0,
      createdAt: s.createdAt,
      source: s.source,
      fromOtherSheet: s.sheetKey !== null && sheetKey !== null && s.sheetKey !== sheetKey,
    })),
    excluded: excluded.map((e) =>
      toCandidate({ ...e, startMs: new Date(e.parsedDate).getTime() }),
    ),
  });

  // char-sheets セッション: 未来はそのまま、過去は同じ開催の stored 行が
  // あれば DECISION 扱いで残す (出欠記号は char-sheets 側の方が新しい /
  // 正確なので維持)、無ければ past から除外。
  const charSheetsKept: ScheduleSession[] = [];
  for (const s of parsed.sessions) {
    if (s.date.getTime() >= cutoffMs) {
      charSheetsKept.push(s);
      continue;
    }
    if (plan.verifiedSheetRawDates.has(s.rawDate)) {
      // Live char-sheets row backed by Discord/snapshot evidence — keep
      // attendances but force DECISION (aged out rows lose dateStatus).
      charSheetsKept.push({ ...s, status: "DECISION" });
    }
    // それ以外の char-sheets 過去行は捨てる。
  }

  // stored 行のうち char-sheets のどの行とも同じ開催でないものを、開催 1 つに
  // つき 1 行だけ additions として足す (`plan.additions`)。char-sheets と同じ
  // 開催の stored 行は、未来・過去の cutoff に関係なく足さない (旧実装の
  // 「rawDate 一致行は無条件 skip」と同じ不変条件を、同じ開催の単位で保つ)。
  const storedByRawDate = new Map(validStored.map((s) => [s.rawDate, s]));
  const additions: ScheduleSession[] = [];
  for (const c of plan.additions) {
    const s = storedByRawDate.get(c.rawDate);
    if (!s) continue;

    // Convert snapshot attendances (name-keyed) to userId-keyed for the
    // live render. Names not in the current user list are skipped.
    const attendances: Record<string, string> = s.attendances
      ? mapSheetAttendances(s.attendances)
      : {};

    additions.push({
      rawDate: s.rawDate,
      date: new Date(s.parsedDate),
      dayOfWeek: s.dayOfWeek,
      startTime: s.startTime,
      endTime: s.endTime,
      // Discord 通知 / スナップショット由来の行は「実際に announce
      // された開催確定セッション」なので DECISION 扱い。pickNextDecision
      // は date < cutoff で past を弾くので "next confirmed" の誤選択
      // にはならない。
      status: "DECISION",
      attendances: attendances as ParsedSchedule["sessions"][number]["attendances"],
      // No char-sheets `<tr id="row_N">` for synthetic rows — the iframe
      // jump (`#row_N` anchor) doesn't apply.
      rowIndex: null,
    });
  }

  return {
    ...parsed,
    sessions: [...charSheetsKept, ...additions],
    rawDateAliases: plan.aliasOf,
  };
}

export function pickNextDecision(
  sessions: ScheduleSession[],
): ScheduleSession | null {
  const cutoff = Date.now() - STILL_RELEVANT_MS;
  let earliest: ScheduleSession | null = null;
  for (const s of sessions) {
    if (s.status !== "DECISION") continue;
    if (s.date.getTime() < cutoff) continue;
    if (!earliest || s.date < earliest.date) earliest = s;
  }
  return earliest;
}
