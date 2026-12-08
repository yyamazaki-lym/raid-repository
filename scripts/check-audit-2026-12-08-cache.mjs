/**
 * 2026-12-08 監査のキャッシュ 2 件 (RA-4 / RA-5) の検証。
 * 実行: `node scripts/check-audit-2026-12-08-cache.mjs`
 *
 * RA-4: 「ウェブに公開」しただけのシートは、軽減表の全行の表 (export) が常に
 *   denied (ログイン画面の HTML) になる。失敗はプロセス内に 30 秒しか覚えないので、
 *   新しいインスタンスと 30 秒ごとに描画の中で Google を往復していた。
 *   → redis-swr に `deniedTtlSeconds` (「非公開だった」印を保存先に置く) を足し、
 *     sheet-table の全行の表だけで使う。一時的な失敗は印にしない。
 * RA-5: 公開デモの「ログが欠けている日」は 60 秒の SWR。書き込みの直後の
 *   router.refresh() が古い値を受け取り、中止にした日・記録した日が残っていた。
 *   → redis-swr に `invalidate(arg)` を足し、欠けている日を変える書き込みの
 *     Server Action が返る前に await して捨てる。
 *
 *   (a) 純ロジック: 偽の保存先 / after / 時計で redis-swr.ts を動かす
 *   (b) 静的: sheet-table の配線、loadSheetFullGrid の denied / transient の分け方、
 *       欠けている日を変える Action がすべて返る前に捨てていること
 *
 * ⚠ tsc は `process.execPath` + `node_modules/typescript/bin/tsc` で起動する
 *   (`npx` 経由は Windows で失敗する。check-sheet-swr.mjs と同じ)。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) console.log(`  ok   ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`);
  }
}

const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
/** コメントを落とす。文字列の中は残す。 */
function code(src) {
  let out = "";
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
    } else if (c === "/" && n === "*") {
      const j = src.indexOf("*/", i + 2);
      i = j < 0 ? src.length : j + 2;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * 偽の部品一式 (check-sheet-swr.mjs と同じ形)。`store` は複数のインスタンス
 * (createRedisSwr を作り直す) で共有できる。after は溜めて `flush()` で流す。
 */
function rig({ now = 1_000_000 } = {}) {
  const state = {
    t: now,
    data: new Map(),
    ttls: new Map(),
    ops: [],
    afters: [],
    logs: [],
    fetches: [],
    lockHeld: false,
    delThrows: false,
  };
  const store = {
    async get(key) {
      state.ops.push(`get ${key}`);
      return state.data.get(key) ?? null;
    },
    async set(key, entry, ttl) {
      state.ops.push(`set ${key}`);
      state.data.set(key, entry);
      state.ttls.set(key, ttl);
    },
    async del(key) {
      state.ops.push(`del ${key}`);
      if (state.delThrows) throw new Error("del failed");
      state.data.delete(key);
    },
    async acquire(key) {
      state.ops.push(`acquire ${key}`);
      if (state.lockHeld) return false;
      state.lockHeld = true;
      return true;
    },
  };
  const deps = {
    store,
    after(task) {
      if (typeof task !== "function") throw new Error("after には関数を渡す");
      state.afters.push(task);
    },
    now: () => state.t,
    log: (level, event) => state.logs.push(event),
  };
  async function flush() {
    while (state.afters.length) await state.afters.shift()();
    // 取り直しの印 (SET NX EX) は期限で消える。検査では flush ごとに外す。
    state.lockHeld = false;
  }
  return { state, deps, flush };
}

const OK = (v) => ({ ok: true, value: v });
const DENIED = { ok: false, kind: "denied", reason: "export returned html" };
const TRANSIENT = { ok: false, kind: "transient", reason: "export fetch failed" };
const KEY = (arg) => `k:${arg}`;

async function pureLogic(createRedisSwr) {
  /** `result` は関数 (呼ばれるたびに決める) か固定の値。 */
  const make = (r, result, extra = {}) =>
    createRedisSwr(r.deps, {
      storeKey: KEY,
      fetch: async (arg) => {
        r.state.fetches.push(arg);
        return typeof result === "function" ? result(arg) : result;
      },
      freshMs: 60_000,
      ttlSeconds: 86_400,
      failTtlMs: 30_000,
      timedOutReason: "timed out",
      ...extra,
    });
  const far = (r) => r.state.t + 6_000;

  console.log("(a) RA-4 非公開 (denied) を印として保存先に置く");
  {
    const r = rig();
    let result = DENIED;
    const opts = { deniedTtlSeconds: 600 };
    const swr = make(r, () => result, opts);
    check("初回は取得して失敗を返す", await swr.get("a", far(r)), { ok: false, reason: "export returned html" });
    check("初回の取得は 1 本", r.state.fetches.length, 1);
    await r.flush();
    const marker = r.state.data.get("k:a");
    check("保存先に「非公開だった」印を置いた (値は置かない)", marker && { denied: marker.denied, hasValue: "value" in marker }, { denied: "export returned html", hasValue: false });
    check("印の期限は deniedTtlSeconds", r.state.ttls.get("k:a"), 600);

    // 別のインスタンス (プロセス内の失敗メモが無い) でも Google に行かない。
    const other = make(r, () => result, opts);
    r.state.t += 5_000;
    check("別のインスタンス: 印から失敗を返す", await other.get("a", far(r)), { ok: false, reason: "export returned html" });
    check("別のインスタンス: 取得しない (描画の中で往復しない)", r.state.fetches.length, 1);
    check("別のインスタンス: 新しい印なら取り直しも予約しない", r.state.afters.length, 0);

    // 30 秒 (プロセス内の失敗メモ) を過ぎても、印が新しい間は取りに行かない。
    r.state.t += 30_000;
    await swr.get("a", far(r));
    check("30 秒過ぎても印が新しい間は取得しない", r.state.fetches.length, 1);

    // 後から共有した: 印が古くなったら、失敗を返しつつ応答の後に取り直す。
    result = OK([["h"]]);
    r.state.t += 30_000; // 印から 65 秒
    const third = make(r, () => result, opts);
    check("古い印: 描画は待たずに失敗を返す", await third.get("a", far(r)), { ok: false, reason: "export returned html" });
    check("古い印: 描画中は取得しない", r.state.fetches.length, 1);
    check("古い印: 取り直しを after に予約した", r.state.afters.length, 1);
    await r.flush();
    check("取り直しで値に置き換わった", r.state.data.get("k:a")?.value, [["h"]]);
    check("次の表示は値を返す (共有が反映される)", await third.get("a", far(r)), { ok: true, value: [["h"]] });
  }

  console.log("(a) RA-4 一時的な失敗 (transient) は印にしない");
  {
    const r = rig();
    const swr = make(r, TRANSIENT, { deniedTtlSeconds: 600 });
    check("失敗を返す", await swr.get("a", far(r)), { ok: false, reason: "export fetch failed" });
    await r.flush();
    check("保存先に何も置かない", r.state.data.has("k:a"), false);
    check("set も del もしない", r.state.ops.filter((o) => o.startsWith("set") || o.startsWith("del")), []);
    // 別のインスタンスはその場で取りに行く (一時的な失敗を共有に焼き付けない)。
    const other = make(r, OK([["x"]]), { deniedTtlSeconds: 600 });
    check("別のインスタンスは取り直して値を返す", await other.get("a", far(r)), { ok: true, value: [["x"]] });
  }

  console.log("(a) RA-4 印があるときの一時的な失敗は印を残す (denied に変えない・消さない)");
  {
    const r = rig();
    r.state.data.set("k:a", { fetchedAt: r.state.t - 61_000, denied: "export returned html" });
    const swr = make(r, TRANSIENT, { deniedTtlSeconds: 600 });
    await swr.get("a", far(r));
    await r.flush();
    check("印はそのまま", r.state.data.get("k:a"), { fetchedAt: r.state.t - 61_000, denied: "export returned html" });
  }

  console.log("(a) RA-4 対照: deniedTtlSeconds なしは従来どおり (消す・印を読まない)");
  {
    const r = rig();
    r.state.data.set("k:a", { fetchedAt: r.state.t - 61_000, value: "old" });
    const swr = make(r, DENIED);
    await swr.get("a", far(r));
    await r.flush();
    check("denied でキーを消す", r.state.data.has("k:a"), false);
    const r2 = rig();
    r2.state.data.set("k:a", { fetchedAt: r2.state.t, denied: "x" });
    const swr2 = make(r2, OK("v"));
    check("印を知らない設定では印を「無い」と同じに扱う", await swr2.get("a", far(r2)), { ok: true, value: "v" });
  }

  console.log("(a) RA-5 invalidate: 新しい値を捨てて次はその場で取得する");
  {
    const r = rig();
    r.state.data.set("k:a", { fetchedAt: r.state.t - 1_000, value: "before-write" });
    const swr = make(r, OK("after-write"));
    check("書き込み前は新しい値 (60 秒の SWR)", await swr.get("a", far(r)), { ok: true, value: "before-write" });
    check("invalidate がある", typeof swr.invalidate, "function");
    await swr.invalidate("a");
    check("保存先のキーを消した (after を待たずに)", r.state.data.has("k:a"), false);
    check("after に回していない (Action が返る前に済む)", r.state.afters.length, 0);
    check("次の描画はその場で取得した新しい値", await swr.get("a", Number.POSITIVE_INFINITY), { ok: true, value: "after-write" });
  }

  console.log("(a) RA-5 invalidate: 取得中の値で埋め戻さない");
  {
    const r = rig();
    r.state.data.set("k:a", { fetchedAt: r.state.t - 61_000, value: "old" });
    let release;
    const slow = new Promise((res) => (release = res));
    const swr = make(r, () => slow);
    await swr.get("a", far(r)); // 取り直しを予約
    const flushing = r.flush(); // 取り直しが走り出す (書き込みの前の DB を読んでいる)
    await tick();
    check("取り直しの取得が始まっている", r.state.fetches.length, 1);
    await swr.invalidate("a"); // ここで書き込み + 捨てる
    release(OK("stale-from-before-write"));
    await flushing;
    check("取得中だった値を保存先に書かない", r.state.data.has("k:a"), false);
  }

  console.log("(a) RA-5 invalidate: 描画中に始めた取得 (miss) に合流しない");
  {
    const r = rig();
    let n = 0;
    let release;
    const slow = new Promise((res) => (release = res));
    const swr = make(r, () => (++n === 1 ? slow : OK("fresh")));
    const p1 = swr.get("a", Number.POSITIVE_INFINITY); // 書き込みの前に始まった取得
    await tick();
    await swr.invalidate("a");
    check("invalidate の後の要求は新しく取得する", await swr.get("a", Number.POSITIVE_INFINITY), { ok: true, value: "fresh" });
    release(OK("stale"));
    await p1;
    await r.flush();
    check("古い取得の値は書かない / 新しい取得の値が残る", r.state.data.get("k:a")?.value, "fresh");
  }

  console.log("(a) RA-5 invalidate: 失敗メモも捨てる / 保存先の失敗は投げない");
  {
    const r = rig();
    let result = TRANSIENT;
    const swr = make(r, () => result);
    await swr.get("a", far(r));
    result = OK("v");
    check("対照: 失敗メモがある間は取りに行かない", await swr.get("a", far(r)), { ok: false, reason: "export fetch failed" });
    await swr.invalidate("a");
    check("invalidate の後は取りに行く", await swr.get("a", far(r)), { ok: true, value: "v" });
    r.state.delThrows = true;
    let threw = false;
    try {
      await swr.invalidate("a");
    } catch {
      threw = true;
    }
    check("保存先の del が失敗しても投げない", threw, false);
    check("失敗はログに出す", r.state.logs.includes("store invalidate failed"), true);
  }
}

/** `export async function NAME(` から次の `export ` までを返す (コメント抜き)。 */
function fnBody(src, name) {
  const s = code(src);
  const start = s.indexOf(`export async function ${name}(`);
  if (start < 0) return null;
  const next = s.indexOf("\nexport ", start + 1);
  return s.slice(start, next < 0 ? s.length : next);
}

const CALL = "await invalidateMissingPracticeDays()";

/**
 * 成功で返る箇所 (`return { ok: true`) のそれぞれについて、直前の return から
 * その return までの間に CALL があるか。成功の return が無い関数は本体に CALL が
 * あるかだけを見る。
 */
function invalidatesBeforeEverySuccess(body) {
  if (!body) return "missing function";
  if (!body.includes(CALL)) return "no call";
  const re = /return\s*\{\s*ok:\s*true/g;
  let m;
  let checked = 0;
  while ((m = re.exec(body))) {
    const before = body.slice(0, m.index);
    const prevReturn = before.lastIndexOf("return ");
    const seg = before.slice(prevReturn < 0 ? 0 : prevReturn + 1);
    if (!seg.includes(CALL)) return `success return #${checked + 1} without call`;
    checked += 1;
  }
  return "ok";
}

function staticChecks() {
  console.log("(b) RA-4 静的: sheet-table.ts");
  const sheet = code(read("src/lib/server/sheet-table.ts"));
  const swrBlock = (name) => {
    const i = sheet.indexOf(`const ${name} = createRedisSwr`);
    return i < 0 ? "" : sheet.slice(i, sheet.indexOf("});", i));
  };
  check("全行の表 (fullGridSwr) は denied を印として置く", /deniedTtlSeconds:/.test(swrBlock("fullGridSwr")), true);
  check("表 (tableSwr) は従来どおり (印を置かない)", /deniedTtlSeconds/.test(swrBlock("tableSwr")), false);
  check("タブ (tabsSwr) は従来どおり (印を置かない)", /deniedTtlSeconds/.test(swrBlock("tabsSwr")), false);
  const ttl = sheet.match(/FULL_GRID_DENIED_TTL_SECONDS\s*=\s*([0-9_ *]+);/);
   
  const ttlSeconds = ttl ? Function(`return ${ttl[1].replace(/_/g, "")}`)() : null;
  check("印の期限は短い (1 時間以内)", ttlSeconds !== null && ttlSeconds > 0 && ttlSeconds <= 3600, true);
  const load = sheet.slice(sheet.indexOf("async function loadSheetFullGrid("), sheet.indexOf("async function loadSheetTable("));
  check("loadSheetFullGrid: HTML (ログイン画面) は denied", /text\\\/html[\s\S]*?kind:\s*"denied"/.test(load), true);
  check("loadSheetFullGrid: 401 / 403 だけが denied、ほかの状態は transient", /status === 401 \|\| res\.status === 403[\s\S]*?denied \? "denied" : "transient"/.test(load), true);
  check("loadSheetFullGrid: 例外 (タイムアウト・DNS 等) は transient", /catch \(e\) \{\s*return \{\s*ok: false,\s*kind: "transient"/.test(load), true);

  console.log("(b) RA-5 静的: practice-log-missing-days.ts");
  const missing = code(read("src/lib/server/practice-log-missing-days.ts"));
  const inv = fnBody(read("src/lib/server/practice-log-missing-days.ts"), "invalidateMissingPracticeDays") ?? "";
  check("invalidateMissingPracticeDays を export している", inv.length > 0, true);
  check("本番 (デモでない) では何もしない", /^[^{]*\{\s*if \(!isPublicDemo\(\)\) return;/.test(inv), true);
  check("読みと消す側で同じ引数 (demoArg) を使う", /demoSwr\.get\(\s*demoArg\(/.test(missing) && /demoSwr\.invalidate\(demoArg\(/.test(inv), true);
  check("両方のモードを消す", /SCHEDULE_MODES[^=]*=\s*\["sync", "native"\]/.test(missing), true);
  check("全コンテンツを読んで消す", /from\("categories"\)\s*\.select\("id"\)/.test(inv), true);
  check("今日は JST 暦日 (jstYmdString)", /jstYmdString\(new Date\(\)\)/.test(inv), true);

  console.log("(b) RA-5 静的: 欠けている日を変える Action は返る前に捨てる");
  const targets = {
    "src/lib/server/practice-log-manual-actions.ts": [
      "saveManualPracticeDayAction",
      "deleteManualPracticeDayAction",
      "cancelMissingPracticeDayAction",
    ],
    "src/lib/server/native-schedule-actions.ts": [
      "setNativeScheduleSessionStatusAction",
      "deleteNativeScheduleSessionAction",
      "updateNativeScheduleSessionOptionalAction",
    ],
    "src/lib/server/categories-actions.ts": [
      "excludePastSessionAction",
      "restoreExcludedPastSession",
      "deleteStoredPastSession",
    ],
    "src/lib/server/fflogs-fights-actions.ts": [
      "syncFflogsFightsAction",
      "syncFflogsFightsAfterImportAction",
      "importFflogsReportsAction",
      "deleteFflogsReportAction",
      "assignFflogsReportsToCategoryAction",
      "recategorizeFflogsReportsAction",
    ],
  };
  for (const [file, names] of Object.entries(targets)) {
    const src = read(file);
    for (const name of names) {
      check(`${name}`, invalidatesBeforeEverySuccess(fnBody(src, name)), "ok");
    }
  }
  // 負の対照: 判定が「呼んでいない」「成功の return の後ろで呼ぶ」を見分けられる。
  check(
    "対照: 呼ばない関数を検出する",
    invalidatesBeforeEverySuccess("export async function f() {\n  return { ok: true };\n}"),
    "no call",
  );
  check(
    "対照: 2 つ目の成功の return の前に呼んでいないのを検出する",
    invalidatesBeforeEverySuccess(
      `export async function f() {\n  if (a) {\n    ${CALL};\n    return { ok: true };\n  }\n  return { ok: true };\n}`,
    ),
    "success return #2 without call",
  );
}

const outDir = mkdtempSync(join(tmpdir(), "audit-cache-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/server/redis-swr.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
      "--skipLibCheck",
    ],
    { stdio: "inherit" },
  );
  const { createRedisSwr } = await import(pathToFileURL(join(outDir, "redis-swr.js")).href);
  await pureLogic(createRedisSwr);
} catch (e) {
  failures += 1;
  console.log(`  FAIL (a) が途中で止まった: ${e instanceof Error ? e.stack : e}`);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
staticChecks();

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nall ok");
