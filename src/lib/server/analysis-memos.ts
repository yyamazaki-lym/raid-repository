import "server-only";
import { createHash } from "node:crypto";
import {
  ANALYSIS_MEMO_LIMITS,
  AUTO_PUBLISH_REVIEWER,
  MISSING_DAILY_DAYS,
  analysisMemoFingerprint,
  analysisMemoPeriod,
  analysisMemoText,
  isAnalysisMemoKind,
  isAnalysisMemoStatus,
  isCheckableName,
  isErasedMemo,
  isNewMemo,
  memberNamesIn,
  missingDailyMemos,
  newMemosSince,
  parseAnalysisMemoInput,
  readStoredFindings,
  searchAnalysisMemo,
  storedAnalysisMemoPeriod,
  sumAnalysisMemoStats,
  type AnalysisFinding,
  type AnalysisMemoArchivedReason,
  type AnalysisMemoContent,
  type AnalysisMemoPeriod,
  type AnalysisMemoStats,
  type AnalysisMemoStatus,
} from "@/lib/analysis-memo";
import { chunk, fetchAllPages } from "@/lib/fetch-all-pages";
import { pullKey } from "@/lib/fflogs-duplicate-pulls";
import { buildVideoTimestampUrl } from "@/lib/fflogs-url";
import { jstYmdString } from "@/lib/jst-date";
import { ReadApiInputError, ReadApiScopeError, type PageParams } from "@/lib/read-api-input";
import { normalizeSessionDate } from "@/lib/session-date";
import { fetchReportVideoLinks } from "@/lib/supabase/fflogs-fights";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { isBeforeVideoStart, videoSecondsForPull } from "@/lib/video-sync";
import { autoPublishAnalysisMemo } from "./analysis-memo-auto-publish";
import { lastSeenAt } from "./analysis-memo-views";
import {
  contentIdBySlug,
  loadContentScope,
  visibleContentFilter,
  type ContentScope,
} from "./api-content-scope";
import type { ApiKeyPrincipal } from "./api-keys";
import { readCategoryPullStarts } from "./category-pull-starts";
import { listPracticeSessions, readPage, uncountedPullKeys } from "./read-api";

/**
 * 分析メモ (`analysis_memos`、schema.sql 6b-14) の保存と読み取り (2026-12-23)。
 *
 * - 届いたものは必ず下書きで保存し、続けて公開してよいかを
 *   `analysis-memo-auto-publish.ts` が決める (ポータルの設定と、名前などの確かめ)。
 *   人の承認・却下は `analysis-memo-actions.ts` (ログインした管理者の操作)。
 *   **送る側が公開を選べる口や欄を足さないこと** — 設定も確かめも飛ばせてしまう
 * - 表は RLS 有効 + ポリシー 0 本なので service role で触る。コンテンツの見える
 *   範囲 (ロール限定) はここで絞る (`loadContentScope`)
 * - Discord ID (キーを作った人・承認した人) は、どの応答にも入れない
 */

const TABLE = "analysis_memos";
/** キーの名前が空のときの書き手 (連携先を見分ける値。画面には出さない)。 */
const AUTHOR_FALLBACK = "external";
const AUTHOR_LABEL_MAX = 100;
/** 名前の警告に並べる数。 */
const NAME_WARNING_MAX = 10;
/** 承認済みを 1 回に読む数 (見出しごと・新しい対象の順)。残りは「もっと読む」で開く。 */
const APPROVED_PAGE = 30;
/** 管理者に出す、公開していないメモの数 (新しい順。断ったものと、置き換わった版のそれぞれ)。 */
const ARCHIVED_LIMIT = 30;
/** 探した結果に出す数 (新しい対象の順)。 */
const SEARCH_LIMIT = 50;

type Row = Record<string, unknown>;

// ---- 保存 -------------------------------------------------------------------

/** 書いた連携先。キーを作り直しても、作った人と名前が同じなら同じ連携先とみなす。 */
function ownerOf(principal: ApiKeyPrincipal): { discordId: string; label: string } {
  const label = principal.label.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, AUTHOR_LABEL_MAX);
  return { discordId: principal.ownerDiscordId, label: label || AUTHOR_FALLBACK };
}

/** pull の練習日 (練習ログの日の見出しと同じ決め方)。 */
function practiceDateOf(row: Row): string {
  return (
    normalizeSessionDate(row.session_date as string | null) ??
    jstYmdString(new Date(Number(row.start_ms)))
  );
}

