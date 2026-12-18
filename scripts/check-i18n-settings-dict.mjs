/**
 * 設定辞書の分離が崩れていないかの検査 (2026-09-09)。
 * 実行: `node scripts/check-i18n-settings-dict.mjs [--list]`
 *
 * ## なぜ要るのか
 *
 * `dict/*` 4 本を静的に合成して `MESSAGES[locale]` と添字アクセスする形だと
 * **ランタイム添字で tree-shake が効かず**、ja / en 全辞書が 1 つの chunk
 * (216KB raw / 72.5KB gz) になって**全ポータルページの初期 JS に載る**。
 * 設定辞書はその 31% を占めるのに、使うのは `next/dynamic` で遅延化済みの
 * 設定ダイアログの中だけだった (= 既存の lazy 化が文言側で相殺されていた)。
 *
 * 2026-09-09 に設定辞書を `SettingsMessagesProvider` 経由へ移したが、これは
 * **型では守れない**分離になっている:
 *
 *   - `Messages` の型は分離前と同じ (設定セクションも含む) ので tsc は通る
 *   - Provider の外側で `m.nativeMembers` を読むと **runtime で undefined**
 *   - 常時読み込みのモジュールが `dict/settings` を import すると、
 *     chunk が元に戻る (バンドルは増えるが、動くのでテストでは気付けない)
 *
 * どちらも実行時か実測でしか現れないので、ここで構造として固定する。
 *
 * ## 何を見るか
 *
 *   1. `dict/settings.ts` を import しているのは許可された経路だけか
 *      (`settings/settings-messages.tsx` と `lib/i18n/server.ts`)
 *   2. `"use client"` のファイルが、設定ダイアログの外から設定セクションを
 *      読んでいないか
 *
 * Server Component (`"use client"` なし) は `getMessages()` から**全部入り**を
 * 受け取るので対象外。
 *
 * `--list` を付けると、どのセクションがどちらの辞書に属するかを出す。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = "src";
const SETTINGS_DICT = "src/lib/i18n/dict/settings.ts";

/** `dict/settings.ts` を import してよいファイル (パスは `/` 区切り)。 */
const DICT_IMPORT_ALLOWED = new Set([
  // 設定ダイアログの chunk に辞書を載せる本体。
  "src/components/portal/settings/settings-messages.tsx",
  // Server Component 向けは全部入りを返す (server バンドルは初期 JS に載らない)。
  "src/lib/i18n/server.ts",
]);

/**
 * 設定セクションを読んでよい client ファイル。
 *
 * `src/components/portal/settings/**` と `settings-dialog.tsx` は
 * Provider の内側。下記は Provider の内側でだけ描画される部品
 * (描画元をたどって確認したもの)。
 */
const SECTION_USE_ALLOWED_PREFIXES = [
  "src/components/portal/settings/",
];
const SECTION_USE_ALLOWED_FILES = new Set([
  "src/components/portal/settings-dialog.tsx",
  // danger-zone-section (設定内) からのみ描画される確認ダイアログ。
  "src/components/portal/data-init-confirm-dialog.tsx",
]);

let failures = 0;
function fail(msg) {
  failures += 1;
  console.log(`  FAIL ${msg}`);
}
function ok(msg) {
  console.log(`  ok   ${msg}`);
}

/** ソースの全ファイル。 */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p.replace(/\\/g, "/"));
  }
  return out;
}

