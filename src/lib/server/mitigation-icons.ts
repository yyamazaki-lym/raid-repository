import "server-only";
import { cache } from "react";
import { safeFetch } from "./safe-fetch";
import {
  iconKey,
  letterOf,
  parseSheetImageRows,
  chooseCandidate,
  pickIconRow,
  type IconCandidate,
} from "@/lib/sheet-icons";
import {
  extractAnchoredImagesBySheet,
  extractImageCellsBySheet,
  extractTextsBySheet,
  matchSheetByContentWeighted,
  sheetGridByName,
  unzip,
} from "@/lib/xlsx-lite";
import {
  buildAutoColumnLabels,
  findAbilityHeaderRows,
  parseCsv,
  toSheetCsvUrl,
} from "@/lib/sheet-csv";
import { fetchJobguideIconNames } from "./ffxiv-jobguide";

/**
 * 軽減表のアビリティ列を「アイコン画像から」割り出す (2026-08-31)。
 *
 * ## 取得経路
 *
 * `=IMAGE(url)` のセルは、どうエクスポートするかで見えるものが変わる:
 *
 *   - CSV / gviz … 数式の**結果**が文字列化される → 空 (使えない)
 *   - **xlsx**   … `<f>IMAGE("...")</f>` と数式が残る。リンク共有だけで落とせる
 *   - **HTML**   … `<img>` で描画されるが「ウェブに公開」が別途要る
 *
 * さらに Google の「画像をセル内に挿入」は数式ではなく**埋め込み画像**に
 * なるため、xlsx では drawing として入る。URL は残らないが位置は正確なので、
 * 画像そのものを data URI にして見せる (見れば何の軽減かは分かる)。
 *
 * ## どのシート・どの行かをどう決めるか
 *
 * xlsx に gid は残らず、登録タブ名 (「4-3」) と xlsx のシート名 (「M12S-2」)
 * が一致するとも限らない。名前で当てにいって外すと **列番号がまるごとズレ、
 * 無関係なアイコンが並ぶ** (2026-08-31 実機で発生)。
 *
 * そこで **CSV の本文と xlsx の各シートの本文を突き合わせて**、その gid が
 * どのシートかを内容で確定させる (2026-08-31)。技名や時刻の並びはシート
 * ごとに違うので、名前や列の重なりで当てるより確実。隣接する層は技名を
 * 多く共有するため、二番手と十分に差があるときだけ採用する。
 *
 * 確定できないときだけ、従来どおり**チェック列との重なり**で選ぶ。
 * 重なりも無ければ**採用しない** — 黙って別のものを使うくらいなら
 * 「見つからなかった」と言う方がよい。
 */

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 24 * 1024 * 1024;
const TTL_MS = 10 * 60 * 1000;
/** data URI 1 枚あたりの上限 (アイコンは数 KB のはず)。 */
const MAX_MEDIA_BYTES = 96 * 1024;

export type MitigationIconGuess = {
  /** 0 始まりの列番号 (CSV 側と一致)。 */
  column: number;
  /** そのまま <img src> に入れられる URL (http(s) か data:)。 */
  iconUrl: string;
  /** シートの見出し行から読めたアビリティ名 (読めなければ null)。 */
  guessedName: string | null;
  /** 同じくジョブ名。 */
  job: string | null;
};

export type MitigationIconResult =
  | {
      ok: true;
      icons: MitigationIconGuess[];
      namedCount: number;
      /** どこから取れたか (シート名・行番号を含む)。 */
      source: string;
      /** 選ばれた候補のキー (`シート名\u0000行`)。 */
      selected: string;
      /**
       * 他の候補。gid と xlsx のシートは機械的に結び付けられないので、
       * 自動選択を外したときに**人が選び直せる**ようにする。
       */
      candidates: Array<{
        key: string;
        sheet: string;
        row: number;
        count: number;
        overlap: number;
      }>;
      diagnostics: string[];
    }
  | { ok: false; reason: string; diagnostics: string[] };

type IconHit = { column: number; src: string };
type Candidate = IconCandidate;

const memo = new Map<string, { at: number; body: Uint8Array | null }>();

export function sheetDocId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.hostname !== "docs.google.com") return null;
    const m = /^\/spreadsheets\/d\/([a-zA-Z0-9-_]{10,})/.exec(u.pathname);
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

export function sheetPubToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.hostname !== "docs.google.com") return null;
    const m = /^\/spreadsheets\/d\/e\/([^/]+)\//.exec(u.pathname);
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