/**
 * 根拠の pull の練習日。鍵は `pullKey`。
 * そのコンテンツのログに無い pull は入らない。
 */
async function evidenceDates(
  categoryId: string,
  findings: readonly AnalysisFinding[],
): Promise<Record<string, string>> {
  const evidence = findings.flatMap((f) => f.evidence);
  if (evidence.length === 0) return {};
  const supabase = createSupabaseServiceRoleClient();
  const fightIds = [...new Set(evidence.map((e) => e.fightId))];
  const wanted = new Set(evidence.map(pullKey));
  const out: Record<string, string> = {};
  for (const codes of chunk([...new Set(evidence.map((e) => e.reportCode))], 50)) {
    const { rows, error } = await fetchAllPages(async (from, to) =>
      supabase
        .from("fflogs_fights")
        .select("report_code, fight_id, session_date, start_ms")
        .eq("category_id", categoryId)
        .in("report_code", codes)
        .in("fight_id", fightIds)
        .order("report_code", { ascending: true })
        .order("fight_id", { ascending: true })
        .range(from, to),
    );
    if (error) throw new Error(error.message);
    for (const r of rows as Row[]) {
      const key = pullKey({ reportCode: r.report_code as string, fightId: r.fight_id as number });
      if (wanted.has(key)) out[key] = practiceDateOf(r);
    }
  }
  return out;
}

/** 根拠の pull のうち、そのコンテンツのログに無いもの (`コード#番号`)。 */
async function missingEvidence(categoryId: string, findings: readonly AnalysisFinding[]): Promise<string[]> {
  const dates = await evidenceDates(categoryId, findings);
  const missing = findings.flatMap((f) => f.evidence).filter((e) => !(pullKey(e) in dates));
  return [...new Set(missing.map((e) => `${e.reportCode}#${e.fightId}`))];
}

/** 対象の期間の、ポータルの側で数えた数字 (外部連携の日ごとの集計と同じ数え方)。 */
async function periodStats(
  scope: ContentScope,
  slug: string,
  period: AnalysisMemoPeriod,
): Promise<AnalysisMemoStats> {
  const { sessions } = await listPracticeSessions(
    { ...period, categorySlug: slug, page: { limit: 200, offset: 0 }, viewerRoles: [] },
    undefined,
    scope,
  );
  return sumAnalysisMemoStats(sessions);
}

/**
 * 文の中の、メンバーの名前に当たる語。名簿を読めなければ投げ、名簿に探せる名前が
 * 1 つも無ければ null (「名前は無かった」と区別する)。
 *
 * 名簿のほかに、同期式のシートから夜ごとに保存した名前も探す (2026-12-29)。抜けた人・
 * 代理の人は名簿に無いが、外部連携の `schedule` では送る側に名前が渡っている。
 */
async function memberNamesFound(content: AnalysisMemoContent, extra = ""): Promise<string[] | null> {
  const db = createSupabaseServiceRoleClient();
  const [members, days] = await Promise.all([
    db.from("native_schedule_members").select("display_name, fflogs_character_name, schedule_aliases"),
    fetchAllPages<Row>(async (from, to) =>
      db
        .from("schedule_past_sessions")
        .select("user_names")
        .not("user_names", "is", null)
        .order("raw_date", { ascending: true })
        .range(from, to),
    ),
  ]);
  const error = members.error ?? days.error;
  if (error) throw new Error(error.message);
  const names = [
    ...((members.data ?? []) as Row[]).flatMap((m) => [
      m.display_name,
      m.fflogs_character_name,
      ...((m.schedule_aliases as string[] | null) ?? []),
    ]),
    ...new Set(days.rows.flatMap((d) => (Array.isArray(d.user_names) ? (d.user_names as unknown[]) : []))),
  ].filter((v): v is string => typeof v === "string");
  return names.some(isCheckableName) ? memberNamesIn(content, names, extra) : null;
}

export type AnalysisMemoWarning = { code: string; message: string };

export type SaveAnalysisMemoResult =
  | {
      ok: true;
      id: string;
      status: AnalysisMemoStatus;
      result: "created" | "updated" | "unchanged";
      warnings: AnalysisMemoWarning[];
    }
  | { ok: false; code: "draft_exists" | "limit_reached"; message: string };

/**
 * 送られた分析を 1 件受ける (下書きで保存 → 設定が自動なら公開)。入力の誤り・
 * コンテンツや根拠の pull が見つからないときは `ReadApiInputError`、DB を読めない・
 * 書けないときは普通の例外を投げる。公開だけに失敗したときは、下書きで返す。
 */
