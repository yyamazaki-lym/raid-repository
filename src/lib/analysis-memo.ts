/**
 * 分析メモ (外部の AI が作った練習の分析) の形と、入力の確かめ (2026-12-23)。
 *
 * 外部連携 (`POST /api/v1/analysis-memos`) が送ったものを下書きで受け、設定に
 * よって、確かめを通ったものを自動で公開するか、管理者の承認を待つ。書き込みは
 * `server/analysis-memos.ts`、自動の公開は `server/analysis-memo-auto-publish.ts`、
 * 画面の操作は `server/analysis-memo-actions.ts`。
 *
 * ## 本文を自由な文章にしない理由
 *
 * 1 項目に 1 つのことと、その根拠の pull・「何回中何回」を付けてもらう。割合の
 * 無い「増えた」や、死亡の総数と崩れた原因の取り違えを、承認する人が確かめ
 * られるようにするため。長文の欄 (`body`) は補足で、承認のときに外せる。
 *
 * ## 読めない入力は直さずに断る
 *
 * 送ってくるのは AI なので、知らない欄・形の違う値を黙って捨てると、書いた
 * つもりの内容が消えたことに誰も気付けない。`ReadApiInputError` で断る
 * (口は 400 で返す)。
 *
 * `@/` を import しない (scripts/check-analysis-memos.mjs が実物を動かす)。
 */
import { jstHour, jstMidnightIso, jstYmd, jstYmdString } from "./jst-date";
import { isDiscardTag, isPullNoteTagId } from "./logs/pull-note-tags";
import { ReadApiInputError, validDate } from "./read-api-input";

// ---- 種別 -------------------------------------------------------------------

/**
 * 種別の定義。**種別を足すときはここと画面の文言だけ**を直す (DB は値を縛らない)。
 * `subject` は対象の鍵で、日次は練習日、週次は対象の週の始まりの火曜日
 * (練習ログの「週のまとめ」と同じ火〜月)。
 */
export const ANALYSIS_MEMO_KINDS = ["session-review", "weekly"] as const;
export type AnalysisMemoKind = (typeof ANALYSIS_MEMO_KINDS)[number];

/** 対象の期間の日数 (`subject` の日を含む)。 */
const KIND_DAYS: Record<AnalysisMemoKind, number> = {
  "session-review": 1,
  weekly: 7,
};
const TUESDAY = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isAnalysisMemoKind(v: unknown): v is AnalysisMemoKind {
  return typeof v === "string" && (ANALYSIS_MEMO_KINDS as readonly string[]).includes(v);
}

export type AnalysisMemoPeriod = { from: string; to: string };

/** 対象の期間 (両端の日を含む)。`subject` は `YYYY-MM-DD`。 */
export function analysisMemoPeriod(kind: AnalysisMemoKind, subject: string): AnalysisMemoPeriod {
  const start = Date.parse(`${subject}T00:00:00Z`);
  const end = new Date(start + (KIND_DAYS[kind] - 1) * DAY_MS);
  return { from: subject, to: end.toISOString().slice(0, 10) };
}

/**
 * 保存してある行の期間。知らない種別 (種別を足した版から戻したとき) や形の違う
 * 対象は null (画面は対象の鍵だけを出す)。
 */
export function storedAnalysisMemoPeriod(kind: string, subject: string): AnalysisMemoPeriod | null {
  if (!isAnalysisMemoKind(kind)) return null;
  try {
    return validDate(subject) ? analysisMemoPeriod(kind, subject) : null;
  } catch {
    return null;
  }
}

// ---- 状態 -------------------------------------------------------------------

export const ANALYSIS_MEMO_STATUSES = ["draft", "approved", "archived"] as const;
export type AnalysisMemoStatus = (typeof ANALYSIS_MEMO_STATUSES)[number];

export function isAnalysisMemoStatus(v: unknown): v is AnalysisMemoStatus {
  return typeof v === "string" && (ANALYSIS_MEMO_STATUSES as readonly string[]).includes(v);
}

