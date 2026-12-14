/**
 * 画面のエラーの記録 (2026-12-14、純モジュール)。
 *
 * ## なぜ足したか
 *
 * 2026-12-10 に公開デモの動画のページで、エラー画面 (React #185 = 更新の
 * 繰り返しが上限超え) が 1 回出た。エラー画面 (`(portal)/error.tsx`) は
 * ブラウザのコンソールに書くだけだったので、見た人のコンソールを開いて
 * いない限り、どこで起きたかが残らない。再現もしなかった。
 *
 * エラー画面が出たら、その内容をサーバーへ 1 回送って残す。残すのは
 * 「どのページで・何を・どの版の画面が・どの順にページを渡ってきて」。
 *
 * ## 残すもの・残さないもの
 *
 * - 残す: メッセージ・スタック・digest・ページのパス・直前のページの移動
 *   (パスだけ)・画面の版 (`deploymentId`)・ブラウザの種類
 * - 残さない: 誰が見ていたか (Discord ID・IP)・URL のクエリとハッシュ
 *   (パスだけにする)・入力していた内容
 *
 * 保存先は Upstash の 1 本のリスト (`server/client-error-log.ts`)。新しい順に
 * `CLIENT_ERROR_LOG_MAX` 件・`CLIENT_ERROR_TTL_SECONDS` で消える。DB の表は
 * 足していない。
 *
 * `@/` を import しない (`scripts/check-client-error-report.mjs` が tsc で動かす)。
 */

/** 残す件数 (新しい順)。 */
export const CLIENT_ERROR_LOG_MAX = 30;
/** 最後の記録から、この秒数で全部消える。 */
export const CLIENT_ERROR_TTL_SECONDS = 30 * 24 * 60 * 60;
/** 受け取る本文の上限 (バイト)。 */
export const CLIENT_ERROR_BODY_MAX_BYTES = 16_384;
/** 直前のページの移動を何件まで持つか。 */
export const CLIENT_ERROR_TRAIL_MAX = 8;
/** 1 回のページの読み込みで送る回数の上限 (同じエラーの繰り返しで埋めない)。 */
export const CLIENT_ERROR_SEND_MAX_PER_LOAD = 5;

/** 項目ごとの長さの上限 (文字)。 */
export const CLIENT_ERROR_LIMITS = {
  message: 500,
  stack: 4000,
  digest: 100,
  path: 300,
  build: 64,
  userAgent: 300,
  trailItem: 320,
} as const;

/** メッセージを持たない値が投げられたときに残す語 (調べる人向けの記録なので英語)。 */
const NO_MESSAGE = "(no message)";

/** ブラウザが送る形。 */
export type ClientErrorReport = {
  message: string;
  stack: string | null;
  digest: string | null;
  /** エラー画面が出たページ (パスだけ)。 */
  path: string;
  /** 直前のページの移動 (古い順。`push /category/x` の形)。 */
  trail: string[];
  /** 画面の版 (`next.config.ts` の `deploymentId`。無い環境は null)。 */
  build: string | null;
  userAgent: string | null;
};

/** 保存する形 (サーバーが時刻と自分の版を足す)。 */
export type ClientErrorEntry = ClientErrorReport & {
  /** 受け取った時刻 (ISO)。 */
  at: string;
  /** 受け取ったサーバーの版。`build` と違えば、配信の切り替わりの途中。 */
  serverBuild: string | null;
};

/** 制御文字を落とす。`keepNewlines` のときは改行とタブだけ残す (スタック用)。 */
function cleanText(raw: string, keepNewlines: boolean): string {
  let out = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x09) {
      out += keepNewlines ? ch : " ";
      continue;
    }
    if (code < 0x20 || code === 0x7f) continue;
    out += ch;
  }
  return out;
}

function clamp(raw: unknown, max: number, keepNewlines = false): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = cleanText(raw, keepNewlines);
  const text = keepNewlines ? cleaned.trim() : cleaned.replace(/ +/g, " ").trim();
  if (text === "") return null;
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

/**
 * URL からパスだけを取り出す (クエリ・ハッシュ・オリジンを落とす)。
 * クエリには検索語や一時的な値が入り得るので、残さない。
 */
