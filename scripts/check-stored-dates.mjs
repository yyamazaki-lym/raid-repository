/**
 * 日付の扱いの検証 (2026-12-23、全体のスキャンの 9・16 番)。
 * 実行: `node scripts/check-stored-dates.mjs`
 *
 * 1. 自前作成式の開始の瞬間は、作った時の時刻 (`parsed_date`) ではなく、いまの
 *    開始時刻から組み立てる。以前は時刻を変えても、残り時間・「挑戦中」・
 *    カレンダーへの登録だけが古い時刻のままだった
 * 2. コンテンツの編集は、初クリアの日を変えたときだけ送る。以前は、別の項目を
 *    直して保存するたびに、時刻まで入っていた値が JST 0:00 に書き換わっていた
 * 3. 一覧のトロフィーは JST の暦日を渡す。UTC の日付だと、2 で 0:00 になった値が
 *    前の日になり「クリア動画が見つかりません」になっていた
 * 4. トロフィーで飛んだ先 (2026-12-25)。同じ日に動画が 2 本あればクリアの動画を選ぶ。
 *    日は JST の暦日で比べる (前は UTC の日付で、未明に投稿した動画が見つからなかった)。
 *    枠は人の操作だけで消す (前は、自動の送りの終わりで消えていた)
 * 5. 動画を手で足したときの初クリアの日 (2026-12-25)。取り込みと同じ決め方にする。
 *    前は、投稿日が取れないと、年の無い日付を題名に書いても登録した日になっていた
 * 6. 動画を手で足した後の、動画の長さと投稿日の取り直し (2026-12-25)。題名の日付を先に
 *    見る。前は、登録したときに入れた題名の日付を、直後に YouTube の公開日で消していた
 * 7. メンテナンスの件数 (2026-12-25)。DB の `+00:00` と JS の `.000Z` を文字列で比べて
 *    いて、変わっていない行も「更新」と数え、同じ値を書き直していた。同じ日 (JST) なら
 *    時刻が違っても書かない (2026-12-29。編集で入れた日は 0:00、再計算で決めた日は 22:00)
 * 8. 動画を足した・題名を直したときの投稿日 (2026-12-29)。前の題名の日付から決めた投稿日だけを
 *    決め直す。前は残っていて、年を書き間違えた題名を直しても 1 年前のままだった
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
/** 1 つの関数の宣言を、実物のファイルから切り出す。 */
function functionSource(file, name) {
  const src = read(file);
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const node = sf.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
  if (!node) throw new Error(`${file} に ${name} がありません`);
  return node.getText(sf).replace(/^export /, "");
}