export async function receiveAnalysisMemo(
  payload: unknown,
  principal: ApiKeyPrincipal,
): Promise<SaveAnalysisMemoResult> {
  const input = parseAnalysisMemoInput(payload, jstYmdString(new Date()));
  const scope = await loadContentScope(principal.ownerRoles);
  // 見られないコンテンツも「無い」と答える (あることも教えない)。
  const categoryId = contentIdBySlug(scope, input.category);
  if (!categoryId) throw new ReadApiInputError("category not found (see GET /api/v1/categories)");
  const missing = await missingEvidence(categoryId, input.findings);
  if (missing.length > 0) {
    throw new ReadApiInputError(
      `evidence not found in this category: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}`,
    );
  }

  const warnings: AnalysisMemoWarning[] = [];
  // 次の 2 つは補助。読めなくても下書きは受ける。
  const [pulls, names] = await Promise.all([
    periodStats(scope, input.category, analysisMemoPeriod(input.kind, input.subject)).then(
      (s) => s.pulls,
      (err) => {
        console.warn("[analysis-memos] 期間の pull 数を数えられない:", err);
        return null;
      },
    ),
    memberNamesFound(input, input.generator).catch((err) => {
      console.warn("[analysis-memos] 名前を確かめられない:", err);
      return null;
    }),
  ]);
  if (names === null) {
    warnings.push({ code: "member_name_unchecked", message: "could not check the text for member names" });
  } else if (names.length > 0) {
    // 名前そのものは返さない (外の AI に、メンバーの一覧を確かめる手段を渡さない)。
    warnings.push({
      code: "member_name",
      message: `the text contains ${names.length} word(s) that match member names; use job names instead`,
    });
  }

  const owner = ownerOf(principal);
  const contentHash = createHash("sha256").update(analysisMemoFingerprint(input), "utf8").digest("hex");
  const { data, error } = await createSupabaseServiceRoleClient().rpc("save_analysis_memo_draft", {
    p_category_id: categoryId,
    p_kind: input.kind,
    p_subject_key: input.subject,
    p_title: input.title,
    p_summary: input.summary,
    p_findings: input.findings,
    p_body: input.body,
    p_generator: input.generator,
    p_data_as_of: input.dataAsOf,
    p_pulls_at_post: pulls,
    p_content_hash: contentHash,
    p_owner_discord_id: owner.discordId,
    p_author_label: owner.label,
    p_draft_limit: ANALYSIS_MEMO_LIMITS.openDrafts,
  });
  if (error?.message?.includes("analysis_memo_draft_taken")) {
    return {
      ok: false,
      code: "draft_exists",
      message: "another service already has a draft for this subject",
    };
  }
  if (error?.message?.includes("analysis_memo_draft_limit")) {
    return {
      ok: false,
      code: "limit_reached",
      message: `at most ${ANALYSIS_MEMO_LIMITS.openDrafts} drafts can wait for review`,
    };
  }
  const saved = data as { id?: string; status?: string; result?: string } | null;
  if (error || !saved?.id) throw new Error(`save_analysis_memo_draft: ${error?.message ?? "no row"}`);
  let status = saved.status as AnalysisMemoStatus;
  // 同じ内容の再送 (unchanged) でも、下書きのままなら試す (前の要求が公開の手前で
  // 切れていたときに、送り直しで公開できるように)。
  if (status === "draft") {
    const { published, heldBecause } = await autoPublishAnalysisMemo({
      id: saved.id,
      categoryId,
      kind: input.kind,
      subject: input.subject,
      content: input,
      contentHash,
      names,
    });
    if (published) status = "approved";
    if (heldBecause) {
      warnings.push({ code: "needs_approval", message: `saved as a draft; an admin must approve it: ${heldBecause}` });
    }
  }
  return {
    ok: true,
    id: saved.id,
    status,
    result: saved.result as "created" | "updated" | "unchanged",
    warnings,
  };
}

// ---- 外部連携の読み取り -----------------------------------------------------

const API_COLUMNS =
  "id, category_id, kind, subject_key, status, title, summary, findings, body, generator, data_as_of, pulls_at_post, edited, archived_reason, review_note, reviewed_by_id, reviewed_at, created_at, updated_at";

function isAutoPublished(row: Row): boolean {
  return row.reviewed_by_id === AUTO_PUBLISH_REVIEWER;
}

function contentOf(row: Row): AnalysisMemoContent {
  return {
    title: row.title as string,
    summary: row.summary as string,
    findings: readStoredFindings(row.findings),
    body: (row.body as string | null) ?? null,
  };
}