export function pathOnly(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let s = cleanText(raw, false).trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(s);
  if (scheme) s = s.slice(scheme[0].length);
  const cut = s.search(/[?#]/);
  if (cut >= 0) s = s.slice(0, cut);
  if (s === "") return "/";
  if (!s.startsWith("/")) s = "/" + s;
  return s.length > CLIENT_ERROR_LIMITS.path
    ? s.slice(0, CLIENT_ERROR_LIMITS.path - 1) + "…"
    : s;
}

/** 移動の 1 件を `push /path` の形にする。種類は英字だけ受ける。 */
export function trailItem(url: unknown, kind: unknown): string {
  const k = typeof kind === "string" && /^[a-z]{1,12}$/.test(kind) ? kind : "nav";
  const item = `${k} ${pathOnly(url)}`;
  return item.length > CLIENT_ERROR_LIMITS.trailItem
    ? item.slice(0, CLIENT_ERROR_LIMITS.trailItem - 1) + "…"
    : item;
}

/**
 * 投げられた値から、送る形を作る (ブラウザ側)。`Error` でない値が投げられる
 * こともある (Next の docs: Client Component で投げた値はそのまま届く)。
 */
export function buildClientErrorReport(
  error: unknown,
  ctx: {
    path: unknown;
    trail: readonly string[];
    build: unknown;
    userAgent: unknown;
  },
): ClientErrorReport {
  const isObj = typeof error === "object" && error !== null;
  const rec = (isObj ? error : {}) as Record<string, unknown>;
  const name = typeof rec.name === "string" && rec.name !== "Error" ? rec.name : "";
  const rawMessage =
    typeof rec.message === "string" && rec.message !== ""
      ? rec.message
      : typeof error === "string"
        ? error
        : isObj
          ? NO_MESSAGE
          : String(error);
  const message =
    clamp(name ? `${name}: ${rawMessage}` : rawMessage, CLIENT_ERROR_LIMITS.message) ?? NO_MESSAGE;
  return {
    message,
    stack: clamp(rec.stack, CLIENT_ERROR_LIMITS.stack, true),
    digest: clamp(rec.digest, CLIENT_ERROR_LIMITS.digest),
    path: pathOnly(ctx.path),
    trail: ctx.trail.slice(-CLIENT_ERROR_TRAIL_MAX),
    build: clamp(ctx.build, CLIENT_ERROR_LIMITS.build),
    userAgent: clamp(ctx.userAgent, CLIENT_ERROR_LIMITS.userAgent),
  };
}

/**
 * 受け取った本文を確かめて、残す形にそろえる (サーバー側)。形が違えば null。
 * 外から来た値なので、型・長さ・件数を全部ここで決め直す。
 */
export function sanitizeClientErrorReport(input: unknown): ClientErrorReport | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const rec = input as Record<string, unknown>;
  const message = clamp(rec.message, CLIENT_ERROR_LIMITS.message);
  if (message === null) return null;
  const trailIn = Array.isArray(rec.trail) ? rec.trail : [];
  const trail: string[] = [];
  for (const t of trailIn.slice(-CLIENT_ERROR_TRAIL_MAX)) {
    if (typeof t !== "string") continue;
    const sp = t.indexOf(" ");
    // ブラウザ側と同じ形 (`種類 パス`) に作り直す。パスのクエリもここで落ちる。
    trail.push(sp > 0 ? trailItem(t.slice(sp + 1), t.slice(0, sp)) : trailItem(t, "nav"));
  }
  return {
    message,
    stack: clamp(rec.stack, CLIENT_ERROR_LIMITS.stack, true),
    digest: clamp(rec.digest, CLIENT_ERROR_LIMITS.digest),
    path: pathOnly(rec.path),
    trail,
    build: clamp(rec.build, CLIENT_ERROR_LIMITS.build),
    userAgent: clamp(rec.userAgent, CLIENT_ERROR_LIMITS.userAgent),
  };
}

/** 保存した値 (文字列かオブジェクト) を読む。壊れた行は飛ばす。 */
export function parseClientErrorEntries(raws: readonly unknown[]): ClientErrorEntry[] {
  const out: ClientErrorEntry[] = [];
  for (const raw of raws) {
    let v: unknown = raw;
    if (typeof raw === "string") {
      try {
        v = JSON.parse(raw);
      } catch {
        continue;
      }
    }
    const report = sanitizeClientErrorReport(v);
    if (!report) continue;
    const rec = v as Record<string, unknown>;
    if (typeof rec.at !== "string" || !Number.isFinite(Date.parse(rec.at))) continue;
    out.push({
      ...report,
      at: rec.at,
      serverBuild: clamp(rec.serverBuild, CLIENT_ERROR_LIMITS.build),
    });
  }
  return out;
}

/** 画面の版と、受け取ったサーバーの版が違う (= 配信の切り替わりの途中だった)。 */
export function isBuildSkewed(entry: Pick<ClientErrorEntry, "build" | "serverBuild">): boolean {
  return entry.build !== null && entry.serverBuild !== null && entry.build !== entry.serverBuild;
}

/** 貼り付け用のテキスト (調べる人に渡す形)。 */
export function formatClientErrorEntries(entries: readonly ClientErrorEntry[]): string {
  return entries
    .map((e) =>
      [
        `at: ${e.at}`,
        `path: ${e.path}`,
        `message: ${e.message}`,
        `digest: ${e.digest ?? "-"}`,
        `build: ${e.build ?? "-"} / server: ${e.serverBuild ?? "-"}`,
        `trail: ${e.trail.length > 0 ? e.trail.join(" → ") : "-"}`,
        `userAgent: ${e.userAgent ?? "-"}`,
        "stack:",
        e.stack ?? "-",
      ].join("\n"),
    )
    .join("\n\n----\n\n");
}