/** 公開していない理由。却下 / 承認の取り下げ / 新しい版に置き換わった。 */
export type AnalysisMemoArchivedReason = "rejected" | "withdrawn" | "replaced";

// ---- 公開の決め方 -----------------------------------------------------------

/** `app_settings` のキー。値は `auto` / `manual`。 */
export const ANALYSIS_MEMO_APPROVAL_KEY = "analysis_memos_approval";
export const ANALYSIS_MEMO_APPROVALS = ["auto", "manual"] as const;
/** 届いたら自動で公開する / 管理者が承認してから公開する。 */
export type AnalysisMemoApproval = (typeof ANALYSIS_MEMO_APPROVALS)[number];

export function isAnalysisMemoApproval(v: unknown): v is AnalysisMemoApproval {
  return typeof v === "string" && (ANALYSIS_MEMO_APPROVALS as readonly string[]).includes(v);
}

/** 未設定は自動。知らない値は、見せない側 (承認を待つ) に倒す。 */
export function parseAnalysisMemoApproval(raw: string | null): AnalysisMemoApproval {
  const v = (raw ?? "").trim();
  return v === "" || v === "auto" ? "auto" : "manual";
}

/**
 * 自動で公開したメモの `reviewed_by_id`。人の Discord ID と重ならない固定の値。
 * null にしないのは、承認した人を名簿から消したとき (ID を外す) と見分けるため。
 */
export const AUTO_PUBLISH_REVIEWER = "auto";

/**
 * 管理者が完全に消したメモの、題名と要約の値。中身は残さず、対象の日と「消した」ことだけを
 * archived の行として残す (行ごと消すと、同じ対象の送り直しが自動で公開される)。
 *
 * 題名と要約だけでは決めない (送る側が `-` と書ける)。項目が 1 つも無い形は、入力の
 * 確かめも承認も通らないので、消した行にしか無い。
 */
export const ERASED_TEXT = "-";

export function isErasedMemo(row: Record<string, unknown>): boolean {
  return (
    row.status === "archived" &&
    row.title === ERASED_TEXT &&
    row.summary === ERASED_TEXT &&
    Array.isArray(row.findings) &&
    row.findings.length === 0
  );
}

// ---- 新着 -------------------------------------------------------------------

/**
 * まだ一度も「AI の分析」を開いていない人には、この日数以内に公開したものだけを
 * 新着とする (初めて開くまで、過去の分が全部「新着」にならないように)。
 */
export const NEW_MEMO_DAYS = 7;

/** この時刻より後に公開したものが新着。`seenAt` は前に見た分の時刻 (無ければ null)。 */
export function newMemosSince(seenAt: string | null, nowMs: number): string {
  return seenAt ?? new Date(nowMs - NEW_MEMO_DAYS * DAY_MS).toISOString();
}

/** 時刻の書き方 (DB は小数 6 桁) が違っても、ミリ秒で比べる。 */
export function isNewMemo(publishedAt: string | null, since: string | null): boolean {
  return publishedAt !== null && since !== null && Date.parse(publishedAt) > Date.parse(since);
}

// ---- 届いていない日次 -------------------------------------------------------

/**
 * 日次は、送る側が毎朝 (9 時台) に前の晩までのログを読んで送る。この時刻 (JST) より後に
 * 取り込んだログは、次の朝の分になる。
 */
const DAILY_SEND_HOUR = 9;
/** 送る朝の、この時刻 (JST) まで待つ。 */
const DAILY_DUE_HOUR = 12;
/** 知らせるのは、この日数前の練習日まで (日次は遡って送らないので、出し続けない)。 */
export const MISSING_DAILY_DAYS = 7;

function dailyDueMs(importedMs: number): number {
  const at = new Date(importedMs);
  const { y, m, d } = jstYmd(at);
  const sendDay = jstHour(at) < DAILY_SEND_HOUR ? d : d + 1;
  return Date.parse(jstMidnightIso(y, m, sendDay)) + DAILY_DUE_HOUR * 60 * 60 * 1000;
}

