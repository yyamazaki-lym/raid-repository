"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { assertAdminResult } from "./auth";
import { dbError } from "./db-error";
import { noPermissionError } from "@/lib/text-length-error";
import { syncFflogsFights } from "./fflogs-fights";
import { deleteAttendanceActualsForReport } from "./attendance-actuals";
import { invalidateMissingPracticeDays } from "./practice-log-missing-days";
import { realignPullNoteCategories } from "./pull-note-category-sync";
import { httpUrlError } from "@/lib/url-validation";
import { jstYmdString } from "@/lib/jst-date";
import { parseYouTubeId } from "@/lib/youtube";
import { LOW_POINTS_RATIO } from "@/lib/fflogs-rate-budget";
import {
  extractFflogsReportCodes,
  parseFflogsReportCode,
} from "@/lib/fflogs-url";
import {
  type CategoryRef,
  consensusCategory,
  resolveCategory,
  resolveFightCategory,
} from "@/lib/fflogs-category";

/**
 * 練習ログ (fights) タブの書き込み系 Server Action (TODO #94)。
 * どちらも admin gate + RLS の二層。
 */

type WriteResult = { ok: true } | { ok: false; reason: string };

/** 動画リンク行の ID (uuid) の形。UI 経由でも念のため検証する。 */
const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** 手動同期。cron (`/api/cron/fflogs-sync`) と同じ処理を admin が即時実行する。 */
export async function syncFflogsFightsAction(): Promise<
  | {
      ok: true;
      reportsKnown: number;
      reportsFetched: number;
      fightsUpserted: number;
      failed: number;
      truncated: boolean;
      remaining: number;
      fetchedViaV2: number;
      fetchedViaFallback: number;
      reattributed: number;
      failures: Array<{ reportCode: string; reason: string }>;
      videosBridged: number;
      /** W-5 (2026-09-07): 自動発見で新しく見つかった report 数。 */
      discovered: number;
      /** 自動発見が動かなかった / 失敗した理由 (動いたときは null)。 */
      discoveryNote: string | null;
      /**
       * W-6 (2026-09-08): 出席の自動突合。0 件のときも画面に出す
       * (参加者名を 1 つも拾えていない状態を切り分けるため)。
       */
      attendanceMatched: number;
      attendanceUnresolved: number;
      attendanceUnresolvedNames: string[];
      /** 2026-10-06: 詳細は取れたのに参加者名を読めなかったレポートの数。 */
      attendanceNoNameReports: number;
      /** 2026-10-05: 詳細を取れなかった pull の数 (次の同期で取り直す)。 */
      detailsMissing: number;
      /** 2026-10-06: FFLogs の保管扱いで詳細が無い pull の数 (取り直さない)。 */
      detailsArchived: number;
    }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  // 手動同期は「cookie を登録し直した / 公開設定を変えた」直後に押される
  // 想定なので、恒久失敗 (private) も含めて再試行する。cron は再試行しない。
  const result = await syncFflogsFights({ retryPermanentFailures: true });
  if (result.ok) {
    revalidateQuietly();
    // 2026-12-08 監査 RA-5: ログが入った日は欠けている日でなくなる。公開デモの
    // キャッシュを返る前に捨てる。
    await invalidateMissingPracticeDays();
  }
  return result;
}

/**
 * Discord 取り込み直後の自動同期 (2026-09-28)。手動の「ログを同期」と違い
 * cron と同じ条件で走らせる — 恒久失敗は再試行しない (取り込みのたびに
 * 結果の変わらない失敗で取得枠を食わないため)。画面に出すのは件数だけ。
 */
export async function syncFflogsFightsAfterImportAction(): Promise<
  { ok: true; fightsUpserted: number } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const result = await syncFflogsFights();
  if (!result.ok) return { ok: false, reason: result.reason };
  revalidateQuietly();
  // 2026-12-08 監査 RA-5: 欠けている日 (公開デモのキャッシュ) を捨てる。
  await invalidateMissingPracticeDays();
  return { ok: true, fightsUpserted: result.fightsUpserted };
}

/**
 * URL 貼り付けインポート (2026-08-28)。
 *
 * unlisted レポートは一覧 API に出ない (発見できない) が、code さえ
 * 分かれば取得できる。fflogs.com のレポート一覧を見られるのは本人だけ
 * なので、そのページの URL (丸ごとコピペでも可) を貼ってもらい、portal 側で
 * code を抽出して取得チェーン (v2 → v1 → cookie) に流す。
 */
