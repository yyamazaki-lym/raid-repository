"use server";

import { revalidatePath } from "next/cache";
import {
  ANALYSIS_MEMO_APPROVAL_KEY,
  ANALYSIS_MEMO_LIMITS,
  ANALYSIS_MEMO_QUERY_MAX,
  ERASED_TEXT,
  applyAnalysisMemoReview,
  isAnalysisMemoApproval,
  parseAnalysisMemoApproval,
  type AnalysisMemoApproval,
} from "@/lib/analysis-memo";
import { ReadApiInputError } from "@/lib/read-api-input";
import { readAppSettingStrict } from "@/lib/supabase/app-settings";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { userIsAdmin } from "./admin-roles";
import { announceAnalysisMemo } from "./analysis-memo-notify";
import { markAnalysisMemosSeen } from "./analysis-memo-views";
import {
  readAnalysisMemoDetail,
  readOlderAnalysisMemos,
  readStoredAnalysisMemo,
  searchAnalysisMemos,
  type AnalysisMemoDetail,
  type AnalysisMemoGroup,
  type AnalysisMemoHit,
  type AnalysisMemoPage,
  type StoredAnalysisMemo,
} from "./analysis-memos";
import { assertAdminResult, requireDiscordMember, type AuthorizedUser } from "./auth";
import { dbError } from "./db-error";
import { limitDemoGuest } from "./external-fetch-guard";

/**
 * 分析メモの画面の操作 (2026-12-23)。
 *
 * 承認・却下・取り下げ・削除は管理者だけ。表は service role でしか触れないので、
 * **この層の確かめが唯一の権限の判定**になる (どの操作も最初に `assertAdminResult`)。
 * コンテンツのロール限定も `readStoredAnalysisMemo` が見る。
 */

type WriteResult = { ok: true } | { ok: false; reason: string };

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** 公開デモの匿名ゲストが中身を開ける回数 (IP ごと。注釈の読み取りと同じ)。 */
const DEMO_GUEST_LIMIT = { limit: 60, windowMs: 60_000 };

const NOT_ADMIN = "ADMIN ロールが必要です";
const NOT_FOUND = "分析メモが見つかりません。画面を読み直してください";
const STALE = "確認している間に、下書きが更新されたか、承認・却下されました。画面を読み直してください";

export type AnalysisMemoDetailResult =
  | { ok: true; detail: AnalysisMemoDetail }
  | { ok: false; reason: string };

/** メモを開いたときの中身。承認済み以外は管理者だけ。 */
export async function fetchAnalysisMemoDetailAction(id: string): Promise<AnalysisMemoDetailResult> {
  const user = await requireDiscordMember();
  if (typeof id !== "string" || !UUID_RE.test(id)) return { ok: false, reason: NOT_FOUND };
  const limited = await limitDemoGuest(user, "analysis-memos", DEMO_GUEST_LIMIT);
  if (limited) return { ok: false, reason: limited };
  try {
    const detail = await readAnalysisMemoDetail(id, viewerOf(user));
    return detail ? { ok: true, detail } : { ok: false, reason: NOT_FOUND };
  } catch (e) {
    return { ok: false, reason: dbError("分析メモの読み取り", e) };
  }
}

export type OlderAnalysisMemosResult =
  | ({ ok: true } & AnalysisMemoPage)
  | { ok: false; reason: string };

/** 承認済みの一覧の続き (「もっと読む」)。メンバーなら誰でも。 */
export async function fetchOlderAnalysisMemosAction(input: {
  categoryId: string;
  group: AnalysisMemoGroup;
  offset: number;
}): Promise<OlderAnalysisMemosResult> {
  const user = await requireDiscordMember();
  const { categoryId, group, offset } = input ?? {};
  if (
    typeof categoryId !== "string" ||
    !UUID_RE.test(categoryId) ||
    (group !== "weekly" && group !== "daily") ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 100_000
  ) {
    return { ok: false, reason: NOT_FOUND };
  }
  const limited = await limitDemoGuest(user, "analysis-memos-older", DEMO_GUEST_LIMIT);
  if (limited) return { ok: false, reason: limited };
  try {
    const page = await readOlderAnalysisMemos({ categoryId, group, offset }, user.roles);
    return page ? { ok: true, ...page } : { ok: false, reason: NOT_FOUND };
  } catch (e) {
    return { ok: false, reason: dbError("分析メモの読み取り", e) };
  }
}

export type AnalysisMemoSearchResult =
  | { ok: true; hits: AnalysisMemoHit[]; total: number }
  | { ok: false; reason: string };