/**
 * 日次が届いているはずなのに、まだ届いていない練習日 (新しい順)。
 *
 * `received` は、そのコンテンツに日次が届いたことのある日の全部。公開したかは問わない
 * (承認待ち・却下も「届いた」)。いちばん古い日より前は、日次を始める前なので出さない。
 * 1 件も届いたことが無いコンテンツも同じ (分析を使っていないか、送る対象でない)。
 */
export function missingDailyMemos(input: {
  /** 練習日 → その日のログを初めて取り込んだ時刻 (ms)。 */
  importedMs: ReadonlyMap<string, number>;
  received: readonly string[];
  nowMs: number;
}): string[] {
  const got = new Set(input.received);
  const first = [...got].sort()[0];
  if (first === undefined) return [];
  const oldest = jstYmdString(new Date(input.nowMs - MISSING_DAILY_DAYS * DAY_MS));
  return [...input.importedMs]
    .filter(([day, at]) => day > first && day >= oldest && !got.has(day) && input.nowMs >= dailyDueMs(at))
    .map(([day]) => day)
    .sort()
    .reverse();
}

// ---- 上限 -------------------------------------------------------------------

/**
 * 字数・件数の上限。DB の CHECK はこれより大きい歯止めだけなので、緩めるときは
 * ここだけを直せばよい (schema は変えない)。
 */
export const ANALYSIS_MEMO_LIMITS = {
  title: 100,
  summary: 600,
  findings: 12,
  findingText: 1000,
  countLabel: 60,
  evidence: 20,
  body: 20_000,
  generator: 60,
  reviewNote: 500,
  /** 1 つの連携先が、承認されないまま溜められる下書きの数。 */
  openDrafts: 30,
} as const;

// ---- 中身 -------------------------------------------------------------------

export const ANALYSIS_FINDING_TYPES = ["problem", "progress", "next"] as const;
export type AnalysisFindingType = (typeof ANALYSIS_FINDING_TYPES)[number];
export const ANALYSIS_RELATIONS = ["new", "continuing", "resolved"] as const;
export type AnalysisRelation = (typeof ANALYSIS_RELATIONS)[number];

/**
 * 根拠。`type` は今は `pull` だけ。動画や軽減表を足しても外との約束 (送る形) が
 * 変わらないよう、最初から種類の欄を持つ。
 */
export type AnalysisEvidence = { type: "pull"; reportCode: string; fightId: number };
export type AnalysisCount = { hit: number; of: number; label: string | null };

export type AnalysisFinding = {
  type: AnalysisFindingType;
  text: string;
  count: AnalysisCount | null;
  previousCount: { hit: number; of: number } | null;
  relation: AnalysisRelation | null;
  /** ミス注釈と同じタグ。注釈の集計には混ぜない。 */
  tag: string | null;
  evidence: AnalysisEvidence[];
};

export type AnalysisMemoContent = {
  title: string;
  summary: string;
  findings: AnalysisFinding[];
  body: string | null;
};

export type AnalysisMemoInput = AnalysisMemoContent & {
  category: string;
  kind: AnalysisMemoKind;
  subject: string;
  generator: string;
  dataAsOf: string;
};

// ---- 入力の読み取り ---------------------------------------------------------

type Obj = Record<string, unknown>;

const fail = (message: string): never => {
  throw new ReadApiInputError(message);
};
/** 改行・タブ以外の制御文字。 */
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const LINE_BREAK_RE = /[\t\n]/;
const REPORT_CODE_RE = /^[A-Za-z0-9]{8,64}$/;
/** ISO 8601 の時刻 (時差つき)。時差が無いと、どの地域の時刻か決まらない。 */
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const MAX_COUNT = 1_000_000;

function asObject(v: unknown, name: string, known: readonly string[]): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return fail(`${name} must be an object`);
  const unknown = Object.keys(v).filter((k) => !known.includes(k));
  if (unknown.length > 0) return fail(`${name} has unknown field(s): ${unknown.slice(0, 5).join(", ")}`);
  return v as Obj;
}