/**
 * 分析メモの一覧 (`GET /api/v1/analysis-memos`)。新しい対象の順。
 *
 * 既定は公開中のもの (管理者が直した後の中身)。`draft` / `archived` は `write:analysis`
 * も持つキーに、**自分が送った分だけ**を返す (却下の理由を読んで直せるように)。
 */
export async function listAnalysisMemos(input: {
  categorySlug: string | null;
  kind: string | null;
  status: string | null;
  q: string | null;
  page: PageParams;
  principal: ApiKeyPrincipal;
}) {
  const status = input.status || "approved";
  if (!isAnalysisMemoStatus(status)) {
    throw new ReadApiInputError("status must be one of: draft, approved, archived");
  }
  if (input.kind && !isAnalysisMemoKind(input.kind)) {
    throw new ReadApiInputError("kind must be one of: session-review, weekly");
  }
  if (status !== "approved" && !input.principal.scopes.includes("write:analysis")) {
    throw new ReadApiScopeError("write:analysis");
  }
  const scope = await loadContentScope(input.principal.ownerRoles);
  const categoryId = contentIdBySlug(scope, input.categorySlug);
  if (categoryId === null) return { memos: [], total: 0 };
  const visible = visibleContentFilter(scope);
  const owner = ownerOf(input.principal);
  const supabase = createSupabaseServiceRoleClient();

  const build = (from: number, to: number, withCount: boolean) => {
    let query = supabase
      .from(TABLE)
      .select(API_COLUMNS, withCount ? { count: "exact" } : undefined)
      .eq("status", status)
      .order("subject_key", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to);
    if (categoryId) query = query.eq("category_id", categoryId);
    else if (visible) query = query.or(visible);
    if (input.kind) query = query.eq("kind", input.kind);
    if (status !== "approved") {
      query = query.eq("owner_discord_id", owner.discordId).eq("author_label", owner.label);
    }
    return query;
  };

  let rows: Row[];
  let total: number;
  if (input.q) {
    // 項目 (jsonb の中の文) も探すので、読んでから当てる。
    const all = await fetchAllPages(async (from, to) => build(from, to, false));
    if (all.error) throw new Error(all.error.message);
    const needle = input.q.toLowerCase();
    const hits = (all.rows as unknown as Row[]).filter((r) =>
      analysisMemoText(contentOf(r)).toLowerCase().includes(needle),
    );
    total = hits.length;
    rows = hits.slice(input.page.offset, input.page.offset + input.page.limit);
  } else {
    ({ rows, total } = await readPage((from, to) => build(from, to, true), input.page));
  }

  const names = new Map(scope.visible.map((c) => [c.id, { slug: c.slug, name: c.name }]));
  return {
    memos: rows.map((r) => ({
      id: r.id,
      category: names.get(r.category_id as string) ?? null,
      kind: r.kind,
      subject: r.subject_key,
      period: storedAnalysisMemoPeriod(r.kind as string, r.subject_key as string),
      status: r.status,
      ...contentOf(r),
      generator: r.generator,
      dataAsOf: r.data_as_of,
      pullsAtPost: r.pulls_at_post,
      /** 管理者が、AI が送ったものから直したか。 */
      edited: r.edited,
      /** 人の確かめを通らずに、自動で公開したか。 */
      autoPublished: isAutoPublished(r),
      reviewedAt: isAutoPublished(r) ? null : r.reviewed_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      ...(status === "archived" ? { archivedReason: r.archived_reason, reviewNote: r.review_note } : {}),
    })),
    total,
  };
}

// ---- 画面 -------------------------------------------------------------------

/** 一覧の 1 行 (項目と長文は開いたときに読む)。 */
export type AnalysisMemoMeta = {
  id: string;
  kind: string;
  subject: string;
  period: AnalysisMemoPeriod | null;
  status: AnalysisMemoStatus;
  title: string;
  summary: string;
  generator: string;
  dataAsOf: string;
  edited: boolean;
  /** 人の確かめを通らずに、自動で公開したか。 */
  autoPublished: boolean;
  /** 管理者が中身を消した (対象の日だけが残っている)。 */
  erased: boolean;
  updatedAt: string;
  /** 公開した時刻 (公開中のメモだけ)。新着の印に使う。 */
  publishedAt: string | null;
  /** 公開していないメモだけ (管理者にしか渡さない)。 */
  archivedReason: AnalysisMemoArchivedReason | null;
  reviewNote: string | null;
};