/** オブジェクトリテラルのトップレベルキー (インデント 2、括弧の対応で判定)。 */
function topLevelKeys(src, objName) {
  const start = src.indexOf(`export const ${objName}`);
  if (start < 0) return [];
  const open = src.indexOf("{", start);
  const keys = [];
  let depth = 0;
  let i = open;
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      const j = src.indexOf("\n", i);
      i = j < 0 ? src.length : j;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const j = src.indexOf("*/", i);
      i = j < 0 ? src.length : j + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      i += 1;
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === q) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === "{" || c === "[" || c === "(") {
      depth += 1;
      i += 1;
      continue;
    }
    if (c === "}" || c === "]" || c === ")") {
      depth -= 1;
      if (depth === 0) break;
      i += 1;
      continue;
    }
    if (depth === 1) {
      const m = /^\n {2}([A-Za-z][A-Za-z0-9_]*):/.exec(src.slice(i, i + 60));
      if (m) {
        keys.push(m[1]);
        i += m[0].length;
        continue;
      }
    }
    i += 1;
  }
  return keys;
}

const settingsSrc = readFileSync(SETTINGS_DICT, "utf8");
const settingsSections = topLevelKeys(settingsSrc, "ja");
if (settingsSections.length === 0) {
  fail("dict/settings.ts のセクションを 1 つも読み取れなかった (検査が壊れている)");
}

const baseSections = new Set();
for (const f of ["core", "content", "logs"]) {
  for (const k of topLevelKeys(
    readFileSync(`src/lib/i18n/dict/${f}.ts`, "utf8"),
    "ja",
  )) {
    baseSections.add(k);
  }
}

if (process.argv.includes("--list")) {
  console.log("[常時読み込み (core / content / logs)]");
  console.log("  " + [...baseSections].sort().join(" "));
  console.log("\n[設定ダイアログの chunk (settings)]");
  console.log("  " + [...settingsSections].sort().join(" "));
  process.exit(0);
}

const files = walk(SRC);

console.log("[dict/settings.ts の import 元]");
{
  const offenders = [];
  for (const f of files) {
    if (f === SETTINGS_DICT) continue;
    const src = readFileSync(f, "utf8");
    if (!/from "(\.\.?\/)*(@\/lib\/i18n\/)?dict\/settings"/.test(src) &&
        !/i18n\/dict\/settings"/.test(src)) {
      continue;
    }
    if (!DICT_IMPORT_ALLOWED.has(f)) offenders.push(f);
  }
  if (offenders.length === 0) {
    ok(`許可された ${DICT_IMPORT_ALLOWED.size} 経路だけが import している`);
  } else {
    for (const f of offenders) {
      fail(
        `${f} が dict/settings を import している — 常時読み込みの chunk に ` +
          `辞書が戻る。設定ダイアログの部分木から使うか、文言を dict/content へ移すこと`,
      );
    }
  }
}

console.log("\n[設定セクションを Provider の外から読んでいないか]");
{
  const sectionRe = new RegExp(
    `\\bm\\.(${settingsSections.join("|")})\\b`,
    "g",
  );
  const offenders = [];
  let scanned = 0;
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    // Server Component は getMessages() から全部入りを受け取るので対象外。
    if (!/^\s*"use client";/m.test(src)) continue;
    if (
      SECTION_USE_ALLOWED_FILES.has(f) ||
      SECTION_USE_ALLOWED_PREFIXES.some((p) => f.startsWith(p))
    ) {
      continue;
    }
    scanned += 1;
    const hits = [...new Set([...src.matchAll(sectionRe)].map((m) => m[1]))];
    if (hits.length > 0) offenders.push([f, hits]);
  }
  if (offenders.length === 0) {
    ok(`client ${scanned} ファイルで参照なし`);
  } else {
    for (const [f, hits] of offenders) {
      fail(
        `${f} が設定セクション (${hits.join(", ")}) を読んでいる — 型は通るが ` +
          `runtime で undefined。文言を dict/content へ移すこと`,
      );
    }
  }
}