export async function importFflogsReportsAction(
  text: string,
  /** 取り込みを実行したコンテンツ (2026-09-07)。未分類レポートの既定カテゴリ。 */
  categoryId?: string | null,
): Promise<
  | {
      ok: true;
      codesFound: number;
      fightsUpserted: number;
      failed: number;
      reattributed: number;
      failures: Array<{ reportCode: string; reason: string }>;
      videosBridged: number;
      /**
       * 時間か FFLogs の回数の上限で、取りに行けなかったレポートの数 (2026-12-29)。
       * 台帳に載らないので、URL を貼っただけの分は夜の同期でも拾われない。
       */
      remaining: number;
      /** FFLogs の回数の上限で止めたか (すぐ押し直しても進まない)。 */
      rateLimited: boolean;
      /** 詳細を取れなかった pull の数 (次の同期で取り直す)。 */
      detailsMissing: number;
    }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };

  const codes = extractFflogsReportCodes(text ?? "").slice(0, 25);
  if (codes.length === 0) {
    return {
      ok: false,
      reason:
        "レポート URL が見つかりませんでした — https://www.fflogs.com/reports/... を含むテキストを貼り付けてください",
    };
  }

  const result = await syncFflogsFights({
    onlyCodes: codes,
    retryPermanentFailures: true,
    importCategoryId:
      typeof categoryId === "string" && /^[0-9a-f-]{36}$/i.test(categoryId)
        ? categoryId
        : null,
  });
  if (!result.ok) return result;
  revalidateQuietly();
  // 2026-12-08 監査 RA-5: 欠けている日 (公開デモのキャッシュ) を捨てる。
  await invalidateMissingPracticeDays();
  return {
    ok: true,
    codesFound: codes.length,
    fightsUpserted: result.fightsUpserted,
    failed: result.failed,
    reattributed: result.reattributed,
    failures: result.failures,
    videosBridged: result.videosBridged,
    remaining: result.remaining,
    rateLimited: result.rateLimited === true || (result.pointsRemainingRatio ?? 1) < LOW_POINTS_RATIO,
    detailsMissing: result.detailsMissing,
  };
}

/**
 * report ↔ 動画のオフセット登録 (A-2)。
 *
 * 「レポート開始時刻が動画の何秒地点か」を 1 回入れておけば、以降の全 pull の
 * 動画内時刻が計算で出る。動画の URL 自体は空でもよい (後から入れられる)。
 *
 * 2026-09-07: **1 レポートに複数動画**を許した (実機要望「同日に複数動画が
 * 上げられた場合、練習ログに複数紐づけ出来るか。切り替えでオフセットも
 * 個別に入れられるか」)。`id` があればその行を更新、無ければ新しい動画として
 * 追加する。オフセットは行ごとに独立 — 前半/後半で別々に投稿された動画は
 * 録画開始位置が違うため、1 本目の秒数を 2 本目に流用できない。
 */
export async function setReportVideoAction(input: {
  /** 既存行の更新なら行 ID。未指定 = このレポートに動画を 1 本追加。 */
  id?: string | null;
  reportCode: string;
  videoUrl: string | null;
  offsetSeconds: number;
  label?: string | null;
}): Promise<WriteResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };

  // reportCode は UI から渡ってくるが、念のため形を検証する。
  const code = input.reportCode.trim();
  if (!/^[A-Za-z0-9]{8,64}$/.test(code)) {
    return { ok: false, reason: "レポートコードが不正です" };
  }

  const id = (input.id ?? "").trim();
  if (id && !UUID_RE.test(id)) {
    return { ok: false, reason: "動画の ID が不正です" };
  }

  const rawUrl = (input.videoUrl ?? "").trim();
  if (rawUrl) {
    const err = httpUrlError(rawUrl);
    if (err) return { ok: false, reason: err };
    if (rawUrl.length > 2000) return { ok: false, reason: "URL が長すぎます" };
  }

  const label = (input.label ?? "").trim();
  if (label.length > 40) return { ok: false, reason: "表示名は 40 文字以内です" };

  const offset = Math.trunc(input.offsetSeconds);
  if (!Number.isFinite(offset) || offset < -86400 || offset > 86400) {
    return { ok: false, reason: "オフセットは ±24 時間以内で指定してください" };
  }

  const supabase = await createClient();
  const values = {
    video_url: rawUrl || null,
    offset_seconds: offset,
    label: label || null,
  };

  if (id) {
    // 2026-12-10 (監査 RG-12): 0 行 (消された行・DB 側の権限) を成功にしない。
    const { data: updated, error } = await supabase
      .from("fflogs_report_videos")
      .update(values)
      .eq("id", id)
      .select("id");
    if (error) return { ok: false, reason: dbError("動画オフセット保存", error) };
    if (!updated || updated.length === 0) {
      return { ok: false, reason: noPermissionError("update") };
    }
    revalidateQuietly();
    return { ok: true };
  }

  // 追加。末尾に置くので、いま最大の sort_order + 1 を採る (行数は 1 レポート
  // 数本なので採番用の RPC は要らない)。
  const { data: existing, error: readError } = await supabase
    .from("fflogs_report_videos")
    .select("sort_order, video_url")
    .eq("report_code", code);
  if (readError) return { ok: false, reason: dbError("動画一覧取得", readError) };
  const rows = existing ?? [];
  if (rawUrl && rows.some((r) => r.video_url === rawUrl)) {
    return { ok: false, reason: "この動画はすでに紐づいています" };
  }
  if (rows.length >= 12) {
    return { ok: false, reason: "1 レポートに紐づけられる動画は 12 本までです" };
  }
  const nextOrder = rows.reduce(
    (max, r) => Math.max(max, Number(r.sort_order ?? 0) + 1),
    0,
  );

  const { error } = await supabase.from("fflogs_report_videos").insert({
    report_code: code,
    sort_order: nextOrder,
    ...values,
  });
  if (error) return { ok: false, reason: dbError("動画オフセット保存", error) };
  revalidateQuietly();
  return { ok: true };
}