async function fetchBytes(
  url: string,
  log: string[],
  label: string,
): Promise<Uint8Array | null> {
  const hit = memo.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) {
    // 診断の行は英語表示で client が訳す (server-text-en.ts)。差し込みの中に
    // 日本語を入れると訳せないので、文ごとに分けて書く (2026-12-10 監査 RI-8)。
    log.push(
      hit.body
        ? `${label}: (キャッシュ) 取得済み`
        : `${label}: (キャッシュ) 取得失敗`,
    );
    return hit.body;
  }
  let body: Uint8Array | null = null;
  try {
    const res = await safeFetch(url, {
      headers: { "Accept-Language": "ja" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      log.push(`${label}: HTTP ${res.status}`);
    } else {
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MAX_BYTES) {
        log.push(`${label}: サイズ超過 (${Math.round(buf.byteLength / 1e6)}MB)`);
      } else {
        body = new Uint8Array(buf);
        log.push(`${label}: OK (${Math.round(buf.byteLength / 1024)}KB)`);
      }
    }
  } catch (e) {
    log.push(`${label}: 失敗 (${e instanceof Error ? e.message : String(e)})`);
  }
  memo.set(url, { at: Date.now(), body });
  if (memo.size > 8) memo.delete(memo.keys().next().value!);
  return body;
}

function mediaMime(path: string): string {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  if (ext === "svg") return "image/svg+xml";
  return "image/png";
}