console.log("\n[分離の前提]");
{
  const client = readFileSync("src/lib/i18n/client.tsx", "utf8");
  const messages = readFileSync("src/lib/i18n/messages.ts", "utf8");
  if (/dict\/settings/.test(client)) {
    fail("lib/i18n/client.tsx が dict/settings に触れている (常時読み込み)");
  } else {
    ok("client.tsx は dict/settings を参照しない");
  }
  if (/^import \{[^}]*\} from "\.\/dict\/settings";$/m.test(messages)) {
    fail("messages.ts が dict/settings を値として import している");
  } else {
    ok("messages.ts の dict/settings 参照は型だけ");
  }
  const overlap = settingsSections.filter((s) => baseSections.has(s));
  if (overlap.length > 0) {
    fail(`セクション名が重複している (スプレッドで後勝ちに潰れる): ${overlap.join(", ")}`);
  } else {
    ok("セクション名の重複なし");
  }
}

// 2026-12-18: 同じ節に名前が 2 つあった。ダイアログの見出しは直書きの英語 (「FFLogs Sync」
// 「Members」「Danger Zone」ほか、日本語の表示でも英語のまま)、コマンドパレットと文書は
// 「FFLogs 連携」「メンバー一覧」「データの初期化」ほか。辞書の見出しとパレットの名前が
// 少し違う節もあった (「週制限の消化ウィンドウ」と「週制限のウィンドウ」)。
// パレットに載る節はどれも、見出しを辞書から読み、その日本語・英語がパレットの名前と同じにする。
console.log("\n[節の見出しとコマンドパレットの名前]");
{
  const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
  const coreSrc = read("src/lib/i18n/dict/core.ts");
  const paletteSrc = read("src/components/portal/command-palette.tsx");
  const dictSrcs = ["settings", "content", "core", "logs"].map((f) => read(`src/lib/i18n/dict/${f}.ts`));
  const sectionDir = "src/components/portal/settings";
  const sectionSrcs = readdirSync(sectionDir)
    .filter((n) => n.endsWith(".tsx"))
    .map((n) => [`${sectionDir}/${n}`, read(`${sectionDir}/${n}`)]);

  // パレットの節の一覧 (飛び先の id・名前のキー・出る方式・管理者だけか)。
  const listStart = paletteSrc.indexOf("const SETTINGS_SECTIONS");
  const listEnd = paletteSrc.indexOf("];", paletteSrc.indexOf("= [", listStart));
  const entries = [
    ...paletteSrc
      .slice(listStart, listEnd)
      .matchAll(/\{ id: "([a-z-]+)", key: "([A-Za-z]+)"(?:, modes: \[([^\]]*)\])?(, adminOnly: true)? \}/g),
  ].map((x) => ({
    id: x[1],
    key: x[2],
    modes: x[3] === undefined ? null : [...x[3].matchAll(/"([a-z]+)"/g)].map((y) => y[1]),
    adminOnly: x[4] !== undefined,
  }));

  // パレットの名前 (ja・en の順に 2 つの表)。
  const names = [...coreSrc.matchAll(/\n {4}sections: \{([\s\S]*?)\n {4}\}/g)].map((x) =>
    Object.fromEntries([...x[1].matchAll(/\n {6}([A-Za-z]+): "([^"]+)"/g)].map((y) => [y[1], y[2]])),
  );

  /** `<CollapsibleSection id="…" … title=…>` の見出しの式 (無ければ null)。 */
  function titleExpr(id) {
    for (const [f, src] of sectionSrcs) {
      const hit = new RegExp(`<CollapsibleSection\\s+id="${id}"[\\s\\S]*?\\btitle=(\\{[^}\\n]*\\}|"[^"\\n]*")`).exec(src);
      if (hit) return { file: f, expr: hit[1] };
    }
    return null;
  }

  /** 辞書の節の直下の `title:` (ja・en の順)。 */
  function dictTitles(sec) {
    const out = [];
    for (const src of dictSrcs) {
      let from = 0;
      for (;;) {
        const start = src.indexOf(`\n  ${sec}: {`, from);
        if (start < 0) break;
        const end = src.indexOf("\n  },", start);
        const t = /\n {4}title: "([^"]+)"/.exec(src.slice(start, end < 0 ? undefined : end));
        if (t) out.push(t[1]);
        from = start + 1;
      }
    }
    return out;
  }

  if (entries.length < 11 || names.length !== 2) {
    fail(`パレットの節 (${entries.length} 個) か名前の表 (${names.length} 個) を読めなかった (検査が壊れている)`);
  } else {
    const keys = entries.map((e) => e.key).sort().join(",");
    for (const [i, lang] of [[0, "ja"], [1, "en"]]) {
      if (Object.keys(names[i]).sort().join(",") !== keys) {
        fail(`パレットの名前の表 (${lang}) のキーが節の一覧と違う`);
      }
    }
    let same = 0;
    for (const { id, key } of entries) {
      const t = titleExpr(id);
      if (!t) {
        fail(`パレットの「${names[0][key]}」(${id}) の節が見つからない (CollapsibleSection の id が違う)`);
        continue;
      }
      const ref = /^\{m\.([A-Za-z]+)\.title\}$/.exec(t.expr);
      if (!ref) {
        fail(`${t.file} の見出し ${t.expr} が辞書の title を通っていない (直書きは日本語の表示でもそのまま出る)`);
        continue;
      }
      const titles = dictTitles(ref[1]);
      if (titles.length !== 2) {
        fail(`辞書の ${ref[1]}.title を ja / en の 2 つ読めなかった (${titles.length} 個)`);
      } else if (titles[0] !== names[0][key] || titles[1] !== names[1][key]) {
        fail(
          `${id} の見出し (${titles.join(" / ")}) とパレットの名前 (${names[0][key]} / ${names[1][key]}) が違う`,
        );
      } else {
        same += 1;
      }
    }
    if (same === entries.length) {
      ok(`パレットに載る ${same} 節とも、見出しを辞書から読み、パレットの名前と同じ`);
    }
  }

  // パレットの出し分け (`modes`) が、設定のダイアログの出し分け (`mode === …` の条件) と同じか。
  // 違うと、選んでもダイアログに節が無い候補が出る (2026-12-18 まで、同期式で「Discord 通知」など)。
  {
    const dialogSrc = read("src/components/portal/settings-dialog.tsx");
    const ALL = "disabled,native,sync";
    /** 部品の名前 → 節の id。 */
    const idOf = new Map();
    /** 節の id → 部品が管理者でないと何も描かないか (`if (!canEdit) return null`)。 */
    const selfHidden = new Map();
    for (const x of dialogSrc.matchAll(/import \{ (\w+Section) \} from "\.\/settings\/([a-z-]+)";/g)) {
      const src = read(`${sectionDir}/${x[2]}.tsx`);
      const id = /<CollapsibleSection\s+id="([a-z-]+)"/.exec(src);
      if (id) {
        idOf.set(x[1], id[1]);
        selfHidden.set(id[1], /if \(!canEdit\) return null;/.test(src));
      }
    }
    /** 節の id → 管理者だけに出るか (ダイアログの条件に canEdit があるか、部品が自分で隠すか)。 */
    const adminOf = new Map();
    /** 節の id → 出る方式 (ダイアログの直前の `{… && (` の条件から。条件が無ければ全部)。 */
    const shownIn = new Map();
    for (const x of dialogSrc.matchAll(/<(\w+Section)\b/g)) {
      const id = idOf.get(x[1]);
      if (!id) continue;
      const cond = /\{([^{}]*?)&&\s*\(\s*$/.exec(dialogSrc.slice(0, x.index));
      const c = cond ? cond[1] : "";
      adminOf.set(id, /\bcanEdit\b/.test(c) || selfHidden.get(id) === true);
      shownIn.set(
        id,
        /mode === "native"/.test(c) ? "native"
          : /mode === "sync"/.test(c) ? "sync"
            : /mode !== "disabled"/.test(c) ? "native,sync"
              : /\bmode\b/.test(c) ? `読めない条件 (${c.trim()})`
                : ALL,
      );
    }
    let sameModes = 0;
    for (const { id, modes } of entries) {
      const want = shownIn.get(id);
      const have = modes === null ? ALL : [...modes].sort().join(",");
      if (want === undefined) {
        fail(`設定のダイアログに ${id} の節が見つからない`);
      } else if (want !== have) {
        fail(`${id} がパレットに出る方式 (${have}) と設定に出る方式 (${want}) が違う`);
      } else {
        sameModes += 1;
      }
    }
    if (entries.length > 0 && sameModes === entries.length) {
      ok(`パレットの ${sameModes} 節とも、候補に出る方式が設定のダイアログの出し分けと同じ`);
    }
    if (/if \(s\.modes && !s\.modes\.includes\(scheduleSourceMode\)\) continue;/.test(paletteSrc)) {
      ok("パレットは今の方式で出ない節を候補から外す");
    } else {
      fail("command-palette.tsx の候補の組み立てが modes を見ていない (方式で出ない節も候補に出る)");
    }
    // 管理者だけに出る節 (同じ日の 2 回目。前は管理者でない人にも 6 つが候補に出た)。
    let sameAdmin = 0;
    for (const { id, adminOnly } of entries) {
      const want = adminOf.get(id);
      if (want === undefined) continue; // 節が見つからないことは上で落としている
      if (want !== adminOnly) {
        fail(`${id} の adminOnly (${adminOnly}) が、設定で管理者だけに出るか (${want}) と違う`);
      } else {
        sameAdmin += 1;
      }
    }
    if (entries.length > 0 && sameAdmin === entries.length) {
      const n = entries.filter((e) => e.adminOnly).length;
      ok(`パレットの ${sameAdmin} 節とも、管理者だけか (${n} 節) が設定の出し分けと同じ`);
    }
    if (!entries.some((e) => e.adminOnly)) fail("adminOnly の節を 1 つも読めなかった (検査が壊れている)");
    if (/if \(s\.adminOnly && !canEdit\) continue;/.test(paletteSrc)) {
      ok("パレットは管理者でない人に管理者だけの節を出さない");
    } else {
      fail("command-palette.tsx の候補の組み立てが adminOnly を見ていない (管理者でない人にも出る)");
    }
  }

  // パレットに載らない節も、見出しの直書きはしない (日本語の表示で英語のまま出る)。
  // 節ごとに、開きタグの後の最初の title= を見る (同じファイルの次の節を飛ばさないように)。
  const literal = [];
  let seen = 0;
  for (const [f, src] of sectionSrcs) {
    for (const x of src.matchAll(/<CollapsibleSection\s+id="([a-z-]+)"/g)) {
      seen += 1;
      const first = /\btitle=(["{])([^"\n]*)/.exec(src.slice(x.index));
      if (first && first[1] === '"') literal.push(`${f} (${x[1]}: ${first[2]})`);
    }
  }
  if (seen < 11) fail(`設定の節を ${seen} 個しか読めなかった (検査が壊れている)`);
  // 畳めない節 (`<header>` の中の見出し) も同じ。2026-12-18 まで「Schedule Source Mode」
  // 「Native Schedules」「Recurring Slot」ほか 5 つが直書きの英語だった。
  let headers = 0;
  for (const [f, src] of sectionSrcs) {
    for (const x of src.matchAll(/<header\b[\s\S]*?<\/header>/g)) {
      headers += 1;
      for (const t of x[0].matchAll(/>\s*([^<>{}\s][^<>{}]*?)\s*</g)) literal.push(`${f} (見出し: ${t[1]})`);
    }
  }
  if (headers < 5) fail(`畳めない節の見出しを ${headers} 個しか読めなかった (検査が壊れている)`);
  if (literal.length === 0) {
    ok("設定の節の見出しに直書きの文字は無い");
  } else {
    for (const l of literal) fail(`見出しが直書き: ${l}`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