/**
 * 画面の見出し。`daily` は週次でないもの全部 (知らない種別が残っていても消えない)。
 * 別々に読むのは、日次が増えたときに週次が押し出されないようにするため。
 */
export type AnalysisMemoGroup = "weekly" | "daily";
/** 承認済みの一覧の一部と総数。 */
export type AnalysisMemoPage = { memos: AnalysisMemoMeta[]; total: number };

export type AnalysisMemoOverview =
  | {
      ok: true;
      approved: Record<AnalysisMemoGroup, AnalysisMemoPage>;
      /** 管理者以外には空で渡す。 */
      drafts: AnalysisMemoMeta[];
      /** 却下・取り下げたもの。 */
      archived: AnalysisMemoMeta[];
      /** 同じ対象の新しい版に置き換わったもの (送り直しのたびに増えるので分ける)。 */
      replaced: AnalysisMemoMeta[];
      /** 日次が届いているはずなのに、まだ届いていない練習日 (新しい順)。 */
      missingDaily: string[];
      /** この時刻より後に公開したものが、見ている人にとっての新着。null = 印を出さない。 */
      newSince: string | null;
      /** カードを開いたら「ここまで見た」と記録する時刻。null = 記録するものが無い。 */
      seenUpTo: string | null;
    }
  | { ok: false };

const META_COLUMNS =
  "id, kind, subject_key, status, title, summary, generator, data_as_of, edited, updated_at, archived_reason, review_note, reviewed_by_id, reviewed_at";

function toMeta(r: Row): AnalysisMemoMeta {
  const kind = r.kind as string;
  const subject = r.subject_key as string;
  return {
    id: r.id as string,
    kind,
    subject,
    period: storedAnalysisMemoPeriod(kind, subject),
    status: r.status as AnalysisMemoStatus,
    title: r.title as string,
    summary: r.summary as string,
    generator: r.generator as string,
    dataAsOf: r.data_as_of as string,
    edited: r.edited === true,
    autoPublished: isAutoPublished(r),
    erased: isErasedMemo(r),
    updatedAt: r.updated_at as string,
    publishedAt: r.status === "approved" ? ((r.reviewed_at as string | null) ?? null) : null,
    archivedReason: (r.archived_reason as AnalysisMemoArchivedReason | null) ?? null,
    reviewNote: (r.review_note as string | null) ?? null,
  };
}

/**
 * 承認済みを、**対象の日の新しい順**に `offset` から読む (届いた順・承認した順では
 * ない。過去の分を後から送っても、その日の位置に入る)。
 */
