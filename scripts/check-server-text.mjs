/**
 * Server Action の日本語の失敗理由を表示言語に訳す仕組み (2026-10-01 監査 U-6)
 * の検査。
 * 実行: `node scripts/check-server-text.mjs [--stale]`
 *
 *   1. 訳す処理 (src/lib/i18n/server-text.ts) の境界: 完全一致 / 雛形 (先頭・
 *      途中・末尾の差し込み) / 「{見出し}に失敗しました」/ 文中の部分一致 /
 *      辞書に無い日本語はそのまま / 日本語表示では何もしない / トーストの
 *      差し替えと元に戻す処理
 *   2. **辞書の網羅**: src/lib/server と text-length-error.ts の `reason` の
 *      日本語 (文字列とテンプレート) と `dbError()` の見出しが、すべて
 *      src/lib/i18n/server-text-en.ts にあること。新しい日本語の理由を
 *      足したのに訳を足し忘れると、ここで落ちる
 *   3. 配線: root layout に ServerTextLocalizer があり、英語表示のときだけ
 *      辞書を読み込む。画面の中に出すエラー (`setError(r.reason)` など) は
 *      `sr(...)` で訳す。2026-12-08 (RC-5) から、複数行の呼び出しと、状態に
 *      入れた結果の `.reason` を表示で読む形 (`{c.reason}` など) も見る
 *
 * `--stale` を付けると、辞書にあるがソースから消えたキーを出す (棚卸し用)。
 */
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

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

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const outDir = mkdtempSync(join(tmpdir(), "server-text-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/i18n/server-text.ts",
      "src/lib/i18n/server-text-en.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  for (const f of readdirSync(outDir)) {
    if (!f.endsWith(".js")) continue;
    const fp = join(outDir, f);
    writeFileSync(
      fp,
      readFileSync(fp, "utf8").replace(
        /(from\s+["'])(\.\.?\/[^"']+?)(?<!\.js)(["'])/g,
        "$1$2.js$3",
      ),
    );
  }
  const st = await import(pathToFileURL(join(outDir, "server-text.js")).href);
  const { SERVER_TEXT_EN } = await import(
    pathToFileURL(join(outDir, "server-text-en.js")).href
  );
  const dict = st.compileServerTextDict(SERVER_TEXT_EN);
  const tr = (s) => st.localizeServerText(s, dict);

  console.log("1. 訳す処理");
  check("完全一致", tr("ADMIN ロールが必要です"), "The ADMIN role is required");
  check("日本語表示 (辞書なし) はそのまま", st.localizeServerText("ADMIN ロールが必要です", null), "ADMIN ロールが必要です");
  check("日本語を含まない文はそのまま", tr("discord api 429 (page 2)"), "discord api 429 (page 2)");
  check("dbError の見出し", tr("リンク作成に失敗しました"), "Failed to create the link");
  check("dbError の見出し (差し込みあり)", tr("native_schedule_sessions 削除に失敗しました"), "Failed to delete native_schedule_sessions");
  check("雛形: 先頭の差し込み", tr("3 行目: 日時の形式が不正です"), "Row 3: invalid date/time format");
  check(
    "雛形: 先頭の差し込みは空白までで、前の英文を取り込まない",
    tr("Import failed: 3 行目: 日時の形式が不正です"),
    "Import failed: Row 3: invalid date/time format",
  );
  check("雛形: 末尾の差し込み", tr("アルバムの取得に失敗しました: 404 Not Found"), "Failed to fetch the album: 404 Not Found");
  check("雛形: 差し込み 2 つ", tr("参加可能 3 人 < 必要 5 人"), "3 available < 5 required");
  check("雛形: 途中の差し込み", tr("ユーザー「alice」が見つかりません"), 'User "alice" was not found');
  check("英語の雛形に埋め込まれた理由", tr("Save failed: 保存できませんでした"), "Save failed: Could not save");
  check("英語の雛形に埋め込まれた dbError", tr("Save failed: カテゴリ作成に失敗しました"), "Save failed: Failed to create the content");
  check("文字列の後ろに続きがある理由", tr("暗号化保存に失敗: invalid key"), "Failed to store encrypted: invalid key");
  check("辞書に無い日本語はそのまま", tr("未知のエラーです"), "未知のエラーです");
  check("出席サマリー (文全体が「…に失敗しました」の固定文言)", tr("出席サマリーの取得に失敗しました"), "Failed to load the attendance summary");

  console.log("   トーストの差し替え");
  {
    const calls = [];
    const fake = {
      error: (msg, data) => calls.push(["error", msg, data]),
      success: (msg, data) => calls.push(["success", msg, data]),
      dismiss: () => calls.push(["dismiss"]),
    };
    const origError = fake.error;
    const restore = st.patchToastMethods(fake, tr);
    fake.error("ADMIN ロールが必要です");
    fake.success("ok", { description: "保存できませんでした" });
    const jsx = { type: "span" };
    fake.error(jsx);
    check("本文を訳す", calls[0], ["error", "The ADMIN role is required", undefined]);
    check("description を訳す", calls[1], ["success", "ok", { description: "Could not save" }]);
    check("文字列でない本文はそのまま", calls[2][1] === jsx, true);
    let translated = 0;
    const restore2 = st.patchToastMethods(fake, (s) => {
      translated += 1;
      return tr(s);
    });
    fake.error("ADMIN ロールが必要です");
    check("二重に掛けない (2 回目の差し替えは何もしない)", [calls[3][1], translated], ["The ADMIN role is required", 0]);
    restore2();
    restore();
    check("元に戻す", fake.error === origError, true);
    fake.error("ADMIN ロールが必要です");
    check("戻したあとは訳さない", calls[4][1], "ADMIN ロールが必要です");
    check("dismiss などは触らない", st.LOCALIZED_TOAST_METHODS.includes("dismiss"), false);

    // 2026-12-09 監査 RI-9: 種類ごとの既定の表示時間。
    const timed = [];
    const fake2 = {
      error: (msg, data) => timed.push(["error", msg, data]),
      success: (msg, data) => timed.push(["success", msg, data]),
    };
    const restore3 = st.patchToastMethods(fake2, (s) => s, { error: 8000 });
    fake2.error("x");
    fake2.error("x", { description: "d" });
    fake2.error("x", { duration: 2000 });
    fake2.success("ok");
    restore3();
    check("エラーは既定を長くする", timed[0], ["error", "x", { duration: 8000 }]);
    check("ほかの指定は残す", timed[1], ["error", "x", { description: "d", duration: 8000 }]);
    check("呼び出し側の指定を優先する", timed[2], ["error", "x", { duration: 2000 }]);
    check("指定の無い種類は触らない", timed[3], ["success", "ok", undefined]);
  }

  console.log("2. 辞書の網羅");
  {
    const JA = /[ぁ-んァ-ヶ一-龠ー]/;
    const files = [...walk("src/lib/server"), "src/lib/text-length-error.ts"];
    const literals = new Set();
    const templates = new Set();
    const labels = new Set();
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/\breason\s*[:=]\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
        if (!JA.test(m[2])) continue;
        if (m[1] === "`" && m[2].includes("${")) templates.add(m[2]);
        else literals.add(m[2]);
      }
      for (const m of src.matchAll(/dbError\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
        if (JA.test(m[2])) labels.add(m[2]);
      }
    }
    const miss = (set, dictPart) => [...set].filter((k) => !(k in dictPart)).sort();
    check(`reason の固定文言 ${literals.size} 件がすべて辞書にある`, miss(literals, SERVER_TEXT_EN.exact), []);
    check(`reason の雛形 ${templates.size} 件がすべて辞書にある`, miss(templates, SERVER_TEXT_EN.templates), []);
    check(`dbError の見出し ${labels.size} 件がすべて辞書にある`, miss(labels, SERVER_TEXT_EN.labels), []);
    check("抽出が空でない (検査が壊れていない)", literals.size > 100 && labels.size > 100, true);
    // 訳に日本語が残っていない / 雛形の差し込み数が合う
    const jaLeft = Object.entries({ ...SERVER_TEXT_EN.exact, ...SERVER_TEXT_EN.templates, ...SERVER_TEXT_EN.labels })
      .filter(([, en]) => JA.test(en)).map(([k]) => k);
    check("訳に日本語が残っていない", jaLeft, []);
    const holes = Object.entries({ ...SERVER_TEXT_EN.templates, ...SERVER_TEXT_EN.labels })
      .filter(([ja, en]) => (ja.match(/\$\{/g) ?? []).length !== new Set(en.match(/\{\d+\}/g) ?? []).size)
      .map(([k]) => k);
    check("雛形の差し込みの数が訳と合う", holes, []);
    if (process.argv.includes("--stale")) {
      const stale = [
        ...Object.keys(SERVER_TEXT_EN.exact).filter((k) => !literals.has(k)),
        ...Object.keys(SERVER_TEXT_EN.templates).filter((k) => !templates.has(k)),
        ...Object.keys(SERVER_TEXT_EN.labels).filter((k) => !labels.has(k)),
      ];
      console.log(`  (ソースから消えたキー ${stale.length} 件)`);
      for (const k of stale) console.log(`       ${k}`);
    }
  }

  console.log("3. 配線");
  {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    check("root layout に ServerTextLocalizer", /<ServerTextLocalizer locale=\{locale\} \/>/.test(layout), true);
    const loc = readFileSync("src/components/server-text-localizer.tsx", "utf8");
    // 2026-12-09 (RI-9): 表示時間の既定は表示言語に関係なく掛けるので、差し替え
    // 自体は日本語表示でも置く。辞書を読んで訳すのは英語表示のときだけ。
    check(
      "辞書を読むのは英語表示のときだけ",
      /if \(locale !== "en"\) return cleanup;\s*void loadServerTextEn\(\)/.test(loc),
      true,
    );
    check("辞書は遅延読み込み", /loadServerTextEn\(\)/.test(loc), true);
    check(
      "言語を切り替えたら元に戻す",
      /const cleanup = \(\) => \{\s*cancelled = true;\s*restore\(\);\s*\};/.test(loc.replace(/\r\n/g, "\n")),
      true,
    );
    check(
      "辞書が届いたら、先の差し替えを外してから掛け直す (二重には掛からない)",
      /restore\(\);\s*restore = patchToastMethods\(/.test(loc.replace(/\r\n/g, "\n")),
      true,
    );
    const hook = readFileSync("src/lib/i18n/use-server-text.ts", "utf8");
    check("辞書は dynamic import (日本語表示には配らない)", /import\("\.\/server-text-en"\)/.test(hook), true);
    const staticImports = walk("src").filter((f) => {
      const s = readFileSync(f, "utf8");
      return /from ["']@\/lib\/i18n\/server-text-en["']|from ["']\.\/server-text-en["']/.test(s);
    }).map((f) => relative(".", f).replace(/\\/g, "/"));
    check("辞書を静的に import している所が無い", staticImports, []);

    // 画面の中に出すエラー: 状態に入れるときに sr(...) で訳す。effect の中で
    // 入れるもの (依存を増やさないため) は、表示するときに sr(...) で訳す。
    const RENDER_TRANSLATED = {
      "src/components/portal/logs/pull-detail-panel.tsx": /\{sr\(state\.reason\)\}/,
      "src/components/portal/settings/logs-notify-section.tsx": /loadFailed\(sr\(loadError\)\)/,
      "src/components/portal/settings/report-discovery.tsx": /loadFailed\(sr\(loadError\)\)/,
    };
    // 2026-12-08 監査 RC-5: 状態に入れるときに sr(...) で訳しているので、
    // 表示側の `{state.reason}` はそのまま出してよいもの。
    const SET_TRANSLATED = {
      "src/components/portal/logs/mitigation-draft-panel.tsx": /reason: sr\(r\.reason\)/,
      "src/components/portal/logs/pull-detail-panel.tsx": /setLeadUp\(\{ kind: "error", reason: sr\(r\.reason\) \}\)/,
    };
    // Server Action の日本語の理由ではないもの (訳の対象外)。
    const NOT_SERVER_TEXT = {
      // Promise の reject 理由 (chunk の読み込み失敗の判定に使う。表示しない)
      "src/components/portal/chunk-error-handler.tsx": /event\.reason/,
      // DB の生のエラー文 (error.message) を診断用に font-mono で出す server component
      "src/app/(portal)/category/page.tsx": /\{result\.reason\}/,
    };
    // 理由をコードとして受け取り、自前で文言に変える関数 (訳の経路が別)
    const CODE_TRANSLATORS = /\b(?:humanizeFflogsSyncReason|explainNoMatchReason)\($/;
    const raw = [];
    for (const f of [...walk("src/components"), ...walk("src/app")]) {
      const rel = relative(".", f).replace(/\\/g, "/");
      if (rel.includes("/api/") || !rel.endsWith(".tsx")) continue;
      const text = readFileSync(f, "utf8").replace(/\r\n/g, "\n");
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        // 2026-12-08 監査 RC-5 で広げた: 以前は `set*(` と `.reason` が同じ行に
        // あるときだけ見ていたため、次の形が素通りしていた。
        //   - 複数行に分かれた呼び出し (`setError(\n  m.x(result.reason))`)
        //   - 状態に入れた結果を表示で読む (`{c.reason}` /
        //     `m.x.errorPrefix(\n  importResult.reason ?? …)` /
        //     `t.discordError(it.reason ?? …)`)
        // そこで `.reason` を読む箇所をすべて拾い、次のものだけを除く:
        //   - 真偽の判定・比較 (`x.reason &&` / `x.reason ?` / `=== ` など)
        //   - 文の中に toast. (トーストは横取りして訳す) か sr( がある
        //   - 値を運ぶだけの代入 (`reason: r.reason` / `fatal = r.reason` /
        //     `const msg = … r.reason`)。
        //     ただし set*( の中なら状態に入るので対象 (従来どおり)
        //   - 理由のコードを文言に変える関数の引数
        for (const m of line.matchAll(/[\w)\]]\.reason\b/g)) {
          const after = line.slice(m.index + m[0].length);
          if (/^\s*(?:&&|\?(?![?.])|===|!==|\)\s*(?:\{|return\b|$))/.test(after)) continue;
          if (/^\.(?:includes|startsWith|endsWith)\(/.test(after)) continue; // 判定に使うだけ
          if (/^\s*(?:\?\?=|=(?!=))/.test(after)) continue; // 代入の左辺
          const before = line.slice(0, m.index + 1);
          if (CODE_TRANSLATORS.test(before.replace(/[\w.]+$/, ""))) continue;
          // 文の頭まで遡る (8 行まで)。`;` `{` `}` `=>` で終わる行、JSX の
          // 開きタグの行、コメントの行で止める。
          let ctx = line;
          for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
            const t = lines[j].trim();
            if (/[;{}]$/.test(t) || /=>$/.test(t) || /^<|^\{\/\*|^\/\/|^\/?\*/.test(t)) break;
            ctx = lines[j] + "\n" + ctx;
          }
          if (/\btoast\.|\bsr\(/.test(ctx)) continue;
          const inSetter = /\bset[A-Z]\w*\(/.test(ctx);
          const plumbing =
            /^\s*(?:const|let)\s+\w+\s*=/.test(ctx) ||
            /\breason\s*:\s*[^,]*$/.test(before) ||
            /^\s*[\w.]+\s*(?:=|\?\?=)\s*[\w.]*$/.test(before) ||
            /\breason=\{[\w.]*$/.test(before);
          if (plumbing && !inSetter) continue;
          if (inSetter) {
            const rule = RENDER_TRANSLATED[rel];
            if (rule && rule.test(text)) continue;
          }
          const setRule = SET_TRANSLATED[rel];
          if (!inSetter && setRule && setRule.test(text)) continue;
          const nsRule = NOT_SERVER_TEXT[rel];
          if (nsRule && nsRule.test(line)) continue;
          raw.push(`${rel}:${i + 1}`);
        }
      });
    }
    check("画面の中に出すエラーは訳してから出す", raw, []);
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