/**
 * 紐づけた動画を 1 本外す (2026-09-07)。pull 側のログには触らない —
 * 消えるのは「この動画とオフセット」だけで、レポート自体は残る。
 *
 * 2026-10-10: 動画側 (`category_links.logs_url`) がこのレポートを指して
 * いれば、それも外す。同期の seed (`seedReportVideosFromLinks`) は
 * 「logs_url の指すレポートに行の無い動画」を毎回足すので、ここで外さないと
 * 次の同期で同じ動画が戻ってくる。動画カードの FFLogs / Analysis バッジも
 * 消えるが、「この動画はこのレポートのものではない」という操作なので一致する。
 */
export async function deleteReportVideoAction(id: string): Promise<WriteResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  if (!UUID_RE.test(id.trim())) {
    return { ok: false, reason: "動画の ID が不正です" };
  }
  const supabase = await createClient();
  const { data: removed, error } = await supabase
    .from("fflogs_report_videos")
    .delete()
    .eq("id", id.trim())
    .select("report_code, video_url");
  if (error) return { ok: false, reason: dbError("動画リンク削除", error) };

  // 動画側の logs_url も外す (同じ URL の動画が複数コンテンツに入っていても、
  // このレポートを指す行だけ)。失敗しても行の削除は済んでいるので警告に留める。
  const row = (removed ?? [])[0] as
    | { report_code: string; video_url: string | null }
    | undefined;
  if (row?.video_url) {
    const { data: videos, error: readErr } = await supabase
      .from("category_links")
      .select("id, logs_url")
      .eq("kind", "video")
      .eq("url", row.video_url)
      .not("logs_url", "is", null);
    const ids = (videos ?? [])
      .filter((v) => parseFflogsReportCode(v.logs_url as string) === row.report_code)
      .map((v) => v.id as string);
    if (readErr) {
      console.warn("[fflogs-fights-actions] video logs_url lookup failed:", readErr.message);
    } else if (ids.length > 0) {
      const { error: clearErr } = await supabase
        .from("category_links")
        .update({ logs_url: null })
        .in("id", ids);
      if (clearErr) {
        console.warn("[fflogs-fights-actions] video logs_url clear failed:", clearErr.message);
      }
    }
  }
  revalidateQuietly();
  return { ok: true };
}

/**
 * 動画リンク (`category_links.logs_url`) から report code を引いて、
 * オフセット未設定の report に動画 URL だけ先に入れておくヘルパー。
 * UI の「この report の動画を選ぶ」用途で使う。
 */
export async function suggestVideoForReportAction(
  reportCode: string,
): Promise<{ ok: true; videoUrl: string | null } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const [linksRes, linkedRes] = await Promise.all([
    supabase
      .from("category_links")
      .select("url, logs_url")
      .eq("kind", "video")
      .not("logs_url", "is", null)
      .limit(500),
    // 2026-09-07: すでにこのレポートへ紐づけ済みの URL は候補から外す。
    // 同じ日を前半/後半に分けた動画は logs_url が同じレポートを指すので、
    // 除外しないと「動画を追加」の自動入力が 1 本目を繰り返してしまう。
    supabase
      .from("fflogs_report_videos")
      .select("video_url")
      .eq("report_code", reportCode),
  ]);
  if (linksRes.error) return { ok: false, reason: dbError("動画検索", linksRes.error) };
  const already = new Set(
    ((linkedRes.data ?? []) as Array<{ video_url: string | null }>)
      .map((r) => r.video_url)
      .filter((u): u is string => !!u),
  );
  for (const row of linksRes.data ?? []) {
    if (parseFflogsReportCode(row.logs_url as string) !== reportCode) continue;
    const url = (row.url as string | null) ?? null;
    if (!url || already.has(url)) continue;
    return { ok: true, videoUrl: url };
  }
  return { ok: true, videoUrl: null };
}