/** 前後の空白を落とした文字列。改行は LF にそろえる。 */
function text(v: unknown, name: string, max: number, opts: { multiline: boolean }): string {
  if (typeof v !== "string") return fail(`${name} must be a string`);
  const s = v.replace(/\r\n?/g, "\n").trim();
  if (s === "") return fail(`${name} must not be empty`);
  if (s.length > max) return fail(`${name} must be at most ${max} characters (got ${s.length})`);
  // 片割れだけのサロゲートは DB が受けない (受けた後の 500 ではなく、ここで断る)。
  if (/\p{Surrogate}/u.test(s)) return fail(`${name} must be well-formed Unicode text`);
  if (CONTROL_RE.test(s)) return fail(`${name} must not contain control characters`);
  if (!opts.multiline && LINE_BREAK_RE.test(s)) return fail(`${name} must be a single line`);
  return s;
}

/** 任意の欄。無い・null は null。 */
function optional<T>(v: unknown, read: (v: unknown) => T): T | null {
  return v === undefined || v === null ? null : read(v);
}

function oneOf<T extends string>(v: unknown, name: string, values: readonly T[]): T {
  if (typeof v === "string" && (values as readonly string[]).includes(v)) return v as T;
  return fail(`${name} must be one of: ${values.join(", ")}`);
}

function hitOf(o: Obj, name: string): { hit: number; of: number } {
  const { hit, of } = o;
  if (!Number.isInteger(hit) || !Number.isInteger(of)) return fail(`${name}.hit and ${name}.of must be integers`);
  const [h, n] = [hit as number, of as number];
  if (n < 1 || n > MAX_COUNT || h < 0 || h > n) return fail(`${name} must satisfy 0 <= hit <= of and of >= 1`);
  return { hit: h, of: n };
}

function parseEvidence(v: unknown, name: string): AnalysisEvidence[] {
  if (!Array.isArray(v)) return fail(`${name} must be an array`);
  if (v.length > ANALYSIS_MEMO_LIMITS.evidence) {
    return fail(`${name} must contain at most ${ANALYSIS_MEMO_LIMITS.evidence} entries`);
  }
  const out = new Map<string, AnalysisEvidence>();
  v.forEach((raw, i) => {
    const at = `${name}[${i}]`;
    const o = asObject(raw, at, ["type", "reportCode", "fightId"]);
    if (o.type !== "pull") fail(`${at}.type must be "pull"`);
    if (typeof o.reportCode !== "string" || !REPORT_CODE_RE.test(o.reportCode)) fail(`${at}.reportCode is invalid`);
    if (!Number.isInteger(o.fightId) || (o.fightId as number) < 1) fail(`${at}.fightId must be a positive integer`);
    const e: AnalysisEvidence = {
      type: "pull",
      reportCode: o.reportCode as string,
      fightId: o.fightId as number,
    };
    // 同じ pull の 2 つ目は数えない。
    out.set(`${e.reportCode}:${e.fightId}`, e);
  });
  return [...out.values()];
}

function parseFinding(raw: unknown, i: number): AnalysisFinding {
  const at = `findings[${i}]`;
  const o = asObject(raw, at, ["type", "text", "count", "previousCount", "relation", "tag", "evidence"]);
  const type = oneOf(o.type, `${at}.type`, ANALYSIS_FINDING_TYPES);
  const count = optional(o.count, (v) => {
    const c = asObject(v, `${at}.count`, ["hit", "of", "label"]);
    return {
      ...hitOf(c, `${at}.count`),
      label: optional(c.label, (l) =>
        text(l, `${at}.count.label`, ANALYSIS_MEMO_LIMITS.countLabel, { multiline: false }),
      ),
    };
  });
  const previousCount = optional(o.previousCount, (v) =>
    hitOf(asObject(v, `${at}.previousCount`, ["hit", "of"]), `${at}.previousCount`),
  );
  // 前回の数だけでは、何と比べた数字かが読めない。
  if (previousCount && !count) fail(`${at}.previousCount requires count`);
  const tag = optional(o.tag, (v) => {
    if (!isPullNoteTagId(v) || isDiscardTag(v)) {
      return fail(`${at}.tag is not a known tag (omit it when none fits)`);
    }
    return v as string;
  });
  const evidence = optional(o.evidence, (v) => parseEvidence(v, `${at}.evidence`)) ?? [];
  if (type !== "next" && evidence.length === 0) {
    fail(`${at}.evidence is required for type "${type}"`);
  }
  return {
    type,
    text: text(o.text, `${at}.text`, ANALYSIS_MEMO_LIMITS.findingText, { multiline: true }),
    count,
    previousCount,
    relation: optional(o.relation, (v) => oneOf(v, `${at}.relation`, ANALYSIS_RELATIONS)),
    tag,
    evidence,
  };
}

