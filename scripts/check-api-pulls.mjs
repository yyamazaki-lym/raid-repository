/**
 * 外部連携の pull ごとの読み取り (`listPulls`、2026-12-22) を、偽の DB につないで
 * 実際に動かす検証。
 * 実行: `node scripts/check-api-pulls.mjs`
 *
 * `scripts/check-muse-integration.mjs` は、口の **書き方** (GET だけ・認可を通る)
 * を固定している。ここでは `src/lib/server/read-api.ts` の実物を動かして、
 * **返す中身** を固定する。API キーの発行は共有の DB への書き込みになるので、
 * 本物の口は叩かずに確かめる。
 *
 *   1. pull 1 本の形 (時刻・残り HP の直し・死亡の並べ直し・フェーズ・ワイプ原因)
 *   2. 絞り込み (コンテンツ・1 日・範囲) と並び・ページ送り
 *   3. チーム共有の注釈だけを付ける (個人の注釈・ID を返さない) / 「数えない」の印
 *      / 注釈を読む範囲 (read:docs) が無いキーには、注釈の表を読まず null で返す
 *   4. 別のログと同じ pull の印 (相手がページの外にあっても付く)
 *   5. 注釈が 1000 行を超えても読み切る / 上限まで読んだら印を立てる
 *   6. 読み取りの失敗 (同じ pull の判定だけ失敗したら、印なしで返す)
 *   7. 対照: 帰属で絞らない写し・ページを送らない写しでは、結果が変わる
 *      (この検査が、そこが壊れたら赤くなることの確かめ)
 *   8. 集計の口 (`listPracticeSessions` / `getProgressSummary`) が、別のログと
 *      同じ pull を 1 本に数える (2026-12-22。pull ごとの読み取りの印と同じ数え方)。
 *      同じ pull を除かない写しでは 2 重になることも、同じ検査の中で見る
 *   9. 集計の口が、pull が 1000 本を超えても絞り込みに当たる分を全部読む
 *      (2026-12-22。前は新しい 1000 本だけを数え、古い日が落ちていた)。
 *      1 ページだけ読む写しでは古い日が落ち、並びを練習日だけにした写しでは
 *      ページの境目の日の中身が欠けることも、同じ検査の中で見る
 *  10. 進捗サマリーが、200 日を超える練習日・1000 本を超える直近 10 回・100 倍で
 *      入っている残り HP でも、欠けた数字や逆の順位を返さない (2026-12-23)
 *  11. 集計の口が、同じレポートに混ざった別のコンテンツの pull を画面と同じ決め方で
 *      除く (2026-12-23)。pull ごとの読み取りは行を残して `otherContent` の印を付ける。
 *      除かない写し・外す前に同じ pull を決める写しで結果が変わることも見る
 *
 * 偽の DB は PostgREST と同じく、絞り・並べ・`range()` の範囲を **1 回 1000 行
 * まで** 返す。**選んだ列に関係なく行の全部の列を返す** (列の選び方に頼らず、
 * 返す形の組み立てで ID を落としていることを確かめるため)。
 *
 * .ts は typescript の transpileModule で一時ディレクトリへ JS にして import する
 * (依存追加なし)。`read-api.ts` から import をたどり、DB のクライアントと、
 * この検査で使わない外への読み取り (シート) だけを偽物に差し替える。
 *
 * 認可・ロール限定のコンテンツ・入力の誤り・ページの終わりは `check-api-access.mjs`。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`);
  }
}
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/** PostgREST の既定の 1 回の行数 (Supabase の Max rows の既定)。 */
const DB_MAX_ROWS = 1000;

const READ_API = "src/lib/server/read-api.ts";
/** read-api.ts が import してよいもの。増えたら、ここで差し替えるか実物かを決める。 */
const EXPECTED_IMPORTS = [
  "server-only",
  "@/lib/supabase/server",
  "./api-content-scope",
  "./api-error-text",
  "./read-api-rows",
  "./sheet-table",
  "@/lib/fetch-all-pages",
  "@/lib/read-api-input",
  "@/lib/supabase/fflogs-fights",
  "@/lib/content-model",
  "@/lib/fflogs-duplicate-pulls",
  "@/lib/fflogs-fight-detail",
  "@/lib/fflogs-progress",
  "@/lib/fflogs-phase",
  "@/lib/fflogs-url",
  "@/lib/logs/pull-note-tags",
];
/**
 * import をたどって届くファイルの全部。認証・キャッシュ・外への通信を持つ
 * モジュールが増えたら、ここで赤くなる (気付かずに本物を読みに行かない)。
 */
const EXPECTED_CLOSURE = [
  "src/lib/app-timezone.ts",
  "src/lib/category-visibility.ts",
  "src/lib/content-groups.ts",
  "src/lib/content-model.ts",
  "src/lib/discord-text.ts",
  "src/lib/fetch-all-pages.ts",
  "src/lib/fflogs-duplicate-pulls.ts",
  "src/lib/fflogs-fight-detail.ts",
  "src/lib/fflogs-phase-totals.ts",
  "src/lib/fflogs-phase.ts",
  "src/lib/fflogs-progress.ts",
  "src/lib/fflogs-session.ts",
  "src/lib/fflogs-url.ts",
  "src/lib/jst-date.ts",
  "src/lib/logs/pull-note-tags.ts",
  "src/lib/perf-tone.ts",
  "src/lib/practice-log-manual.ts",
  "src/lib/read-api-input.ts",
  "src/lib/server/api-content-scope.ts",
  "src/lib/server/api-error-text.ts",
  "src/lib/server/read-api-rows.ts",
  "src/lib/server/read-api.ts",
  "src/lib/server/sheet-table.ts",
  "src/lib/session-date.ts",
  "src/lib/supabase/fflogs-fights.ts",
  "src/lib/supabase/server.ts",
];
/** 偽物に差し替えるもの (中身は読まない)。 */
const STUBS = new Map([
  [
    "src/lib/supabase/server.ts",
    [
      "export function createSupabaseServiceRoleClient() { return globalThis.__apiPullsCheck.client(); }",
      'export async function createClient() { throw new Error("cookie の client はこの検査では使わない"); }',
      "",
    ].join("\n"),
  ],
  [
    "src/lib/server/sheet-table.ts",
    'export async function fetchSheetTableRecent() { throw new Error("シートの読み取りはこの検査では使わない"); }\n',
  ],
]);

/**
 * `read-api.ts` から import をたどって、`outRoot` の下へ JS を出す。
 * `patch` は read-api.ts のソースを書き換える関数 (対照の写しを作るとき)。
 */