/**
 * 動画のタイトルを返す (2026-10-02)。オフセット設定の「タイトルの録画時刻
 * から計算」用。動画タブに入っている同じ動画のタイトルを探す — YouTube は
 * 動画 ID で照合する (Discord の `youtu.be/…` と再生リストの `watch?v=…` を
 * 同じ動画として扱う)。見つからなければ null。外部には取りに行かない。
 *
 * 秒数の計算は画面側で行う (pull #1 は画面が持っている定義をそのまま使う)。
 */
export async function fetchVideoTitleAction(
  videoUrl: string,
): Promise<{ ok: true; title: string | null } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const url = (videoUrl ?? "").trim();
  if (!url) return { ok: true, title: null };
  const id = parseYouTubeId(url);
  const supabase = await createClient();
  const base = supabase
    .from("category_links")
    .select("url, title")
    .eq("kind", "video")
    .limit(50);
  // ID は [A-Za-z0-9_-] なので `%` は入らない。`_` は LIKE の 1 文字に当たって
  // 広めに拾うが、下で動画 ID の一致を確かめる。
  const { data, error } = await (id ? base.ilike("url", `%${id}%`) : base.eq("url", url));
  if (error) return { ok: false, reason: dbError("動画のタイトル取得", error) };
  for (const row of (data ?? []) as Array<{ url: string; title: string | null }>) {
    const same = id ? parseYouTubeId(row.url) === id : row.url === url;
    const title = row.title?.trim();
    if (same && title) return { ok: true, title };
  }
  return { ok: true, title: null };
}

function revalidateQuietly() {
  try {
    revalidatePath("/category", "layout");
  } catch {
    // best-effort
  }
}

/**
 * 誤って取り込んだレポートを練習ログから削除する (2026-08-30 実機報告
 * 「ノーマルのものを登録してしまった際に削除できない」)。
 *
 * pull (`fflogs_fights`) と同期台帳 (`fflogs_report_syncs`) を消したうえで
 * **除外リストに登録する**。動画リンクや日付ログからそのレポートが参照され
 * 続けている限り、消すだけでは次の同期で再取得されてしまうため。
 * 除外を解いて取り込み直したくなったら、除外リストから外して再同期する。
 */
export async function deleteFflogsReportAction(
  reportCode: string,
  reason?: string,
): Promise<{ ok: true; removedFights: number } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const code = reportCode.trim();
  if (!/^[A-Za-z0-9]{8,64}$/.test(code)) {
    return { ok: false, reason: "レポートコードが不正です" };
  }

  const supabase = await createClient();
  const { data: removed, error: delErr } = await supabase
    .from("fflogs_fights")
    .delete()
    .eq("report_code", code)
    .select("id");
  if (delErr) return { ok: false, reason: dbError("pull 削除", delErr) };

  // W-6 (2026-09-08): 出席の突合結果も消す。この表は policy 0 本なので
  // **service role でしか消せない** (admin クライアントの DELETE は 0 行で
  // 静かに成功し、消したレポートの出席が残る)。
  // 2026-10-07: 消せなかったら台帳と除外登録の前で止める (台帳が残るので次の
  // 同期で取り直されず、もう一度この操作を押せば残りを片付けられる)。
  const actuals = await deleteAttendanceActualsForReport(code);
  if (!actuals.ok) {
    return { ok: false, reason: dbError("出席の実績の削除", actuals.error) };
  }

  // 台帳を消してから除外登録 (順序が逆だと、間に同期が走って再取得しうる)。
  const { error: ledgerErr } = await supabase
    .from("fflogs_report_syncs")
    .delete()
    .eq("report_code", code);
  if (ledgerErr) {
    console.warn("[fflogs-fights] ledger delete failed:", ledgerErr.message);
  }
  const { error: blockErr } = await supabase
    .from("fflogs_report_blocklist")
    .upsert(
      { report_code: code, reason: reason?.slice(0, 200) ?? null },
      { onConflict: "report_code" },
    );
  if (blockErr) return { ok: false, reason: dbError("除外登録", blockErr) };

  revalidateQuietly();
  // 2026-12-08 監査 RA-5: ログが消えた日は欠けている日になりうる。公開デモの
  // キャッシュを捨てる。
  await invalidateMissingPracticeDays();
  return { ok: true, removedFights: removed?.length ?? 0 };
}

