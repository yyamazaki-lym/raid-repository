/**
 * 本番の依存の advisory の見張り (2026-10-21)。週 1 回 GitHub Actions で動かす
 * (.github/workflows/advisory-watch.yml)。手元では `GITHUB_TOKEN=$(gh auth token) node scripts/advisory-watch.mjs`。
 *
 * ## なぜ npm audit だけでは足りないか
 *
 * npm audit と Dependabot は GitHub の全体の advisory DB を見る。2026-10-14 公開の
 * Next.js / React の advisory と 10-15 公開の undici の advisory は、パッケージの
 * リポジトリでは公開済みなのに、10-21 の時点でも全体の DB には入っておらず、
 * npm audit は 0 件のままだった (会社側の共有知識の「制約」に記録)。
 *
 * ## 何を見るか
 *
 * package.json の本番の依存 (dependencies) と EXTRA_PACKAGES の、package-lock の版について:
 *   1. 全体の DB: `GET /advisories?ecosystem=npm&affects=<pkg>@<版>` で当たったもの → 対象
 *   2. パッケージのリポジトリの advisory (repository は npm の registry から引く):
 *      直近 RECENT_DAYS 日に公開され、全体の DB にまだ無いものだけを、範囲の文字列で
 *      照合する (`advisory-range.mjs`)。当たれば対象、解釈できなければ要確認
 *   3. Node の security release: NODE_MAJOR 系列 (package.json の engines.node) で、前回の
 *      定期の実行より後に出たもの (前回が分からなければ NODE_NOTICE_DAYS 日以内)
 *      (本番の Node は Vercel が入れるので、runtime logs の `[runtime] node` で確かめる合図)
 *
 * 1 件でもあれば exit 1 (scheduled の workflow が失敗し、GitHub がメールで知らせる)。
 * 結果は `$GITHUB_STEP_SUMMARY` にも書く。
 *
 * ## 確かめられなかったものを緑にしない (2026-12-09 精査 RJ-9)
 *
 * 相手 (GitHub・npm の registry・nodejs.org) への問い合わせは、通信の失敗・5xx・429 なら
 * RETRY_WAITS_MS の間を空けて取り直す。それでも取れなかった依存は「未確認」として数え、
 * exit 1 にする。前は registry の失敗をメモに落として緑で終えていたので、その依存の
 * リポジトリの advisory を見ないまま「対象なし」と出ていた。1 つ取れなくても残りは見る
 * (途中で止まると、Node の知らせまで届かない)。
 *
 * 引数: `--as next=16.3.8,undici=8.10.2` で使っている版を差し替える (検知できるかの確かめ用)。
 * workflow の手動の実行では入力 `simulate` が環境変数 `ADVISORY_SIMULATE` で同じ形で届く。
 */
import { appendFileSync, readFileSync } from "node:fs";
import { githubRepoOf, isAffected } from "./advisory-range.mjs";

/** dependencies に無いが本番に載る依存 (next の画像最適化が使う)。 */
const EXTRA_PACKAGES = ["sharp"];
/** リポジトリの advisory をこの日数より前に公開されたものまで見る (全体の DB に入るまでの遅れの窓)。 */
const RECENT_DAYS = 120;
/**
 * Node の security release を知らせる日数の下限 (週 1 回 + 1 日の余裕)。前回の定期の実行が
 * 分かるときは、そこから今までの長さに広げる (`nodeNoticeWindow`)。定期の実行は GitHub の
 * 都合で飛ぶことがあり、8 日に固定していると、飛んだ週に出た release を誰にも知らせない。
 */
const NODE_NOTICE_DAYS = 8;
/** 広げる上限 (長く止まっていたあとの 1 回目で、古い release を並べすぎない)。 */
const NODE_NOTICE_MAX_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 取り直しの前に待つ時間 (ms)。確かめのときは `ADVISORY_RETRY_WAIT_MS=0` で詰める。 */
const RETRY_WAITS_MS = [1000, 3000].map((ms) =>
  process.env.ADVISORY_RETRY_WAIT_MS === undefined ? ms : Number(process.env.ADVISORY_RETRY_WAIT_MS) || 0,
);

const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "";
if (!token) {
  console.error("GITHUB_TOKEN (または GH_TOKEN) が要ります");
  process.exit(2);
}