/**
 * `POST /api/v1/analysis-memos` の本文を読む。読めなければ `ReadApiInputError`。
 * `todayJst` は今日 (JST の `YYYY-MM-DD`)。まだ来ていない日の分析は断る。
 */
export function parseAnalysisMemoInput(payload: unknown, todayJst: string): AnalysisMemoInput {
  const o = asObject(payload, "body", [
    "category", "kind", "subject", "title", "summary", "findings", "body", "generator", "dataAsOf",
  ]);
  const category = text(o.category, "category", 200, { multiline: false });
  const kind = oneOf(o.kind, "kind", ANALYSIS_MEMO_KINDS);
  if (typeof o.subject !== "string" || o.subject === "") fail("subject is required (YYYY-MM-DD)");
  const subject = validDate(o.subject as string, "subject") as string;
  if (subject > todayJst) fail("subject must not be in the future");
  if (kind === "weekly" && new Date(`${subject}T00:00:00Z`).getUTCDay() !== TUESDAY) {
    fail("subject of a weekly memo must be the Tuesday the week starts on");
  }
  if (!Array.isArray(o.findings) || o.findings.length < 1 || o.findings.length > ANALYSIS_MEMO_LIMITS.findings) {
    fail(`findings must contain 1-${ANALYSIS_MEMO_LIMITS.findings} entries`);
  }
  if (typeof o.dataAsOf !== "string" || !DATE_TIME_RE.test(o.dataAsOf) || Number.isNaN(Date.parse(o.dataAsOf))) {
    fail("dataAsOf must be an ISO 8601 date-time with a time zone offset");
  }
  return {
    category,
    kind,
    subject,
    title: text(o.title, "title", ANALYSIS_MEMO_LIMITS.title, { multiline: false }),
    summary: text(o.summary, "summary", ANALYSIS_MEMO_LIMITS.summary, { multiline: true }),
    findings: (o.findings as unknown[]).map(parseFinding),
    body: optional(o.body, (v) => text(v, "body", ANALYSIS_MEMO_LIMITS.body, { multiline: true })),
    generator: text(o.generator, "generator", ANALYSIS_MEMO_LIMITS.generator, { multiline: false }),
    dataAsOf: new Date(Date.parse(o.dataAsOf as string)).toISOString(),
  };
}

/**
 * 同じ内容かを比べるための文字列 (呼ぶ側がハッシュにする)。
 * `dataAsOf` は入れない — 定期タスクの再実行は、中身が同じでも時刻だけが変わる。
 * 欄の順は `parseAnalysisMemoInput` が組んだ順で決まるので、送る側の順に依らない。
 */
export function analysisMemoFingerprint(
  input: AnalysisMemoContent & { generator: string },
): string {
  return JSON.stringify([input.title, input.summary, input.findings, input.body, input.generator]);
}

// ---- 保存した中身の読み取り -------------------------------------------------

/**
 * DB の `findings` (jsonb) を読む。書くのは上の確かめを通った値だけだが、データの
 * 取り込みは中身を見ないので、形の違う行で画面が落ちないようにする。
 */