export type BlockedFflogsReport = {
  code: string;
  /** 除外した日 (JST の YYYY-MM-DD)。 */
  blockedOn: string;
};

/**
 * 除外しているレポートの一覧 (2026-12-09 監査 RF-4)。
 *
 * 削除の確認は「あとで解除できる」と案内していたのに、解除する画面が無かった
 * (`unblockFflogsReportAction` を呼ぶ所が 1 つも無かった)。「URL から取り込む」の
 * ダイアログに一覧を出し、そこから除外を解けるようにする。
 * 新しい順に 200 件まで (誤取り込みの後始末なので、ふつうは数件)。
 */
export async function listBlockedFflogsReportsAction(): Promise<
  { ok: true; reports: BlockedFflogsReport[] } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("fflogs_report_blocklist")
    .select("report_code, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) return { ok: false, reason: dbError("除外リストの取得", error) };
  return {
    ok: true,
    reports: ((data ?? []) as Array<{ report_code: string; created_at: string }>).map(
      (r) => ({
        code: r.report_code,
        blockedOn: jstYmdString(new Date(r.created_at)),
      }),
    ),
  };
}

/**
 * 除外を解除する。pull は戻さない — 動画や日付のログから参照されていれば次の
 * 同期で、そうでなければ URL を貼って取り込み直す。
 */