/** 公開中の分析を、技名などの語で探す。メンバーなら誰でも。 */
export async function searchAnalysisMemosAction(input: {
  categoryId: string;
  query: string;
}): Promise<AnalysisMemoSearchResult> {
  const user = await requireDiscordMember();
  const { categoryId, query: raw } = input ?? {};
  if (typeof categoryId !== "string" || !UUID_RE.test(categoryId)) return { ok: false, reason: NOT_FOUND };
  const query = typeof raw === "string" ? raw.trim() : "";
  if (query === "" || query.length > ANALYSIS_MEMO_QUERY_MAX) {
    return { ok: false, reason: `探す語は 1〜${ANALYSIS_MEMO_QUERY_MAX} 文字で入力してください` };
  }
  const limited = await limitDemoGuest(user, "analysis-memos-search", DEMO_GUEST_LIMIT);
  if (limited) return { ok: false, reason: limited };
  try {
    const found = await searchAnalysisMemos({ categoryId, query }, user.roles);
    return found ? { ok: true, ...found } : { ok: false, reason: NOT_FOUND };
  } catch (e) {
    return { ok: false, reason: dbError("分析メモの読み取り", e) };
  }
}

/**
 * 「AI の分析」を開いたので、出ていた分までを見たことにする (新着の印のため)。
 *
 * 記録するのは本人の時刻 1 つだけ。画面は作り直さない (開いている間は印を残す)。
 * 公開デモのゲストは全員同じ ID なので、記録しない。
 */
export async function markAnalysisMemosSeenAction(input: {
  categoryId: string;
  /** 画面に出ていた中で、いちばん新しい公開の時刻。 */
  upTo: string;
}): Promise<WriteResult> {
  const user = await requireDiscordMember();
  if (user.isDemoGuest) return { ok: true };
  const { categoryId, upTo } = input ?? {};
  const at = typeof upTo === "string" ? Date.parse(upTo) : Number.NaN;
  if (typeof categoryId !== "string" || !UUID_RE.test(categoryId) || Number.isNaN(at)) {
    return { ok: false, reason: NOT_FOUND };
  }
  try {
    const seen = await markAnalysisMemosSeen(
      // 先の時刻を受けると、これから公開する分の印が出なくなる。
      { categoryId, upTo: new Date(Math.min(at, Date.now())).toISOString() },
      { discordId: user.discordId, roles: user.roles },
    );
    return seen ? { ok: true } : { ok: false, reason: NOT_FOUND };
  } catch (e) {
    return { ok: false, reason: dbError("分析メモの新着の記録", e) };
  }
}

/**
 * 下書きを承認してメンバーに見せる。同じ対象の前の承認済みは引っ込む。
 * `contentHash` は画面で見た下書きの値。確認の間に AI が送り直していたら断る
 * (見ていない内容を公開しない)。
 */
export async function approveAnalysisMemoAction(input: {
  id: string;
  contentHash: string;
  review: unknown;
}): Promise<WriteResult> {
  const got = await loadForAdmin(input?.id);
  if (!got.ok) return got;
  const { memo, user } = got;
  if (memo.status !== "draft" || memo.contentHash !== input.contentHash) {
    return { ok: false, reason: STALE };
  }
  let reviewed: ReturnType<typeof applyAnalysisMemoReview>;
  try {
    reviewed = applyAnalysisMemoReview(memo.content, input.review);
  } catch (e) {
    if (!(e instanceof ReadApiInputError)) throw e;
    return {
      ok: false,
      reason: "承認できません。題名・要約・採用する項目の文が空でないか、長すぎないかを確かめてください",
    };
  }
  const { content, edited } = reviewed;
  const { data, error } = await createSupabaseServiceRoleClient().rpc("approve_analysis_memo", {
    p_id: memo.id,
    p_expected_hash: memo.contentHash,
    p_title: content.title,
    p_summary: content.summary,
    p_findings: content.findings,
    p_body: content.body,
    p_edited: edited,
    p_reviewer_id: user.discordId,
  });
  if (error) return { ok: false, reason: dbError("分析メモの承認", error) };
  if (data !== "ok") return { ok: false, reason: data === "missing" ? NOT_FOUND : STALE };
  announceAnalysisMemo(memo.id);
  revalidateQuietly();
  return { ok: true };
}

/** 下書きを却下する。同じ内容の再送では戻らない。理由は送った AI が読める。 */
export async function rejectAnalysisMemoAction(input: {
  id: string;
  contentHash: string;
  note: string;
}): Promise<WriteResult> {
  const got = await loadForAdmin(input?.id);
  if (!got.ok) return got;
  if (typeof input.contentHash !== "string") return { ok: false, reason: STALE };
  return archive(got, "draft", "rejected", input.note, input.contentHash);
}

/** 承認済みを取り下げる (メンバーから見えなくする)。 */
export async function withdrawAnalysisMemoAction(input: {
  id: string;
  note: string;
}): Promise<WriteResult> {
  const got = await loadForAdmin(input?.id);
  if (!got.ok) return got;
  return archive(got, "approved", "withdrawn", input.note, got.memo.contentHash);
}

/**
 * 完全に消す (名前が混ざっていたときなど)。元に戻せない。
 *
 * 文は全部消すが、**対象の日と「消した」ことは行として残す**。行ごと消すと、同じ
 * 日・週の送り直しが自動で公開される。新しい版に置き換わった旧版 (断ったのでは
 * ない) と、もう中身を消した行は、行ごと消す。
 */