/** xlsx から (シート, 行) 単位の候補をすべて作る。 */
async function candidatesFromXlsx(
  sheetUrl: string,
  gid: string | null,
  log: string[],
): Promise<{
  candidates: Candidate[];
  identified: string | null;
  files: Map<string, Uint8Array> | null;
}> {
  const id = sheetDocId(sheetUrl);
  if (!id) {
    log.push("xlsx: 通常の共有 URL ではないため試行せず (公開専用 URL)");
    return { candidates: [], identified: null, files: null };
  }
  const bytes = await fetchBytes(
    `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`,
    log,
    "xlsx ダウンロード",
  );
  if (!bytes) return { candidates: [], identified: null, files: null };
  const files = unzip(bytes);
  if (files.size === 0) {
    log.push("xlsx: zip として読めませんでした (ログイン画面の可能性)");
    return { candidates: [], identified: null, files: null };
  }

  // この gid がどのシートかを、CSV 本文との一致で確定させる。
  const identified = await identifySheet(sheetUrl, gid, files, log);

  const byRow = new Map<string, Candidate>();
  const push = (sheet: string, row: number, cell: IconHit) => {
    const k = `${sheet}\u0000${row}`;
    const c = byRow.get(k) ?? { sheet, row, cells: [] };
    c.cells.push(cell);
    byRow.set(k, c);
  };

  let formulaCount = 0;
  for (const [sheet, cells] of extractImageCellsBySheet(files)) {
    for (const c of cells) {
      if (!/^https?:\/\//i.test(c.url)) continue;
      push(sheet, c.row, { column: c.column, src: c.url });
      formulaCount += 1;
    }
  }

  // 「画像をセル内に挿入」で貼られたアイコンは数式ではなく埋め込み画像。
  let mediaCount = 0;
  for (const [sheet, imgs] of extractAnchoredImagesBySheet(files)) {
    for (const im of imgs) {
      const media = files.get(im.mediaPath);
      if (!media || media.byteLength > MAX_MEDIA_BYTES) continue;
      const src = `data:${mediaMime(im.mediaPath)};base64,${Buffer.from(media).toString("base64")}`;
      push(sheet, im.row, { column: im.column, src });
      mediaCount += 1;
    }
  }
  log.push(
    `xlsx: IMAGE 数式 ${formulaCount} 件 / 埋め込み画像 ${mediaCount} 件 (候補 ${byRow.size} 行)`,
  );
  for (const c of byRow.values()) c.cells.sort((a, b) => a.column - b.column);
  return { candidates: [...byRow.values()], identified, files };
}

/**
 * 表示中の層 (gid) の CSV を取り、xlsx のどのシートかを内容で確定させる。
 * 確定できなければ null (呼び出し側はチェック列の重なりで選ぶ)。
 */
async function identifySheet(
  sheetUrl: string,
  gid: string | null,
  files: Map<string, Uint8Array>,
  log: string[],
): Promise<string | null> {
  const csvUrl = toSheetCsvUrl(sheetUrl, gid ?? undefined);
  if (!csvUrl) return null;
  const csvBytes = await fetchBytes(csvUrl, log, "CSV (層の照合用)");
  if (!csvBytes) return null;
  const rows = parseCsv(new TextDecoder("utf-8").decode(csvBytes));
  const csvTexts: string[] = [];
  for (const row of rows) {
    for (const cell of row) {
      const t = cell.trim();
      if (t.length >= 2 && !/^(TRUE|FALSE)$/i.test(t)) csvTexts.push(t);
    }
  }
  const hit = matchSheetByContentWeighted(extractTextsBySheet(files), csvTexts);
  if (!hit) {
    log.push("シート照合: 決め手に欠けたため、チェック列の重なりで選びます");
    return null;
  }
  log.push(
    hit.decisive
      ? `シート照合: 「${hit.sheet}」に確定 (CSV にシート名そのものが出現)`
      : `シート照合: 「${hit.sheet}」に確定 (重み付き一致 ${(hit.score * 100).toFixed(0)}% / 次点 ${(hit.runnerUp * 100).toFixed(0)}%)`,
  );
  return hit.sheet;
}

/** HTML ビュー (公開設定が要る) からの候補。予備経路。 */
async function candidatesFromHtml(
  sheetUrl: string,
  gid: string | null,
  log: string[],
): Promise<Candidate[]> {
  const id = sheetDocId(sheetUrl);
  const pub = sheetPubToken(sheetUrl);
  const q = gid ? `?gid=${encodeURIComponent(gid)}&single=true` : "";
  const urls = pub
    ? [`https://docs.google.com/spreadsheets/d/e/${pub}/pubhtml${q}`]
    : id
      ? [
          `https://docs.google.com/spreadsheets/d/${id}/htmlview${q}`,
          `https://docs.google.com/spreadsheets/d/${id}/pubhtml${q}`,
        ]
      : [];
  for (const url of urls) {
    const kind = url.includes("pubhtml") ? "pubhtml" : "htmlview";
    const bytes = await fetchBytes(url, log, `HTML (${kind})`);
    if (!bytes) continue;
    const rows = parseSheetImageRows(new TextDecoder("utf-8").decode(bytes));
    const row = pickIconRow(rows);
    if (!row) {
      log.push(`HTML (${kind}): 画像のある行が見つかりませんでした`);
      continue;
    }
    return [{ sheet: `HTML/${kind}`, row: row.row, cells: row.cells }];
  }
  return [];
}

export const detectMitigationIcons = cache(
  async (
    sheetUrl: string | null | undefined,
    gid: string | null,
    checkColumns: number[],
    /** 人が選び直した候補キー (`シート名\u0000行`)。null なら自動選択。 */
    pick: string | null,
  ): Promise<MitigationIconResult> => {
    const log: string[] = [];
    if (!sheetUrl) {
      return { ok: false, reason: "シート URL が未設定です", diagnostics: log };
    }
    if (checkColumns.length === 0) {
      return {
        ok: false,
        reason:
          "このシートでチェック列が見つかっていないため、アイコン行を特定できません。",
        diagnostics: log,
      };
    }

    const fromXlsx = await candidatesFromXlsx(sheetUrl, gid, log);
    const xlsxFiles = fromXlsx.files;
    let candidates = fromXlsx.candidates;
    let via = "xlsx";
    if (candidates.length === 0) {
      candidates = await candidatesFromHtml(sheetUrl, gid, log);
      via = "HTML ビュー";
    }

    if (candidates.length === 0) {
      return {
        ok: false,
        reason:
          "アイコンを読み取れませんでした。共有設定が「リンクを知っている全員が閲覧可」になっているか確認してください。",
        diagnostics: log,
      };
    }

    const keyOf = (c: Candidate) => `${c.sheet}\u0000${c.row}`;
    const forced = pick
      ? (candidates.find((c) => keyOf(c) === pick) ?? null)
      : null;
    if (pick && !forced) log.push(`指定された候補が見つかりません: ${pick}`);
    // 内容照合の確定を、**チェック列との重なりで裏取り**してから採る。
    // 確定が誤っていると列がまるごとずれ、隣の層のアビリティ名が並ぶ
    // (2026-08-31 実機: 真M12S-1 に M10S の名前が入り、EC が
    //  「バマジク (赤魔道士)」ではなく「アドル (ピクトマンサー)」になった)。
    const auto = chooseCandidate(candidates, checkColumns, fromXlsx.identified);
    if (auto?.rejectedIdentified) log.push(auto.rejectedIdentified);
    const picked = forced
      ? {
          best: forced,
          overlap: forced.cells.filter((x) => checkColumns.includes(x.column))
            .length,
        }
      : auto;
    if (!picked) {
      // どの候補もチェック列と重ならない = 別シートのものしか無い。
      // 掴んで並べると列がズレて無関係なアイコンが出るので、ここで止める。
      const top = [...candidates]
        .sort((a, b) => b.cells.length - a.cells.length)
        .slice(0, 5)
        .map((c) => {
          const cols = c.cells
            .slice(0, 3)
            .map((x) => letterOf(x.column))
            .join(",");
          return `${c.sheet} の ${c.row + 1} 行目に ${c.cells.length} 件 (${cols})`;
        });
      log.push(`候補: ${top.join(" / ")}`);
      const checkCols =
        checkColumns.slice(0, 8).map(letterOf).join(",") +
        (checkColumns.length > 8 ? "…" : "");
      log.push(`チェック列: ${checkCols}`);
      return {
        ok: false,
        reason:
          "アイコンは見つかりましたが、どれもこのシートのチェック列と重なりませんでした。別シートのアイコンを誤って並べないよう、採用を見送りました。",
        diagnostics: log,
      };
    }

    const { best, overlap } = picked;
    const pickedLine = `採用: ${best.sheet} の ${best.row + 1} 行目 / アイコン ${best.cells.length} 件 / チェック列との一致 ${overlap} 件`;
    log.push(forced ? `${pickedLine} (手動指定)` : pickedLine);

    // 自動選択が外れたときに選び直せるよう、見込みのある候補を渡す。
    // シートごとに最も有力な行だけに絞る (同一シートで数百行出るため)。
    const colSet = new Set(checkColumns);
    const bySheet = new Map<string, { c: Candidate; overlap: number }>();
    for (const c of candidates) {
      const ov = c.cells.filter((x) => colSet.has(x.column)).length;
      if (ov === 0) continue;
      const cur = bySheet.get(c.sheet);
      if (!cur || ov > cur.overlap) bySheet.set(c.sheet, { c, overlap: ov });
    }
    const candidateList = [...bySheet.values()]
      .sort((a, b) => b.overlap - a.overlap)
      .slice(0, 16)
      .map(({ c, overlap: ov }) => ({
        key: keyOf(c),
        sheet: c.sheet,
        row: c.row,
        count: c.cells.length,
        overlap: ov,
      }));

    // アビリティ名は**シートの見出し行**から取る (2026-08-31、実物解析)。
    // アイコンは `INDEX(Skill!D:D, MATCH(<列>$4, Skill!C:C, 0))` すなわち
    // 4 行目の名前で引かれているだけなので、そこを読むのが正確。
    // CSV では gviz がブール列に混ざる文字を落とすことがあり読めないため、
    // xlsx から読む。
    let byColumn: Record<number, { name: string; job: string | null }> = {};
    const grid = xlsxFiles ? sheetGridByName(xlsxFiles, best.sheet, 30) : null;
    if (grid) {
      const rows = findAbilityHeaderRows(
        grid,
        best.cells.map((c) => c.column),
      );
      if (rows) {
        byColumn = buildAutoColumnLabels(grid, rows);
        const readCount = Object.keys(byColumn).length;
        log.push(
          rows.jobRow !== null
            ? `見出し行: ${best.sheet} の ${rows.abilityRow + 1} 行目をアビリティ名、${rows.jobRow + 1} 行目をジョブ名として読み取り (${readCount} 列)`
            : `見出し行: ${best.sheet} の ${rows.abilityRow + 1} 行目をアビリティ名として読み取り、ジョブ名は無し (${readCount} 列)`,
        );
      } else {
        log.push("見出し行: アビリティ名の行を特定できませんでした");
      }
    }

    // 見出し行から読めなかったときだけ、アイコン URL の名寄せに落とす
    // (埋め込み画像は URL が無いので引けない)。
    let names = new Map<string, string>();
    const needFallback = best.cells.some(
      (c) => !byColumn[c.column] && !c.src.startsWith("data:"),
    );
    if (needFallback) {
      try {
        names = await fetchJobguideIconNames();
        log.push(`ジョブガイド: アクション ${names.size} 件を照合対象に取得`);
      } catch (e) {
        log.push(
          `ジョブガイド: 取得失敗 (${e instanceof Error ? e.message : String(e)})`,
        );
      }
    }

    const icons: MitigationIconGuess[] = best.cells.map((c) => {
      const fromSheet = byColumn[c.column];
      const key = c.src.startsWith("data:") ? null : iconKey(c.src);
      return {
        column: c.column,
        iconUrl: c.src,
        guessedName: fromSheet?.name ?? (key ? (names.get(key) ?? null) : null),
        job: fromSheet?.job ?? null,
      };
    });
    return {
      ok: true,
      icons,
      namedCount: icons.filter((i) => i.guessedName !== null).length,
      // 英語表示では client が訳す (server-text-en.ts の雛形)。シート名に空白が
      // あっても切れ目が分かるよう、行は括弧に入れる (2026-12-10 監査 RI-8)。
      source: `${via} / ${best.sheet} (${best.row + 1} 行目)`,
      selected: keyOf(best),
      candidates: candidateList,
      diagnostics: log,
    };
  },
);