export async function unblockFflogsReportAction(
  reportCode: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const code = reportCode.trim();
  // 削除の側と同じ形だけ受ける (2026-12-09)。
  if (!/^[A-Za-z0-9]{8,64}$/.test(code)) {
    return { ok: false, reason: "レポートコードが不正です" };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("fflogs_report_blocklist")
    .delete()
    .eq("report_code", code);
  if (error) return { ok: false, reason: dbError("除外解除", error) };
  revalidateQuietly();
  return { ok: true };
}

/**
 * 取り込み難易度の下限を設定する (2026-08-30)。
 *
 * FFLogs の `difficulty` はコンテンツ種別で値が変わるが公開された対応表が
 * 無いため、**取り込み済みの実データを画面に出して admin に選んでもらう**
 * 方式にしている (推測した固定値でノーマル判定をすると、絶などを巻き添えに
 * 除外する恐れがある)。null で無効化。
 */
export async function setCategoryMinDifficultyAction(
  categoryId: string,
  minDifficulty: number | null,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  if (
    minDifficulty !== null &&
    (!Number.isInteger(minDifficulty) ||
      minDifficulty < 0 ||
      minDifficulty > 1000)
  ) {
    return { ok: false, reason: "難易度は 0〜1000 の整数で指定してください" };
  }
  const supabase = await createClient();
  const { data: updated, error } = await supabase
    .from("categories")
    .update({ fflogs_min_difficulty: minDifficulty })
    .eq("id", categoryId)
    .select("id");
  if (error) return { ok: false, reason: dbError("難易度設定の保存", error) };
  if (!updated || updated.length === 0) {
    return { ok: false, reason: noPermissionError("update") };
  }
  revalidateQuietly();
  return { ok: true };
}

/** 1 レポートの診断結果 (2026-09-07、FFLogs は叩かず DB だけを見る)。 */
export type FflogsReportDiag = {
  code: string;
  blocked: boolean;
  ledger: {
    ok: boolean;
    reason: string | null;
    title: string | null;
    zoneName: string | null;
    zoneId: number | null;
    categoryName: string | null;
    /** zone 名 / タイトルだけから決まるカテゴリ (動画リンクを含めない)。 */
    zoneCategoryName: string | null;
    syncedAt: string | null;
  } | null;
  fights: {
    total: number;
    inCategory: number;
    unassigned: number;
    otherCategory: number;
    /** 到達度まわりの保存状況 (2026-09-07)。「pull は数えられているのに
     * 到達度が出ない」の切り分け用 — 何が null なのかをそのまま出す。 */
    progress: {
      kills: number;
      /** fight_percentage が null の pull 数 (= 残 HP% を出せない)。 */
      noPercentage: number;
      /** last_phase が null の pull 数 (= P1〜 のチップを出せない)。 */
      noPhase: number;
      /** 保存されている fight_percentage の生値の範囲 (100 倍値の混在確認用)。 */
      rawMin: number | null;
      rawMax: number | null;
      /** この pull 群の session_date (重複なし、最大 5 件)。 */
      sessionDates: string[];
    };
    /** fight 名ごとの件数と、今の分類器がその名前から決めるカテゴリ名。 */
    names: Array<{
      name: string | null;
      count: number;
      resolvedCategoryName: string | null;
      difficulty: number | null;
      encounterId: number | null;
    }>;
  };
};

/**
 * レポート URL を貼って「portal に何が入っているか」を見る診断 (2026-09-07)。
 *
 * 実機で「URL 取り込みしても絶オメガに出ない」が続き、DB を見られない側から
 * は原因を絞れなかった。台帳 (取得できたか / zone 名 / カテゴリ) と fights
 * (どのカテゴリに何件、fight 名は何で、分類器はそれをどこに落とすか) を
 * そのまま画面に出す。FFLogs API は叩かない (読み取りのみ、admin 限定)。
 */
export async function diagnoseFflogsReportsAction(
  text: string,
  currentCategoryId: string,
): Promise<{ ok: true; reports: FflogsReportDiag[] } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const codes = extractFflogsReportCodes(text ?? "").slice(0, 25);
  if (codes.length === 0) return { ok: false, reason: "レポート URL が見つかりませんでした" };

  const supabase = await createClient();
  const [{ data: cats }, { data: ledger }, fights, { data: blocked }] =
    await Promise.all([
      supabase
        .from("categories")
        .select("id, name, slug, expected_fflogs_zone_ids, fflogs_match_keywords"),
      supabase
        .from("fflogs_report_syncs")
        .select("report_code, ok, reason, title, zone_name, zone_id, category_id, synced_at")
        .in("report_code", codes),
      fetchAllFightRows(
        supabase,
        "report_code, category_id, name, difficulty, encounter_id, kill, fight_percentage, last_phase, session_date",
        codes,
      ),
      supabase.from("fflogs_report_blocklist").select("report_code").in("report_code", codes),
    ]);
  const categories: CategoryRef[] = (cats ?? []).map((r) => ({
    id: r.id as string,
    name: (r.name as string) ?? "",
    slug: (r.slug as string | null) ?? null,
    zoneIds: (r.expected_fflogs_zone_ids as number[] | null) ?? [],
    keywords: (r.fflogs_match_keywords as string[] | null) ?? [],
  }));
  const nameOf = new Map(categories.map((c) => [c.id, c.name]));
  const blockedSet = new Set((blocked ?? []).map((b) => b.report_code as string));
  const ledgerBy = new Map(
    (ledger ?? []).map((l) => [l.report_code as string, l as Record<string, unknown>]),
  );
  const fightsBy = new Map<string, Array<Record<string, unknown>>>();
  for (const f of fights) {
    const code = f.report_code as string;
    const list = fightsBy.get(code) ?? [];
    list.push(f);
    fightsBy.set(code, list);
  }

  const reports: FflogsReportDiag[] = codes.map((code) => {
    const l = ledgerBy.get(code);
    const zoneCid = l
      ? resolveCategory(
          categories,
          typeof l.zone_id === "number" ? l.zone_id : null,
          (l.zone_name as string | null) ?? null,
          (l.title as string | null) ?? null,
        )
      : null;
    const rows = fightsBy.get(code) ?? [];
    const byName = new Map<
      string,
      { name: string | null; count: number; difficulty: number | null; encounterId: number | null }
    >();
    let inCategory = 0;
    let unassigned = 0;
    let otherCategory = 0;
    let kills = 0;
    let noPercentage = 0;
    let noPhase = 0;
    let rawMin: number | null = null;
    let rawMax: number | null = null;
    const sessionDates = new Set<string>();
    for (const r of rows) {
      if (r.kill === true) kills += 1;
      const pct = typeof r.fight_percentage === "number" ? r.fight_percentage : null;
      if (pct === null) noPercentage += 1;
      else {
        rawMin = rawMin === null ? pct : Math.min(rawMin, pct);
        rawMax = rawMax === null ? pct : Math.max(rawMax, pct);
      }
      if (typeof r.last_phase !== "number") noPhase += 1;
      if (typeof r.session_date === "string") sessionDates.add(r.session_date);
      const cid = (r.category_id as string | null) ?? null;
      if (cid === currentCategoryId) inCategory += 1;
      else if (cid === null) unassigned += 1;
      else otherCategory += 1;
      const name = (r.name as string | null) ?? null;
      const key = name ?? "";
      const cur = byName.get(key);
      if (cur) cur.count += 1;
      else
        byName.set(key, {
          name,
          count: 1,
          difficulty: typeof r.difficulty === "number" ? r.difficulty : null,
          encounterId: typeof r.encounter_id === "number" ? r.encounter_id : null,
        });
    }
    return {
      code,
      blocked: blockedSet.has(code),
      ledger: l
        ? {
            ok: l.ok === true,
            reason: (l.reason as string | null) ?? null,
            title: (l.title as string | null) ?? null,
            zoneName: (l.zone_name as string | null) ?? null,
            zoneId: typeof l.zone_id === "number" ? l.zone_id : null,
            categoryName: l.category_id ? (nameOf.get(l.category_id as string) ?? "?") : null,
            zoneCategoryName: zoneCid ? (nameOf.get(zoneCid) ?? "?") : null,
            syncedAt: (l.synced_at as string | null) ?? null,
          }
        : null,
      fights: {
        total: rows.length,
        inCategory,
        unassigned,
        otherCategory,
        progress: {
          kills,
          noPercentage,
          noPhase,
          rawMin,
          rawMax,
          sessionDates: [...sessionDates].sort().slice(0, 5),
        },
        names: [...byName.values()]
          .sort((a, b) => b.count - a.count)
          .map((n) => {
            const cid = resolveFightCategory(categories, n.name, null, {
              encounterId: n.encounterId,
              zoneName: l ? ((l.zone_name as string | null) ?? null) : null,
              zoneCategoryId: zoneCid,
            });
            return { ...n, resolvedCategoryName: cid ? (nameOf.get(cid) ?? "?") : null };
          }),
      },
    };
  });
  return { ok: true, reports };
}