/**
 * `--as a=1.2.3,b=4.5.6` (または環境変数 `ADVISORY_SIMULATE`) を { a: "1.2.3", b: "4.5.6" } に。
 * 形が違えば止める (手動の実行の入力をそのまま信じない)。
 */
function parseOverrides(argv) {
  const i = argv.indexOf("--as");
  const raw = (i >= 0 ? argv[i + 1] : process.env.ADVISORY_SIMULATE)?.trim();
  if (!raw) return {};
  const pairs = raw.split(",").map((pair) => pair.trim());
  const bad = pairs.filter((pair) => !/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+=\d+\.\d+\.\d+$/i.test(pair));
  if (bad.length > 0) {
    console.error(`版の差し替えの形が違います (名前=x.y.z をカンマ区切り): ${bad.join(", ")}`);
    process.exit(2);
  }
  return Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.lastIndexOf("=");
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
}

/**
 * JSON を取る。`missingStatuses` の状態コードは「無い」として `{ status, body: null }` を返す
 * (それ以外の失敗は投げる)。回数の上限に当たった 403 は、無いことにせず投げる。
 *
 * 通信の失敗・5xx・429 は一時的なことが多いので、RETRY_WAITS_MS の回数だけ取り直す。
 * 4xx (上の 2 つ以外) は取り直しても変わらないので、すぐ投げる。
 */