function build(outRoot, patch) {
  const done = new Map();
  const external = new Set();
  const visit = (srcPath) => {
    if (done.has(srcPath)) return done.get(srcPath);
    const outPath = join(outRoot, srcPath.replace(/\.ts$/, ".js"));
    done.set(srcPath, outPath);
    mkdirSync(dirname(outPath), { recursive: true });
    const stub = STUBS.get(srcPath);
    if (stub !== undefined) {
      writeFileSync(outPath, stub);
      return outPath;
    }
    let source = read(srcPath);
    if (patch && srcPath === READ_API) source = patch(source);
    let js = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: false,
      },
      fileName: posix.basename(srcPath),
    }).outputText;
    js = js.replace(/^import\s+["']server-only["'];?[ \t]*$/m, "");
    // 行の頭が import / export の文だけを書き換える (コメントの中の from "…" を拾わない)。
    js = js.replace(
      /^([ \t]*(?:import|export)\b[^;]*?\bfrom\s+|[ \t]*import\s+)(["'])([^"']+)\2/gm,
      (all, lead, quote, spec) => {
        let target;
        if (spec.startsWith("@/")) target = `src/${spec.slice(2)}.ts`;
        else if (spec.startsWith(".")) target = `${posix.join(posix.dirname(srcPath), spec)}.ts`;
        else {
          external.add(spec);
          return all;
        }
        visit(target);
        let rel = posix.relative(posix.dirname(srcPath), target.replace(/\.ts$/, ".js"));
        if (!rel.startsWith(".")) rel = `./${rel}`;
        return `${lead}${quote}${rel}${quote}`;
      },
    );
    writeFileSync(outPath, js);
    return outPath;
  };
  const entry = visit(READ_API);
  return { entry, closure: [...done.keys()].sort(), external: [...external].sort() };
}

/**
 * 偽の DB。`tables[表]` の行を PostgREST と同じ形で返し、照会を記録する。
 * `state.fail(q)` が true を返した照会は失敗で返す。
 */
function makeDb(tables) {
  // `unstableTies`: 並びの指定で順が決まらない行 (同じ値の行) を、照会のたびに逆の順で返す
  // (Postgres は、並びで決まらない行の順を照会ごとに保証しない)。
  // `hideCount`: `count: "exact"` を付けても件数を返さない。
  const state = { tables, requests: [], fail: null, unstableTies: false, hideCount: false, tieSeq: new Map() };
  const client = () => ({
    from(table) {
      const q = { table, columns: null, count: false, filters: [], orders: [], range: null, limit: null, single: false };
      const run = () => {
        state.requests.push({
          table,
          columns: q.columns,
          filters: q.filters.map((f) => [f.op, f.column, f.value]),
          orders: q.orders.map(([c, asc]) => (asc ? c : `${c} desc`)),
          range: q.range,
          limit: q.limit,
        });
        if (state.fail?.(q)) return { data: null, error: { message: "boom (偽の DB の失敗)" }, count: null };
        const rows = (state.tables[table] ?? []).filter((r) => q.filters.every((f) => f.test(r)));
        let flip = false;
        if (state.unstableTies) {
          const seq = state.tieSeq.get(table) ?? 0;
          state.tieSeq.set(table, seq + 1);
          flip = seq % 2 === 1;
        }
        const position = new Map(rows.map((r, i) => [r, i]));
        rows.sort((a, b) => {
          for (const [c, asc] of q.orders) {
            if (a[c] < b[c]) return asc ? -1 : 1;
            if (a[c] > b[c]) return asc ? 1 : -1;
          }
          return flip ? position.get(b) - position.get(a) : position.get(a) - position.get(b);
        });
        const from = q.range ? q.range[0] : 0;
        const to = q.range ? q.range[1] : Infinity;
        // `.limit(5000)` と書いても、返るのは 1 回の上限 (1000 行) まで。
        const data = rows.slice(from, Math.min(to + 1, from + DB_MAX_ROWS, from + (q.limit ?? Infinity)));
        if (q.single) return { data: data[0] ?? null, error: null };
        return { data, error: null, count: q.count && !state.hideCount ? rows.length : null };
      };
      const add = (op, column, value, test) => {
        q.filters.push({ op, column, value, test });
        return api;
      };
      const api = {
        select(columns, opts) {
          q.columns = columns;
          q.count = opts?.count === "exact";
          return api;
        },
        eq: (column, value) => add("eq", column, value, (r) => r[column] === value),
        gte: (column, value) => add("gte", column, value, (r) => r[column] != null && r[column] >= value),
        lte: (column, value) => add("lte", column, value, (r) => r[column] != null && r[column] <= value),
        in(column, values) {
          const wanted = new Set(values);
          return add("in", column, [...values], (r) => wanted.has(r[column]));
        },
        not(column, op, value) {
          if (op !== "is" || value !== null) throw new Error(`偽の DB は not(${column}, ${op}, …) を知らない`);
          return add("not.is", column, null, (r) => r[column] != null);
        },
        limit(n) {
          q.limit = n;
          return api;
        },
        order(column, opts) {
          q.orders.push([column, opts?.ascending !== false]);
          return api;
        },
        range(from, to) {
          q.range = [from, to];
          return api;
        },
        maybeSingle() {
          q.single = true;
          return Promise.resolve().then(run);
        },
        then(resolve, reject) {
          return Promise.resolve().then(run).then(resolve, reject);
        },
      };
      return api;
    },
  });
  return { state, client };
}

// --- 偽のデータ ---
/** 出力に出てはいけない値の目印。 */
const SELF_NOTE = "SELF-NOTE-MARKER";
const DISCORD_ID = "DISCORD-ID-MARKER";
const CREATOR_ID = "CREATOR-ID-MARKER";
const ROW_ID = "ROW-UUID-MARKER";

const A = "AAAAaaaa11112222";
const B = "BBBBbbbb33334444";
const C = "CCCCcccc55556666";
const D = "DDDDdddd77778888";
/** 2026-12-20 21:00 JST。 */
const T0 = Date.UTC(2026, 11, 20, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

const CATEGORIES = [
  { id: "c-fru", slug: "fru", name: "絶もうひとつの未来", status: "active" },
  { id: "c-m9", slug: "m9s", name: "ヘビー級", status: "active" },
];

function fight(code, id, startS, durS, extra = {}) {
  return {
    id: `${ROW_ID}-${code}-${id}`,
    report_code: code,
    fight_id: id,
    category_id: "c-fru",
    session_date: "2026-12-20",
    name: "Futures Rewritten",
    kill: false,
    fight_percentage: 60,
    boss_percentage: null,
    last_phase: 2,
    last_phase_intermission: false,
    phase_intermissions: [],
    difficulty: 100,
    encounter_id: 1079,
    party_dps: 150000,
    deaths: 1,
    death_events: [],
    phase_transitions: null,
    start_ms: T0 + startS * 1000,
    end_ms: T0 + (startS + durS) * 1000,
    report_start_ms: T0,
    created_at: "2026-12-20T15:00:00+00:00",
    ...extra,
  };
}
function note(code, fightId, tag, extra = {}) {
  return {
    id: `${ROW_ID}-note-${code}-${fightId}-${tag}-${extra.scope ?? "team"}`,
    report_code: code,
    fight_id: fightId,
    category_id: "c-fru",
    tag,
    scope: "team",
    discord_user_id: null,
    note: null,
    created_by_id: CREATOR_ID,
    created_at: "2026-12-20T16:00:00+00:00",
    ...extra,
  };
}

const NIGHT_FIGHTS = [
  // A: その夜を長く録ったログ (6 本)。
  fight(A, 1, 0, 300, { death_events: null, phase_transitions: null, deaths: null, party_dps: null }),
  fight(A, 2, 600, 420, { death_events: [], phase_transitions: [{ id: 1, t: 0 }], deaths: 0 }),
  fight(A, 3, 1200, 480, {
    fight_percentage: 5550,
    boss_percentage: 2775,
    deaths: 2,
    death_events: [
      { t: 65432, job: "WhiteMage", ability: "Cyclonic Break", id: 40144, ja: "サイクロニックブレイク" },
      { t: 61000, job: "Paladin", ability: "Fulgent Blade" },
    ],
    phase_transitions: [
      { id: 1, t: 0 },
      { id: 2, t: 60000 },
    ],
  }),
  fight(A, 4, 1800, 500, {
    last_phase: 3,
    fight_percentage: 41.2,
    deaths: 3,
    death_events: [
      { t: 100000, job: "Scholar", ability: "Dark Water III", ja: "ダークウォタガ" },
      { t: 104000, job: "Dragoon", ability: null, hit: { ability: "Burnout", id: 40150, ja: "バーンアウト", gap: 2100 } },
      { t: 130000, job: "Ninja", ability: "Akh Morn", ja: "アク・モーン" },
    ],
    phase_transitions: [
      { id: 1, t: 0 },
      { id: 2, t: 90000 },
      { id: 3, t: 120000 },
    ],
  }),
  fight(A, 5, 2400, 510, { fight_percentage: "33.3", start_ms: String(T0 + 2400 * 1000) }),
  fight(A, 6, 3000, 620, {
    kill: true,
    fight_percentage: 0,
    boss_percentage: 0.01,
    last_phase: 5,
    death_events: [{ t: 500000, job: "Bard", ability: "Paradise Regained" }],
  }),
  // B: 別の人が同じ夜に上げたログ (3 本。A の 2・3・4 本目と同じ pull、時計が数秒ずれている)。
  fight(B, 1, 603, 420),
  fight(B, 2, 1204, 480),
  fight(B, 3, 1795, 500),
];
const OTHER_FIGHTS = [
  // 前の日・別のコンテンツ・コンテンツ未割り当て。
  fight(D, 1, 0, 200, { session_date: "2026-12-19", start_ms: T0 - DAY, end_ms: T0 - DAY + 200000 }),
  fight(D, 2, 0, 200, {
    category_id: "c-m9",
    session_date: "2026-12-18",
    name: "Vamp Fatale",
    encounter_id: 101,
    start_ms: T0 - 2 * DAY,
    end_ms: T0 - 2 * DAY + 200000,
  }),
  fight(D, 3, 0, 200, {
    category_id: null,
    session_date: null,
    start_ms: T0 - 3 * DAY,
    end_ms: T0 - 3 * DAY + 200000,
  }),
];
const NIGHT_NOTES = [
  note(A, 3, "mit-missing", { note: "  バリア忘れ  ", created_at: "2026-12-20T16:00:00+00:00" }),
  note(A, 3, "discard", { created_at: "2026-12-20T16:05:00+00:00" }),
  // 個人の注釈 (本人が自分に付けた印)。返してはいけない。
  note(A, 3, "position", { scope: "self", discord_user_id: DISCORD_ID, note: SELF_NOTE }),
  // 同じ番号の pull でも、別のレポートの注釈は付けない。
  note(B, 3, "call-missed", { note: "別のログの注釈" }),
  // 空のタグは捨てる。
  note(A, 4, "   "),
  note(A, 4, "heal-timing"),
];

const outDir = mkdtempSync(join(tmpdir(), "api-pulls-check-"));
try {
  // --- 0. 組み立て ---
  console.log("0. 組み立て (read-api.ts の実物を、偽の DB につなぐ)");
  const source = read(READ_API);
  check(
    "read-api.ts の import は、差し替えるものと実物を用意したものだけ",
    [...source.matchAll(/^import\s+(?:[^"';]*?\bfrom\s+)?"([^"]+)";/gm)].map((m) => m[1]),
    EXPECTED_IMPORTS,
  );
  const real = build(join(outDir, "real"));
  check("import をたどって届くファイル", real.closure, EXPECTED_CLOSURE);
  check("パッケージの import は残っていない (server-only は外す)", real.external, []);

  // 対照 1: チームの帰属で絞らない写し。
  const SCOPE_LINES = '.select("report_code, fight_id, tag, note")\n      .eq("scope", "team")';
  check("対照 1 を作る行が、1 か所だけある", source.split(SCOPE_LINES).length - 1, 1);
  const noScope = build(join(outDir, "noscope"), (s) =>
    s.replace(SCOPE_LINES, '.select("report_code, fight_id, tag, note")'),
  );
  // 対照 2: 注釈のページを送らない写し (1 ページ目だけ読んで抜ける)。
  const PAGING_LINE = "if (got.length < PULL_NOTE_PAGE_SIZE) break;";
  check("対照 2 を作る行が、1 か所だけある", source.split(PAGING_LINE).length - 1, 1);
  const noPaging = build(join(outDir, "nopaging"), (s) => s.replace(PAGING_LINE, "break;"));
  // 対照 3: 日ごとの集計で、別のログと同じ pull を除かない写し (2026-12-22 より前の数え方)。
  const SESSION_SKIP_LINE =
    "    if (uncounted.has(pullKey({ reportCode: row.report_code, fightId: Number(row.fight_id) }))) continue;\n";
  check("対照 3 を作る行が、1 か所だけある", source.split(SESSION_SKIP_LINE).length - 1, 1);
  const rawSessions = build(join(outDir, "rawsessions"), (s) => s.replace(SESSION_SKIP_LINE, ""));
  // 対照 4: 死亡の集計で、別のログと同じ pull を除かない写し。
  const DEATH_SKIP_LINE =
    "(r) => !uncounted.has(pullKey({ reportCode: r.report_code, fightId: Number(r.fight_id) })),";
  check("対照 4 を作る行が、1 か所だけある", source.split(DEATH_SKIP_LINE).length - 1, 1);
  const rawDeaths = build(join(outDir, "rawdeaths"), (s) => s.replace(DEATH_SKIP_LINE, "() => true,"));
  // 対照 5: 日ごとの集計を 1 ページだけ読む写し (2026-12-22 より前の読み方。
  // 残りのページを読まず、読み切ったかも見ない)。
  const SESSION_PAGES_LINE =
    "  for (let from = SESSION_FIGHT_PAGE_SIZE; from < total; from += SESSION_FIGHT_PAGE_SIZE) starts.push(from);\n";
  const SESSION_COMPLETE_LINE = '  if (rows.length < total) throw new Error("practice sessions read was incomplete");\n';
  check(
    "対照 5 を作る行が、1 か所ずつある",
    [source.split(SESSION_PAGES_LINE).length - 1, source.split(SESSION_COMPLETE_LINE).length - 1],
    [1, 1],
  );
  const onePage = build(join(outDir, "onepage"), (s) =>
    s.replace(SESSION_PAGES_LINE, "").replace(SESSION_COMPLETE_LINE, ""),
  );
  // 対照 6: 日ごとの集計の並びを、練習日だけにした写し (同じ日の中の順を決めない)。
  const SESSION_DATE_ORDER = '      .order("session_date", { ascending: false })\n';
  const SESSION_TIEBREAK_LINES = [
    SESSION_DATE_ORDER,
    '      .order("start_ms", { ascending: false })\n',
    '      .order("fight_id", { ascending: false })\n',
    '      .order("report_code", { ascending: true })\n',
  ].join("");
  check("対照 6 を作る行が、1 か所だけある", source.split(SESSION_TIEBREAK_LINES).length - 1, 1);
  const dateOrderOnly = build(join(outDir, "dateorder"), (s) => s.replace(SESSION_TIEBREAK_LINES, SESSION_DATE_ORDER));
  // 対照 7: 進捗サマリーに足す日を 200 日で切る写し (2026-12-23 より前)。
  const ALL_DAYS_LINE = "page: { limit: Infinity, offset: 0 },";
  check("対照 7 を作る行が、1 か所だけある", source.split(ALL_DAYS_LINE).length - 1, 1);
  const days200 = build(join(outDir, "days200"), (s) => s.replace(ALL_DAYS_LINE, "page: { limit: 200, offset: 0 },"));
  // 対照 8: 残り HP を 0〜100 に直さずに比べる写し (2026-12-23 より前)。
  const PERCENT_LINE = "const percentage = normalizePercentage(numberOrNull(row.fight_percentage));";
  check("対照 8 を作る行が、1 か所だけある", source.split(PERCENT_LINE).length - 1, 1);
  const rawPct = build(join(outDir, "rawpct"), (s) =>
    s.replace(PERCENT_LINE, "const percentage = numberOrNull(row.fight_percentage);"),
  );
  // 対照 9: 集計で、混ざった別のコンテンツの pull を除かない写し (2026-12-23 より前)。
  const OTHER_LINE = "return new Set([...checks.duplicateOf.keys(), ...checks.otherContent]);";
  check("対照 9 を作る行が、1 か所だけある", source.split(OTHER_LINE).length - 1, 1);
  const withOther = build(join(outDir, "withother"), (s) =>
    s.replace(OTHER_LINE, "return new Set(checks.duplicateOf.keys());"),
  );
  // 対照 10: 別のコンテンツを外す前に、同じ pull を決める写し (2026-12-23 より前)。
  const GROUP_LINE = "for (const group of [tier, others]) {";
  check("対照 10 を作る行が、1 か所だけある", source.split(GROUP_LINE).length - 1, 1);
  const dupFirst = build(join(outDir, "dupfirst"), (s) => s.replace(GROUP_LINE, "for (const group of [fights]) {"));

  const { listPulls, listPracticeSessions, getProgressSummary } = await import(pathToFileURL(real.entry).href);
  const { listPracticeSessions: listPracticeSessionsOnePage, getProgressSummary: getProgressSummaryOnePage } =
    await import(pathToFileURL(onePage.entry).href);
  const { getProgressSummary: getProgressSummary200Days } = await import(pathToFileURL(days200.entry).href);
  const { getProgressSummary: getProgressSummaryRawPct } = await import(pathToFileURL(rawPct.entry).href);
  const { listPracticeSessions: listPracticeSessionsWithOther, getProgressSummary: getProgressSummaryWithOther } =
    await import(pathToFileURL(withOther.entry).href);
  const { listPulls: listPullsDupFirst } = await import(pathToFileURL(dupFirst.entry).href);
  const { listPracticeSessions: listPracticeSessionsDateOrder } = await import(
    pathToFileURL(dateOrderOnly.entry).href
  );
  const { listPracticeSessions: listPracticeSessionsRaw } = await import(pathToFileURL(rawSessions.entry).href);
  const { getProgressSummary: getProgressSummaryRawDeaths } = await import(pathToFileURL(rawDeaths.entry).href);
  const { listPulls: listPullsNoScope } = await import(pathToFileURL(noScope.entry).href);
  const { listPulls: listPullsNoPaging } = await import(pathToFileURL(noPaging.entry).href);

  const page = (limit = 50, offset = 0) => ({ limit, offset });
  const input = (over = {}) => ({
    categorySlug: null,
    date: null,
    from: null,
    to: null,
    page: page(),
    includeTeamNotes: true,
    ...over,
  });
  const EMPTY = { pulls: [], total: 0, duplicatesChecked: true, teamNotesIncluded: true, teamNotesTruncated: false };
  /** 偽の DB を付け替えて 1 回呼ぶ。返り値と、その呼び出しの照会の記録を返す。 */
  async function run(db, args, fn = listPulls) {
    const before = db.state.requests.length;
    globalThis.__apiPullsCheck = { client: db.client };
    const result = await fn(args);
    return { result, requests: db.state.requests.slice(before) };
  }
  const keyOf = (p) => `${p.reportCode}:${p.fightId}`;
  const byKey = (result) => new Map(result.pulls.map((p) => [keyOf(p), p]));

  const night = () =>
    makeDb({
      categories: CATEGORIES,
      fflogs_fights: [...NIGHT_FIGHTS, ...OTHER_FIGHTS],
      fflogs_pull_notes: NIGHT_NOTES,
    });

  // --- 1. pull 1 本の形 ---
  console.log("\n1. pull 1 本の形");
  const db1 = night();
  const r1 = await run(db1, input({ categorySlug: "fru", date: "2026-12-20" }));
  const p1 = byKey(r1.result);
  check("その夜の pull を新しい順に返す (2 本のログの 9 行)", r1.result.pulls.map(keyOf), [
    `${A}:6`,
    `${A}:5`,
    `${A}:4`,
    `${B}:3`,
    `${B}:2`,
    `${A}:3`,
    `${B}:1`,
    `${A}:2`,
    `${A}:1`,
  ]);
  check("件数は絞った行の全部", r1.result.total, 9);
  check("3 本目: 死亡を時刻の順に並べ、技名は日本語があればそれ、フェーズを付ける", p1.get(`${A}:3`), {
    reportCode: A,
    fightId: 3,
    fflogsUrl: `https://ja.fflogs.com/reports/${A}#fight=3`,
    sessionDate: "2026-12-20",
    category: { slug: "fru", name: "絶もうひとつの未来" },
    name: "Futures Rewritten",
    encounterId: 1079,
    startedAt: "2026-12-20T12:20:00.000Z",
    durationSeconds: 480,
    kill: false,
    lastPhase: 2,
    fightPercentage: 55.5,
    bossPercentage: 27.75,
    partyDps: 150000,
    deaths: 2,
    deathEvents: [
      { tSeconds: 61, job: "Paladin", ability: "Fulgent Blade", environment: false, lastHit: null, phase: 2 },
      { tSeconds: 65.4, job: "WhiteMage", ability: "サイクロニックブレイク", environment: false, lastHit: null, phase: 2 },
    ],
    phaseTransitions: [
      { id: 1, tSeconds: 0 },
      { id: 2, tSeconds: 60 },
    ],
    wipe: { tSeconds: 61, job: "Paladin", ability: "Fulgent Blade", environment: false, lastHit: null, cluster: 2, total: 2, phase: 2 },
    teamNotes: [
      { tag: "mit-missing", note: "バリア忘れ" },
      { tag: "discard", note: null },
    ],
    discarded: true,
    duplicateOf: null,
    otherContent: false,
  });
  check("4 本目: 最初の死亡から 10 秒以内だけをまとめ、後の死亡は総数に入れる (技名は日本語)", p1.get(`${A}:4`).wipe, {
    tSeconds: 100,
    job: "Scholar",
    ability: "ダークウォタガ",
    environment: false,
    lastHit: null,
    cluster: 2,
    total: 3,
    phase: 2,
  });
  check(
    "4 本目: 死亡ごとのフェーズ (技名が無い死亡は null で、環境の印と、最後に受けた技が別の欄に付く)",
    p1.get(`${A}:4`).deathEvents.map((d) => [d.tSeconds, d.ability, d.environment, d.lastHit, d.phase]),
    [
      [100, "ダークウォタガ", false, null, 2],
      [104, null, true, "バーンアウト", 2],
      [130, "アク・モーン", false, null, 3],
    ],
  );
  check(
    "1 本目: 詳細が未取得の pull は null のまま (0 件と分ける)",
    [p1.get(`${A}:1`).deathEvents, p1.get(`${A}:1`).phaseTransitions, p1.get(`${A}:1`).wipe, p1.get(`${A}:1`).partyDps, p1.get(`${A}:1`).deaths],
    [null, null, null, null, null],
  );
  check(
    "2 本目: 死亡 0 件は空の配列で、ワイプ原因は無し",
    [p1.get(`${A}:2`).deathEvents, p1.get(`${A}:2`).wipe, p1.get(`${A}:2`).deaths],
    [[], null, 0],
  );
  check(
    "6 本目: 討伐の pull はワイプ原因を出さない (死亡の時系列は出す)",
    [p1.get(`${A}:6`).kill, p1.get(`${A}:6`).fightPercentage, p1.get(`${A}:6`).wipe, p1.get(`${A}:6`).deathEvents.length],
    [true, 0, null, 1],
  );
  check(
    "ボスの残り HP: 討伐は 0、取れていない pull は null (戦闘全体の残りで埋めない)",
    [p1.get(`${A}:6`).bossPercentage, p1.get(`${A}:1`).bossPercentage],
    [0, null],
  );
  // 2026-12-29: フェーズの間の幕間 (絶竜詩の P4 と P5 の間 = 通し番号 5)。
  {
    const T = [[1, 0], [2, 90], [3, 201204], [4, 335578], [5, 413638], [6, 440000]].map(([id, t]) => ({ id, t }));
    const between = (id, startS, extra) =>
      fight(A, id, startS, 480, { encounter_id: 1065, phase_intermissions: [5], ...extra });
    const r1i = await run(
      makeDb({
        categories: CATEGORIES,
        fflogs_fights: [
          between(1, 0, { last_phase: 4, last_phase_intermission: true, phase_transitions: T.slice(0, 5), death_events: [{ t: 420000, job: "Bard", ability: "X" }] }),
          between(2, 600, { last_phase: 5, phase_transitions: T, death_events: [{ t: 450000, job: "Bard", ability: "X" }] }),
        ],
        fflogs_pull_notes: [],
      }),
      input({ categorySlug: "fru", date: "2026-12-20" }),
    );
    const p1i = byKey(r1i.result);
    check(
      "幕間で終わった pull は 4.5。切り替わり・死亡・ワイプ原因のフェーズも同じ番号 (P5 は 5 のまま)",
      [1, 2].map((id) => p1i.get(`${A}:${id}`)).map((p) => [p.lastPhase, p.phaseTransitions.map((x) => x.id), p.deathEvents[0].phase, p.wipe.phase]),
      [
        [4.5, [1, 2, 3, 4, 4.5], 4.5, 4.5],
        [5, [1, 2, 3, 4, 4.5, 5], 5, 5],
      ],
    );
  }
  check(
    "5 本目: 数値が文字列で来ても読む (numeric / bigint)",
    [p1.get(`${A}:5`).fightPercentage, p1.get(`${A}:5`).startedAt, p1.get(`${A}:5`).durationSeconds],
    [33.3, "2026-12-20T12:40:00.000Z", 510],
  );

  // --- 2. 絞り込み・並び・ページ送り ---
  console.log("\n2. 絞り込み・並び・ページ送り");
  const main1 = r1.requests.find((q) => q.table === "fflogs_fights" && q.columns.includes("death_events"));
  check("コンテンツと 1 日で絞る", main1.filters, [
    ["eq", "category_id", "c-fru"],
    ["eq", "session_date", "2026-12-20"],
  ]);
  check("並びは開始の新しい順 → pull の番号 → レポート (ページの境目で行がずれない)", main1.orders, [
    "start_ms desc",
    "fight_id desc",
    "report_code",
  ]);
  check("既定のページは先頭の 50 行", main1.range, [0, 49]);
  check(
    "選ぶ列に、内部の ID・レポートの開始を入れない",
    main1.columns,
    "report_code, fight_id, category_id, session_date, name, kill, fight_percentage, boss_percentage, last_phase, last_phase_intermission, encounter_id, party_dps, deaths, death_events, phase_transitions, phase_intermissions, start_ms, end_ms",
  );
  const r2a = await run(night(), input({ categorySlug: "fru", date: "2026-12-20", from: "2026-12-01", to: "2026-12-19" }));
  check(
    "date があれば from / to は使わない",
    [r2a.requests.find((q) => q.columns?.includes("death_events")).filters.map((f) => f[0]), r2a.result.total],
    [["eq", "eq"], 9],
  );
  const r2b = await run(night(), input({ categorySlug: "fru", from: "2026-12-19", to: "2026-12-19" }));
  check(
    "from / to の範囲で絞る (前の日の 1 本だけ)",
    [r2b.requests.find((q) => q.columns?.includes("death_events")).filters, r2b.result.pulls.map(keyOf)],
    [
      [
        ["eq", "category_id", "c-fru"],
        ["gte", "session_date", "2026-12-19"],
        ["lte", "session_date", "2026-12-19"],
      ],
      [`${D}:1`],
    ],
  );
  const r2c = await run(night(), input({ categorySlug: "fru", date: "2026-12-20", page: page(2, 3) }));
  check(
    "limit / offset をそのまま範囲にし、件数は全体のまま",
    [r2c.requests.find((q) => q.columns?.includes("death_events")).range, r2c.result.pulls.map(keyOf), r2c.result.total],
    [[3, 4], [`${B}:3`, `${B}:2`], 9],
  );
  const r2d = await run(night(), input({ categorySlug: "no-such-content" }));
  check(
    "無いコンテンツは空で返し、pull の表を読まない",
    [r2d.result, r2d.requests.map((q) => q.table)],
    [EMPTY, ["categories"]],
  );
  const r2e = await run(night(), input());
  const p2e = byKey(r2e.result);
  check("コンテンツを指定しなければ全部 (12 行)", [r2e.result.total, r2e.result.pulls.length], [12, 12]);
  check(
    "コンテンツ未割り当ての pull は category が null (日付も null のまま。別のコンテンツかも判定しない)",
    [
      p2e.get(`${D}:3`).category,
      p2e.get(`${D}:3`).sessionDate,
      p2e.get(`${D}:3`).duplicateOf,
      p2e.get(`${D}:3`).otherContent,
    ],
    [null, null, null, null],
  );
  check("別のコンテンツの pull には、そのコンテンツの名前が付く", p2e.get(`${D}:2`).category, {
    slug: "m9s",
    name: "ヘビー級",
  });
  const r2f = await run(night(), input({ categorySlug: "fru", date: "2026-12-25" }));
  check(
    "当たる pull が無ければ空 (注釈も同じ pull の判定も読まない)",
    [r2f.result, r2f.requests.map((q) => q.table)],
    [EMPTY, ["categories", "fflogs_fights"]],
  );

  // --- 3. 注釈 ---
  console.log("\n3. チーム共有の注釈だけを付ける");
  const notes1 = r1.requests.filter((q) => q.table === "fflogs_pull_notes");
  check("注釈の照会は 1 回で、チームの帰属と、返す pull のレポート・番号で絞る", notes1.map((q) => q.filters), [
    [
      ["eq", "scope", "team"],
      ["in", "report_code", [A, B]],
      ["in", "fight_id", [6, 5, 4, 3, 2, 1]],
    ],
  ]);
  check("注釈で選ぶ列に、付けた人・対象の人の ID を入れない", notes1[0].columns, "report_code, fight_id, tag, note");
  check("注釈は付けた順", notes1[0].orders, ["created_at", "id"]);
  check(
    "別のレポートの同じ番号の pull には付けない / 空のタグは捨てる",
    [p1.get(`${B}:3`).teamNotes, p1.get(`${A}:4`).teamNotes],
    [[{ tag: "call-missed", note: "別のログの注釈" }], [{ tag: "heal-timing", note: null }]],
  );
  check(
    "「数えない」の印は、チームで付いた pull だけ true",
    r1.result.pulls.filter((p) => p.discarded).map(keyOf),
    [`${A}:3`],
  );
  const out1 = JSON.stringify(r1.result);
  const dbDump = JSON.stringify(db1.state.tables);
  check(
    "偽の DB には、個人の注釈・Discord の ID・付けた人の ID・行の ID が入っている (下の検査が効く前提)",
    [SELF_NOTE, DISCORD_ID, CREATOR_ID, ROW_ID].map((m) => dbDump.includes(m)),
    [true, true, true, true],
  );
  check(
    "返す中身に、個人の注釈・Discord の ID・付けた人の ID・行の ID が無い (チームの注釈はある)",
    [SELF_NOTE, DISCORD_ID, CREATOR_ID, ROW_ID, "バリア忘れ"].map((m) => out1.includes(m)),
    [false, false, false, false, true],
  );
  const leaked = await run(night(), input({ categorySlug: "fru", date: "2026-12-20" }), listPullsNoScope);
  check(
    "対照 1: 帰属で絞らない写しでは、個人の注釈が出てしまう (ID は形の組み立てで落ちる)",
    [SELF_NOTE, DISCORD_ID, CREATOR_ID].map((m) => JSON.stringify(leaked.result).includes(m)),
    [true, false, false],
  );

  // 注釈は今まで read:docs の範囲でだけ読めた。read:practice だけのキーには付けない。
  const r3n = await run(night(), input({ categorySlug: "fru", date: "2026-12-20", includeTeamNotes: false }));
  check(
    "注釈を読む範囲が無いキーでは、注釈の表を読まない",
    r3n.requests.filter((q) => q.table === "fflogs_pull_notes").length,
    0,
  );
  check(
    "そのとき teamNotes と discarded は全部 null で、付けていないと伝える (pull は 9 本とも返す)",
    [
      r3n.result.pulls.length,
      r3n.result.pulls.every((p) => p.teamNotes === null && p.discarded === null),
      r3n.result.teamNotesIncluded,
      r3n.result.teamNotesTruncated,
    ],
    [9, true, false, false],
  );
  check(
    "そのとき返す中身に、チームの注釈の一言も「数えない」の印も無い (死亡・同じ pull の印は残る)",
    [
      JSON.stringify(r3n.result).includes("バリア忘れ"),
      JSON.stringify(r3n.result).includes("discard\""),
      r3n.result.pulls.filter((p) => p.duplicateOf).length,
      r3n.result.pulls.filter((p) => p.wipe).length,
    ],
    [false, false, 3, 2],
  );
  check("範囲があるキーには、付けたと伝える", r1.result.teamNotesIncluded, true);
  const r3e = await run(night(), input({ categorySlug: "no-such-content", includeTeamNotes: false }));
  check("範囲が無いキーの空の結果も、付けていないと伝える", r3e.result, { ...EMPTY, teamNotesIncluded: false });

  // --- 4. 別のログと同じ pull ---
  console.log("\n4. 別のログと同じ pull");
  check(
    "pull の少ないログの 3 本に、数える側 (pull の多いログ) の pull を付ける",
    r1.result.pulls.filter((p) => p.duplicateOf).map((p) => [keyOf(p), keyOf(p.duplicateOf)]),
    [
      [`${B}:3`, `${A}:4`],
      [`${B}:2`, `${A}:3`],
      [`${B}:1`, `${A}:2`],
    ],
  );
  check("判定できたことを返す", r1.result.duplicatesChecked, true);
  const dup1 = r1.requests.filter((q) => q.table === "fflogs_fights" && !q.columns.includes("death_events"));
  check(
    "判定はコンテンツの全部の pull を、要る列だけで読む",
    dup1.map((q) => [q.columns, q.filters, q.range]),
    [["report_code, fight_id, encounter_id, start_ms, end_ms", [["eq", "category_id", "c-fru"]], [0, 999]]],
  );
  const r4 = await run(night(), input({ categorySlug: "fru", date: "2026-12-20", page: page(1, 3) }));
  check(
    "相手の pull がページの外でも付く (1 行だけのページ)",
    r4.result.pulls.map((p) => [keyOf(p), p.duplicateOf]),
    [[`${B}:3`, { reportCode: A, fightId: 4 }]],
  );
  check(
    "コンテンツを指定しないときは、ページに出たコンテンツごとに判定する",
    r2e.requests.filter((q) => q.table === "fflogs_fights" && !q.columns.includes("death_events")).map((q) => q.filters[0][2]),
    ["c-fru", "c-m9"],
  );

  // --- 5. 注釈が多いとき ---
  console.log("\n5. 注釈が 1000 行を超えても読み切る");
  const TAGS = ["aoe-hit", "mit-missing", "switch-late", "position", "knockback", "add-handling"];
  const manyFights = Array.from({ length: 200 }, (_, i) =>
    fight(C, i + 1, i * 300, 240, { category_id: "c-m9", session_date: "2026-12-21", encounter_id: 101 }),
  );
  const many = (tags) =>
    makeDb({
      categories: CATEGORIES,
      fflogs_fights: manyFights,
      fflogs_pull_notes: manyFights.flatMap((f) =>
        tags.map((tag, i) =>
          note(C, f.fight_id, tag, { created_at: `2026-12-21T16:${String(i).padStart(2, "0")}:00+00:00` }),
        ),
      ),
    });
  const count = (result) => result.pulls.reduce((sum, p) => sum + p.teamNotes.length, 0);
  const r5 = await run(many(TAGS), input({ categorySlug: "m9s", page: page(200) }));
  check(
    "200 本 × 6 個 = 1200 行を、2 ページで読み切る",
    [r5.result.pulls.length, count(r5.result), r5.result.pulls.every((p) => p.teamNotes.length === 6), r5.result.teamNotesTruncated],
    [200, 1200, true, false],
  );
  check(
    "注釈の照会の範囲",
    r5.requests.filter((q) => q.table === "fflogs_pull_notes").map((q) => q.range),
    [
      [0, 999],
      [1000, 1999],
    ],
  );
  const r5b = await run(many(TAGS), input({ categorySlug: "m9s", page: page(200) }), listPullsNoPaging);
  check(
    "対照 2: ページを送らない写しでは、1000 行で止まり 200 行が落ちる",
    [count(r5b.result), r5b.requests.filter((q) => q.table === "fflogs_pull_notes").length],
    [1000, 1],
  );
  const FIFTY_ONE = Array.from({ length: 51 }, (_, i) => `tag-${String(i).padStart(2, "0")}`);
  const r5c = await run(many(FIFTY_ONE), input({ categorySlug: "m9s", page: page(200) }));
  check(
    "10 ページ (1 万行) まで読んでも埋まっていたら、そこで止めて印を立てる",
    [count(r5c.result), r5c.requests.filter((q) => q.table === "fflogs_pull_notes").length, r5c.result.teamNotesTruncated],
    [10000, 10, true],
  );

  // --- 6. 読み取りの失敗 ---
  console.log("\n6. 読み取りの失敗");
  const warn = console.warn;
  const db6 = night();
  db6.state.fail = (q) => q.table === "fflogs_fights" && !q.columns.includes("death_events");
  let r6;
  console.warn = () => {};
  try {
    r6 = await run(db6, input({ categorySlug: "fru", date: "2026-12-20" }));
  } finally {
    console.warn = warn;
  }
  check(
    "同じ pull の判定だけ読めなかったら、印なしで pull は返し、判定できなかったと伝える",
    [r6.result.pulls.length, r6.result.pulls.filter((p) => p.duplicateOf).length, r6.result.duplicatesChecked],
    [9, 0, false],
  );
  const rejects = async (fail) => {
    const db = night();
    db.state.fail = fail;
    try {
      await run(db, input({ categorySlug: "fru", date: "2026-12-20" }));
      return "返ってきた";
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };
  check(
    "pull の読み取りの失敗は、失敗で返す (空の結果に見せない)",
    await rejects((q) => q.table === "fflogs_fights" && q.columns.includes("death_events")),
    "boom (偽の DB の失敗)",
  );
  check(
    "注釈の読み取りの失敗は、失敗で返す (注釈なしに見せない)",
    await rejects((q) => q.table === "fflogs_pull_notes"),
    "boom (偽の DB の失敗)",
  );

  // --- 7. 口 (REST / MCP) ---
  console.log("\n7. 口 (REST / MCP) が listPulls へ渡すもの");
  const route = read("src/app/api/v1/pulls/route.ts");
  check(
    "REST: read:practice の認可を通し、日付は形を確かめてから渡す",
    [
      route.includes('readApiRoute("read:practice"'),
      route.includes('categorySlug: params.get("category")'),
      route.includes('date: validDate(params.get("date"), "date")'),
      route.includes('from: validDate(params.get("from"), "from")'),
      route.includes('to: validDate(params.get("to"), "to")'),
      route.includes("page: parsePageParams(params)"),
    ],
    [true, true, true, true, true, true],
  );
  const NOTES_BY_SCOPE = 'includeTeamNotes: principal.scopes.includes("read:docs"),';
  check(
    "REST: 注釈は、キーに read:docs もあるときだけ付ける",
    [route.includes(NOTES_BY_SCOPE), /includeTeamNotes:\s*true/.test(route)],
    [true, false],
  );
  const mcp = read("src/app/api/mcp/route.ts");
  const tool = mcp.slice(mcp.indexOf('name: "list_pulls"'), mcp.indexOf('name: "get_schedule"'));
  check(
    "MCP: list_pulls は read:practice で、日付は形を確かめ、limit は 200 まで",
    [
      tool.includes('scope: "read:practice"'),
      tool.includes('date: dateArg(args, "date")'),
      tool.includes('from: dateArg(args, "from")'),
      tool.includes('to: dateArg(args, "to")'),
      // 範囲 (200 まで) と、数でない値を断るのは check-api-access.mjs の 7 節。
      tool.includes("page: pageArgs(args)"),
    ],
    [true, true, true, true, true],
  );
  check(
    "MCP: 注釈は、キーに read:docs もあるときだけ付ける",
    [tool.includes(NOTES_BY_SCOPE), /includeTeamNotes:\s*true/.test(tool)],
    [true, false],
  );

  // --- 8. 集計の口 ---
  console.log("\n8. 集計の口は、別のログと同じ pull を 1 本に数える");
  const DUP_COLUMNS = "report_code, fight_id, encounter_id, start_ms, end_ms";
  const isDupCheck = (q) => q.table === "fflogs_fights" && q.columns === DUP_COLUMNS;
  // B のログにも、同じ pull の A と同じ中身 (到達フェーズ・死亡) を持たせる。
  // 同じ pull を 2 回数えると、pull 数だけでなく到達数・死亡の数も増えるのが見える。
  const twinOf = (f) => NIGHT_FIGHTS.find((a) => a.report_code === A && a.fight_id === f.fight_id + 1);
  const bothDetailed = (over = {}) =>
    NIGHT_FIGHTS.map((f) => {
      if (f.report_code !== B) return f;
      const twin = twinOf(f);
      return {
        ...f,
        last_phase: twin.last_phase,
        fight_percentage: twin.fight_percentage,
        boss_percentage: twin.boss_percentage,
        deaths: twin.deaths,
        death_events: twin.death_events,
        phase_transitions: twin.phase_transitions,
        ...over,
      };
    });
  const aggDb = (fights = bothDetailed()) =>
    makeDb({ categories: CATEGORIES, fflogs_fights: [...fights, ...OTHER_FIGHTS], fflogs_pull_notes: [] });
  const sessionsInput = (over = {}) => ({ from: null, to: null, categorySlug: "fru", page: page(), ...over });
  const NIGHT_SESSION = {
    sessionDate: "2026-12-20",
    categoryId: "c-fru",
    pulls: 6,
    kills: 1,
    bestLastPhase: 5,
    bestFightPercentage: 0,
    bestBossPercentage: 0,
    totalMinutes: 47,
    phaseReachCounts: { 1: 6, 2: 6, 3: 2, 4: 1, 5: 1 },
  };
  const EVE_SESSION = {
    sessionDate: "2026-12-19",
    categoryId: "c-fru",
    pulls: 1,
    kills: 0,
    bestLastPhase: 2,
    bestFightPercentage: 60,
    bestBossPercentage: null,
    totalMinutes: 3,
    phaseReachCounts: { 1: 1, 2: 1 },
  };

  const r8 = await run(aggDb(), sessionsInput(), listPracticeSessions);
  check(
    "2 人が上げた夜は、pull の多いログの 6 本だけを数える (pull 数・討伐・到達数・戦闘時間)",
    r8.result,
    { sessions: [NIGHT_SESSION, EVE_SESSION], total: 2 },
  );
  check(
    "判定はコンテンツの全部の pull を 1 回だけ読む",
    r8.requests.filter(isDupCheck).map((q) => [q.filters, q.range]),
    [[[["eq", "category_id", "c-fru"]], [0, 999]]],
  );
  // 偽の DB は選んだ列に関係なく全部の列を返すので、鍵の列を選んでいることは照会の記録で見る
  // (本物の DB で鍵が無いと、どの pull も「数える」になり、2 重のまま正しい形で返る)。
  check(
    "日ごとの集計で選ぶ列に、pull の鍵 (レポートと番号) がある",
    r8.requests.filter((q) => q.table === "fflogs_fights" && !isDupCheck(q)).map((q) => q.columns),
    ["report_code, fight_id, category_id, session_date, kill, fight_percentage, boss_percentage, last_phase, last_phase_intermission, start_ms, end_ms"],
  );
  const r8raw = await run(aggDb(), sessionsInput(), listPracticeSessionsRaw);
  check(
    "対照 3: 同じ pull を除かない写しでは、その夜が 9 本・71 分・到達数も 3 本ぶん増える",
    r8raw.result.sessions[0],
    { ...NIGHT_SESSION, pulls: 9, totalMinutes: 71, phaseReachCounts: { 1: 9, 2: 9, 3: 3, 4: 1, 5: 1 } },
  );
  const r8pulls = await run(aggDb(), input({ categorySlug: "fru", page: page(200) }));
  check(
    "pull ごとの読み取りで、印の無い行 (練習日のある行) の数と同じ",
    [
      r8pulls.result.pulls.filter((p) => p.duplicateOf === null && p.sessionDate !== null).length,
      r8.result.sessions.reduce((sum, s) => sum + s.pulls, 0),
    ],
    [7, 7],
  );
  const r8day = await run(aggDb(), sessionsInput({ from: "2026-12-20", to: "2026-12-20" }), listPracticeSessions);
  check("日付で絞っても同じ数え方", r8day.result, { sessions: [NIGHT_SESSION], total: 1 });

  // 2 本のログで練習日が違うとき (0 時過ぎに上げ直したログ)。数えない側の日は行を作らない。
  const laterDay = () => aggDb(bothDetailed({ session_date: "2026-12-21" }));
  const r8late = await run(laterDay(), sessionsInput(), listPracticeSessions);
  check(
    "数える pull が 1 本も無い日は、行を作らない (練習日数に数えない)",
    [r8late.result.sessions.map((s) => [s.sessionDate, s.pulls]), r8late.result.total],
    [
      [
        ["2026-12-20", 6],
        ["2026-12-19", 1],
      ],
      2,
    ],
  );
  const r8lateOnly = await run(laterDay(), sessionsInput({ from: "2026-12-21", to: "2026-12-21" }), listPracticeSessions);
  check(
    "数えない側の日だけに絞っても数えない (判定は絞った行ではなく、コンテンツの全部の pull で決める)",
    [r8lateOnly.result, r8lateOnly.requests.filter(isDupCheck).map((q) => q.filters)],
    [{ sessions: [], total: 0 }, [[["eq", "category_id", "c-fru"]]]],
  );
  const r8lateRaw = await run(laterDay(), sessionsInput(), listPracticeSessionsRaw);
  check(
    "対照 3: 除かない写しでは、数えない側の日が 3 本の練習日として出てしまう",
    [r8lateRaw.result.sessions.map((s) => [s.sessionDate, s.pulls]), r8lateRaw.result.total],
    [
      [
        ["2026-12-21", 3],
        ["2026-12-20", 6],
        ["2026-12-19", 1],
      ],
      3,
    ],
  );

  const r8all = await run(aggDb(), sessionsInput({ categorySlug: null }), listPracticeSessions);
  check(
    "コンテンツを指定しないときは、行に出たコンテンツごとに判定する (練習日の無い pull は数えない)",
    [
      r8all.result.sessions.map((s) => [s.sessionDate, s.categoryId, s.pulls]),
      r8all.result.total,
      r8all.requests.filter(isDupCheck).map((q) => q.filters[0][2]),
    ],
    [
      [
        ["2026-12-20", "c-fru", 6],
        ["2026-12-19", "c-fru", 1],
        ["2026-12-18", "c-m9", 1],
      ],
      3,
      ["c-fru", "c-m9"],
    ],
  );
  // コンテンツ未割り当てなのに練習日だけある pull。判定はコンテンツごとなので、判定せずに数える。
  // その夜のいちばん遅い時刻に置く (同じ日の行は、最後の pull が新しい方が先に並ぶ)。
  const strayDb = () =>
    aggDb([...bothDetailed(), fight(C, 9, 9000, 120, { category_id: null, session_date: "2026-12-20" })]);
  const r8stray = await run(strayDb(), sessionsInput({ categorySlug: null }), listPracticeSessions);
  check(
    "コンテンツ未割り当ての pull は、判定を読みに行かずにそのまま数える (同じ日の行は、最後の pull が新しい方が先)",
    [
      r8stray.result.sessions.map((s) => [s.sessionDate, s.categoryId, s.pulls]),
      r8stray.requests.filter(isDupCheck).map((q) => q.filters[0][2]),
    ],
    [
      [
        ["2026-12-20", null, 1],
        ["2026-12-20", "c-fru", 6],
        ["2026-12-19", "c-fru", 1],
        ["2026-12-18", "c-m9", 1],
      ],
      ["c-fru", "c-m9"],
    ],
  );
  const r8none = await run(aggDb(), sessionsInput({ categorySlug: "no-such-content" }), listPracticeSessions);
  check(
    "無いコンテンツは空で返し、pull の表を読まない",
    [r8none.result, r8none.requests.map((q) => q.table)],
    [{ sessions: [], total: 0 }, ["categories"]],
  );

  const tally = (list, key) => Object.fromEntries([...list].map((e) => [e[key], e.count]).sort());
  const r8sum = await run(aggDb(), "fru", getProgressSummary);
  const s8 = r8sum.result[0];
  check(
    "進捗サマリー: 練習日数・pull 数・討伐数も同じ数え方",
    [r8sum.result.length, s8.category.slug, s8.sessionCount, s8.pulls, s8.kills, s8.bestLastPhase, s8.lastSessionDate],
    [1, "fru", 2, 7, 1, 5, "2026-12-20"],
  );
  check("進捗サマリー: 直近の日の一覧も同じ", s8.recentSessions, [NIGHT_SESSION, EVE_SESSION]);
  check(
    "進捗サマリー: 死亡の集計は、同じ死亡を 1 回だけ数える",
    [
      s8.recentDeaths.sessionCount,
      s8.recentDeaths.from,
      s8.recentDeaths.to,
      s8.recentDeaths.pulls,
      s8.recentDeaths.totalDeaths,
      tally(s8.recentDeaths.byJob, "job"),
      tally(s8.recentDeaths.byAbility, "ability"),
    ],
    [
      2,
      "2026-12-19",
      "2026-12-20",
      7,
      6,
      { Bard: 1, Dragoon: 1, Ninja: 1, Paladin: 1, Scholar: 1, WhiteMage: 1 },
      {
        "Fulgent Blade": 1,
        "Paradise Regained": 1,
        "アク・モーン": 1,
        "サイクロニックブレイク": 1,
        "ダークウォタガ": 1,
        "環境 (落下など)": 1,
      },
    ],
  );
  check(
    "進捗サマリー: 判定はコンテンツごとに 1 回だけ読み、日ごとの集計と死亡の集計で使い回す",
    r8sum.requests.filter(isDupCheck).length,
    1,
  );
  check(
    "進捗サマリー: 死亡の集計で選ぶ列は、pull の鍵と日付と死亡だけ",
    r8sum.requests.filter((q) => q.table === "fflogs_fights" && q.columns.includes("death_events")).map((q) => q.columns),
    ["report_code, fight_id, session_date, death_events"],
  );
  const r8sumRaw = await run(aggDb(), "fru", getProgressSummaryRawDeaths);
  check(
    "対照 4: 死亡の集計で同じ pull を除かない写しでは、10 本・死亡 11 件になる (日ごとの集計は 7 本のまま)",
    [
      r8sumRaw.result[0].recentDeaths.pulls,
      r8sumRaw.result[0].recentDeaths.totalDeaths,
      tally(r8sumRaw.result[0].recentDeaths.byJob, "job"),
      r8sumRaw.result[0].pulls,
    ],
    [10, 11, { Bard: 1, Dragoon: 2, Ninja: 2, Paladin: 2, Scholar: 2, WhiteMage: 2 }, 7],
  );
  const r8sumLate = await run(laterDay(), "fru", getProgressSummary);
  check(
    "進捗サマリー: 数えない側の日は、最後の練習日にも死亡の集計の日にも数えない",
    [
      r8sumLate.result[0].lastSessionDate,
      r8sumLate.result[0].sessionCount,
      r8sumLate.result[0].recentDeaths.to,
      r8sumLate.result[0].recentDeaths.sessionCount,
    ],
    ["2026-12-20", 2, "2026-12-20", 2],
  );

  // 判定を読めないときは、2 重に数えた数字を返さずに失敗で返す。
  const rejectsWith = async (db, fn, args) => {
    console.warn = () => {};
    try {
      await run(db, args, fn);
      return "返ってきた";
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    } finally {
      console.warn = warn;
    }
  };
  const failDup = () => {
    const db = aggDb();
    db.state.fail = isDupCheck;
    return db;
  };
  check(
    "判定を読めなければ、日ごとの集計は失敗で返す (2 重の数字を返さない)",
    await rejectsWith(failDup(), listPracticeSessions, sessionsInput()),
    "duplicate pull check failed",
  );
  check(
    "判定を読めなければ、進捗サマリーも失敗で返す",
    await rejectsWith(failDup(), getProgressSummary, "fru"),
    "duplicate pull check failed",
  );
  // pull が 1000 本を超えるコンテンツ。判定は 2 ページ目まで読む。
  const bigFights = Array.from({ length: 1100 }, (_, i) =>
    fight(C, i + 1, i * 300, 240, { category_id: "c-m9", session_date: "2026-12-21", encounter_id: 101 }),
  );
  const bigDb = () => makeDb({ categories: CATEGORIES, fflogs_fights: bigFights, fflogs_pull_notes: [] });
  const r8big = await run(bigDb(), sessionsInput({ categorySlug: "m9s" }), listPracticeSessions);
  check(
    "pull が 1000 本を超えるコンテンツでは、判定を 2 ページ目まで読む",
    [r8big.requests.filter(isDupCheck).map((q) => q.range), r8big.result.total],
    [
      [
        [0, 999],
        [1000, 1099],
      ],
      1,
    ],
  );
  const failSecondPage = () => {
    const db = bigDb();
    db.state.fail = (q) => isDupCheck(q) && q.range[0] >= 1000;
    return db;
  };
  check(
    "判定の 2 ページ目だけ読めなかったときも、失敗で返す (一部の行だけで決めない)",
    await rejectsWith(failSecondPage(), listPracticeSessions, sessionsInput({ categorySlug: "m9s" })),
    "duplicate pull check failed",
  );
  console.warn = () => {};
  let r8partial;
  try {
    r8partial = await run(failSecondPage(), input({ categorySlug: "m9s", page: page(5) }));
  } finally {
    console.warn = warn;
  }
  check(
    "そのとき pull ごとの読み取りは、判定できなかったと伝える (印なしで返す)",
    [r8partial.result.pulls.length, r8partial.result.duplicatesChecked],
    [5, false],
  );

  // --- 9. 1000 本を超える集計 ---
  console.log("\n9. 集計の口は、pull が 1000 本を超えても全部の日を数える");
  const SESSION_COLUMNS =
    "report_code, fight_id, category_id, session_date, kill, fight_percentage, boss_percentage, last_phase, last_phase_intermission, start_ms, end_ms";
  const isSessionRead = (q) => q.table === "fflogs_fights" && q.columns === SESSION_COLUMNS;
  // ヘビー級を 8 日 × 150 本 = 1200 本。1000 本目 (ページの境目) は、新しい方から 7 日目の途中に来る。
  // どの日も最後の 1 本だけが討伐。表には古い順に入れる。
  const LONG_DAYS = 8;
  const PER_DAY = 150;
  /** d = 0 がいちばん新しい日。 */
  const longDate = (d) => `2026-11-${String(30 - d).padStart(2, "0")}`;
  const LONG_T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
  const longFights = [];
  for (let d = LONG_DAYS - 1; d >= 0; d -= 1) {
    for (let n = 0; n < PER_DAY; n += 1) {
      const start = LONG_T0 - d * DAY + n * 300 * 1000;
      longFights.push(
        fight(C, (LONG_DAYS - 1 - d) * PER_DAY + n + 1, 0, 0, {
          category_id: "c-m9",
          session_date: longDate(d),
          name: "Vamp Fatale",
          encounter_id: 101,
          kill: n === PER_DAY - 1,
          last_phase: 1,
          start_ms: start,
          end_ms: start + 240 * 1000,
        }),
      );
    }
  }
  const longSession = (d, over = {}) => ({
    sessionDate: longDate(d),
    categoryId: "c-m9",
    pulls: PER_DAY,
    kills: 1,
    bestLastPhase: 1,
    bestFightPercentage: 60,
    bestBossPercentage: 0,
    totalMinutes: 600,
    phaseReachCounts: { 1: PER_DAY },
    ...over,
  });
  const allLongSessions = Array.from({ length: LONG_DAYS }, (_, d) => longSession(d));
  // 別のコンテンツ (絶の、2 人が上げた夜の 9 行) も同じ表に置く。
  const longDb = () =>
    makeDb({ categories: CATEGORIES, fflogs_fights: [...longFights, ...NIGHT_FIGHTS], fflogs_pull_notes: [] });
  const m9 = (over = {}) => sessionsInput({ categorySlug: "m9s", ...over });
  const BASE_FILTER = ["not.is", "session_date", null];
  const M9_FILTER = ["eq", "category_id", "c-m9"];
  const SESSION_ORDER = ["session_date desc", "start_ms desc", "fight_id desc", "report_code"];

  const r9 = await run(longDb(), m9(), listPracticeSessions);
  check("1200 本のコンテンツで、8 日ぶんを全部数える (どの日も 150 本・討伐 1・600 分)", r9.result, {
    sessions: allLongSessions,
    total: LONG_DAYS,
  });
  check(
    "読み取りは 2 ページで、どのページも同じ絞りと同じ並び (練習日の後ろに pull の鍵まで)",
    r9.requests.filter(isSessionRead).map((q) => [q.range, q.filters, q.orders]),
    [
      [[0, 999], [BASE_FILTER, M9_FILTER], SESSION_ORDER],
      [[1000, 1199], [BASE_FILTER, M9_FILTER], SESSION_ORDER],
    ],
  );
  const r9one = await run(longDb(), m9(), listPracticeSessionsOnePage);
  check(
    "対照 5: 1 ページだけ読む写しでは、いちばん古い日が落ち、境目の日は 100 本になる",
    [r9one.result.total, r9one.result.sessions.map((s) => s.pulls)],
    [7, [150, 150, 150, 150, 150, 150, 100]],
  );

  const r9from = await run(longDb(), m9({ from: longDate(6) }), listPracticeSessions);
  check(
    "from だけで絞って 1000 本を超えるときも全部読み、どのページにも日付の絞りを掛ける",
    [r9from.result, r9from.requests.filter(isSessionRead).map((q) => [q.range, q.filters])],
    [
      { sessions: allLongSessions.slice(0, 7), total: 7 },
      [
        [[0, 999], [BASE_FILTER, ["gte", "session_date", longDate(6)], M9_FILTER]],
        [[1000, 1049], [BASE_FILTER, ["gte", "session_date", longDate(6)], M9_FILTER]],
      ],
    ],
  );
  const r9to = await run(longDb(), m9({ to: longDate(1) }), listPracticeSessions);
  check(
    "to だけで絞って 1000 本を超えるときも同じ",
    [r9to.result, r9to.requests.filter(isSessionRead).map((q) => [q.range, q.filters])],
    [
      { sessions: allLongSessions.slice(1), total: 7 },
      [
        [[0, 999], [BASE_FILTER, ["lte", "session_date", longDate(1)], M9_FILTER]],
        [[1000, 1049], [BASE_FILTER, ["lte", "session_date", longDate(1)], M9_FILTER]],
      ],
    ],
  );

  const r9all = await run(longDb(), sessionsInput({ categorySlug: null }), listPracticeSessions);
  check(
    "コンテンツを指定しないときも全部読む (別のコンテンツの夜は、同じ pull を除いて 6 本)",
    [
      r9all.result.total,
      r9all.result.sessions.map((s) => [s.sessionDate, s.categoryId, s.pulls]),
      r9all.requests.filter(isSessionRead).map((q) => [q.range, q.filters]),
    ],
    [
      9,
      [["2026-12-20", "c-fru", 6], ...allLongSessions.map((s) => [s.sessionDate, "c-m9", PER_DAY])],
      [
        [[0, 999], [BASE_FILTER]],
        [[1000, 1208], [BASE_FILTER]],
      ],
    ],
  );

  // 並びの指定で順が決まらない行を、照会ごとに違う順で返す DB。
  const unstable = () => {
    const db = longDb();
    db.state.unstableTies = true;
    return db;
  };
  const pullsAndKills = (result) => result.sessions.map((s) => [s.pulls, s.kills]);
  const r9tie = await run(unstable(), m9(), listPracticeSessions);
  check(
    "同じ値の行の順が照会ごとに変わる DB でも、どの日も 150 本・討伐 1",
    pullsAndKills(r9tie.result),
    Array.from({ length: LONG_DAYS }, () => [150, 1]),
  );
  const r9tieDate = await run(unstable(), m9(), listPracticeSessionsDateOrder);
  check(
    "対照 6: 並びを練習日だけにした写しでは、境目の日の討伐が消える (本数は合うのに、同じ行を 2 回読んで別の行を抜かす)",
    pullsAndKills(r9tieDate.result),
    [[150, 1], [150, 1], [150, 1], [150, 1], [150, 1], [150, 1], [150, 0], [150, 1]],
  );

  // 欠けた数字を、正しい数字と同じ形で返さない。
  const failSession = (pred) => {
    const db = longDb();
    db.state.fail = (q) => isSessionRead(q) && pred(q);
    return db;
  };
  check(
    "1 ページ目を読めなければ、失敗で返す",
    await rejectsWith(failSession((q) => q.range[0] === 0), listPracticeSessions, m9()),
    "boom (偽の DB の失敗)",
  );
  check(
    "2 ページ目だけ読めなかったときも、失敗で返す (読めた 1000 本だけで数えない)",
    await rejectsWith(failSession((q) => q.range[0] >= 1000), listPracticeSessions, m9()),
    "boom (偽の DB の失敗)",
  );
  const noCount = longDb();
  noCount.state.hideCount = true;
  check(
    "件数が返らなければ、失敗で返す (1 ページ目だけで数えない)",
    await rejectsWith(noCount, listPracticeSessions, m9()),
    "practice sessions count unavailable",
  );
  // 2 ページ目を読む前に、古い 100 本が消える (読んでいる間に取り直しが走ったとき)。
  const shrinking = longDb();
  shrinking.state.fail = (q) => {
    if (isSessionRead(q) && q.range[0] >= 1000) {
      shrinking.state.tables.fflogs_fights = shrinking.state.tables.fflogs_fights.slice(100);
    }
    return false;
  };
  check(
    "読んでいる間に行が減って件数に足りなければ、失敗で返す",
    await rejectsWith(shrinking, listPracticeSessions, m9()),
    "practice sessions read was incomplete",
  );

  // 読む量の上限 (20000 本)。同じ pull の判定は、ここでは読まない (もう分かっている形で呼ぶ)。
  const capDb = (n) =>
    makeDb({
      categories: CATEGORIES,
      fflogs_fights: Array.from({ length: n }, (_, i) =>
        fight(C, i + 1, i * 60, 30, { category_id: "c-m9", session_date: "2026-11-30", encounter_id: 101 }),
      ),
      fflogs_pull_notes: [],
    });
  const sessionsKnown = (args) => listPracticeSessions(args, new Set());
  const r9cap = await run(capDb(20000), m9(), sessionsKnown);
  check(
    "ちょうど 20000 本までは、20 ページで読み切る",
    [r9cap.result.sessions.map((s) => s.pulls), r9cap.requests.filter(isSessionRead).length],
    [[20000], 20],
  );
  const overCap = capDb(20001);
  check(
    "20000 本を超えたら、絞るよう伝えて失敗で返す (新しい 20000 本だけで数えない)",
    await rejectsWith(overCap, sessionsKnown, m9()),
    "too many pulls to aggregate; narrow the range with from/to or category",
  );
  check(
    "そのとき、残りのページは読まない",
    overCap.state.requests.filter(isSessionRead).map((q) => q.range),
    [[0, 999]],
  );

  const r9sum = await run(longDb(), "m9s", getProgressSummary);
  const s9 = r9sum.result[0];
  check(
    "進捗サマリーも、1200 本・8 日・討伐 8 を数える",
    [s9.sessionCount, s9.pulls, s9.kills, s9.lastSessionDate, r9sum.requests.filter(isSessionRead).map((q) => q.range)],
    [
      8,
      1200,
      8,
      longDate(0),
      [
        [0, 999],
        [1000, 1199],
      ],
    ],
  );

  // --- 10. 進捗サマリーの残りの 3 つ (2026-12-23) ---
  console.log("\n10. 進捗サマリー: 200 日を超える・直近 10 回が 1000 本を超える・100 倍の残り HP");
  const dayStr = (d) => new Date(Date.UTC(2026, 10, 30) - d * DAY).toISOString().slice(0, 10);
  const m9Db = (fights) => makeDb({ categories: CATEGORIES, fflogs_fights: fights, fflogs_pull_notes: [] });
  const m9Fight = (d, n, extra = {}) =>
    fight(C, d * 1000 + n + 1, 0, 0, {
      category_id: "c-m9",
      session_date: dayStr(d),
      encounter_id: 101,
      start_ms: LONG_T0 - d * DAY + n * 300 * 1000,
      end_ms: LONG_T0 - d * DAY + n * 300 * 1000 + 240 * 1000,
      ...extra,
    });

  // (1) 210 日 × 2 本。いちばん古い日 (200 日より前) にだけ討伐がある。
  const manyDays = () =>
    m9Db(Array.from({ length: 420 }, (_, i) => m9Fight(Math.floor(i / 2), i % 2, { kill: i === 419 })));
  const totals = (r) => [r.result[0].sessionCount, r.result[0].pulls, r.result[0].kills, r.result[0].recentSessions.length];
  check("練習日が 210 日でも、pull 数・討伐数は全部の日を足す", totals(await run(manyDays(), "m9s", getProgressSummary)), [
    210, 420, 1, 10,
  ]);
  check(
    "対照 7: 200 日で切る写しでは、20 本と討伐が落ちる (練習日数は 210 のまま)",
    totals(await run(manyDays(), "m9s", getProgressSummary200Days)),
    [210, 400, 0, 10],
  );

  // (2) 12 日 × 150 本。直近 10 回 = 1500 本で、どの pull にも死亡が 1 件ある。
  const busyDays = () =>
    m9Db(
      Array.from({ length: 1800 }, (_, i) =>
        m9Fight(Math.floor(i / 150), i % 150, { death_events: [{ t: 1000, job: "Bard", ability: "X" }] }),
      ),
    );
  const deathsOf = (r) => {
    const d = r.result[0].recentDeaths;
    return [d.sessionCount, d.from, d.to, d.pulls, d.totalDeaths, d.byJob];
  };
  const isDeathRead = (q) => q.table === "fflogs_fights" && q.columns.includes("death_events");
  const r10busy = await run(busyDays(), "m9s", getProgressSummary);
  check("直近 10 回が 1500 本でも、死亡の集計は 10 回ぶんを全部数える", deathsOf(r10busy), [
    10, dayStr(9), dayStr(0), 1500, 1500, [{ job: "Bard", count: 1500 }],
  ]);
  check(
    "死亡の読み取りは、直近 10 回の範囲だけを 2 ページで読む (並びも日ごとの集計と同じ)",
    r10busy.requests.filter(isDeathRead).map((q) => [q.range, q.filters, q.orders]),
    [
      [0, 999],
      [1000, 1499],
    ].map((range) => [
      range,
      [BASE_FILTER, ["gte", "session_date", dayStr(9)], ["lte", "session_date", dayStr(0)], M9_FILTER],
      SESSION_ORDER,
    ]),
  );
  check(
    "対照 5: 1 ページだけ読む写しでは、死亡の集計が 1000 本で切れる",
    (await run(busyDays(), "m9s", getProgressSummaryOnePage)).result[0].recentDeaths.pulls,
    1000,
  );
  const failDeaths = busyDays();
  failDeaths.state.fail = (q) => isDeathRead(q) && q.range[0] >= 1000;
  check(
    "死亡の 2 ページ目だけ読めなかったときも、失敗で返す",
    await rejectsWith(failDeaths, getProgressSummary, "m9s"),
    "boom (偽の DB の失敗)",
  );
  const r10none = await run(m9Db([]), "m9s", getProgressSummary);
  check(
    "練習日が無ければ、死亡は読みに行かずに空で返す",
    [r10none.result[0].recentDeaths, r10none.requests.filter(isDeathRead).length],
    [{ sessionCount: 0, from: null, to: null, pulls: 0, totalDeaths: 0, byJob: [], byAbility: [] }, 0],
  );

  // (3) 34.21% が 100 倍の 3421 で入っている行と、60%・文字列の "55.5" の行。
  const mixedPct = () =>
    m9Db([
      m9Fight(0, 0, { fight_percentage: 3421 }),
      m9Fight(0, 1, { fight_percentage: 60 }),
      m9Fight(0, 2, { fight_percentage: "55.5" }),
      m9Fight(1, 0, { fight_percentage: 5000 }),
    ]);
  const pctOf = (r) => [r.result[0].bestFightPercentage, r.result[0].recentSessions.map((s) => s.bestFightPercentage)];
  check("100 倍の値が混ざっていても、最高到達は 0〜100 に直してから比べる", pctOf(await run(mixedPct(), "m9s", getProgressSummary)), [
    34.21,
    [34.21, 50],
  ]);
  check(
    "対照 8: 直さずに比べる写しでは、34.21% を見落とし、100 倍の値がそのまま出る",
    pctOf(await run(mixedPct(), "m9s", getProgressSummaryRawPct)),
    [55.5, [55.5, 5000]],
  );

  // (4) ボスの残り HP は、いちばん先まで進んだ pull のもの (いちばん小さい値ではない)。
  const bossOf = await run(
    m9Db([
      m9Fight(0, 0, { fight_percentage: 90.17, boss_percentage: 1.71, last_phase: 1 }),
      m9Fight(0, 1, { fight_percentage: 27.29, boss_percentage: 68.23, last_phase: 5 }),
      m9Fight(1, 0, { fight_percentage: 29.55, boss_percentage: 73.88, last_phase: 5 }),
    ]),
    "m9s",
    getProgressSummary,
  );
  check(
    "ボスの残り HP は、いちばん先まで進んだ pull のもの (P1 の残 1.7% を拾わない)",
    [bossOf.result[0].bestBossPercentage, bossOf.result[0].recentSessions.map((s) => s.bestBossPercentage)],
    [68.23, [68.23, 73.88]],
  );

  // (5) 幕間で終わった pull (2026-12-29)。P1 (= 前の値) でも P5 でもなく、4.5。
  const between = await run(
    m9Db([
      m9Fight(0, 0, { fight_percentage: 35, boss_percentage: 50, last_phase: 4 }),
      m9Fight(0, 1, { fight_percentage: 29.25, boss_percentage: 85.05, last_phase: 4, last_phase_intermission: true }),
    ]),
    "m9s",
    getProgressSummary,
  );
  check(
    "幕間で終わった pull: 最深は 4.5、フェーズの到達数は P4 まで",
    [between.result[0].bestLastPhase, between.result[0].bestBossPercentage, between.result[0].recentSessions[0].phaseReachCounts],
    [4.5, 85.05, { 1: 2, 2: 2, 3: 2, 4: 2 }],
  );

  // --- 11. 混ざった別のコンテンツの pull (2026-12-23) ---
  console.log("\n11. 集計の口は、同じレポートに混ざった別のコンテンツの pull を数えない");
  const [P, Q, R, S] = ["PPPPpppp11112222", "QQQQqqqq33334444", "RRRRrrrr55556666", "SSSSssss77778888"];
  /** 層の戦闘は 101〜103、混ざった別のコンテンツは 5001〜5003 (死亡 1 件つき)。 */
  const mixed = (code, id, day, startS, encounterId, extra = {}) =>
    fight(code, id, startS, 240, {
      category_id: "c-sv",
      session_date: `2026-12-${String(day).padStart(2, "0")}`,
      encounter_id: encounterId,
      last_phase: null,
      start_ms: T0 - (20 - day) * DAY + startS * 1000,
      end_ms: T0 - (20 - day) * DAY + (startS + 240) * 1000,
      death_events: [{ t: 1000, job: encounterId >= 5000 ? "Machinist" : "Bard", ability: "X" }],
      ...extra,
    });
  const MIXED_FIGHTS = [
    // 12-10 を 2 人が上げた。P は全部で 5 本 (層は 2 本)、Q は全部で 4 本 (層は 3 本)。
    mixed(P, 1, 10, 0, 101),
    mixed(P, 2, 10, 600, 102),
    mixed(P, 3, 10, 1200, 5001, { kill: true, fight_percentage: 0 }),
    mixed(P, 4, 10, 1800, 5002, { kill: true, fight_percentage: 0 }),
    mixed(P, 5, 10, 2400, 5003, { kill: true, fight_percentage: 0 }),
    mixed(Q, 1, 10, 3, 101),
    mixed(Q, 2, 10, 603, 102),
    mixed(Q, 3, 10, 3000, 103, { kill: true, fight_percentage: 20 }),
    mixed(Q, 4, 10, 1203, 5001, { kill: true, fight_percentage: 0 }),
    // 12-11 は別のコンテンツだけ。
    mixed(R, 1, 11, 0, 5001, { kill: true, fight_percentage: 0 }),
    // 12-09 は層の 4 本と、戦闘の番号が分からない 1 本。
    ...[1, 2, 3, 4].map((n) => mixed(S, n, 9, n * 600, 101)),
    mixed(S, 5, 9, 4200, null),
  ];
  const mixedDb = (category = {}) =>
    makeDb({
      categories: [{ id: "c-sv", slug: "sv", name: "至天の座アルカディア零式:ヘビー級", status: "active", ...category }],
      fflogs_fights: MIXED_FIGHTS,
      fflogs_pull_notes: [],
    });
  const sv = () => sessionsInput({ categorySlug: "sv" });
  const dayCounts = (r) => r.result.sessions.map((s) => [s.sessionDate, s.pulls, s.kills, s.bestFightPercentage]);
  const r11 = await run(mixedDb(), sv(), listPracticeSessions);
  check(
    "零式: 層の戦闘だけを数える (別のコンテンツだけの日は、行を作らない)",
    [dayCounts(r11), r11.result.total],
    [
      [
        ["2026-12-10", 3, 1, 20],
        ["2026-12-09", 4, 0, 60],
      ],
      2,
    ],
  );
  check(
    "対照 9: 除かない写しでは、別のコンテンツの討伐・日・残り HP 0 が混ざる",
    dayCounts(await run(mixedDb(), sv(), listPracticeSessionsWithOther)),
    [
      ["2026-12-11", 1, 1, 0],
      ["2026-12-10", 6, 4, 0],
      ["2026-12-09", 5, 0, 60],
    ],
  );
  const summaryOf = (r) => {
    const s = r.result[0];
    return [s.sessionCount, s.pulls, s.kills, s.lastSessionDate, tally(s.recentDeaths.byJob, "job")];
  };
  check(
    "進捗サマリー: 数・最後の練習日・死亡の集計にも入れない",
    summaryOf(await run(mixedDb(), "sv", getProgressSummary)),
    [2, 7, 1, "2026-12-10", { Bard: 7 }],
  );
  check(
    "対照 9: 除かない写しでは、進捗サマリーの死亡にも混ざる (戦闘の番号が分からない 1 本も数える)",
    summaryOf(await run(mixedDb(), "sv", getProgressSummaryWithOther)),
    [3, 12, 5, "2026-12-11", { Bard: 8, Machinist: 4 }],
  );

  const svPulls = () => input({ categorySlug: "sv", page: page(200) });
  const r11p = await run(mixedDb(), svPulls());
  const markedOther = (r) => r.result.pulls.filter((p) => p.otherContent === true).map(keyOf).sort();
  const dupPairs = (r) =>
    r.result.pulls
      .filter((p) => p.duplicateOf)
      .map((p) => `${keyOf(p)} -> ${keyOf(p.duplicateOf)}`)
      .sort();
  check(
    "pull ごとの読み取りは 15 行とも返し、別のコンテンツの行にだけ印を付ける",
    [r11p.result.pulls.length, r11p.result.total, markedOther(r11p), r11p.result.pulls.filter((p) => p.otherContent === null).length],
    [15, 15, [`${P}:3`, `${P}:4`, `${P}:5`, `${Q}:4`, `${R}:1`, `${S}:5`], 0],
  );
  check(
    "同じ pull の数える側は、層の pull が多いログ (画面と同じ)。別のコンテンツの行にも、同じ pull の印は付く",
    dupPairs(r11p),
    [`${P}:1 -> ${Q}:1`, `${P}:2 -> ${Q}:2`, `${Q}:4 -> ${P}:3`],
  );
  check(
    "対照 10: 外す前に決める写しでは、別のコンテンツも足して多いログが数える側になる",
    dupPairs(await run(mixedDb(), svPulls(), listPullsDupFirst)),
    [`${Q}:1 -> ${P}:1`, `${Q}:2 -> ${P}:2`, `${Q}:4 -> ${P}:3`],
  );
  check(
    "どちらの印も無い行 (練習日のある行) の数は、集計の pull 数と同じ",
    r11p.result.pulls.filter((p) => p.duplicateOf === null && p.otherContent !== true && p.sessionDate !== null).length,
    r11.result.sessions.reduce((sum, s) => sum + s.pulls, 0),
  );

  // 絶はフェーズで管理するので外さない。コンテンツの設定 (進行モデル) は名前より優先する。
  const pullsAndMarks = async (category) => [
    (await run(mixedDb(category), sv(), listPracticeSessions)).result.sessions.reduce((sum, s) => sum + s.pulls, 0),
    markedOther(await run(mixedDb(category), svPulls())).length,
  ];
  check("絶は外さない (同じ pull だけを除いて 12 本)", await pullsAndMarks({ name: "絶もうひとつの未来" }), [12, 0]);
  check("名前が零式でも、設定がフェーズ管理なら外さない", await pullsAndMarks({ progress_model: "phases" }), [12, 0]);
  check(
    "名前が絶でも、設定が層の管理なら外す",
    await pullsAndMarks({ name: "絶もうひとつの未来", progress_model: "floors" }),
    [7, 6],
  );

  // 名前と設定を読めなければ、層で管理するかを決められない。
  const isModelRead = (q) => q.table === "categories" && q.columns.includes("progress_model");
  const failModel = () => {
    const db = mixedDb();
    db.state.fail = isModelRead;
    return db;
  };
  check(
    "名前と設定を読めなければ、集計は失敗で返す (混ざった数字を返さない)",
    [
      await rejectsWith(failModel(), listPracticeSessions, sv()),
      await rejectsWith(failModel(), getProgressSummary, "sv"),
    ],
    ["duplicate pull check failed", "duplicate pull check failed"],
  );
  const unchecked = (r) => [
    r.result.pulls.length,
    r.result.duplicatesChecked,
    r.result.pulls.every((p) => p.duplicateOf === null && p.otherContent === null),
  ];
  console.warn = () => {};
  let r11fail;
  try {
    r11fail = await run(failModel(), svPulls());
  } finally {
    console.warn = warn;
  }
  check("そのとき pull ごとの読み取りは、印なしで返して、判定できなかったと伝える", unchecked(r11fail), [15, false, true]);
  const gone = mixedDb();
  gone.state.tables.categories = [];
  check(
    "pull のコンテンツが一覧に無いときも、判定できなかったと伝える",
    unchecked(await run(gone, input({ page: page(200) }))),
    [15, false, true],
  );
  check(
    "名前と設定の読み取りは 1 回だけ、要る列だけ",
    r11.requests.filter(isModelRead).map((q) => [q.columns, q.filters]),
    [["id, name, progress_model", [["in", "id", ["c-sv"]]]]],
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
  delete globalThis.__apiPullsCheck;
}

if (failures > 0) {
  console.error(`\ncheck-api-pulls: ${failures} failure(s)`);
  process.exit(1);
}
console.log("\ncheck-api-pulls: ok");