/**
 * 指定レポートの pull を **すべて** このコンテンツに割り当てる (2026-09-07)。
 * 分類器で決められないレポート (Legacy zone + 想定外の fight 名など) の最終手段。
 * 台帳の代表カテゴリも合わせて更新する。FFLogs は叩かない。
 */
export async function assignFflogsReportsToCategoryAction(
  text: string,
  categoryId: string,
): Promise<{ ok: true; reports: number; fights: number } | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  if (!/^[0-9a-f-]{36}$/i.test(categoryId)) return { ok: false, reason: "カテゴリ ID が不正です" };
  const codes = extractFflogsReportCodes(text ?? "").slice(0, 25);
  if (codes.length === 0) return { ok: false, reason: "レポート URL が見つかりませんでした" };

  const supabase = await createClient();
  const { data: updated, error } = await supabase
    .from("fflogs_fights")
    .update({ category_id: categoryId })
    .in("report_code", codes)
    .select("id");
  if (error) return { ok: false, reason: dbError("pull の割り当て", error) };
  const { error: ledgerErr } = await supabase
    .from("fflogs_report_syncs")
    .update({ category_id: categoryId })
    .in("report_code", codes);
  if (ledgerErr) console.warn("[fflogs-fights] ledger assign failed:", ledgerErr.message);
  // 2026-12-14 監査 RH-1: この pull に付いているミス注釈も、同じコンテンツへ
  // 動かす (以前は注釈だけ元のコンテンツに残り、付け替え先の傾向に出なかった)。
  // 付随処理なので、失敗しても割り当ては成功のまま (次の同期でもう一度合わせる)。
  await realignPullNoteCategories(codes);
  revalidateQuietly();
  // 2026-12-08 監査 RA-5: コンテンツの付け替えで判定の範囲が変わる。公開デモの
  // キャッシュを捨てる。
  await invalidateMissingPracticeDays();
  return { ok: true, reports: codes.length, fights: updated?.length ?? 0 };
}

/**
 * 貼ったレポートの pull を、いまの分類器でもう一度振り分ける (2026-09-07)。
 *
 * 1 レポートに複数コンテンツが混ざっている場合 (実機: zone "Asphodelos" の
 * レポートに絶竜詩の pull が同居し、動画リンク由来の「絶竜詩」が零式の pull
 * にも付いて pull 数とクリア数を汚していた) の後始末。FFLogs は叩かず、
 * 保存済みの fight 名 / encounter ID / zone 名だけで決め直す。
 *
 * 個別に判定できず zone からも決まらない fight は **今のカテゴリを維持** する
 * (勝手に未分類へ落とさない)。全部まとめて動かしたいときは
 * `assignFflogsReportsToCategoryAction` を使う。
 */