async function getJson(url, { github = false, missingStatuses = [] } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_WAITS_MS[attempt - 1]));
    let res;
    try {
      res = await fetch(url, {
        headers: github
          ? {
              Accept: "application/vnd.github+json",
              Authorization: `Bearer ${token}`,
              "X-GitHub-Api-Version": "2022-11-28",
              "User-Agent": "raid-repository-advisory-watch",
            }
          : { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      lastError = new Error(`${url} → ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const rateLimited = res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0";
    if (missingStatuses.includes(res.status) && !rateLimited) {
      return { status: res.status, body: null, link: null };
    }
    if (res.ok) return { status: res.status, body: await res.json(), link: res.headers.get("link") };
    lastError = new Error(`${url} → HTTP ${res.status}${rateLimited ? " (rate limit)" : ""}`);
    if (res.status < 500 && res.status !== 429) break;
  }
  throw lastError;
}

const nextLink = (link) => /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1] ?? null;

// ---- 使っている依存と版 ----
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const lock = JSON.parse(readFileSync("package-lock.json", "utf8")).packages ?? {};
/** 見る Node の系列。package.json の engines.node ("24.x") と同じ系列を見る (ずれを作らない)。 */
const NODE_MAJOR = process.env.NODE_MAJOR ?? /^(\d+)/.exec(pkg.engines?.node ?? "")?.[1] ?? "24";
const overrides = parseOverrides(process.argv.slice(2));
const names = [...new Set([...Object.keys(pkg.dependencies ?? {}), ...EXTRA_PACKAGES])];
const deps = names
  .map((name) => ({ name, version: overrides[name] ?? lock[`node_modules/${name}`]?.version }))
  .filter((d) => d.version);

/** @type {{kind: "対象" | "要確認" | "未確認" | "Node", pkg?: string, version?: string, id: string, severity?: string, summary: string, url: string, source: string, patched?: string}[]} */
const findings = [];
const notes = [];
/** 取り直しても確かめられなかったものを、緑にせず「未確認」として数える。 */
const unchecked = (what, e, { pkg: name, version, url = "" } = {}) => {
  findings.push({
    kind: "未確認",
    pkg: name,
    version,
    id: "-",
    summary: `${what} (${e instanceof Error ? e.message : String(e)})。相手の一時的な不調なら、実行をやり直す`,
    url,
    source: "問い合わせの失敗",
  });
};

// ---- 1. 全体の DB ----
for (const d of deps) {
  const url = `https://api.github.com/advisories?ecosystem=npm&affects=${encodeURIComponent(`${d.name}@${d.version}`)}&per_page=100`;
  let body;
  try {
    ({ body } = await getJson(url, { github: true }));
  } catch (e) {
    unchecked("全体の DB を引けなかった", e, { pkg: d.name, version: d.version });
    continue;
  }
  for (const a of body) {
    const vuln = (a.vulnerabilities ?? []).find((v) => v.package?.name === d.name);
    findings.push({
      kind: "対象",
      pkg: d.name,
      version: d.version,
      id: a.ghsa_id,
      severity: a.severity,
      summary: a.summary,
      url: a.html_url,
      source: "全体の DB",
      patched: vuln?.first_patched_version ?? "",
    });
  }
}
const knownIds = new Set(findings.map((f) => f.id));

// ---- 2. パッケージのリポジトリの advisory ----
const reposToDeps = new Map();
for (const d of deps) {
  let meta;
  try {
    ({ body: meta } = await getJson(`https://registry.npmjs.org/${d.name.replace("/", "%2F")}/${d.version}`));
  } catch (e) {
    // リポジトリが分からないと、全体の DB に入る前の advisory を見られない。メモに落として
    // 緑で終えると「見ていない」が「対象なし」に見える (RJ-9)。
    unchecked("registry から repository を取れず、リポジトリの advisory を見ていない", e, {
      pkg: d.name,
      version: d.version,
    });
    continue;
  }
  const repo = githubRepoOf(meta.repository);
  if (!repo) {
    notes.push(`${d.name}: repository が GitHub ではないか書かれていない (全体の DB だけで見る)`);
    continue;
  }
  if (!reposToDeps.has(repo)) reposToDeps.set(repo, []);
  reposToDeps.get(repo).push(d);
}

const cutoff = Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000;
const inGlobalDb = new Map();
for (const [repo, repoDeps] of reposToDeps) {
  let url = `https://api.github.com/repos/${repo}/security-advisories?state=published&sort=published&direction=desc&per_page=100`;
  const recent = [];
  const depNames = repoDeps.map((d) => d.name).join(", ");
  try {
    while (url) {
      const res = await getJson(url, { github: true, missingStatuses: [404] });
      if (res.status === 404) {
        notes.push(`${repo}: リポジトリの advisory を引けなかった (404)`);
        break;
      }
      const page = res.body;
      recent.push(...page.filter((a) => Date.parse(a.published_at) >= cutoff));
      const reachedOld = page.some((a) => Date.parse(a.published_at) < cutoff);
      url = reachedOld ? null : nextLink(res.link);
    }
  } catch (e) {
    unchecked(`リポジトリ ${repo} の advisory を引けなかった`, e, { pkg: depNames });
    continue;
  }
  for (const a of recent) {
    if (knownIds.has(a.ghsa_id)) continue;
    if (!inGlobalDb.has(a.ghsa_id)) {
      // 全体の DB に未掲載の advisory は、手元のトークンでは 404、Actions の GITHUB_TOKEN
      // では 403 が返る (2026-10-22 に実測)。どちらも「全体の DB で確かめられない」として、
      // 下の範囲の照合に回す (見落とさない側)。確かめられなかったときも、同じ側に倒す。
      try {
        const g = await getJson(`https://api.github.com/advisories/${a.ghsa_id}`, {
          github: true,
          missingStatuses: [403, 404],
        });
        inGlobalDb.set(a.ghsa_id, g.body !== null);
      } catch {
        inGlobalDb.set(a.ghsa_id, false);
      }
    }
    // 全体の DB に入っていれば、1. の `affects` の答え (範囲が整っている) に任せる
    if (inGlobalDb.get(a.ghsa_id)) continue;
    for (const d of repoDeps) {
      const repoName = repo.split("/")[1];
      const entries = (a.vulnerabilities ?? []).filter((v) => {
        const n = v.package?.name ?? "";
        return n === d.name || n === repo || n === repoName;
      });
      for (const v of entries) {
        const result = isAffected(v.vulnerable_version_range, d.version, v.patched_versions);
        if (result === false) continue;
        findings.push({
          kind: result === true ? "対象" : "要確認",
          pkg: d.name,
          version: d.version,
          id: a.ghsa_id,
          severity: a.severity,
          summary: a.summary,
          url: a.html_url,
          source: `リポジトリ ${repo} (全体の DB に未掲載・範囲 ${JSON.stringify(v.vulnerable_version_range)})`,
          patched: v.patched_versions ?? "",
        });
        break;
      }
    }
  }
}

// ---- 3. Node の security release ----
// PR のとき (NODE_NOTICE=off) は出さない。PR の中身と関係なく 8 日間 PR が赤くなるため。
/**
 * Node の知らせの窓 (何日前まで見るか)。前回の定期の実行 (この workflow の schedule で、
 * 最後まで走ったもの) から今までの長さ + 1 日。前回が分からなければ NODE_NOTICE_DAYS。
 * workflow に `actions: read` が要る (無ければ 403 → 下限の日数で見る)。
 */
async function nodeNoticeWindow() {
  const floor = { days: NODE_NOTICE_DAYS, basis: `直近 ${NODE_NOTICE_DAYS} 日` };
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) return floor;
  let runs;
  try {
    const res = await getJson(
      `https://api.github.com/repos/${repo}/actions/workflows/advisory-watch.yml/runs?event=schedule&status=completed&per_page=10`,
      { github: true, missingStatuses: [403, 404] },
    );
    runs = res.body?.workflow_runs;
  } catch {
    runs = null;
  }
  if (!Array.isArray(runs)) {
    notes.push(`前回の定期の実行を引けなかったので、Node の知らせは直近 ${NODE_NOTICE_DAYS} 日で見た`);
    return floor;
  }
  // 途中で止められた実行 (cancelled・timed_out) は、Node の知らせまで届いていないので数えない。
  const prev = runs.find(
    (r) => String(r.id) !== process.env.GITHUB_RUN_ID && (r.conclusion === "success" || r.conclusion === "failure"),
  );
  const prevAt = Date.parse(prev?.created_at ?? "");
  if (!Number.isFinite(prevAt)) return floor;
  const days = Math.min(NODE_NOTICE_MAX_DAYS, Math.max(NODE_NOTICE_DAYS, Math.ceil((Date.now() - prevAt) / DAY_MS) + 1));
  return { days, basis: `前回の定期の実行 (${prev.created_at.slice(0, 10)}) から ${days} 日` };
}

if (process.env.NODE_NOTICE !== "off") {
  const window = await nodeNoticeWindow();
  if (window.days > NODE_NOTICE_DAYS) notes.push(`Node の知らせの窓を広げた: ${window.basis}`);
  try {
    const { body: releases } = await getJson("https://nodejs.org/dist/index.json");
    const since = Date.now() - window.days * DAY_MS;
    for (const r of releases) {
      if (!r.version.startsWith(`v${NODE_MAJOR}.`) || !r.security) continue;
      if (Date.parse(r.date) < since) continue;
      findings.push({
        kind: "Node",
        id: r.version,
        summary: `Node ${r.version} (${r.date}) が security release。本番の Node は Vercel が入れるので、本番・デモを開いた後の runtime logs の \`[runtime] node\` の版を確かめる`,
        url: "https://nodejs.org/en/blog/vulnerability",
        source: "nodejs.org/dist/index.json",
      });
    }
  } catch (e) {
    unchecked(`Node ${NODE_MAJOR} 系の security release を確かめられなかった`, e, {
      url: "https://nodejs.org/en/blog/vulnerability",
    });
  }
}

// ---- 出力 ----
const lines = [];
lines.push(`# 依存の advisory の見張り (${new Date().toISOString().slice(0, 10)})`, "");
lines.push(`見た依存: ${deps.map((d) => `${d.name}@${d.version}`).join(", ")}`, "");
if (Object.keys(overrides).length > 0) lines.push(`⚠ 版を差し替えて実行: ${JSON.stringify(overrides)}`, "");
if (findings.length === 0) {
  lines.push("対象・要確認はありません。");
} else {
  lines.push("| 種別 | 依存 | advisory | 重大度 | 修正版 | 出どころ |", "|---|---|---|---|---|---|");
  for (const f of findings) {
    const dep = f.pkg ? (f.version ? `${f.pkg}@${f.version}` : f.pkg) : "Node";
    const id = f.url ? `[${f.id}](${f.url})` : f.id;
    lines.push(
      `| ${f.kind} | ${dep} | ${id} ${f.summary.replace(/\|/g, "\\|")} | ${f.severity ?? "-"} | ${f.patched || "-"} | ${f.source} |`,
    );
  }
}
if (notes.length > 0) {
  lines.push("", "## メモ", ...notes.map((n) => `- ${n}`));
}
const out = lines.join("\n");
console.log(out);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out}\n`);

if (findings.length > 0) {
  const count = (kind) => findings.filter((f) => f.kind === kind).length;
  console.error(`\n${findings.length} 件 (対象 ${count("対象")}・要確認 ${count("要確認")}・未確認 ${count("未確認")}・Node ${count("Node")})`);
  process.exit(1);
}