export function readStoredFindings(raw: unknown): AnalysisFinding[] {
  if (!Array.isArray(raw)) return [];
  const out: AnalysisFinding[] = [];
  raw.forEach((v, i) => {
    try {
      out.push(parseFinding(v, i));
    } catch (e) {
      if (!(e instanceof ReadApiInputError)) throw e;
    }
  });
  return out;
}

// ---- 承認 -------------------------------------------------------------------

/** 承認のとき画面から来る直し。根拠・数・種類は画面から変えられない。 */
export type AnalysisMemoReview = {
  title: string;
  summary: string;
  /** 採用する項目 (保存してある並びの番号) と、直した文。 */
  findings: Array<{ index: number; text: string }>;
  includeBody: boolean;
};

/**
 * 下書きに承認者の直しを当てる。形が違う・項目が 1 つも残らないときは
 * `ReadApiInputError`。`edited` は、AI が送ったものから変わったか。
 */
export function applyAnalysisMemoReview(
  stored: AnalysisMemoContent,
  review: unknown,
): { content: AnalysisMemoContent; edited: boolean } {
  const r = asObject(review, "review", ["title", "summary", "findings", "includeBody"]);
  if (typeof r.includeBody !== "boolean") fail("review.includeBody must be a boolean");
  if (!Array.isArray(r.findings) || r.findings.length === 0) fail("review.findings must not be empty");
  const picked = new Map<number, string>();
  (r.findings as unknown[]).forEach((raw, i) => {
    const f = asObject(raw, `review.findings[${i}]`, ["index", "text"]);
    const index = f.index as number;
    if (!Number.isInteger(index) || !stored.findings[index] || picked.has(index)) {
      fail(`review.findings[${i}].index is invalid`);
    }
    picked.set(
      index,
      text(f.text, `review.findings[${i}].text`, ANALYSIS_MEMO_LIMITS.findingText, { multiline: true }),
    );
  });
  const content: AnalysisMemoContent = {
    title: text(r.title, "title", ANALYSIS_MEMO_LIMITS.title, { multiline: false }),
    summary: text(r.summary, "summary", ANALYSIS_MEMO_LIMITS.summary, { multiline: true }),
    // 並びは AI が送った順のまま。
    findings: stored.findings.flatMap((f, i) =>
      picked.has(i) ? [{ ...f, text: picked.get(i) as string }] : [],
    ),
    body: r.includeBody ? stored.body : null,
  };
  const edited = JSON.stringify(content) !== JSON.stringify({
    title: stored.title,
    summary: stored.summary,
    findings: stored.findings,
    body: stored.body,
  });
  return { content, edited };
}

// ---- 文を探す ---------------------------------------------------------------

/** 文を探すときの入力の長さ (技名は長くても 30 字ほど)。 */
export const ANALYSIS_MEMO_QUERY_MAX = 60;

/**
 * `query` (技名など) が出てくるか。出てくる項目だけを `findings` で返す。題名・
 * 要約・長文にだけ出てくるときは空で、どこにも無ければ null。
 * 全角と半角・大文字と小文字の違いはそろえてから比べる (名前の確かめと同じ)。
 */
export function searchAnalysisMemo(
  content: AnalysisMemoContent,
  query: string,
): { findings: AnalysisFinding[]; bodyOnly: boolean } | null {
  const needle = foldText(query);
  if (needle === "") return null;
  const has = (s: string) => foldText(s).includes(needle);
  const findings = content.findings.filter((f) => has(f.text) || has(f.count?.label ?? ""));
  const inHead = has(content.title) || has(content.summary);
  if (findings.length === 0 && !inHead && !has(content.body ?? "")) return null;
  return { findings, bodyOnly: findings.length === 0 && !inHead };
}

// ---- 名前の警告 -------------------------------------------------------------

/** 名前を探す対象の文を 1 本につなぐ。 */
export function analysisMemoText(content: AnalysisMemoContent): string {
  return [
    content.title,
    content.summary,
    ...content.findings.flatMap((f) => [f.text, f.count?.label ?? ""]),
    content.body ?? "",
  ].join("\n");
}