async function approvedPage(
  categoryId: string,
  group: AnalysisMemoGroup,
  offset: number,
): Promise<AnalysisMemoPage> {
  const supabase = createSupabaseServiceRoleClient();
  const { rows, total } = await readPage(
    (from, to) => {
      const query = supabase
        .from(TABLE)
        .select(META_COLUMNS, { count: "exact" })
        .eq("category_id", categoryId)
        .eq("status", "approved")
        .order("subject_key", { ascending: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to);
      return group === "weekly" ? query.eq("kind", "weekly") : query.neq("kind", "weekly");
    },
    { limit: APPROVED_PAGE, offset },
  );
  return { memos: rows.map(toMeta), total };
}

/** 「もっと読む」の続き。見ている人のロールでは見られないコンテンツなら null。 */
export async function readOlderAnalysisMemos(
  input: { categoryId: string; group: AnalysisMemoGroup; offset: number },
  viewerRoles: readonly string[],
): Promise<AnalysisMemoPage | null> {
  const scope = await loadContentScope(viewerRoles);
  if (!scope.visible.some((c) => c.id === input.categoryId)) return null;
  return approvedPage(input.categoryId, input.group, input.offset);
}

/** 探した語が出てくる分析。`findings` は、その語が出てくる項目だけ。 */
export type AnalysisMemoHit = {
  memo: AnalysisMemoMeta;
  findings: AnalysisFinding[];
  /** 補足の長文にだけ出てくる (題名・要約・項目には無い)。 */
  bodyOnly: boolean;
};

/**
 * 公開中のメモを、技名などの語で探す (週次と日次をまぜて、新しい対象の順)。
 * 見ている人のロールでは見られないコンテンツなら null。
 */
export async function searchAnalysisMemos(
  input: { categoryId: string; query: string },
  viewerRoles: readonly string[],
): Promise<{ hits: AnalysisMemoHit[]; total: number } | null> {
  const scope = await loadContentScope(viewerRoles);
  if (!scope.visible.some((c) => c.id === input.categoryId)) return null;
  const supabase = createSupabaseServiceRoleClient();
  // 項目 (jsonb の中の文) も探すので、読んでから当てる (外部連携の `q` と同じ)。
  const { rows, error } = await fetchAllPages(async (from, to) =>
    supabase
      .from(TABLE)
      .select(`${META_COLUMNS}, findings, body`)
      .eq("category_id", input.categoryId)
      .eq("status", "approved")
      .order("subject_key", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (error) throw new Error(error.message);
  const hits = (rows as unknown as Row[]).flatMap((row) => {
    const hit = searchAnalysisMemo(contentOf(row), input.query);
    return hit ? [{ memo: toMeta(row), ...hit }] : [];
  });
  return { hits: hits.slice(0, SEARCH_LIMIT), total: hits.length };
}

/**
 * 日次が届いていない練習日 (`missingDailyMemos`)。補助なので、読めなければ空で返す。
 *
 * ログを初めて取り込んだ時刻は、pull の行を作った時刻で見る (取り直しでは変わらない)。
 *
 * 集計に数えない pull (別のログと同じ pull・混ざった別のコンテンツの pull) しか無い日は
 * 出さない (2026-12-29)。送る側が読む `practice-sessions` にその日が無く、届きようがない。
 */
async function readMissingDaily(categoryId: string): Promise<string[]> {
  const supabase = createSupabaseServiceRoleClient();
  const nowMs = Date.now();
  // 練習日は始まった日で決まり、日付をまたぐ pull は前の日に入るので、1 日広く読む。
  const sinceMs = nowMs - (MISSING_DAILY_DAYS + 2) * 24 * 60 * 60 * 1000;
  const [memos, pulls] = await Promise.all([
    fetchAllPages<Row>(async (from, to) =>
      supabase
        .from(TABLE)
        .select("subject_key")
        .eq("category_id", categoryId)
        .eq("kind", "session-review")
        .order("subject_key", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllPages<Row>(async (from, to) =>
      supabase
        .from("fflogs_fights")
        .select("report_code, fight_id, session_date, start_ms, created_at")
        .eq("category_id", categoryId)
        .gte("start_ms", sinceMs)
        .order("start_ms", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);
  const error = memos.error ?? pulls.error;
  if (error) {
    console.warn("[analysis-memos] 日次が届いているかを確かめられない:", error.message);
    return [];
  }
  const missingIn = (rows: readonly Row[]) => {
    const importedMs = new Map<string, number>();
    for (const r of rows) {
      const day = practiceDateOf(r);
      const at = Date.parse(r.created_at as string);
      importedMs.set(day, Math.min(at, importedMs.get(day) ?? at));
    }
    return missingDailyMemos({
      importedMs,
      received: memos.rows.map((r) => r.subject_key as string),
      nowMs,
    });
  };
  // 数えない pull の判定はコンテンツの全部の pull を読むので、出す日があるときだけ確かめる
  // (pull を外して日が増えることは無い)。
  if (missingIn(pulls.rows).length === 0) return [];
  try {
    const uncounted = await uncountedPullKeys([categoryId]);
    return missingIn(
      pulls.rows.filter(
        (r) => !uncounted.has(pullKey({ reportCode: r.report_code as string, fightId: Number(r.fight_id) })),
      ),
    );
  } catch (err) {
    console.warn("[analysis-memos] 日次が届いているかを確かめられない:", err);
    return [];
  }
}

/**
 * 練習ログのカードの初期値。**呼ぶ側がコンテンツの閲覧の可否と、管理者かどうかを
 * 確かめてから**渡す (service role で読むので、ここでは絞られない)。
 * `viewerId` は見ている人の Discord ID (新着の印のため。公開デモのゲストは null)。
 */
export async function fetchAnalysisMemoOverview(
  categoryId: string,
  isAdmin: boolean,
  viewerId: string | null = null,
): Promise<AnalysisMemoOverview> {
  const supabase = createSupabaseServiceRoleClient();
  const read = (status: "draft" | "archived", limit: number, replaced = false) => {
    const query = supabase
      .from(TABLE)
      // 中身を消した行かは、項目が空かで見分ける (画面には渡さない)。
      .select(status === "archived" ? `${META_COLUMNS}, findings` : META_COLUMNS)
      .eq("category_id", categoryId)
      .eq("status", status);
    const rows =
      status === "draft"
        ? query
        : replaced
          ? query.eq("archived_reason", "replaced")
          : query.neq("archived_reason", "replaced");
    return rows
      .order(status === "archived" ? "updated_at" : "subject_key", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(limit);
  };
  try {
    const [weekly, daily, drafts, archived, replaced, seenAt, missingDaily] = await Promise.all([
      approvedPage(categoryId, "weekly", 0),
      approvedPage(categoryId, "daily", 0),
      isAdmin ? read("draft", 200) : null,
      isAdmin ? read("archived", ARCHIVED_LIMIT) : null,
      isAdmin ? read("archived", ARCHIVED_LIMIT, true) : null,
      viewerId ? lastSeenAt(categoryId, viewerId) : undefined,
      isAdmin ? readMissingDaily(categoryId) : [],
    ]);
    const error = drafts?.error ?? archived?.error ?? replaced?.error;
    if (error) {
      console.warn("[analysis-memos] 一覧を読めない:", error.message);
      return { ok: false };
    }
    const list = (data: unknown) => ((data ?? []) as Row[]).map(toMeta);
    const newest = [...weekly.memos, ...daily.memos].reduce<string | null>(
      (a, x) => (a === null || isNewMemo(x.publishedAt, a) ? x.publishedAt : a),
      null,
    );
    return {
      ok: true,
      newSince: seenAt === undefined ? null : newMemosSince(seenAt, Date.now()),
      seenUpTo: seenAt === null || (seenAt !== undefined && isNewMemo(newest, seenAt)) ? newest : null,
      approved: { weekly, daily },
      drafts: list(drafts?.data),
      archived: list(archived?.data),
      replaced: list(replaced?.data),
      missingDaily,
    };
  } catch (err) {
    console.warn("[analysis-memos] 一覧を読めない:", err);
    return { ok: false };
  }
}

/** 根拠の pull が始まる場面から、動画を開くリンク。 */
export type EvidenceVideo = {
  id: string;
  href: string;
  /** 表示名 (無ければ、画面が「動画 1」のように番号で出す)。 */
  label: string | null;
  /** そのログに紐づいた動画の何本目か (練習ログの行と同じ番号)。 */
  nth: number;
  /** 動画の中の時刻 (秒)。 */
  seconds: number;
};

export type AnalysisMemoDetail = {
  /**
   * 題名・要約・出力元も、開いたときに読んだものを使う (2026-12-29)。下書きは送り直しで
   * 中身が替わるので、画面を開いたときの一覧の値と混ぜると、前の版の題名と要約に
   * 新しい版の項目が付いたものを承認できてしまう (照合の値は新しい版のもの)。
   */
  title: string;
  summary: string;
  generator: string;
  dataAsOf: string;
  findings: AnalysisFinding[];
  /** 根拠の pull の動画。鍵は `pullKey`。動画の無い pull は入らない。 */
  videos: Record<string, EvidenceVideo[]>;
  /** 根拠の pull の練習日 (`YYYY-MM-DD`)。鍵は `pullKey`。読めなければ空。 */
  dates: Record<string, string>;
  body: string | null;
  /** 承認のときに「見た内容」を照合する値。下書きを見る管理者にだけ渡す。 */
  contentHash: string | null;
  /** 文の中の、メンバーの名前に当たる語。下書きを見る管理者にだけ渡す。null = 確かめられない。 */
  memberNames: string[] | null;
  pullsAtPost: number | null;
  /** 同じ期間の、ポータルの側で数えた数字。null = 数えられない。 */
  stats: AnalysisMemoStats | null;
};

/** 保存してある 1 件 (承認の処理が使う形)。 */
export type StoredAnalysisMemo = {
  id: string;
  status: AnalysisMemoStatus;
  archivedReason: AnalysisMemoArchivedReason | null;
  /** 管理者が中身を消した (対象の日だけが残っている)。 */
  erased: boolean;
  contentHash: string;
  content: AnalysisMemoContent;
};

/**
 * 1 件読む。無い・見ている人のロールでは見られないコンテンツのもの・管理者で
 * ない人から見た承認済み以外は、どれも null (区別を教えない)。
 */
async function readVisibleMemo(id: string, viewer: { roles: readonly string[]; isAdmin: boolean }) {
  const { data, error } = await createSupabaseServiceRoleClient()
    .from(TABLE)
    .select("id, category_id, kind, subject_key, status, archived_reason, title, summary, findings, body, generator, data_as_of, content_hash, pulls_at_post")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as Row | null;
  if (!row || (row.status !== "approved" && !viewer.isAdmin)) return null;
  const scope = await loadContentScope(viewer.roles);
  const content = scope.visible.find((c) => c.id === row.category_id);
  return content ? { row, scope, slug: content.slug } : null;
}

export async function readStoredAnalysisMemo(
  id: string,
  viewer: { roles: readonly string[]; isAdmin: boolean },
): Promise<StoredAnalysisMemo | null> {
  const got = await readVisibleMemo(id, viewer);
  if (!got) return null;
  return {
    id,
    status: got.row.status as AnalysisMemoStatus,
    archivedReason: (got.row.archived_reason as AnalysisMemoArchivedReason | null) ?? null,
    erased: isErasedMemo(got.row),
    contentHash: got.row.content_hash as string,
    content: contentOf(got.row),
  };
}

/**
 * 根拠の pull から、その場面の動画へのリンクを作る。秒数は練習ログの行
 * (`pull-row.tsx`) と同じ式で、**URL は練習ログに登録してある動画だけ**から組む (AI の
 * 文に URL があっても使わない)。録画が始まる前の pull は、押してもその場面が出ない
 * ので載せない。
 *
 * 補助なので、読めなければ動画なしで返す。
 */
async function evidenceVideos(
  categoryId: string,
  findings: readonly AnalysisFinding[],
): Promise<Record<string, EvidenceVideo[]>> {
  const evidence = findings.flatMap((f) => f.evidence);
  if (evidence.length === 0) return {};
  const db = createSupabaseServiceRoleClient();
  const links = await fetchReportVideoLinks([...new Set(evidence.map((e) => e.reportCode))], db);
  // 動画の無いログだけなら、pull の一覧は読まない。
  if (Object.keys(links).length === 0) return {};
  const starts = await readCategoryPullStarts(db, categoryId);
  if (!starts) throw new Error("pull start times unreadable");
  const startOf = new Map(starts.pulls.map((p) => [pullKey(p), p.startMs]));
  const out: Record<string, EvidenceVideo[]> = {};
  for (const e of evidence) {
    const start = startOf.get(pullKey(e));
    const first = starts.spans.get(e.reportCode)?.firstStartMs;
    if (start === undefined || first === undefined) continue;
    const videos = (links[e.reportCode] ?? []).flatMap((v, i) => {
      const seconds = videoSecondsForPull(v.offsetSeconds, start, first);
      const href = isBeforeVideoStart(seconds) ? null : buildVideoTimestampUrl(v.videoUrl, seconds);
      return href ? [{ id: v.id, href, label: v.label, nth: i + 1, seconds }] : [];
    });
    if (videos.length > 0) out[pullKey(e)] = videos;
  }
  return out;
}

/** 開いたときに読む中身。見られないときは null。 */
export async function readAnalysisMemoDetail(
  id: string,
  viewer: { roles: readonly string[]; isAdmin: boolean },
): Promise<AnalysisMemoDetail | null> {
  const got = await readVisibleMemo(id, viewer);
  if (!got) return null;
  const { row, scope, slug } = got;
  const content = contentOf(row);
  const period = storedAnalysisMemoPeriod(row.kind as string, row.subject_key as string);
  const forReview = viewer.isAdmin && row.status === "draft";
  const [stats, memberNames, videos, dates] = await Promise.all([
    period
      ? periodStats(scope, slug, period).catch((err) => {
          console.warn("[analysis-memos] 期間の数字を数えられない:", err);
          return null;
        })
      : null,
    forReview
      ? memberNamesFound(content, row.generator as string).then(
          (names) => names?.slice(0, NAME_WARNING_MAX) ?? null,
          (err) => {
            console.warn("[analysis-memos] 名前を確かめられない:", err);
            return null;
          },
        )
      : [],
    evidenceVideos(row.category_id as string, content.findings).catch((err) => {
      console.warn("[analysis-memos] 根拠の動画を読めない:", err);
      return {};
    }),
    evidenceDates(row.category_id as string, content.findings).catch((err) => {
      console.warn("[analysis-memos] 根拠の練習日を読めない:", err);
      return {};
    }),
  ]);
  return {
    title: content.title,
    summary: content.summary,
    generator: row.generator as string,
    dataAsOf: row.data_as_of as string,
    findings: content.findings,
    videos,
    dates,
    body: content.body,
    contentHash: forReview ? (row.content_hash as string) : null,
    memberNames,
    pullsAtPost: (row.pulls_at_post as number | null) ?? null,
    stats,
  };
}