const outDir = mkdtempSync(join(tmpdir(), "stored-dates-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/schedule/attendance-times.ts",
      "src/lib/jst-date.ts",
      "--outDir", outDir,
      "--rootDir", "src/lib",
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  // 拡張子なしの相対 import を Node で読める形にする。
  const jst = join(outDir, "jst-date.js");
  writeFileSync(jst, readFileSync(jst, "utf8").replace('"./app-timezone"', '"./app-timezone.js"'));

  const piece = (names, body) => {
    const file = join(outDir, `${names}.ts`);
    const js = ts.transpileModule(body, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    }).outputText;
    writeFileSync(file.replace(/\.ts$/, ".js"), js);
    return import(pathToFileURL(file.replace(/\.ts$/, ".js")).href);
  };

  console.log("1. 自前作成式の開始の瞬間");
  const { nativeSessionStart } = await import(
    pathToFileURL(join(outDir, "schedule", "attendance-times.js")).href
  );
  const row = (over) => ({
    raw_date: "2026/12/10(木) 21:00~23:00",
    parsed_date: "2026-12-10T12:00:00+00:00",
    start_time: null,
    ...over,
  });
  const start = (over, def = "21:00") => nativeSessionStart(row(over), def).toISOString();
  check("変えていなければ今までと同じ", start({}), "2026-12-10T12:00:00.000Z");
  check("日ごとに 22:30 へ変えた", start({ start_time: "22:30" }), "2026-12-10T13:30:00.000Z");
  check("既定の時刻を 20:00 へ変えた (個別の時刻なし)", start({}, "20:00"), "2026-12-10T11:00:00.000Z");
  check("個別の時刻が既定より優先", start({ start_time: "22:30" }, "20:00"), "2026-12-10T13:30:00.000Z");
  check("日付をまたぐ時刻でも、予定の日は動かない", start({ start_time: "00:30" }), "2026-12-09T15:30:00.000Z");
  check("日付を読めない形は保存した値のまま", start({ raw_date: "未定", start_time: "22:30" }), "2026-12-10T12:00:00.000Z");
  check(
    "一覧の組み立てがこの関数を使う",
    /date: nativeSessionStart\(s, defaultStartTime\),/.test(read("src/lib/schedule/native-fetch.ts")),
    true,
  );

  console.log("2. コンテンツの編集の初クリアの日");
  const form = read("src/components/portal/category-form-dialog.tsx");
  const { isoToDateInput, dateInputToIso } = await piece(
    "first-clear",
    `import { jstMidnightIso, jstYmdString } from "./jst-date.js";
${functionSource("src/components/portal/category-form-dialog.tsx", "isoToDateInput")}
${functionSource("src/components/portal/category-form-dialog.tsx", "dateInputToIso")}
export { isoToDateInput, dateInputToIso };`,
  );
  // 実物の判定と patch の式をそのまま動かす。
  const cond = /const firstClearChanged =\s*([\s\S]*?);\n/.exec(form)?.[1] ?? "";
  const spread = /\.\.\.\((firstClearChanged[\s\S]*?: \{\})\),\n/.exec(form)?.[1] ?? "";
  check("判定と patch の式が見つかる", [cond.length > 0, spread.length > 0], [true, true]);
  const patchOf = (firstClearDate, firstClearAt) =>
    new Function(
      "firstClearDate", "category", "isoToDateInput", "dateInputToIso",
      `const firstClearChanged = ${cond}; return ${spread};`,
    )(firstClearDate, firstClearAt === undefined ? undefined : { firstClearAt }, isoToDateInput, dateInputToIso);
  const CLEAR = "2026-04-01T13:00:00+00:00"; // JST 22:00
  check("変えていなければ送らない (時刻が残る)", patchOf(isoToDateInput(CLEAR), CLEAR), {});
  check("空のままなら送らない (取り込みが入れた値を消さない)", patchOf("", null), {});
  check("別の日へ変えたら JST 0:00 で送る", patchOf("2026-04-02", CLEAR), { first_clear_at: "2026-04-01T15:00:00.000Z" });
  check("消したら null を送る", patchOf("", CLEAR), { first_clear_at: null });
  check("新規作成で入れたら送る", patchOf("2026-04-02", undefined), { first_clear_at: "2026-04-01T15:00:00.000Z" });
  check("新規作成で空なら送らない", patchOf("", undefined), {});

  console.log("3. 一覧のトロフィー");
  const list = read("src/app/(portal)/category/category-list.tsx");
  const plain = /category\.firstClearAt && (category\.tabConfig[^?]*\?\.\["videos"\]\?\.enabled === false) \? \(([\s\S]*?)\) : category\.firstClearAt \? \(/.exec(list);
  const isPlain = (tabConfig) => new Function("category", `return ${plain?.[1]};`)({ tabConfig });
  check(
    "動画のタブを使わないコンテンツでは、リンクにしない (飛び先が 404 になる)",
    [isPlain({ videos: { enabled: false } }), isPlain({ videos: { enabled: true } }), isPlain({ loot: { enabled: false } }), isPlain(null), /<span[\s\S]*<Trophy /.test(plain?.[2] ?? ""), /<Link/.test(plain?.[2] ?? "<Link")],
    [true, false, false, false, true, false],
  );
  // リンクにする。ボタン + router.push だと、ページが動き出す前に押したときに何も起きない。
  const trophyLink = /<Link\s([^<]*?)>\s*<Trophy /.exec(list)?.[1] ?? "";
  check(
    "リンクで、JST の暦日を渡す (移った先で上へ送らない)",
    [
      trophyLink.includes("href={`/category/${category.slug}/videos?focusDate=${jstYmdString(new Date(category.firstClearAt))}`}"),
      trophyLink.includes("scroll={false}"),
      list.includes("router.push("),
    ],
    [true, true, false],
  );
  check("UTC の日付を切り出さない", /firstClearAt!?\.slice\(/.test(list), false);

  console.log("4. トロフィーで飛んだ先");
  await piece("content-groups", read("src/lib/content-groups.ts"));
  await piece("clear-detection", read("src/lib/clear-detection.ts").replace(/from "(\.\/[\w-]+)"/g, 'from "$1.js"'));
  await piece("title-date", read("src/lib/title-date.ts"));
  const { findClearVideo } = await piece(
    "clear-video",
    read("src/lib/clear-video.ts").replace(/from "(\.\/[\w-]+)"/g, 'from "$1.js"'),
  );
  const DAY = "2026-03-12";
  const NOON = "2026-03-12T03:00:00+00:00";
  const pick = (titles, name) =>
    findClearVideo(titles.map((title) => ({ title, postedAt: NOON, createdAt: NOON })), DAY, name)?.title ?? null;
  const SAVAGE = "万魔殿パンデモニウム零式:辺獄編";
  check(
    "同じ日の動画から、クリアの動画を選ぶ (零式は最終層のクリアを先に)",
    [
      pick(["1～3層消化", "4層クリア回"], SAVAGE),
      pick(["3層クリア", "4層れんしゅう", "4層クリア回"], SAVAGE),
      pick(["P5 練習", "クリア【DAY28】"], "絶アレキサンダー討滅戦"),
    ],
    ["4層クリア回", "4層クリア回", "クリア【DAY28】"],
  );
  check(
    "  └ 最終層の語が無ければクリアの語で、それも無ければ先頭を選ぶ",
    [pick(["消化", "CW零式4 初クリア"], SAVAGE), pick(["未クリア", "消化"], SAVAGE), pick([], SAVAGE)],
    ["CW零式4 初クリア", "未クリア", null],
  );
  check(
    "同じ日に別のコンテンツのクリアがあっても、このコンテンツの動画を選ぶ (それしか無ければ選ぶ)",
    [
      pick(["天獄零式 4層クリア", "辺獄零式 4層クリア"], SAVAGE),
      pick(["天獄零式 4層クリア", "4層れんしゅう"], SAVAGE),
      pick(["天獄零式 4層クリア"], SAVAGE),
    ],
    ["辺獄零式 4層クリア", "4層れんしゅう", "天獄零式 4層クリア"],
  );
  // 2026-12-29: 2 つのコンテンツを書いた題名の「クリア」は、語が付いている側だけのもの。
  const TWO = "天獄零式4層クリア＋絶竜詩42日目";
  const DSR = "絶竜詩戦争";
  check(
    "2 つのコンテンツを書いた題名では、「クリア」が付いた側の動画を選ぶ",
    [pick([TWO, "絶竜詩クリア"], DSR), pick(["天獄零式4層消化", TWO], "万魔殿パンデモニウム零式:天獄編"), pick([TWO, "絶竜詩 練習"], DSR)],
    ["絶竜詩クリア", TWO, TWO],
  );
  /** 題名・投稿日時・作成日時が 1 つの動画で、その日のものとして見つかるか。 */
  const LATER = "2026-04-01T03:00:00+00:00";
  const found = (title, postedAt, createdAt = LATER) => findClearVideo([{ title, postedAt, createdAt }], DAY, SAVAGE) !== null;
  check(
    "題名に日付が無ければ、投稿日を JST の暦日で比べる (0:00〜23:59)",
    ["2026-03-11T14:59:59Z", "2026-03-11T15:00:00Z", "2026-03-11T16:30:00+00:00", "2026-03-12T14:59:59Z", "2026-03-12T15:00:00Z"].map((at) => found("4層クリア", at)),
    [false, true, true, true, false],
  );
  check("  └ 投稿日が無ければ、行を作った日を JST で比べる", [found("4層クリア", null, "2026-03-11T16:30:00+00:00"), found("4層クリア", null, "2026-03-12T16:30:00+00:00")], [true, false]);
  check("  └ 題名に日付があれば、投稿日は見ない", [found("4層クリア【2026 03 12】", LATER), found("4層クリア【2026 03 11】", NOON, NOON), found("【3/12】4層クリア", LATER)], [true, false, true]);
  const { onUserMovesAway } = await piece("user-moves-away", read("src/lib/user-moves-away.ts"));
  /** 起きた出来事ごとに、枠を消すと言われた回数。 */
  const moves = (events, stop = false) => {
    const source = new EventTarget();
    let n = 0;
    const off = onUserMovesAway((target) => target === "inside", () => (n += 1), source);
    if (stop) off();
    return events.map(([type, props]) => {
      n = 0;
      const e = new Event(type);
      for (const [k, v] of Object.entries(props ?? {})) Object.defineProperty(e, k, { value: v });
      source.dispatchEvent(e);
      return n;
    });
  };
  const HUMAN = [["wheel"], ["touchmove"], ["pointerdown", { target: "outside" }], ["keydown", { key: "PageDown" }], ["keydown", { key: " " }]];
  check("枠は、ホイール・指・外を押す・画面を送るキーで消える", moves(HUMAN), [1, 1, 1, 1, 1]);
  check("  └ 自動の送り・枠の中を押す・ほかのキーでは消えない", moves([["scroll"], ["scrollend"], ["pointerdown", { target: "inside" }], ["keydown", { key: "a" }]]), [0, 0, 0, 0]);
  check("  └ 解除した後は呼ばない", moves(HUMAN, true), [0, 0, 0, 0, 0]);
  const videos = read("src/app/(portal)/category/[slug]/videos/videos-list.tsx");
  check(
    "  └ 動画の一覧が、この 2 つを使う",
    [
      videos.includes("findClearVideo(live, dateIso, categoryName)?.id ?? null"),
      read("src/app/(portal)/category/[slug]/videos/page.tsx").includes("categoryName={category.name}"),
      videos.includes("return onUserMovesAway("),
      /addEventListener\("scroll"/.test(videos),
    ],
    [true, true, true, false],
  );
  // 2026-12-29: ★ のみの絞り込みは次に開いたときも残る。飛んで来た先の 1 本は出す。
  const base = /const base = (favoritesOnly[\s\S]*?);\n/.exec(videos)?.[1] ?? "null";
  const shown = (favoritesOnly, showFocused, focusedVideoId) =>
    new Function("favoritesOnly", "showFocused", "focusedVideoId", "liveWithFav", `return ${base};`)(
      favoritesOnly, showFocused, focusedVideoId, [{ id: "star", isFavorite: true }, { id: "clear", isFavorite: false }, { id: "other", isFavorite: false }],
    )?.map((v) => v.id);
  check(
    "★ のみの絞り込み中でも、飛んで来た先の 1 本は出す (絞り込みを押した後・飛んで来ていないときは出さない)",
    [shown(true, true, "clear"), shown(true, false, "clear"), shown(true, true, null), shown(false, false, null)],
    [["star", "clear"], ["star"], ["star"], ["star", "clear", "other"]],
  );
  check(
    "  └ 飛んで来たら出し、絞り込みのボタンを押したら戻す",
    [
      /setFocusActive\(true\);\n\s*setShowFocused\(true\);\n\s*\}, \[focusedVideoId, focusKey\]\);/.test(videos),
      /const persistFavoritesOnly = \(next: boolean\) => \{\n\s*setFavoritesOnly\(next\);\n\s*setShowFocused\(false\);/.test(videos),
    ],
    [true, true],
  );
  /** 一覧のトロフィーから来たときに、実物の 2 つの式が出す知らせ。 */
  const notified = (focusDate, focusId, foundId) => {
    const body = /const notifyMissing = useEffectEvent\(\(dateIso: string\) => \{([\s\S]*?)\n  \}\);/.exec(videos)?.[1] ?? "";
    const effect = /useEffect\(\(\) => \{\n\s*(if \(focusDate[^\n]*notifyMissing\(focusDate\);)\n\s*\}, \[focusDate, focusId\]\);/.exec(videos)?.[1] ?? "throw new Error('知らせる所が無い');";
    const said = [];
    new Function(
      "focusDate", "focusId", "findClearVideoId", "toast", "m", "CLEAR_MISSING_TOAST",
      `const notifyMissing = (dateIso) => {${body}}; ${effect}`,
    )(focusDate, focusId, () => foundId, { error: (t, o) => said.push([t, o]) }, { videos: { clearVideoNotFound: (d) => d } }, "同じ ID");
    return said;
  };
  check(
    "一覧のトロフィーから来て、その日の動画が無ければ知らせる (重ねて出さない)",
    [notified(DAY, null, null), notified(DAY, null, "v"), notified(null, "v", null), notified(null, null, null)],
    [[[DAY, "同じ ID"]], [], [], []],
  );

  console.log("5. 動画を手で足したときの初クリアの日");
  await piece("youtube", read("src/lib/youtube.ts"));
  await piece("youtube-playlist", read("src/lib/youtube-playlist.ts").replace(/from "(\.\/[\w-]+)"/g, 'from "$1.js"'));
  // 実物の `createCategoryLink` を、保存と読み直しだけ偽物にして動かす。
  const { withFakes } = await piece(
    "create-link",
    `import { earliestClearIso } from "./youtube-playlist.js";
export function withFakes({ createCategoryLinkAction, createClient, maybeSetFirstClearAt }) {
  const safeAction = (p) => p;
  const rowToCategoryLink = (r) => r;
  const parseYouTubeId = () => null;
  const enrichVideoLinkDuration = async () => {};
  ${functionSource("src/lib/category-links-client.ts", "createCategoryLink")}
  return createCategoryLink;
}`,
  );
  /** 足した動画 1 本に対して、初クリアの日として渡した値の一覧。 */
  const clearOf = async (title, over = {}) => {
    const { name = SAVAGE, saved = { ok: true, linkId: "v" }, ...rest } = over;
    const link = { id: "v", kind: "video", categoryId: "c", title, url: "https://example.com/v", postedAt: null, createdAt: "2026-12-25T06:00:00+00:00", ...rest };
    const sent = [];
    const answer = { category_links: link, categories: name === null ? null : { name } };
    const create = withFakes({
      createCategoryLinkAction: async () => saved,
      createClient: () => ({
        from: (table) => {
          const q = { select: () => q, eq: () => q, single: async () => ({ data: answer[table], error: null }), maybeSingle: async () => ({ data: answer[table], error: null }) };
          return q;
        },
      }),
      maybeSetFirstClearAt: async (categoryId, iso) => void sent.push([categoryId, iso]),
    });
    const result = await create({ categoryId: "c", kind: link.kind, title, url: link.url });
    return [result.ok, ...sent.flat()];
  };
  const DEC20 = "2026-12-20T13:00:00.000Z";
  check("年の無い日付でも、題名の日付にする (投稿日が取れないとき)", await clearOf("【12/20】4層クリア"), [true, "c", DEC20]);
  check("  └ 年まで書いた日付・投稿日と違う日付でも、題名の日付にする", [await clearOf("【2026 12 20】4層クリア"), await clearOf("12月20日 4層クリア", { postedAt: "2026-12-23T03:00:00+00:00" })], [[true, "c", DEC20], [true, "c", DEC20]]);
  check("  └ 年をまたいで足したら、前の年の日にする", await clearOf("【12/31】4層クリア", { createdAt: "2027-01-01T03:00:00+00:00" }), [true, "c", "2026-12-31T13:00:00.000Z"]);
  check(
    "題名に日付が無ければ投稿日、それも無ければ足した日",
    [await clearOf("4層クリア", { postedAt: "2026-12-23T03:00:00+00:00" }), await clearOf("4層クリア")],
    [[true, "c", "2026-12-23T03:00:00.000Z"], [true, "c", "2026-12-25T06:00:00.000Z"]],
  );
  check(
    "クリアでない動画・最終層でないクリア・動画でないものでは入れない",
    [await clearOf("【12/20】4層練習"), await clearOf("【12/20】3層クリア"), await clearOf("【12/20】3層クリア", { name: null }), await clearOf("【12/20】4層クリア", { kind: "strategy" })],
    [[true], [true], [true], [true]],
  );
  check("  └ 別のコンテンツのクリアでも入れない (「クリア再計算」と同じ)", [await clearOf("【12/20】天獄零式 4層クリア"), await clearOf("【12/20】絶竜詩クリア", { name: "絶アレキサンダー討滅戦" }), await clearOf("【12/20】辺獄零式 4層クリア")], [[true], [true], [true, "c", DEC20]]);
  check("  └ 2 つのコンテンツを書いた題名では、「クリア」が付いた側だけに入れる", [await clearOf(`【12/20】${TWO}`, { name: DSR }), await clearOf(`【12/20】${TWO}`, { name: "万魔殿パンデモニウム零式:天獄編" })], [[true], [true, "c", DEC20]]);
  check("保存に失敗したら入れない", await clearOf("【12/20】4層クリア", { saved: { ok: false, reason: "x" } }), [false]);
  /** 動画の題名からクリアを判定しているファイル。日を決めるなら `earliestClearIso` を通す。 */
  const direct = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => /\.tsx?$/.test(f) && read(`src/${f}`).includes("isClearTitleForCategory("))
    .sort();
  check(
    "クリアの判定を直に呼ぶのは、判定の本体・飛び先選び・日の決め方・クリア再計算だけ",
    direct,
    ["lib/clear-detection.ts", "lib/clear-video.ts", "lib/server/categories-actions.ts", "lib/youtube-playlist.ts"],
  );

  console.log("6. 動画を手で足した後の、長さと投稿日の取り直し");
  await piece("video-jst-date", read("src/lib/video-jst-date.ts").replace(/from "@\/lib\/([\w-]+)"/g, 'from "./$1.js"'));
  const ACTIONS = "src/lib/server/categories-actions.ts";
  // 実物の 2 つの関数を、DB と YouTube だけ偽物にして動かす。
  const { withDb } = await piece(
    "enrich",
    `import { toJstYmd } from "./video-jst-date.js";
import { titleDateToIso } from "./title-date.js";
export function withDb({ createClient, fetchYouTubeMeta, assertAdminResult }) {
  ${functionSource(ACTIONS, "resolvePostedAt")}
  ${functionSource(ACTIONS, "isSameInstant")}
  ${functionSource(ACTIONS, "enrichVideoLinkDuration")}
  return enrichVideoLinkDuration;
}`,
  );
  /** 題名と今の投稿日の行に対して、書き込みの一覧。 */
  const writesFor = async (title, posted_at, over = {}) => {
    const { uploadDate = "2026-12-23T03:00:00+00:00", durationSeconds = 60, admin = true, row = { title, posted_at } } = over;
    const writes = [];
    const from = () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
      update: (patch) => ({ eq: async (_, id) => (writes.push([id, patch]), { error: null }) }),
    });
    const warn = console.warn;
    console.warn = () => {};
    try {
      const run = withDb({
        createClient: async () => ({ from }),
        fetchYouTubeMeta: async () => ({ durationSeconds, uploadDate }),
        assertAdminResult: async () => ({ ok: admin }),
      });
      return [(await run("v", "https://youtu.be/x")).ok, ...writes.map(([id, patch]) => ({ id, ...patch }))];
    } finally {
      console.warn = warn;
    }
  };
  const SEC = { id: "v", duration_seconds: 60 };
  check("題名の日付が入っていれば、公開日で上書きしない", await writesFor("【2026 12 20】4層練習", "2026-12-20T13:00:00+00:00"), [true, SEC]);
  check(
    "  └ まだ空なら、題名の日付を入れる (年の無い日付も)",
    [await writesFor("【2026 12 20】4層練習", null), await writesFor("【12/20】4層練習", null)],
    [[true, SEC, { id: "v", posted_at: DEC20 }], [true, SEC, { id: "v", posted_at: DEC20 }]],
  );
  check("題名に日付が無ければ、公開日を入れる", await writesFor("4層練習", null), [true, SEC, { id: "v", posted_at: "2026-12-23T03:00:00+00:00" }]);
  check("  └ もう同じ公開日なら書かない (書き方が違っても)", await writesFor("4層練習", "2026-12-23T03:00:00.000Z"), [true, SEC]);
  check("公開日が取れなければ、投稿日に触らない", await writesFor("【2026 12 20】4層練習", null, { uploadDate: null }), [true, SEC]);
  check("何も取れない・管理者でない・行が無いときは、投稿日を書かない", [
    await writesFor("【12/20】4層練習", null, { uploadDate: null, durationSeconds: null }),
    await writesFor("【12/20】4層練習", null, { admin: false }),
    await writesFor("", null, { row: null }),
  ], [[true], [false], [true, SEC]]);
  check(
    "YouTube の公開日を、題名を見ずに投稿日へ入れる所が無い",
    readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && /posted_at: \w+\.uploadDate/.test(read(`src/${f}`))),
    [],
  );

  console.log("7. メンテナンスの件数");
  await piece("video-challenge-time", read("src/lib/video-challenge-time.ts").replace(/from "(\.\/[\w-]+)"/g, 'from "$1.js"'));
  // 実物の 3 つの関数を、DB・YouTube・認証だけ偽物にして動かす。
  const { maintenance } = await piece(
    "maintenance",
    `import { jstYmdKey, toJstYmd } from "./video-jst-date.js";
import { extractDateFromTitle, titleDateToIso } from "./title-date.js";
import { videoBelongsToCategory } from "./content-groups.js";
import { isClearTitleForCategory } from "./clear-detection.js";
import { timeToClear } from "./video-challenge-time.js";
export function maintenance({ createClient, fetchYouTubeMeta }) {
  const assertAdminResult = async () => ({ ok: true });
  const dbError = (what) => what;
  const pmap = async (rows, _n, fn) => Promise.all(rows.map(fn));
  ${["resolvePostedAt", "isSameInstant", "isSameJstDay", "backfillFirstClearFromExistingVideos", "backfillVideoDurations", "backfillVideoDurationsChunk"].map((n) => functionSource(ACTIONS, n)).join("\n  ")}
  return { recalc: backfillFirstClearFromExistingVideos, durations: backfillVideoDurations, chunk: backfillVideoDurationsChunk };
}`,
  );
  /** 表ごとの行を返す偽の DB。更新は writes に残す。 */
  const run = (tables) => {
    const writes = [];
    const from = (table) => {
      const query = (patch) => {
        const q = {};
        for (const k of ["select", "eq", "is", "or", "gt", "order", "limit"]) q[k] = () => q;
        q.update = (p) => query(p);
        q.then = (done, fail) => {
          if (patch) writes.push(patch);
          return Promise.resolve({ data: tables[table], error: null, count: tables[table].length }).then(done, fail);
        };
        return q;
      };
      return query(null);
    };
    return { writes, ...maintenance({ createClient: async () => ({ from }), fetchYouTubeMeta: async () => ({ durationSeconds: 60, uploadDate: "2026-12-23T03:00:00.000Z" }) }) };
  };
  const recalc = async (first_clear_at, overwrite = true) => {
    const r = run({
      categories: [{ id: "c", slug: "s", name: SAVAGE, first_clear_at }],
      category_links: [{ id: "v", title: "【2026 12 20】4層クリア", url: "https://example.com/v", posted_at: "2026-12-21T03:00:00+00:00", created_at: "2026-12-21T03:00:00+00:00", duration_seconds: 60 }],
    });
    const { filled, alreadySet, filledDetails } = await r.recalc({ overwrite });
    return [filled, alreadySet, filledDetails.map((d) => d.timeToClearSeconds), r.writes];
  };
  check("クリア再計算: 同じ日時なら「設定済み」に数え、書かない (DB の +00:00 と JS の .000Z)", [await recalc("2026-12-20T13:00:00+00:00"), await recalc("2026-12-20T13:00:00.000Z")], [[0, 1, [], []], [0, 1, [], []]]);
  check("  └ 同じ日 (JST) なら、時刻が違っても書かない (編集で入れた日は 0:00)", [await recalc("2026-12-19T15:00:00+00:00"), await recalc("2026-12-20T14:59:59+00:00"), await recalc("2026-12-19T14:59:59+00:00")], [[0, 1, [], []], [0, 1, [], []], [1, 0, [60], [{ first_clear_at: DEC20 }]]]);
  check("  └ 違う日・まだ空なら「更新」に数えて書く", [await recalc("2026-12-20T15:00:00+00:00"), await recalc(null)], [[1, 0, [60], [{ first_clear_at: DEC20 }]], [1, 0, [60], [{ first_clear_at: DEC20 }]]]);
  check("  └ 上書きしない指定なら、違っていても触らない", await recalc("2026-12-01T13:00:00+00:00", false), [0, 1, [], []]);
  const link = (title, posted_at, duration_seconds = 60) => ({ id: title, title, url: "https://youtu.be/x", posted_at, duration_seconds });
  const meta = async (rows) => {
    const out = [];
    for (const call of [(r) => r.chunk({ forceRefresh: true }), (r) => r.durations()]) {
      const r = run({ category_links: rows });
      const { filled, failed, skippedNonYoutube } = await call(r);
      out.push([filled, failed, skippedNonYoutube, r.writes]);
    }
    return out;
  };
  const both = (x) => [x, x];
  check(
    "動画メタ取得: 投稿日が同じ行は「変更なし」に数え、書かない (題名の日付・公開日の両方)",
    await meta([link("【2026 12 20】4層", "2026-12-20T13:00:00+00:00"), link("4層", "2026-12-23T03:00:00+00:00")]),
    both([0, 0, 2, []]),
  );
  check(
    "  └ 違う行・空の行・長さの無い行だけを書く",
    await meta([link("【2026 12 20】4層", "2026-12-23T03:00:00+00:00"), link("4層", null), link("【2026 12 20】3層", "2026-12-20T13:00:00+00:00", null)]),
    both([3, 0, 0, [{ posted_at: DEC20 }, { posted_at: "2026-12-23T03:00:00.000Z" }, { duration_seconds: 60 }]]),
  );
  check("DB の日時を、文字のまま等しいか比べる所が無い", (read(ACTIONS).match(/(?:first_clear_at|posted_at)(?: as string \| null)?\)?(?: \?\? null\))? ?[!=]== ?(?!null)|[!=]== ?\(?(?:row|cat)\.(?:first_clear_at|posted_at)/g) ?? []), []);

  console.log("8. 動画を足した・題名を直したときの投稿日");
  // 2026-12-29: 足すときも、年の無い日付は「今日に最も近い年」で読む。公開日が取れない動画
  // (限定公開など) では、年が決まらず投稿日が空になっていた。
  const createHint = /postedAt = resolvePostedAt\(input\.title, meta, ([^;]+)\);/.exec(read(ACTIONS))?.[1] ?? "null";
  const { postedAtOnCreate, retitle } = await piece(
    "retitle",
    `import { toJstYmd } from "./video-jst-date.js";
import { extractDateFromTitle, titleDateToIso } from "./title-date.js";
let fetchYouTubeMeta;
${["resolvePostedAt", "isSameInstant", "postedAtForNewTitle"].map((n) => functionSource(ACTIONS, n)).join("\n")}
export const postedAtOnCreate = (now, input, meta) => { const Date = class extends globalThis.Date { constructor(...a) { super(...(a.length ? a : [now])); } }; return resolvePostedAt(input.title, meta, ${createHint}); };
export const retitle = (row, title, fetchMeta) => { fetchYouTubeMeta = fetchMeta; return postedAtForNewTitle(row, title); };`,
  );
  const created = (now, title, uploadDate = null) => postedAtOnCreate(now, { title }, { uploadDate });
  check(
    "動画を足すとき、公開日が取れなくても、年の無い題名の日付を投稿日にする",
    [created("2026-12-29T03:00:00Z", "【12/28】4層練習"), created("2027-01-01T03:00:00Z", "【12/31】4層練習"), created("2026-12-29T03:00:00Z", "4層練習"), created("2026-12-29T03:00:00Z", "4層練習", "2026-12-23T03:00:00.000Z")],
    ["2026-12-28T13:00:00.000Z", "2026-12-31T13:00:00.000Z", null, "2026-12-23T03:00:00.000Z"],
  );

  /** 前の題名と投稿日の行を、新しい題名に直したときに書く投稿日と、YouTube を見に行った回数。 */
  const retitled = async (before, posted_at, after, over = {}) => {
    const { uploadDate = "2026-12-23T03:00:00.000Z", fails = false, ...row } = over;
    let asked = 0;
    const at = await retitle(
      { kind: "video", title: before, url: "https://youtu.be/x", posted_at, created_at: "2026-12-25T06:00:00+00:00", ...row },
      after,
      async () => {
        asked += 1;
        if (fails) throw new Error("取れない");
        return { durationSeconds: 60, uploadDate };
      },
    );
    return [at, asked];
  };
  const WRONG = "【2025 12 20】4層練習";
  const WRONG_AT = "2025-12-20T13:00:00+00:00";
  check("年を書き間違えた題名を直したら、投稿日も直る", await retitled(WRONG, WRONG_AT, "【2026 12 20】4層練習"), [DEC20, 0]);
  check("  └ 年の無い日付に直したら、行を作った日に近い年にする (前の間違いを引きずらない)", await retitled(WRONG, WRONG_AT, "【12/20】4層練習"), [DEC20, 0]);
  check("  └ 日付を消したら、公開日にする。取れなければ今のまま", [await retitled(WRONG, WRONG_AT, "4層練習"), await retitled(WRONG, WRONG_AT, "4層練習", { uploadDate: null }), await retitled(WRONG, WRONG_AT, "4層練習", { fails: true })], [["2026-12-23T03:00:00.000Z", 1], [null, 1], [null, 1]]);
  check("  └ 投稿日が空の行に日付を足したら、入れる", await retitled("4層練習", null, "【12/20】4層練習"), [DEC20, 0]);
  check(
    "題名の日付から決めたのでない投稿日 (公開日・Discord の時刻) は、そのまま残す",
    [await retitled("4層練習", "2026-12-23T03:00:00+00:00", "【2026 12 20】4層練習"), await retitled(WRONG, "2026-12-23T03:00:00+00:00", "【2026 12 20】4層練習")],
    [[null, 0], [null, 0]],
  );
  check(
    "日付が同じ・題名が同じ・動画でないものでは、何も書かない",
    [await retitled("【2026 12 20】4層練習", DEC20, "【2026 12 20】4層クリア"), await retitled(WRONG, WRONG_AT, WRONG), await retitled(WRONG, WRONG_AT, "【2026 12 20】4層練習", { kind: "strategy" })],
    [[null, 0], [null, 0], [null, 0]],
  );
  const save = functionSource(ACTIONS, "updateCategoryLinkAction");
  check(
    "題名の保存が、この決め方を使う (URL も一緒に直したら新しい URL を見る)",
    [save.includes("await postedAtForNewTitle({ ...row, url: urlPatch ?? row.url }, patch.title)"), save.includes("if (postedAt !== null) dbPatch.posted_at = postedAt;"), save.includes('.select("kind, title, url, posted_at, created_at")')],
    [true, true, true],
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n[check-stored-dates] ${failures} 件の失敗`);
  process.exit(1);
}
console.log("\n[check-stored-dates] すべて合格");