/**
 * 文に含まれるメンバーの名前。分析はジョブ名までで、プレイヤー名を書かない決まり
 * だが、機械では確かめ切れない (呼び名・一部だけの名前)。承認する人への注意に使う。
 * 1 文字の名前は、ふつうの文にも当たるので見ない (`isCheckableName`)。
 * 全角と半角・大文字と小文字・見えない文字の違いはそろえてから比べる。
 * `extra` は、中身のほかにメンバーに見せる文 (出力元の名前)。
 */
export function memberNamesIn(content: AnalysisMemoContent, names: readonly string[], extra = ""): string[] {
  const haystack = foldText(`${analysisMemoText(content)}\n${extra}`);
  const out = new Set<string>();
  for (const name of names) {
    if (isCheckableName(name) && haystack.includes(foldText(name))) out.add(name.trim());
  }
  return [...out];
}

/** 全角と半角・大文字と小文字・見えない文字の違いをそろえる。 */
function foldText(s: string): string {
  return s.normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase().trim();
}

/** 文の中から探せる名前か (2 文字以上)。 */
export function isCheckableName(name: string): boolean {
  return foldText(name).length >= 2;
}

// ---- 同じ期間の数字 ---------------------------------------------------------

/** メモの横に並べる、ポータルの側で数えた数字。 */
export type AnalysisMemoStats = {
  days: number;
  pulls: number;
  kills: number;
  /** フェーズ番号 → そのフェーズ以上に到達した pull の数 (番号の順)。 */
  phaseReach: Array<{ phase: number; pulls: number }>;
};

/** 日ごとの集計 (`listPracticeSessions`) を期間で足す。 */
export function sumAnalysisMemoStats(
  sessions: ReadonlyArray<{
    pulls: number;
    kills: number;
    phaseReachCounts: Record<string, number>;
  }>,
): AnalysisMemoStats {
  const reach = new Map<number, number>();
  let pulls = 0;
  let kills = 0;
  for (const s of sessions) {
    pulls += s.pulls;
    kills += s.kills;
    for (const [phase, n] of Object.entries(s.phaseReachCounts)) {
      reach.set(Number(phase), (reach.get(Number(phase)) ?? 0) + n);
    }
  }
  return {
    days: sessions.length,
    pulls,
    kills,
    phaseReach: [...reach.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([phase, n]) => ({ phase, pulls: n })),
  };
}

export type EvidenceGroup = {
  key: string;
  /** 練習日 (`YYYY-MM-DD`)。分からなければ null。 */
  date: string | null;
  /** 同じ日のログが 2 本以上あるときだけ、何本目か (1 から)。 */
  nth: number | null;
  pulls: AnalysisEvidence[];
};

/**
 * 根拠の pull を、ログと練習日ごとにまとめる。古い日から、日の中は番号順に並べ、日付の
 * 分からないものは最後。pull の番号はログの中でしか決まらないので、同じ日の別のログも分ける。
 */
export function groupEvidence(
  evidence: readonly AnalysisEvidence[],
  dateOf: (e: AnalysisEvidence) => string | null,
): EvidenceGroup[] {
  const groups = new Map<string, EvidenceGroup>();
  for (const e of evidence) {
    const date = dateOf(e);
    const key = `${date ?? ""}|${e.reportCode}`;
    const group = groups.get(key);
    if (group) group.pulls.push(e);
    else groups.set(key, { key, date, nth: null, pulls: [e] });
  }
  const sorted = [...groups.values()].sort((a, b) =>
    (a.date ?? "9999").localeCompare(b.date ?? "9999"),
  );
  return sorted.map((g) => {
    const same = sorted.filter((x) => x.date === g.date);
    return {
      ...g,
      nth: same.length > 1 ? same.indexOf(g) + 1 : null,
      pulls: [...g.pulls].sort((a, b) => a.fightId - b.fightId),
    };
  });
}

/** 「何回中何回」の割合 (%、四捨五入)。 */
export function countPercent(c: { hit: number; of: number }): number {
  return Math.round((c.hit / c.of) * 100);
}