export async function recategorizeFflogsReportsAction(text: string): Promise<
  | { ok: true; reports: number; moved: number; unchanged: number }
  | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: "ADMIN ロールが必要です" };
  const codes = extractFflogsReportCodes(text ?? "").slice(0, 25);
  if (codes.length === 0) {
    return { ok: false, reason: "レポート URL が見つかりませんでした" };
  }

  const supabase = await createClient();
  const [{ data: cats }, { data: ledger }, fights] = await Promise.all([
    supabase
      .from("categories")
      .select("id, name, slug, expected_fflogs_zone_ids, fflogs_match_keywords"),
    supabase
      .from("fflogs_report_syncs")
      .select("report_code, title, zone_name, zone_id, category_id")
      .in("report_code", codes),
    fetchAllFightRows(
      supabase,
      "report_code, fight_id, name, encounter_id, category_id",
      codes,
    ),
  ]);
  const categories: CategoryRef[] = (cats ?? []).map((r) => ({
    id: r.id as string,
    name: (r.name as string) ?? "",
    slug: (r.slug as string | null) ?? null,
    zoneIds: (r.expected_fflogs_zone_ids as number[] | null) ?? [],
    keywords: (r.fflogs_match_keywords as string[] | null) ?? [],
  }));
  const ledgerBy = new Map(
    (ledger ?? []).map((l) => [l.report_code as string, l as Record<string, unknown>]),
  );

  // 「このカテゴリへ移す fight_id」をまとめてから 1 カテゴリ 1 クエリで更新する。
  const moves = new Map<string, Map<string, number[]>>(); // code → cid → fight_ids
  let unchanged = 0;
  for (const f of fights) {
    const code = f.report_code as string;
    const l = ledgerBy.get(code);
    const zoneCid = l
      ? resolveCategory(
          categories,
          typeof l.zone_id === "number" ? l.zone_id : null,
          (l.zone_name as string | null) ?? null,
          (l.title as string | null) ?? null,
        )
      : null;
    const current = (f.category_id as string | null) ?? null;
    const next = resolveFightCategory(categories, (f.name as string | null) ?? null, current, {
      encounterId: typeof f.encounter_id === "number" ? f.encounter_id : null,
      zoneName: l ? ((l.zone_name as string | null) ?? null) : null,
      zoneCategoryId: zoneCid,
    });
    if (!next || next === current) {
      unchanged += 1;
      continue;
    }
    const perCode = moves.get(code) ?? new Map<string, number[]>();
    const ids = perCode.get(next) ?? [];
    ids.push(f.fight_id as number);
    perCode.set(next, ids);
    moves.set(code, perCode);
  }

  let moved = 0;
  for (const [code, perCode] of moves) {
    for (const [cid, ids] of perCode) {
      const { error } = await supabase
        .from("fflogs_fights")
        .update({ category_id: cid })
        .eq("report_code", code)
        .in("fight_id", ids);
      if (error) return { ok: false, reason: dbError("pull の再分類", error) };
      moved += ids.length;
    }
    // 台帳の代表カテゴリも、その レポートで最も多いカテゴリに合わせ直す。
    const { data: after } = await supabase
      .from("fflogs_fights")
      .select("category_id")
      .eq("report_code", code);
    const top = consensusCategory(
      ((after ?? []) as Array<{ category_id: string | null }>).map((r) => r.category_id),
    );
    if (top) {
      await supabase
        .from("fflogs_report_syncs")
        .update({ category_id: top })
        .eq("report_code", code);
    }
  }
  // 2026-12-14 監査 RH-1: assign と同じ。貼ったレポートのミス注釈を追従させる
  // (今回 1 本も動かなくても呼ぶ — 前にずれた注釈があれば、ここで合う)。
  await realignPullNoteCategories(codes);
  revalidateQuietly();
  // 2026-12-08 監査 RA-5: assign と同じ。
  await invalidateMissingPracticeDays();
  return { ok: true, reports: codes.length, moved, unchanged };
}

/**
 * 指定レポートの pull を **全件** 読む (2026-09-07)。
 *
 * PostgREST は既定で 1 回 1000 行までしか返さない。25 レポート分の pull は
 * 1000 行を超えうるので、`range()` でページングして取り切る (診断や再分類が
 * 途中の pull しか見ないと、結果が実態とずれる)。
 */
async function fetchAllFightRows(
  supabase: Awaited<ReturnType<typeof createClient>>,
  columns: string,
  codes: string[],
): Promise<Array<Record<string, unknown>>> {
  const PAGE = 1000;
  const MAX_PAGES = 10;
  const out: Array<Record<string, unknown>> = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await supabase
      .from("fflogs_fights")
      .select(columns)
      .in("report_code", codes)
      .order("report_code", { ascending: true })
      .order("fight_id", { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error || !data) break;
    // select 文字列は動的なので Supabase の型は具体化できない。行の中身は
    // 呼び出し側が防御的に読むので unknown 経由でキャストする。
    const rows = data as unknown as Array<Record<string, unknown>>;
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}
