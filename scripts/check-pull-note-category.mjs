/**
 * ミス注釈のコンテンツを pull の付け替えに追従させる (2026-12-14、監査 RH-1) の検査。
 * 実行: `node scripts/check-pull-note-category.mjs`
 *
 *   1. 純関数 (src/lib/logs/pull-note-category.ts): ずれた注釈だけを、行き先の
 *      コンテンツごとにまとめる。pull が無い・pull が未分類・同じ値は動かさない
 *   2. 配線: pull のコンテンツを書き換える所 (割り当て・再分類・同期の後処理) が
 *      追従を呼ぶ。読み書きは service role。失敗しても投げない
 *   3. 追従の実物を偽の DB (1 回 1000 行まで) につないで動かす: 注釈が 1000 行を
 *      超えても読み切って動かす。対照 (ページを送らない写し) では残る
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
// autocrlf・マージ結果で CRLF になることがあるので、読むときにそろえる。
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/** `name(` で始まる関数の本体 (次の `export ` か末尾まで) を切り出す。 */
function bodyOf(src, name) {
  const start = src.indexOf(`export async function ${name}(`);
  if (start < 0) return "";
  const next = src.indexOf("\nexport ", start + 1);
  return src.slice(start, next < 0 ? src.length : next);
}

const outDir = mkdtempSync(join(tmpdir(), "pull-note-category-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/logs/pull-note-category.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  const pc = await import(pathToFileURL(join(outDir, "pull-note-category.js")).href);
  const plan = (notes, fights) =>
    [...pc.planPullNoteCategoryMoves(notes, fights).entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    );

  console.log("1. 純関数");
  const A = "cat-a";
  const B = "cat-b";
  const C = "cat-c";
  check(
    "ずれた注釈を行き先へ",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: A }],
      [{ report_code: "R1", fight_id: 3, category_id: B }],
    ),
    [[B, ["n1"]]],
  );
  check(
    "同じ値は動かさない",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: A }],
      [{ report_code: "R1", fight_id: 3, category_id: A }],
    ),
    [],
  );
  check(
    "pull が無い注釈は動かさない",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: A }],
      [{ report_code: "R1", fight_id: 4, category_id: B }],
    ),
    [],
  );
  check(
    "pull が未分類なら動かさない (帰属を失わせない)",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: A }],
      [{ report_code: "R1", fight_id: 3, category_id: null }],
    ),
    [],
  );
  check(
    "注釈が未分類で pull に分類があれば付ける",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: 3, category_id: null }],
      [{ report_code: "R1", fight_id: 3, category_id: B }],
    ),
    [[B, ["n1"]]],
  );
  check(
    "同じ fight_id でもレポートが違えば別の pull",
    plan(
      [
        { id: "n1", report_code: "R1", fight_id: 3, category_id: A },
        { id: "n2", report_code: "R2", fight_id: 3, category_id: A },
      ],
      [
        { report_code: "R1", fight_id: 3, category_id: A },
        { report_code: "R2", fight_id: 3, category_id: B },
      ],
    ),
    [[B, ["n2"]]],
  );
  check(
    "混ざったレポート: 行き先ごとにまとめる",
    plan(
      [
        { id: "n1", report_code: "R1", fight_id: 1, category_id: A },
        { id: "n2", report_code: "R1", fight_id: 2, category_id: A },
        { id: "n3", report_code: "R1", fight_id: 2, category_id: A },
        { id: "n4", report_code: "R1", fight_id: 5, category_id: A },
      ],
      [
        { report_code: "R1", fight_id: 1, category_id: B },
        { report_code: "R1", fight_id: 2, category_id: C },
        { report_code: "R1", fight_id: 5, category_id: A },
      ],
    ),
    [
      [B, ["n1"]],
      [C, ["n2", "n3"]],
    ],
  );
  check(
    "fight_id が文字列で来ても突き合う",
    plan(
      [{ id: "n1", report_code: "R1", fight_id: "7", category_id: A }],
      [{ report_code: "R1", fight_id: 7, category_id: B }],
    ),
    [[B, ["n1"]]],
  );
  check("注釈が無ければ空", plan([], [{ report_code: "R1", fight_id: 1, category_id: B }]), []);
  check(
    "数える",
    pc.countPullNoteMoves(
      new Map([
        [B, ["n1"]],
        [C, ["n2", "n3"]],
      ]),
    ),
    3,
  );
  check("分ける: 端数", pc.chunkOf([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  check("分ける: 空", pc.chunkOf([], 3), []);
  check("分ける: 0 以下の大きさでも止まらない", pc.chunkOf([1, 2], 0), [[1], [2]]);

  console.log("2. 配線");
  const sync = read("src/lib/server/pull-note-category-sync.ts");
  check("追従: server だけ", sync.startsWith('import "server-only";'), true);
  check(
    "追従: service role で読み書きする",
    sync.includes("createSupabaseServiceRoleClient()") && !sync.includes("createClient("),
    true,
  );
  check(
    "追従: 純関数で決める",
    sync.includes("planPullNoteCategoryMoves(notes, fights)"),
    true,
  );
  check(
    "追従: 書くのは category_id の 1 列だけ",
    (sync.match(/\.update\(/g) ?? []).length === 1 &&
      sync.includes(".update({ category_id: categoryId })"),
    true,
  );
  check("追従: 消さない・足さない", /\.(delete|insert|upsert)\(/.test(sync), false);
  check(
    "追従: 失敗しても投げない",
    sync.includes("} catch (e) {") && !/\bthrow\b/.test(sync),
    true,
  );

  const actions = read("src/lib/server/fflogs-fights-actions.ts");
  check(
    "割り当て: 貼ったレポートの注釈を追従させる",
    bodyOf(actions, "assignFflogsReportsToCategoryAction").includes(
      "await realignPullNoteCategories(codes)",
    ),
    true,
  );
  check(
    "再分類: 貼ったレポートの注釈を追従させる",
    bodyOf(actions, "recategorizeFflogsReportsAction").includes(
      "await realignPullNoteCategories(codes)",
    ),
    true,
  );
  for (const name of ["assignFflogsReportsToCategoryAction", "recategorizeFflogsReportsAction"]) {
    const body = bodyOf(actions, name);
    check(
      `${name}: 追従は admin の確認と pull の更新の後`,
      body.indexOf("assertAdminResult()") >= 0 &&
        body.indexOf("assertAdminResult()") < body.indexOf(".update({ category_id") &&
        body.indexOf(".update({ category_id") < body.indexOf("realignPullNoteCategories("),
      true,
    );
  }
  const fights = read("src/lib/server/fflogs-fights.ts");
  check(
    "同期: 後処理で追従させる (レポートを指定しない)",
    fights.includes("await realignPullNoteCategories()"),
    true,
  );
  check(
    "同期: 追従は、未分類の決め直しの後",
    fights.indexOf("re-attribution failed") >= 0 &&
      fights.indexOf("re-attribution failed") < fights.indexOf("await realignPullNoteCategories()"),
    true,
  );
  check(
    "追従: 注釈は range でページを送って読む (limit の 1 回で読まない)",
    // 説明の中の `.limit(2000)` は数えない (行の頭の、照会の続きだけを見る)。
    [(sync.match(/\n\s*\.range\(from, to\)/g) ?? []).length, /\n\s*\.limit\(/.test(sync)],
    [2, false],
  );

  // --- 3. 実物を動かす (2026-12-14 の見直し) ---
  // PostgREST は 1 回に 1000 行までしか返さない。以前は注釈を `.limit(2000)` の
  // 1 回で読んでいて、1000 行を超えた分が付け替えに追従しなかった。デモにも
  // 本番にも 1000 行を超える注釈は無く、画面からは確かめられない。
  console.log("3. 追従の実物を偽の DB につないで動かす: 注釈が 1000 行を超えるとき");
  {
    const DB_MAX_ROWS = 1000;
    check(
      "追従の import (差し替えるものと実物を用意したものだけ)",
      [...sync.matchAll(/(?:^|\n)import\s+(?:[^"';]*?from\s+)?"([^"]+)";/g)].map((m) => m[1]),
      ["server-only", "@/lib/supabase/server", "@/lib/logs/pull-note-category"],
    );
    const transpile = (source, fileName) =>
      ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
        fileName,
      }).outputText;
    const emit = (rel, js) => {
      const fp = join(outDir, rel);
      mkdirSync(dirname(fp), { recursive: true });
      writeFileSync(fp, js);
      return fp;
    };
    const rewrite = (js) =>
      js
        .replace(/^import ["']server-only["'];\n/m, "")
        .replace(/(from\s+["'])@\/lib\/([^"']+)(["'])/g, "$1../$2.js$3");
    emit("lib/supabase/server.js", "export function createSupabaseServiceRoleClient() { return globalThis.__pullNoteRealignCheck.client(); }\n");
    emit("lib/logs/pull-note-category.js", transpile(read("src/lib/logs/pull-note-category.ts"), "pull-note-category.ts"));
    const real = emit("lib/server/pull-note-category-sync.js", rewrite(transpile(sync, "pull-note-category-sync.ts")));
    // 対照: ページを送らない写し (1 ページ目だけ読んで抜ける = 直す前と同じ読める行数)。
    const PAGING_LINE = "if (rows.length < to - from + 1) break;";
    check("対照を作る行が、追従に 1 か所だけある", sync.split(PAGING_LINE).length - 1, 1);
    const broken = emit(
      "lib/server/pull-note-category-sync.nopaging.js",
      rewrite(transpile(sync.replace(PAGING_LINE, "break;"), "pull-note-category-sync.ts")),
    );
    const { realignPullNoteCategories } = await import(pathToFileURL(real).href);
    const { realignPullNoteCategories: realignWithoutPaging } = await import(pathToFileURL(broken).href);

    /** 偽の DB。`in()` で絞り、`order()` で並べ、`range()` / `limit()` を 1 回 1000 行まで返す。 */
    function makeDb(tables) {
      const state = { tables, reads: [], updates: 0, failAt: 0 };
      const answer = (q) => {
        let rows = state.tables[q.table] ?? [];
        for (const [, column, values] of q.ops.filter((o) => o[0] === "in")) {
          const wanted = new Set(values);
          rows = rows.filter((r) => wanted.has(r[column]));
        }
        const update = q.ops.find((o) => o[0] === "update");
        if (update) {
          state.updates += 1;
          for (const r of rows) Object.assign(r, update[1]);
          return { data: rows.map((r) => ({ id: r.id })), error: null };
        }
        const orders = q.ops.filter((o) => o[0] === "order").map((o) => [o[1], o[2]?.ascending === false ? -1 : 1]);
        const read = { table: q.table, orders: orders.map(([c, d]) => (d < 0 ? `${c} desc` : c)).join(","), from: 0, to: DB_MAX_ROWS - 1 };
        const range = q.ops.find((o) => o[0] === "range");
        const limit = q.ops.find((o) => o[0] === "limit");
        if (range) [read.from, read.to] = [range[1], range[2]];
        else if (limit) read.to = limit[1] - 1;
        state.reads.push(read);
        if (state.failAt && state.reads.length === state.failAt) {
          return { data: null, error: { message: "boom (偽の DB の失敗)" } };
        }
        const sorted = [...rows].sort((a, b) => {
          for (const [c, d] of orders) {
            if (a[c] < b[c]) return -d;
            if (a[c] > b[c]) return d;
          }
          return 0;
        });
        return { data: sorted.slice(read.from, Math.min(read.to + 1, read.from + DB_MAX_ROWS)), error: null };
      };
      const client = () => ({
        from(table) {
          const q = { table, ops: [] };
          const api = new Proxy(
            {},
            {
              get(_, prop) {
                if (prop === "then") return (resolve, reject) => new Promise((res) => res(answer(q))).then(resolve, reject);
                return (...args) => {
                  q.ops.push([prop, ...args]);
                  return api;
                };
              },
            },
          );
          return api;
        },
      });
      return { state, client };
    }
    const pad = (n) => String(n).padStart(5, "0");
    /** レポート `code` に注釈を `n` 件 (pull は 1〜50 に散らす)。作った時刻は連番の秒。 */
    const notesOf = (code, n, startSec = 0) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${code}-n${pad(i)}`,
        report_code: code,
        fight_id: (i % 50) + 1,
        category_id: A,
        created_at: new Date(Date.UTC(2026, 10, 1) + (startSec + i) * 1000).toISOString(),
      }));
    const fightsOf = (code, category) =>
      Array.from({ length: 50 }, (_, i) => ({ report_code: code, fight_id: i + 1, category_id: category }));
    async function run(db, codes, action = realignPullNoteCategories) {
      globalThis.__pullNoteRealignCheck = { client: db.client };
      const warn = console.warn;
      console.warn = () => {};
      try {
        const result = await action(codes);
        const notes = db.state.tables.fflogs_pull_notes;
        return { result, stillOld: notes.filter((n) => n.category_id === A).length, noteReads: db.state.reads.filter((r) => r.table === "fflogs_pull_notes") };
      } finally {
        console.warn = warn;
      }
    }
    const world = () => ({
      fflogs_pull_notes: [...notesOf("R1", 1500), ...notesOf("R2", 1200, 1500)],
      fflogs_fights: [...fightsOf("R1", B), ...fightsOf("R2", B)],
    });

    {
      const r = await run(makeDb(world()), ["R1", "R2"]);
      check("貼ったレポートの注釈 2,700 件: 全部が付け替え先へ動く", [r.result, r.stillOld], [{ ok: true, moved: 2700 }, 0]);
      check("  3 ページ読む (1000・1000・700)。id で並べる", r.noteReads.map((x) => [x.orders, x.from, x.to]), [["id", 0, 999], ["id", 1000, 1999], ["id", 2000, 2999]]);
    }
    {
      const db = makeDb({ fflogs_pull_notes: notesOf("R1", 1000), fflogs_fights: fightsOf("R1", B) });
      const r = await run(db, ["R1"]);
      check("ちょうど 1,000 件: 全部動く。次のページを読んで 0 行で抜ける (2 回)", [r.result, r.stillOld, r.noteReads.length], [{ ok: true, moved: 1000 }, 0, 2]);
    }
    {
      const r = await run(makeDb(world()), undefined);
      check("同期の後処理 (レポートを指定しない) 2,700 件: 新しい 2,000 件が動き、古い 700 件は次の回", [r.result, r.stillOld], [{ ok: true, moved: 2000 }, 700]);
      check("  2 ページ読む。新しい順 + id で並べる", r.noteReads.map((x) => [x.orders, x.from, x.to]), [["created_at desc,id", 0, 999], ["created_at desc,id", 1000, 1999]]);
    }
    {
      const db = makeDb(world());
      db.state.failAt = 2;
      const r = await run(db, ["R1", "R2"]);
      check("2 ページ目の読み取りが失敗: 途中までの注釈で動かさない", [r.result, r.stillOld, db.state.updates], [{ ok: false, moved: 0 }, 2700, 0]);
    }
    {
      const db = makeDb({ fflogs_pull_notes: [], fflogs_fights: [] });
      const r = await run(db, undefined);
      check("注釈が 0 件: 読み取り 1 回で終わる", [r.result, db.state.reads.length], [{ ok: true, moved: 0 }, 1]);
    }
    {
      const r = await run(makeDb(world()), ["R1", "R2"], realignWithoutPaging);
      check("対照 (ページを送らない写し): 1,000 件しか動かず、1,700 件が元のコンテンツに残る", [r.result, r.stillOld], [{ ok: true, moved: 1000 }, 1700]);
    }
  }
} finally {
  delete globalThis.__pullNoteRealignCheck;
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