export async function deleteAnalysisMemoAction(id: string): Promise<WriteResult> {
  const got = await loadForAdmin(id);
  if (!got.ok) return got;
  const { memo, user } = got;
  const table = createSupabaseServiceRoleClient().from("analysis_memos");
  const { data, error } =
    memo.erased || memo.archivedReason === "replaced"
      ? await table.delete().eq("id", memo.id).select("id")
      : await table
          .update({
            status: "archived",
            archived_reason: memo.archivedReason ?? (memo.status === "draft" ? "rejected" : "withdrawn"),
            title: ERASED_TEXT,
            summary: ERASED_TEXT,
            findings: [],
            body: null,
            generator: ERASED_TEXT,
            review_note: null,
            edited: false,
            reviewed_by_id: user.discordId,
            reviewed_at: new Date().toISOString(),
          })
          .eq("id", memo.id)
          .select("id");
  if (error) return { ok: false, reason: dbError("分析メモの削除", error) };
  if ((data ?? []).length === 0) return { ok: false, reason: NOT_FOUND };
  revalidateQuietly();
  return { ok: true };
}

/** 届いた分析を自動で公開するか、承認を待つか (設定 → 外部連携)。 */
export async function fetchAnalysisMemoApprovalAction(): Promise<
  { ok: true; mode: AnalysisMemoApproval } | { ok: false; reason: string }
> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: NOT_ADMIN };
  const setting = await readAppSettingStrict(ANALYSIS_MEMO_APPROVAL_KEY);
  // 読めないのを「自動」と見せない。
  if (!setting.ok) return { ok: false, reason: "分析の公開の設定を読み込めませんでした" };
  return { ok: true, mode: parseAnalysisMemoApproval(setting.value) };
}

export async function setAnalysisMemoApprovalAction(mode: AnalysisMemoApproval): Promise<WriteResult> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: NOT_ADMIN };
  if (!isAnalysisMemoApproval(mode)) return { ok: false, reason: "分析の公開の決め方が不正です" };
  const { error } = await createSupabaseServiceRoleClient()
    .from("app_settings")
    .upsert({ key: ANALYSIS_MEMO_APPROVAL_KEY, value: mode }, { onConflict: "key" });
  if (error) return { ok: false, reason: dbError("分析の公開の設定の保存", error) };
  return { ok: true };
}

// ---- 共通 (⚠ "use server" のファイルなので export しない) --------------------

function viewerOf(user: AuthorizedUser) {
  return { roles: user.roles, isAdmin: userIsAdmin(user.roles) };
}

type Loaded = { ok: true; memo: StoredAnalysisMemo; user: AuthorizedUser };

async function loadForAdmin(id: unknown): Promise<Loaded | { ok: false; reason: string }> {
  const auth = await assertAdminResult();
  if (!auth.ok) return { ok: false, reason: NOT_ADMIN };
  if (typeof id !== "string" || !UUID_RE.test(id)) return { ok: false, reason: NOT_FOUND };
  try {
    const memo = await readStoredAnalysisMemo(id, viewerOf(auth.user));
    return memo ? { ok: true, memo, user: auth.user } : { ok: false, reason: NOT_FOUND };
  } catch (e) {
    return { ok: false, reason: dbError("分析メモの読み取り", e) };
  }
}

/** 公開しない状態にする。状態と内容が、確かめたときのままのときだけ書く。 */
async function archive(
  { memo, user }: Loaded,
  from: "draft" | "approved",
  reason: "rejected" | "withdrawn",
  rawNote: unknown,
  contentHash: string,
): Promise<WriteResult> {
  const note = typeof rawNote === "string" ? rawNote.replace(/\r\n?/g, "\n").trim() : "";
  if (note.length > ANALYSIS_MEMO_LIMITS.reviewNote) {
    return { ok: false, reason: `理由は ${ANALYSIS_MEMO_LIMITS.reviewNote} 文字以内で入力してください` };
  }
  const { data, error } = await createSupabaseServiceRoleClient()
    .from("analysis_memos")
    .update({
      status: "archived",
      archived_reason: reason,
      review_note: note || null,
      reviewed_by_id: user.discordId,
      reviewed_at: new Date().toISOString(),
    })
    .match({ id: memo.id, status: from, content_hash: contentHash })
    .select("id");
  if (error) {
    return { ok: false, reason: dbError(reason === "rejected" ? "分析メモの却下" : "分析メモの取り下げ", error) };
  }
  // 0 行の更新を成功にしない (別の人が先に操作した・AI が送り直した)。
  if ((data ?? []).length === 0) return { ok: false, reason: STALE };
  revalidateQuietly();
  return { ok: true };
}

function revalidateQuietly() {
  try {
    revalidatePath("/category", "layout");
  } catch {
    // best-effort
  }
}
