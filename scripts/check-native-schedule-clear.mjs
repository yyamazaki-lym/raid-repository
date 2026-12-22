/**
 * 自前スケジュールの「予定を空にする」(2026-12-14、監査 RG-3) の検査。
 * 実行: `node scripts/check-native-schedule-clear.mjs`
 *
 *   1. 純関数 (src/lib/schedule/native-schedule-clear.ts): 中身の数え方・断る条件・
 *      確かめた時の数との突き合わせ
 *   2. 配線: 確認と実行が同じ確かめ (admin・id の形・既定でない・表示中でない・
 *      実在) を通る / 実行は数が合うときだけ消す / 消すのは予定だけ (スケジュールは
 *      消さない) / 画面は中身を読んでから確認を出し、確かめた数を渡す
 *   3. 前提: 予定に付く表 (出欠・紐づけたログ) が予定の削除で一緒に消える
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

/** `export async function name(` か `async function name(` の本体 (次の関数の手前まで)。 */
function bodyOf(src, name) {
  const m = src.match(new RegExp(`\\n(?:export )?async function ${name}\\(`));
  if (!m) return "";
  const start = m.index + 1;
  const rest = src.slice(start + 1);
  const next = rest.search(/\n(?:export )?(?:async )?function |\n\/\*\*\n/);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

const outDir = mkdtempSync(join(tmpdir(), "native-schedule-clear-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/schedule/native-schedule-clear.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  const sc = await import(pathToFileURL(join(outDir, "native-schedule-clear.js")).href);

  console.log("1. 純関数");
  const s = (raw_date, parsed_date, status) => ({ raw_date, parsed_date, status });
  check(
    "数・確定の数・期間 (並びに頼らない)",
    sc.summarizeScheduleSessions([
      s("2026/10/07(水) 21:00~23:00", "2026-10-07T12:00:00+00:00", "DECISION"),
      s("2026/09/30(水) 21:00~23:00", "2026-09-30T12:00:00+00:00", "CANCELLED"),
      s("2026/10/14(水) 21:00~23:00", "2026-10-14T12:00:00+00:00", "CANDIDATE"),
      s("2026/10/02(金) 21:00~23:00", "2026-10-02T12:00:00+00:00", "DECISION"),
    ]),
    {
      sessions: 4,
      confirmed: 2,
      firstDate: "2026/09/30(水) 21:00~23:00",
      lastDate: "2026/10/14(水) 21:00~23:00",
    },
  );
  check(
    "1 件なら最初と最後が同じ",
    sc.summarizeScheduleSessions([s("A", "2026-10-07T12:00:00+00:00", "CANDIDATE")]),
    { sessions: 1, confirmed: 0, firstDate: "A", lastDate: "A" },
  );
  check("0 件", sc.summarizeScheduleSessions([]), {
    sessions: 0,
    confirmed: 0,
    firstDate: null,
    lastDate: null,
  });
  check(
    "読めない日付の行も数には入れる (期間には使わない)",
    sc.summarizeScheduleSessions([s("X", "not a date", "DECISION"), s("B", "2026-10-07T12:00:00+00:00", "CANDIDATE")]),
    { sessions: 2, confirmed: 1, firstDate: "B", lastDate: "B" },
  );

  const D = "00000000-0000-0000-0000-0000000005e1";
  const X = "11111111-1111-4111-8111-111111111111";
  const Y = "22222222-2222-4222-8222-222222222222";
  check("既定は空にできない", sc.clearRefusal({ id: D, activeId: X, defaultId: D }), "default");
  check("表示中は空にできない", sc.clearRefusal({ id: X, activeId: X, defaultId: D }), "active");
  check("既定で表示中なら既定の理由", sc.clearRefusal({ id: D, activeId: D, defaultId: D }), "default");
  check("どちらでもなければ空にできる", sc.clearRefusal({ id: Y, activeId: X, defaultId: D }), null);

  check("数が合えば通す", sc.clearCountMatches(12, 12), true);
  check("増えていたら通さない", sc.clearCountMatches(12, 13), false);
  check("減っていたら通さない", sc.clearCountMatches(12, 11), false);
  check("0 件は通さない (空にする必要が無い)", sc.clearCountMatches(0, 0), false);
  check("数でない値は通さない", [sc.clearCountMatches("12", 12), sc.clearCountMatches(null, 0), sc.clearCountMatches(undefined, 0), sc.clearCountMatches(1.5, 1.5), sc.clearCountMatches(NaN, NaN), sc.clearCountMatches(-1, -1)], [false, false, false, false, false, false]);

  check("id を分ける", sc.chunkIds(["a", "b", "c"], 2), [["a", "b"], ["c"]]);
  check("id を分ける: 空", sc.chunkIds([], 100), []);

  console.log("\n2. 配線 (Server Action)");
  const actions = read("src/lib/server/native-schedules-actions.ts");
  const resolve = bodyOf(actions, "resolveClearTarget");
  const preview = bodyOf(actions, "previewNativeScheduleContentsAction");
  const clear = bodyOf(actions, "clearNativeScheduleSessionsAction");
  check("確かめの関数・確認・実行が見つかる", [resolve.length > 0, preview.length > 0, clear.length > 0], [true, true, true]);
  check(
    "確かめ: admin → id の形 → 既定・表示中 → 実在 の順",
    (() => {
      const at = ["assertAdminResult()", "isNativeScheduleId(rawId)", "clearRefusal({", '.from("native_schedules")'].map((t) => resolve.indexOf(t));
      return at.every((n) => n >= 0) && at.every((n, i) => i === 0 || at[i - 1] < n);
    })(),
    true,
  );
  check(
    "確かめ: 既定と表示中は理由を付けて断る",
    /if \(refusal === "default"\) \{\s*return \{ ok: false, reason: "既定のスケジュールの予定は空にできません" \};/.test(resolve) &&
      /if \(refusal === "active"\) \{\s*return \{ ok: false, reason: "表示中のスケジュールの予定は空にできません" \};/.test(resolve),
    true,
  );
  // 2026-12-14 の見直し: 表示中のスケジュールは、読めなかったら断る
  // (読み取りの失敗で既定に倒れる `getActiveNativeScheduleId()` で判定しない)。
  const STRICT_GUARD =
    /const activeId = await readActiveNativeScheduleIdStrict\(\);\s*if \(activeId === null\) \{\s*return \{ ok: false, reason: "表示中のスケジュールを確かめられませんでした" \};\s*\}/;
  check(
    "確かめ: 表示中は今の値を読み、読めなければ断る (断るかの判定より前)",
    STRICT_GUARD.test(resolve) && resolve.search(STRICT_GUARD) < resolve.indexOf("clearRefusal({") && /clearRefusal\(\{\s*id,\s*activeId,/.test(resolve),
    true,
  );
  {
    const del = bodyOf(actions, "deleteNativeScheduleAction");
    check(
      "削除: 表示中は今の値を読み、読めなければ断る (予定を数えるより前)",
      STRICT_GUARD.test(del) && del.search(STRICT_GUARD) < del.indexOf("if (id === activeId) {") && del.indexOf("if (id === activeId) {") < del.indexOf(".from("),
      true,
    );
  }
  check(
    "消す操作の判定に、読み取りの失敗で既定に倒れる読み方を使わない (import もしない)",
    [/import \{[^}]*\bgetActiveNativeScheduleId\b/.test(actions), actions.includes("await getActiveNativeScheduleId(")],
    [false, false],
  );
  for (const [name, body] of [["確認", preview], ["実行", clear]]) {
    check(
      `${name}: 最初に同じ確かめを通る`,
      /const target = await resolveClearTarget\(rawId\);\s*if \(!target\.ok\) return target;/.test(body) &&
        body.indexOf("resolveClearTarget(rawId)") < body.indexOf(".from("),
      true,
    );
  }
  check("確認: 書き込まない", /\.(delete|insert|update|upsert)\(/.test(preview), false);
  check(
    "確認: そのスケジュールの予定だけを読み、出欠とログは予定の id で数える",
    preview.includes('.eq("schedule_id", id)') &&
      /\.from\("native_schedule_attendances"\)\s*\.select\("session_id", \{ count: "exact", head: true \}\)\s*\.in\("session_id", ids\)/.test(preview) &&
      /\.from\("native_schedule_session_logs"\)\s*\.select\("id", \{ count: "exact", head: true \}\)\s*\.in\("native_session_id", ids\)/.test(preview),
    true,
  );
  check(
    "確認: 1000 行を超えても読み切る (ページを送る)",
    /\.range\(page \* CLEAR_PAGE, page \* CLEAR_PAGE \+ CLEAR_PAGE - 1\)/.test(preview) && preview.includes("if (got.length < CLEAR_PAGE) break;"),
    true,
  );
  check(
    "実行: 今の数を数え、確かめた時の数と違えば消さない",
    (() => {
      const count = clear.indexOf('.select("id", { count: "exact", head: true })');
      const guard = clear.indexOf("if (!clearCountMatches(expectedSessions, current)) {");
      const del = clear.indexOf(".delete()");
      return count >= 0 && count < guard && guard < del && /if \(!clearCountMatches\(expectedSessions, current\)\) \{\s*return \{\s*ok: false,/.test(clear);
    })(),
    true,
  );
  check(
    "実行: 消すのはそのスケジュールの予定だけ",
    (clear.match(/\.delete\(\)/g) ?? []).length === 1 &&
      /\.from\("native_schedule_sessions"\)\s*\.delete\(\)\s*\.eq\("schedule_id", id\)\s*\.select\("id"\);/.test(clear),
    true,
  );
  check("実行: スケジュール自体は消さない", /\.from\("native_schedules"\)\s*\.delete\(/.test(clear), false);
  check(
    "実行: 1 行も消えなかったら (RLS が黙って 0 行にした)「消しました」と言わない",
    /const removed = data\?\.length \?\? 0;[\s\S]{0,200}?if \(removed === 0\) return \{ ok: false, reason: "予定を消せませんでした" \};/.test(clear) &&
      clear.indexOf("if (removed === 0) return") < clear.indexOf("return { ok: true, removed };"),
    true,
  );
  check("実行: 欠けている日のキャッシュを捨てる", clear.includes("await invalidateMissingPracticeDays();"), true);
  check(
    "削除は今も「予定が残っていれば断る」",
    /if \(\(count \?\? 0\) > 0\) \{\s*return \{\s*ok: false,\s*reason: `予定が \$\{count\} 件残っています \(先に空にしてください\)`,/.test(bodyOf(actions, "deleteNativeScheduleAction")),
    true,
  );

  console.log("\n3. 配線 (画面)");
  const ui = read("src/components/portal/settings/native-schedules-section.tsx");
  const onClearAt = ui.indexOf("const onClear = async (row: NativeScheduleRow) => {");
  const onClear = onClearAt < 0 ? "" : ui.slice(onClearAt, ui.indexOf("\n  };\n", onClearAt));
  check(
    "中身を読む → 確認 → 実行 の順",
    (() => {
      const at = ["previewNativeScheduleContentsAction(row.id)", "await confirm({", "clearNativeScheduleSessionsAction(row.id, c.sessions)"].map((t) => onClear.indexOf(t));
      return at.every((n) => n >= 0) && at.every((n, i) => i === 0 || at[i - 1] < n);
    })(),
    true,
  );
  check("確認は取り消しが既定のボタン (destructive)", /confirmText: m\.nativeSchedules\.clearConfirmButton\(c\.sessions\),\s*destructive: true,/.test(onClear), true);
  check("取り消したら実行しない", /if \(!ok\) return;\s*startTransition\(async \(\) => \{\s*const r = await safeAction\(clearNativeScheduleSessionsAction\(/.test(onClear), true);
  check("予定が無ければ確認を出さずに知らせる", /if \(c\.sessions === 0\) \{\s*toast\.info\(m\.nativeSchedules\.clearNothing\(row\.name\)\);\s*return;/.test(onClear), true);
  check(
    "確認に消える中身を全部出す",
    ["sessions: c.sessions", "confirmed: c.confirmed", "attendances: c.attendances", "logs: c.logs", "first: c.firstDate", "last: c.lastDate"].every((t) => onClear.includes(t)),
    true,
  );
  check(
    "ボタンは既定と表示中で押せない",
    /disabled=\{\s*pending \|\|\s*checking \|\|\s*isActive \|\|\s*row\.id === DEFAULT_NATIVE_SCHEDULE_ID\s*\}\s*onClick=\{\(\) => void onClear\(row\)\}/.test(ui),
    true,
  );
  // 同じ名前のキーがほかの節にもあるので、`nativeSchedules` の節 (日本語・英語の
  // 2 つ) だけを切り出して数える。
  const dict = read("src/lib/i18n/dict/settings.ts");
  const blocks = [...dict.matchAll(/\n  nativeSchedules: \{\n([\s\S]*?)\n  \},\n/g)].map((m) => m[1]);
  check("nativeSchedules の節は日本語と英語の 2 つ", blocks.length, 2);
  for (const key of ["clearLabel", "clearLabelFor", "activeCannotClear", "defaultCannotClear", "clearCheckFailed", "clearNothing", "clearConfirmTitle", "clearConfirmDescription", "clearConfirmButton", "toastCleared"]) {
    check(
      `文言 ${key}: 日本語と英語の両方にある`,
      blocks.map((b) => new RegExp(`\\n    ${key}: `).test(`\n${b}`)),
      [true, true],
    );
  }

  console.log("\n4. 前提 (schema): 予定の削除で出欠と紐づけたログが一緒に消える");
  const schema = read("supabase/schema.sql");
  for (const [table, column] of [["native_schedule_attendances", "session_id"], ["native_schedule_session_logs", "native_session_id"]]) {
    const m = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table} \\(([\\s\\S]*?)\\n\\);`));
    check(
      `${table}.${column} → native_schedule_sessions(id) ON DELETE CASCADE`,
      new RegExp(`\\n\\s*${column}\\s+uuid NOT NULL\\s+REFERENCES public\\.native_schedule_sessions\\(id\\)\\s+ON DELETE CASCADE`).test(m?.[1] ?? ""),
      true,
    );
  }
  // 予定を参照する表が増えたら、確認に出す中身 (何が一緒に消えるか) を見直す。
  const referrers = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS public\.([a-z_]+) \(([\s\S]*?)\n\);/g)]
    .filter((m) => /REFERENCES public\.native_schedule_sessions\(id\)/.test(m[2]))
    .map((m) => m[1])
    .sort();
  const altered = [...schema.matchAll(/ALTER TABLE public\.([a-z_]+)\b[^;]*REFERENCES public\.native_schedule_sessions\(id\)/g)].map((m) => m[1]);
  check("予定を参照する表は、確認に出している 2 つだけ", [...new Set([...referrers, ...altered])].sort(), ["native_schedule_attendances", "native_schedule_session_logs"]);

  // --- 5. 実物を動かす ---
  console.log("\n5. Action の実物を偽の DB につないで動かす: 表示中のスケジュールを読めないとき");
  {
    const NATIVE_ACTIVE = "src/lib/schedule/native-active.ts";
    const APP_SETTINGS = "src/lib/supabase/app-settings.ts";
    const importsOf = (src) => [...src.matchAll(/(?:^|\n)import\s+(?:[^"';]*?from\s+)?"([^"]+)";/g)].map((m) => m[1]);
    // 実物を読むもの・偽物に差し替えるもの。import が増えたら、ここで扱いを決める。
    check("Action の import (差し替えるものと実物を用意したものだけ)", importsOf(actions), [
      "next/cache",
      "@/lib/supabase/server",
      "./auth",
      "./db-error",
      "@/lib/schedule/settings-keys",
      "@/lib/schedule/native-active",
      "@/lib/schedule/native-schedule-clear",
      "./practice-log-missing-days",
    ]);
    const activeSource = read(NATIVE_ACTIVE);
    check("native-active の import", importsOf(activeSource), ["server-only", "react", "@/lib/supabase/app-settings", "./settings-keys"]);
    const settingsSource = read(APP_SETTINGS);
    const KEY_STUBS = ["@/lib/schedule-top-text-keys", "@/lib/schedule/native-defaults", "@/lib/maintenance-schedule", "@/lib/schedule/recurring-frames"];
    check("app-settings の import", importsOf(settingsSource), ["server-only", "react", "./server", ...KEY_STUBS, "@/lib/schedule/settings-keys"]);

    const G = "globalThis.__nativeScheduleClearCheck";
    /** 一時ディレクトリの `lib/<dir>/<file>.js` から見た相対の import に直す。 */
    const rewrite = (js) =>
      js
        .replace(/^import ["']server-only["'];\n/m, "")
        .replace(/(from\s+["'])react(["'])/g, "$1../react.js$2")
        .replace(/(from\s+["'])next\/cache(["'])/g, "$1../next-cache.js$2")
        .replace(/(from\s+["'])@\/lib\/([^"']+)(["'])/g, "$1../$2.js$3")
        .replace(/(from\s+["'])(\.\/[^"']+?)(?<!\.js)(["'])/g, "$1$2.js$3");
    const transpile = (source, fileName) =>
      ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
        fileName,
      }).outputText;
    /** 実物と偽物を `dir` に組み立て、Action のモジュールを返す。 */
    async function build(dir, nativeActiveSource) {
      const emit = (rel, js) => {
        const fp = join(dir, rel);
        mkdirSync(dirname(fp), { recursive: true });
        writeFileSync(fp, js);
        return fp;
      };
      emit("lib/react.js", "export const cache = (fn) => fn;\n");
      emit("lib/next-cache.js", "export function revalidatePath() {}\n");
      emit("lib/server/auth.js", "export async function assertAdminResult() { return { ok: true }; }\n");
      emit("lib/server/practice-log-missing-days.js", "export async function invalidateMissingPracticeDays() {}\n");
      emit(
        "lib/supabase/server.js",
        `export async function createClient() { return ${G}.client(); }\nexport function createSupabaseServiceRoleClient() { return ${G}.client(); }\n`,
      );
      // 設定キーの名前だけを使うモジュールは、import している名前を文字列で返す偽物にする。
      for (const spec of KEY_STUBS) {
        const m = settingsSource.match(new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*"${spec}";`));
        const names = (m?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        emit(`lib/${spec.slice("@/lib/".length)}.js`, names.map((n) => `export const ${n} = "stub:${n}";`).join("\n") + "\n");
      }
      emit("lib/server/db-error.js", transpile(read("src/lib/server/db-error.ts"), "db-error.ts"));
      emit("lib/schedule/settings-keys.js", transpile(read("src/lib/schedule/settings-keys.ts"), "settings-keys.ts"));
      emit("lib/schedule/native-schedule-clear.js", transpile(read("src/lib/schedule/native-schedule-clear.ts"), "native-schedule-clear.ts"));
      emit("lib/supabase/app-settings.js", rewrite(transpile(settingsSource, "app-settings.ts")));
      emit("lib/schedule/native-active.js", rewrite(transpile(nativeActiveSource, "native-active.ts")));
      const fp = emit("lib/server/native-schedules-actions.js", rewrite(transpile(actions, "native-schedules-actions.ts")));
      return import(pathToFileURL(fp).href);
    }

    /**
     * 偽の DB。照会を記録し、`world` の中身から PostgREST と同じ形で返す。
     *   world.active: 設定の値 (undefined = 行が無い) / world.settings: "ok" | "error" | "throw"
     *   world.sessions: スケジュールの id → 予定の数
     */
    function makeDb(world) {
      const log = [];
      const answer = (q) => {
        const has = (name) => q.ops.some((o) => o[0] === name);
        const arg = (name, i = 1) => q.ops.find((o) => o[0] === name)?.[i];
        if (q.table === "app_settings") {
          if (world.settings === "throw") throw new Error("boom (偽の DB の例外)");
          if (world.settings === "error") return { data: null, error: { message: "boom (偽の DB の失敗)" } };
          if (has("in")) return { data: world.active === undefined ? [] : [{ key: "native_schedule_active_id", value: world.active }], error: null };
          return { data: world.active === undefined ? null : { value: world.active }, error: null };
        }
        const id = arg("eq", 2);
        if (q.table === "native_schedules") {
          if (has("delete")) {
            world.deletedSchedules.push(id);
            return { error: null };
          }
          return { data: id in world.sessions ? { id } : null, error: null };
        }
        if (q.table === "native_schedule_sessions") {
          const n = world.sessions[id] ?? 0;
          if (has("delete")) {
            world.clearedSchedules.push(id);
            world.sessions[id] = 0;
            return { data: Array.from({ length: n }, (_, i) => ({ id: `s${i}` })), error: null };
          }
          if (has("range")) {
            return { data: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, raw_date: `D${i}`, parsed_date: "2026-10-07T12:00:00+00:00", status: "CANDIDATE" })), error: null };
          }
          return { count: n, error: null };
        }
        return { count: 0, data: [], error: null };
      };
      const client = () => ({
        from(table) {
          const q = { table, ops: [] };
          const api = new Proxy(
            {},
            {
              get(_, prop) {
                if (prop === "then") {
                  return (resolve, reject) => {
                    log.push(q);
                    return new Promise((res) => res(answer(q))).then(resolve, reject);
                  };
                }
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
      return { log, client };
    }

    const ACTIVE = "33333333-3333-4333-8333-333333333333";
    const OTHER = "44444444-4444-4444-8444-444444444444";
    const UNREADABLE = { ok: false, reason: "表示中のスケジュールを確かめられませんでした" };
    const mod = await build(join(outDir, "real"), activeSource);
    const { DEFAULT_NATIVE_SCHEDULE_ID: DEFAULT_ID } = await import(pathToFileURL(join(outDir, "real/lib/schedule/settings-keys.js")).href);
    const newWorld = (over) => ({ active: ACTIVE, settings: "ok", sessions: { [DEFAULT_ID]: 5, [ACTIVE]: 3, [OTHER]: 3 }, deletedSchedules: [], clearedSchedules: [], ...over });
    /** 1 つの世界で、削除・確認・実行を 1 回ずつ呼ぶ。 */
    async function run(mod, world, id) {
      const db = makeDb(world);
      globalThis.__nativeScheduleClearCheck = { client: db.client };
      const warn = console.warn;
      console.warn = () => {};
      try {
        const preview = await mod.previewNativeScheduleContentsAction(id);
        const clear = await mod.clearNativeScheduleSessionsAction(id, 3);
        const del = await mod.deleteNativeScheduleAction(id);
        return {
          preview: preview.ok ? { ok: true, sessions: preview.contents.sessions } : preview,
          clear,
          del,
          cleared: world.clearedSchedules,
          deleted: world.deletedSchedules,
          writes: db.log.filter((q) => q.ops.some((o) => ["delete", "insert", "update", "upsert"].includes(o[0]))).length,
        };
      } finally {
        console.warn = warn;
      }
    }

    check("読める・表示中のスケジュール: 3 つとも断る (書き込み 0 回)", await run(mod, newWorld(), ACTIVE), {
      preview: { ok: false, reason: "表示中のスケジュールの予定は空にできません" },
      clear: { ok: false, reason: "表示中のスケジュールの予定は空にできません" },
      del: { ok: false, reason: "表示中のスケジュールは削除できません" },
      cleared: [],
      deleted: [],
      writes: 0,
    });
    check("読める・表示中でないスケジュール: 空にして、消せる (直しで断りすぎない)", await run(mod, newWorld(), OTHER), {
      preview: { ok: true, sessions: 3 },
      clear: { ok: true, removed: 3 },
      del: { ok: true },
      cleared: [OTHER],
      deleted: [OTHER],
      writes: 2,
    });
    for (const [label, settings] of [["失敗を返す", "error"], ["例外を投げる", "throw"]]) {
      check(`設定の読み取りが${label}・表示中のスケジュール: 3 つとも断る (書き込み 0 回)`, await run(mod, newWorld({ settings }), ACTIVE), {
        preview: UNREADABLE,
        clear: UNREADABLE,
        del: UNREADABLE,
        cleared: [],
        deleted: [],
        writes: 0,
      });
      check(`設定の読み取りが${label}・表示中でないスケジュール: これも断る (どれが表示中か分からない)`, await run(mod, newWorld({ settings }), OTHER), {
        preview: UNREADABLE,
        clear: UNREADABLE,
        del: UNREADABLE,
        cleared: [],
        deleted: [],
        writes: 0,
      });
    }
    for (const [label, active] of [["設定の行が無い", undefined], ["値が uuid の形でない", "not-a-uuid"]]) {
      const r = await run(mod, newWorld({ active }), OTHER);
      check(`${label} (読み取りは成功): 既定が表示中の扱いで、ほかは空にして消せる`, [r.clear, r.del, r.writes], [{ ok: true, removed: 3 }, { ok: true }, 2]);
    }
    {
      const r = await run(mod, newWorld({ settings: "error" }), DEFAULT_ID);
      check("読み取りが失敗・既定のスケジュール: 3 つとも断る (書き込み 0 回)", [r.preview.ok, r.clear.ok, r.del.ok, r.writes], [false, false, false, 0]);
    }

    // 対照: 読めなかったときに既定へ倒す写し (直す前と同じ動き)。
    const GUARD_LINE = "if (!r.ok) return null;";
    check("対照を作る行が、native-active に 1 か所だけある", activeSource.split(GUARD_LINE).length - 1, 1);
    const old = await build(join(outDir, "old"), activeSource.replace(GUARD_LINE, "if (!r.ok) return DEFAULT_NATIVE_SCHEDULE_ID;"));
    check("対照 (既定へ倒す写し): 読み取りの失敗で、表示中のスケジュールの予定が消え、スケジュールも消える", await run(old, newWorld({ settings: "error" }), ACTIVE), {
      preview: { ok: true, sessions: 3 },
      clear: { ok: true, removed: 3 },
      del: { ok: true },
      cleared: [ACTIVE],
      deleted: [ACTIVE],
      writes: 2,
    });
  }
} finally {
  delete globalThis.__nativeScheduleClearCheck;
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
