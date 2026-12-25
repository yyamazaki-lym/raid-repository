/**
 * 分析メモ (外部の AI が作った練習の分析、2026-12-23) の形と承認の検査。
 * 実行: `node scripts/check-analysis-memos.mjs`
 *
 * `src/lib/analysis-memo.ts` の実物を動かす。口 (REST) と画面の操作の権限・範囲は
 * `check-api-access.mjs` の 10 節、DB の関数の動きは PGlite で実際の schema.sql を
 * 流して確かめた (PR に結果を残した)。
 *
 *   1. 読めない入力は、直さずに断る (知らない欄・根拠なし・母数なし・時差なし)
 *   2. 上限は 1 か所 (`ANALYSIS_MEMO_LIMITS`)。DB の歯止めはそれより大きい
 *   3. 承認の直しは、文と採否だけ。根拠・数・種類は画面から変えられない
 *   4. 名前の警告・期間・同じ期間の数字
 *   5. 画面: AI の文を文字としてだけ出す・下書きは管理者にだけ渡す・色を付ける所の切り分け
 *   6. 技名などで探す・Discord に知らせる文と期間・新着の決め方 (2026-12-24)・日次が
 *      届いていない日 (2026-12-25)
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
  if (a === e) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`);
  }
}
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

const outDir = mkdtempSync(join(tmpdir(), "analysis-memos-check-"));
try {
  // CommonJS で出す (相対の import に拡張子が要らない)。
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc", "src/lib/analysis-memo.ts", "src/lib/analysis-memo-text.ts", "src/lib/analysis-memo-notice.ts",
      "--outDir", outDir, "--rootDir", "src/lib",
      "--target", "es2022", "--module", "commonjs", "--moduleResolution", "node10",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  const memo = (await import(pathToFileURL(join(outDir, "analysis-memo.js")).href)).default;
  const L = memo.ANALYSIS_MEMO_LIMITS;
  const TODAY = "2026-12-24";

  const evidence = [{ type: "pull", reportCode: "AbCd1234EfGh5678", fightId: 12 }];
  const finding = { type: "problem", text: "散開が遅れる", evidence };
  const base = {
    category: "dsr",
    kind: "weekly",
    subject: "2026-12-22",
    title: "突破率は横ばい",
    summary: "要約",
    findings: [finding],
    generator: "Muse",
    dataAsOf: "2026-12-29T08:54:00+09:00",
  };
  /** 読めたら null、断ったら理由。入力の誤り以外の例外は、そのまま落とす。 */
  const refuse = (payload) => {
    try {
      memo.parseAnalysisMemoInput(payload, TODAY);
      return null;
    } catch (e) {
      if (e.name !== "ReadApiInputError") throw e;
      return e.message;
    }
  };
  const withFinding = (over) => ({ ...base, findings: [{ ...finding, ...over }] });

  console.log("1. 入力");
  {
    const full = memo.parseAnalysisMemoInput(
      {
        ...base,
        body: "1 行目\r\n2 行目",
        findings: [
          {
            ...finding,
            count: { hit: 3, of: 10, label: "P4→P5" },
            previousCount: { hit: 1, of: 3 },
            relation: "continuing",
            tag: "position",
            evidence: [...evidence, ...evidence],
          },
          { type: "next", text: "塔の順を決める" },
        ],
      },
      TODAY,
    );
    check("省ける欄は null・空の配列にそろえる", full.findings[1], {
      type: "next", text: "塔の順を決める", count: null, previousCount: null, relation: null, tag: null, evidence: [],
    });
    check("改行は LF・時刻は UTC・同じ pull は 1 回だけ", [full.body, full.dataAsOf, full.findings[0].evidence.length], ["1 行目\n2 行目", "2026-12-28T23:54:00.000Z", 1]);
    const ok = {
      日次は火曜でなくてよい: { ...base, kind: "session-review", subject: "2026-12-23" },
      今日の分: { ...base, kind: "session-review", subject: TODAY },
      上限ちょうど: { ...base, title: "あ".repeat(L.title), summary: "あ".repeat(L.summary), body: "あ".repeat(L.body) },
      "null は省いたのと同じ": { ...base, body: null, findings: [{ ...finding, count: null, tag: null, relation: null }] },
    };
    check("通すもの", Object.fromEntries(Object.entries(ok).map(([k, v]) => [k, refuse(v)])), Object.fromEntries(Object.keys(ok).map((k) => [k, null])));
    const bad = {
      本文が配列: [],
      "本文が null": null,
      知らない欄: { ...base, status: "approved" },
      項目の知らない欄: withFinding({ severity: "high" }),
      知らない種別: { ...base, kind: "adhoc" },
      対象が無い: { ...base, subject: undefined },
      対象の形: { ...base, subject: "2026/12/22" },
      実在しない日: { ...base, kind: "session-review", subject: "2026-02-30" },
      まだ来ていない日: { ...base, kind: "session-review", subject: "2026-12-25" },
      週次が水曜始まり: { ...base, subject: "2026-12-16" },
      題名が空白だけ: { ...base, title: "  " },
      題名に改行: { ...base, title: "a\nb" },
      題名が長い: { ...base, title: "あ".repeat(L.title + 1) },
      制御文字: { ...base, summary: "a\u0007b" },
      片割れのサロゲート: { ...base, summary: "a\ud800b" },
      項目が無い: { ...base, findings: [] },
      項目が多い: { ...base, findings: Array.from({ length: L.findings + 1 }, () => finding) },
      課題に根拠が無い: withFinding({ evidence: [] }),
      良くなった点に根拠が無い: withFinding({ type: "progress", evidence: undefined }),
      母数の無い数: withFinding({ count: { hit: 3 } }),
      母数より多い数: withFinding({ count: { hit: 4, of: 3 } }),
      "母数が 0": withFinding({ count: { hit: 0, of: 0 } }),
      前回の数だけ: withFinding({ previousCount: { hit: 1, of: 3 } }),
      知らない関係: withFinding({ relation: "worse" }),
      知らないタグ: withFinding({ tag: "unknown-tag" }),
      数えない印のタグ: withFinding({ tag: "discard" }),
      根拠が多い: withFinding({ evidence: Array.from({ length: L.evidence + 1 }, (_, i) => ({ ...evidence[0], fightId: i + 1 })) }),
      "根拠が pull 以外": withFinding({ evidence: [{ type: "video", url: "https://example.com" }] }),
      ログの番号の形: withFinding({ evidence: [{ ...evidence[0], reportCode: "../etc" }] }),
      "pull の番号が 0": withFinding({ evidence: [{ ...evidence[0], fightId: 0 }] }),
      時差の無い時刻: { ...base, dataAsOf: "2026-12-29T08:54:00" },
      実在しない時刻: { ...base, dataAsOf: "2026-13-29T08:54:00Z" },
    };
    const passed = Object.entries(bad).filter(([, v]) => refuse(v) === null).map(([k]) => k);
    check(`断るもの ${Object.keys(bad).length} 通りを、どれも通さない`, passed, []);
    const ja = Object.values(bad).map(refuse).filter((x) => /[ぁ-んァ-ヶ一-龠]/.test(x ?? ""));
    check("理由は英語 (応答にそのまま出す)", ja, []);
    const print = (over) => memo.analysisMemoFingerprint(memo.parseAnalysisMemoInput({ ...base, ...over }, TODAY));
    check("同じ内容の見分け: 時刻だけの違いは同じ・文と根拠の違いは別", [print({ dataAsOf: "2026-12-29T09:30:00+09:00" }) === print({}), print({ summary: "別" }) === print({}), print(withFinding({ evidence: [{ ...evidence[0], fightId: 13 }] })) === print({})], [true, false, false]);
  }

  console.log("\n2. 上限と DB の歯止め");
  {
    const schema = read("supabase/schema.sql");
    const sane = /ADD CONSTRAINT analysis_memos_sane\s*CHECK \(([\s\S]*?)\n {2}\);/.exec(schema)?.[1] ?? "";
    const max = (column) => Number(new RegExp(`char_length\\(${column}\\) (?:<=|BETWEEN 1 AND) (\\d+)`).exec(sane)?.[1] ?? 0);
    const tight = ["title", "summary", "body", "generator"].filter((c) => max(c) < L[c] * 2);
    check("DB の歯止めは、アプリの上限の 2 倍以上 (上限を緩めるときに schema を変えずに済む)", tight, []);
    check("  └ 却下の理由も入る", max("review_note") >= L.reviewNote, true);
    // いちばん大きい入力 (全部の項目が上限の長さ・日本語) が、項目の歯止めに収まる。
    const biggest = memo.parseAnalysisMemoInput(
      {
        ...base,
        findings: Array.from({ length: L.findings }, () => ({
          type: "problem", text: "あ".repeat(L.findingText), count: { hit: 1, of: 1_000_000, label: "あ".repeat(L.countLabel) },
          previousCount: { hit: 1, of: 1_000_000 }, relation: "continuing", tag: "position",
          evidence: Array.from({ length: L.evidence }, (_, i) => ({ type: "pull", reportCode: "A".repeat(64), fightId: 100000 + i })),
        })),
      },
      TODAY,
    );
    const bytes = Buffer.byteLength(JSON.stringify(biggest.findings, null, 1));
    const cap = Number(/octet_length\(findings::text\) <= (\d+)/.exec(sane)?.[1] ?? 0);
    check(`  └ いちばん大きい項目の一覧 (${bytes} バイト) も入る`, bytes < cap, true);
  }

  console.log("\n3. 承認の直し");
  {
    const stored = {
      title: "題名", summary: "要約",
      findings: memo.parseAnalysisMemoInput({ ...base, findings: [finding, { type: "next", text: "次" }, { ...finding, text: "三つ目" }] }, TODAY).findings,
      body: "長文",
    };
    const review = (over = {}) => ({
      title: "題名", summary: "要約", includeBody: true,
      findings: stored.findings.map((f, index) => ({ index, text: f.text })), ...over,
    });
    const run = (r) => {
      try {
        return memo.applyAnalysisMemoReview(stored, r);
      } catch (e) {
        if (e.name !== "ReadApiInputError") throw e;
        return "断る";
      }
    };
    check("何も変えなければ「直した」にしない", [run(review()).edited, run(review()).content], [false, stored]);
    const picked = run(review({ findings: [{ index: 2, text: "直した" }, { index: 0, text: "散開が遅れる" }], includeBody: false }));
    check("採用した項目だけを、元の並びで残す", [picked.edited, picked.content.findings.map((f) => f.text), picked.content.body], [true, ["散開が遅れる", "直した"], null]);
    check("  └ 根拠は保存してあったまま", picked.content.findings.map((f) => f.evidence), [evidence, evidence]);
    const bad = {
      "根拠を送ってくる": review({ findings: [{ index: 0, text: "x", evidence: [] }] }),
      "本文を送ってくる": review({ body: "差し替え" }),
      項目が無い: review({ findings: [] }),
      無い番号: review({ findings: [{ index: 3, text: "x" }] }),
      負の番号: review({ findings: [{ index: -1, text: "x" }] }),
      同じ番号が二つ: review({ findings: [{ index: 0, text: "x" }, { index: 0, text: "y" }] }),
      文が空: review({ findings: [{ index: 0, text: " " }] }),
      長文の指定が文字列: review({ includeBody: "true" }),
      形が違う: null,
    };
    check("形の違う直しは断る", Object.entries(bad).filter(([, r]) => run(r) !== "断る").map(([k]) => k), []);
    check("壊れた行は、読める項目だけ出す (画面を落とさない)", [memo.readStoredFindings([finding, { type: "x" }, null]).length, memo.readStoredFindings("x"), memo.readStoredFindings(null)], [1, [], []]);
  }

  console.log("\n4. 名前・期間・数字");
  {
    const content = { title: "Taro の位置", summary: "要約", findings: [{ ...finding, count: { hit: 1, of: 2, label: "はなこ担当" } }], body: "旧名さん" };
    check("題名・数の見出し・長文の名前を拾う (大文字と小文字を区別しない)", memo.memberNamesIn(content, ["taro", "はなこ", "旧名", "いない人"]), ["taro", "はなこ", "旧名"]);
    check("1 文字の名前は見ない (ふつうの文に当たる)", memo.memberNamesIn(content, ["位", " "]), []);
    check("  └ 全角と半角・見えない文字の違いはそろえて拾う。中身のほかの文 (出力元の名前) も見る", [memo.memberNamesIn({ ...content, title: "ＴＡ\u200bＲＯとﾊﾅｺ" }, ["taro", "ハナコ"]), memo.memberNamesIn(content, ["じろう"], "じろうの AI")], [["taro", "ハナコ"], ["じろう"]]);
    check("  └ 探せる名前か (空・1 文字・見えない文字だけは探せない)", ["太郎", "位", " ", "\u200b\u200b"].map(memo.isCheckableName), [true, false, false, false]);
    const blank = { status: "archived", title: memo.ERASED_TEXT, summary: memo.ERASED_TEXT, findings: [] };
    check(
      "中身を消した行かは、項目が空のときだけ (題名と要約を - と書いて送っても、消した行に見せられない)",
      [blank, { ...blank, findings: [finding] }, { ...blank, findings: undefined }, { ...blank, status: "approved" }].map(memo.isErasedMemo),
      [true, false, false, false],
    );
    check("週次は火〜月・日次はその日・年をまたぐ", [memo.analysisMemoPeriod("weekly", "2026-12-29"), memo.analysisMemoPeriod("session-review", "2026-12-23")], [{ from: "2026-12-29", to: "2027-01-04" }, { from: "2026-12-23", to: "2026-12-23" }]);
    check("知らない種別・形の違う対象は null (画面を落とさない)", [memo.storedAnalysisMemoPeriod("daily", "2026-12-23"), memo.storedAnalysisMemoPeriod("weekly", "x"), memo.storedAnalysisMemoPeriod("weekly", "")], [null, null, null]);
    check(
      "日ごとの数字を足す",
      memo.sumAnalysisMemoStats([
        { pulls: 30, kills: 0, phaseReachCounts: { 1: 30, 2: 10 } },
        { pulls: 20, kills: 1, phaseReachCounts: { 1: 20, 2: 8, 10: 1 } },
      ]),
      { days: 2, pulls: 50, kills: 1, phaseReach: [{ phase: 1, pulls: 50 }, { phase: 2, pulls: 18 }, { phase: 10, pulls: 1 }] },
    );
    check("割合は四捨五入", [memo.countPercent({ hit: 1, of: 3 }), memo.countPercent({ hit: 2, of: 3 })], [33, 67]);
  }

  console.log("\n5. 画面");
  {
    const dir = "src/components/portal/logs/";
    const ui = ["analysis-memos-card.tsx", "analysis-memo-row.tsx", "analysis-memo-search.tsx", "analysis-memo-review.tsx", "analysis-memo-parts.tsx"].map((f) => read(dir + f)).join("\n");
    check("HTML として出さない・画像を出さない", /dangerouslySetInnerHTML|<img|<Image|iframe/.test(ui), false);
    const hrefs = [...ui.matchAll(/href=\{([^}]*)\}/g)].map((x) => x[1]);
    // 動画の URL はサーバーが、登録してある動画から組む (check-api-access.mjs の 10 節)。
    check("押せるリンクは、根拠の pull から組み立てる FFLogs と、登録してある動画だけ", hrefs, ["buildFflogsReportUrl(e.reportCode, e.fightId)", "v.href"]);
    const { splitAnalysisText } = (await import(pathToFileURL(join(outDir, "analysis-memo-text.js")).href)).default;
    const marks = (s) => splitAnalysisText(s).filter((p) => p.phase || p.percent).map((p) => p.text);
    check(
      "色を付けるのは、フェーズと割合だけ (英数字に続く P4 や、ほかの数字は拾わない)",
      [marks("P4→P5 の突破率は30%、残HP 12.5 % と７０％"), marks("MP4・HP5・P4x・P0・#12・10回中3回・3 pull"), marks("P12の後、P1-P2")],
      [["P4", "P5", "30%", "12.5 %"], [], ["P12", "P1", "P2"]],
    );
    const samples = ["", "P4", "P4→P5", "a\n<b>P4</b> 30% https://example.com/P4?x=1%20\n", "🧭 P5 100%"];
    check("  └ 切り分けた文を並べると、元の文に戻る", samples.map((s) => splitAnalysisText(s).map((p) => p.text).join("") === s), samples.map(() => true));
    const page = read("src/app/(portal)/category/[slug]/logs/page.tsx");
    const guard = page.indexOf("await requireDiscordRoles(category.requiredRoleIds);");
    const load = page.indexOf("fetchAnalysisMemoOverview(category.id, canEdit, viewer.isDemoGuest ? null : viewer.discordId)");
    check("ページは、コンテンツのロールを確かめてから読む", guard > 0 && load > guard, true);
    const store = read("src/lib/server/analysis-memos.ts");
    check(
      "一覧は、下書きと公開していないメモを管理者にだけ渡す",
      [/isAdmin \? read\("draft", \d+\) : null/.test(store), /isAdmin \? read\("archived", ARCHIVED_LIMIT\) : null/.test(store), /isAdmin \? read\("archived", ARCHIVED_LIMIT, true\) : null/.test(store)],
      [true, true, true],
    );
    const limit = /const ARCHIVED_LIMIT = (\d+);/.exec(store)?.[1];
    const dict = read("src/lib/i18n/dict/logs.ts");
    check("公開していないメモの件数の説明が、読む件数と合う (日本語・英語)", [dict.split(`新しい方から ${limit} 件まで`).length - 1, dict.split(`The latest ${limit} at most`).length - 1], [2, 2]);
    // 根拠の番号 → 練習ログの行。カードは一覧の外にあるので、合図 (portal-commands) でつなぐ。
    const parts = read("src/components/portal/logs/analysis-memo-parts.tsx");
    const view = read("src/app/(portal)/category/[slug]/logs/logs-view.tsx");
    const dayRow = read("src/components/portal/logs/day-row.tsx");
    check(
      "根拠の番号は練習ログの行へ飛ぶ (送る側・受ける側・その日の pull を光らせる)",
      [parts.includes("requestShowPull({ reportCode: e.reportCode, fightId: e.fightId })"), view.includes("useEffect(() => onShowPull((pull) => showPull(pull)), []);"), view.includes("jumpPull={jump?.date === day.date ? jump.pull : null}")],
      [true, true, true],
    );
    // 逆向き: 練習日の行 → その日の日次。
    const [card, row, find] = ["analysis-memos-card.tsx", "analysis-memo-row.tsx", "analysis-memo-search.tsx"].map((f) => read(dir + f));
    check(
      "練習日の行は、その日の日次へ飛ぶ (送る側・カードが開く・残りに隠れた分を出す・探した結果をやめる)",
      [
        dayRow.includes("requestShowAnalysis(analysis.id)") && view.includes("analysis={dailyAnalyses[day.date] ?? null}"),
        card.includes("useEffect(() => onShowAnalysis((memoId) => show(memoId)), []);"),
        card.includes("if (page.memos.findIndex((x) => x.id === memoId) >= INITIAL) setShowAll(true);"),
        find.includes("useEffect(() => onShowAnalysis(() => backToList()), []);"),
      ],
      [true, true, true, true],
    );
    check("  └ 行の id は一覧の側だけに付ける (探した結果の同じ分析と重ねない)", row.includes("id={hit ? undefined : memoAnchorId(memo.id)}"), true);
    check("  └ リンクにするのは日次だけ (週次の始まりの日に付けない)", page.includes('.filter((x) => x.kind === "session-review")'), true);
    check("  └ 畳んでいて出ていなかった日も、飛んだら開く (合図の値から始めない)", [/const \[lastJump, setLastJump\] = useState<number \| null>\(null\);/.test(dayRow), dayRow.includes("useState<number | null>(jumpNonce)")], [true, false]);
  }

  {
    const ev = (reportCode, fightId) => ({ type: "pull", reportCode, fightId });
    const days = { A: "2026-12-05", B: "2026-12-03", C: "2026-12-03" };
    const got = (list) => memo.groupEvidence(list, (e) => days[e.reportCode] ?? null).map((g) => [g.date, g.nth, g.pulls.map((e) => e.reportCode + e.fightId).join(" ")]);
    check("根拠の pull は、練習日とログごとに古い日から、日の中は番号順に並べる (日付の分からないものは最後)", got([ev("X", 1), ev("A", 12), ev("B", 4), ev("A", 7)]), [["2026-12-03", null, "B4"], ["2026-12-05", null, "A7 A12"], [null, null, "X1"]]);
    check("  └ 同じ日のログが 2 本あれば、番号で分ける・1 本だけなら 1 つにまとまる", [got([ev("C", 1), ev("B", 1), ev("C", 2)]), got([ev("A", 1), ev("A", 2)])], [[["2026-12-03", 1, "C1 C2"], ["2026-12-03", 2, "B1"]], [["2026-12-05", null, "A1 A2"]]]);
  }

  console.log("\n6. 探す・Discord に知らせる・新着");
  {
    const now = Date.parse("2026-12-24T03:00:00Z");
    const seen = "2026-12-23T00:00:00.123456+00:00";
    check("新着は、前に見た時刻より後に公開したもの", ["2026-12-23T00:00:01Z", "2026-12-23T00:00:00.123Z", "2026-12-22T23:59:59Z", null].map((at) => memo.isNewMemo(at, memo.newMemosSince(seen, now))), [true, false, false, false]);
    check("  └ まだ見ていない人には、この 1 週間に公開したものだけ・印を出さない人には何も", [["2026-12-17T03:00:01Z", "2026-12-17T02:59:59Z"].map((at) => memo.isNewMemo(at, memo.newMemosSince(null, now))), memo.isNewMemo("2026-12-24T00:00:00Z", null)], [[true, false], false]);
    // 練習の翌朝 4 時に取り込み → その日の昼まで待つ。時刻はどれも日本時間。
    const jst = (s) => Date.parse(`${s}:00+09:00`);
    const missing = (days, received, at) =>
      memo.missingDailyMemos({ importedMs: new Map(Object.entries(days).map(([d, t]) => [d, jst(t)])), received, nowMs: jst(at) });
    const DAY = { "2026-12-24": "2026-12-25T04:00" };
    const SINCE = ["2026-12-22"];
    check("日次が届いていない日は、取り込みの後の朝の、昼 12 時から出す", [missing(DAY, SINCE, "2026-12-25T11:59"), missing(DAY, SINCE, "2026-12-25T12:00")], [[], ["2026-12-24"]]);
    const lateImport = (at) => ["2026-12-31T12:00", "2027-01-01T11:59", "2027-01-01T12:00"].map((now) => missing({ "2026-12-30": at }, SINCE, now).length);
    check("  └ 朝の送信に間に合わない取り込み (9 時から) は、次の日の昼まで待つ (年をまたぐ)", [lateImport("2026-12-31T08:59"), lateImport("2026-12-31T09:00"), lateImport("2026-12-31T23:30")], [[1, 1, 1], [0, 0, 1], [0, 0, 1]]);
    check("  └ 届いた日・日次を始める前の日・始めた日・日次が 1 件も無いコンテンツは出さない", [missing(DAY, [...SINCE, "2026-12-24"], "2026-12-26T12:00"), missing({ "2026-12-21": "2026-12-22T04:00", "2026-12-22": "2026-12-23T04:00" }, SINCE, "2026-12-26T12:00"), missing(DAY, [], "2026-12-26T12:00")], [[], [], []]);
    const week = Object.fromEntries(["23", "24", "26"].map((d) => [`2026-12-${d}`, `2026-12-${Number(d) + 1}T04:00`]));
    check("  └ 新しい順に、7 日前の練習日まで (日本の日付で数える)", [memo.MISSING_DAILY_DAYS, missing(week, SINCE, "2026-12-30T23:59"), missing(week, SINCE, "2026-12-31T00:00")], [7, ["2026-12-26", "2026-12-24", "2026-12-23"], ["2026-12-26", "2026-12-24"]]);
  }
  {
    const content = { title: "題名", summary: "要約の塔", findings: [{ ...finding, text: "光の波動で崩れる" }, { ...finding, count: { hit: 1, of: 2, label: "ＨＰ低下" } }], body: "長文の頭割り" };
    const got = (q) => {
      const r = memo.searchAnalysisMemo(content, q);
      return r && [r.findings.map((f) => content.findings.indexOf(f)), r.bodyOnly];
    };
    check("語が出てくる項目だけを返す (数の見出しも・全角と半角をそろえる)", [got("波動"), got("hp低下")], [[[0], false], [[1], false]]);
    check("  └ 題名と要約だけ・長文だけ・どこにも無い・空", [got("塔"), got("頭割り"), got("無い語"), got("  ")], [[[], false], [[], true], null, null]);
    const { splitByQuery } = (await import(pathToFileURL(join(outDir, "analysis-memo-text.js")).href)).default;
    const hits = (s, q) => splitByQuery(s, q).filter((p) => p.hit).map((p) => p.text);
    check("印を付けるのは探した語だけ (大文字と小文字を区別しない)", [hits("波動と波動", " 波動 "), hits("Akh Morn / AKH MORN", "akh morn"), hits("波動", ""), hits("İ波動", "波動")], [["波動", "波動"], ["Akh Morn", "AKH MORN"], [], []]);
    const texts = [["波動と波動", "波動"], ["a波動b", "波動"], ["", "x"], ["aaa", "aa"], ["P4の波動\n30%", "動\n3"]];
    check("  └ 切り分けた文を並べると、元の文に戻る", texts.map(([s, q]) => splitByQuery(s, q).map((p) => p.text).join("") === s), texts.map(() => true));

    const { isRecentPeriod, formatAnalysisMemoNotice, NOTICE_MAX_AGE_DAYS } = (await import(pathToFileURL(join(outDir, "analysis-memo-notice.js")).href)).default;
    const week = (from) => memo.analysisMemoPeriod("weekly", from);
    check("知らせるのは、終わってから 1 週間までの分 (先週は出し、その前の週は出さない)", [NOTICE_MAX_AGE_DAYS, isRecentPeriod(week("2026-12-15"), "2026-12-28"), isRecentPeriod(week("2026-12-15"), "2026-12-29"), isRecentPeriod(week("2026-12-22"), TODAY)], [7, true, false, true]);
    const text = formatAnalysisMemoNotice({ categoryName: "絶**もう", weekly: false, period: { from: "2026-12-22", to: "2026-12-22" }, title: "題\n名", summary: "> 引用\n\n-# 小さい\n- 点\ndiscord.gg/abc と <@1>", url: null });
    check("  └ 見出し・引用・箇条書き・招待・メンションを、文字としてだけ出す", text.replaceAll("\u200b", "<Z>").split("\n"), [
      "🧭 **絶\\*\\*もう** の AI の分析 (日次 2026-12-22)",
      "**題 名**",
      "\\> 引用",
      "\\-# 小さい",
      "\\- 点",
      "discord.gg<Z>/abc と <<Z>@1>",
    ]);
    const longest = formatAnalysisMemoNotice({ categoryName: "*".repeat(60), weekly: true, period: week("2026-12-15"), title: "*".repeat(L.title), summary: "*".repeat(L.summary), url: "https://example.com/category/x/logs" });
    check("  └ いちばん長い文でも、Discord の 2000 字に収まる (リンクが切れない)", longest.length < 2000, true);
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
