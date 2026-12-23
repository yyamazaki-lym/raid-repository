/**
 * 同期式のスナップショットで「どの行を書き、どの行を片付けるか」を決める純関数
 * (2026-12-23、全体のスキャンの所見 2・6)。
 *
 * ## 直した問題
 *
 * `schedule_past_sessions` は日時の文字列 (`raw_date`) が主キーで、どのシートの行かを
 * 持っていなかった。設定では複数のシートを登録して切り替えられる (ADR-001) ので、
 *
 * - 切り替えた先のシートに同じ日時の行が「候補」のまま残っていると、前のシートで
 *   開催した日の保存行が、候補日の掃除で消えた (出欠と自動リンクの Logs も一緒に)
 * - 切り替えた先でも「確定」なら、前のシートの出欠が上書きされた
 * - 表示していないシートの日程変更は、誰も追いかけなかった
 *
 * また 1 枚のシートでも、確定の日をずらす・消すと、先に保存した元の日の行が残り、
 * その日が過ぎると「開催した日」として並んだ (掃除は、候補としてシートに残っている
 * 行しか見ていなかった)。
 *
 * ## 決まり
 *
 * 行に `sheet_key` (どのシートから保存したか) を持たせ、登録してあるシートを全部読む。
 *
 * - **書く**: 各シートの確定の行。同じ日時が 2 枚にあるときは 1 枚だけが持つ
 *   - 過ぎた日 (JST の今日より前) の、別のシートの行は書き換えない
 *   - 今日から先は、表示中のシートを優先する
 * - **片付ける**: スナップショットが作った行 (`source = 'snapshot'`) だけ
 *   - 今日から先: その行のシートに確定として無くなった行・登録を外したシートの行
 *   - 過ぎた日: **同じシートで** 候補に戻された行だけ
 * - 読めなかったシートと、行が 1 つも読めなかったシートの行には触らない
 * - 過去ログから外した行 (`excluded_at`) は片付けない (外した印が消えるため)
 *
 * `sheet_key` の無い行は、この列ができる前に保存したもの。今日から先の行は表示中の
 * シートのものとして扱い (次の保存で印が付く)、過ぎた日の行は片付けない。
 *
 * `@/` を import しない純モジュール (`scripts/check-schedule-snapshot.mjs`)。
 */

/** 読めたシート 1 枚。 */
export type SnapshotSheet = {
  key: string;
  /** いま表示しているシートか。 */
  displayed: boolean;
  /** 確定 (DECISION) の行の日時。 */
  decisions: ReadonlyArray<string>;
  /** 確定ではない行の日時。 */
  candidates: ReadonlyArray<string>;
};

/** 保存済みの行。 */
export type SnapshotStoredRow = {
  rawDate: string;
  startMs: number;
  source: string | null;
  sheetKey: string | null;
  excluded: boolean;
};

export type SnapshotWrite = {
  rawDate: string;
  sheetKey: string;
  /** 管理者が手で作った行は `manual` のまま保つ (掃除の対象に落とさない)。 */
  source: "snapshot" | "manual";
  isNew: boolean;
};

export type SnapshotPlan = {
  writes: SnapshotWrite[];
  /** 片付ける行の日時。手入力の Logs が付いた日は、呼び出し側が除く。 */
  deletes: string[];
};

export function planScheduleSnapshot(input: {
  /** 読めたシート (表示中が先でなくてよい)。 */
  sheets: ReadonlyArray<SnapshotSheet>;
  /** 登録してあるシート全部の鍵 (読めなかったものも含む)。 */
  knownKeys: ReadonlySet<string>;
  stored: ReadonlyArray<SnapshotStoredRow>;
  /** JST の今日 0:00。 */
  todayStartMs: number;
}): SnapshotPlan {
  const storedByDate = new Map(input.stored.map((r) => [r.rawDate, r]));
  const readByKey = new Map(input.sheets.map((s) => [s.key, s]));
  const decisionsByKey = new Map(
    input.sheets.map((s) => [s.key, new Set(s.decisions)]),
  );
  const isPast = (r: SnapshotStoredRow) => r.startMs < input.todayStartMs;

  /** このシートが、その日時の行を書いてよいか。 */
  const mayWrite = (sheet: SnapshotSheet, existing: SnapshotStoredRow | undefined) => {
    if (!existing || existing.sheetKey === sheet.key) return true;
    if (existing.sheetKey === null) {
      // 印の無い、過ぎた日の行は、前から表示しているシートの出欠かもしれない。
      // 裏のシートからは、出欠を持たない Discord の行だけを埋める。
      return sheet.displayed || !isPast(existing) || existing.source === "discord";
    }
    if (isPast(existing)) return false;
    if (sheet.displayed) return true;
    // 表示していないシートどうし: 今の持ち主がまだ使われていて、その日を確定の
    // ままにしている (か、読めなくて分からない) なら譲る。
    if (!input.knownKeys.has(existing.sheetKey)) return true;
    const owner = decisionsByKey.get(existing.sheetKey);
    return owner !== undefined && !owner.has(existing.rawDate);
  };

  const writes = new Map<string, SnapshotWrite>();
  const ordered = [...input.sheets].sort(
    (a, b) => Number(b.displayed) - Number(a.displayed),
  );
  for (const sheet of ordered) {
    for (const rawDate of sheet.decisions) {
      if (writes.has(rawDate)) continue;
      const existing = storedByDate.get(rawDate);
      if (!mayWrite(sheet, existing)) continue;
      writes.set(rawDate, {
        rawDate,
        sheetKey: sheet.key,
        source: existing?.source === "manual" ? "manual" : "snapshot",
        isNew: existing === undefined,
      });
    }
  }

  /** 行が 1 つも読めなかったシートは、消えたとは言えない (作りの変更など)。 */
  const hasRows = (s: SnapshotSheet | undefined): s is SnapshotSheet =>
    s !== undefined && s.decisions.length + s.candidates.length > 0;
  const displayedSheet = input.sheets.find((s) => s.displayed);

  const deletes: string[] = [];
  for (const row of input.stored) {
    if (row.source !== "snapshot" || row.excluded || writes.has(row.rawDate)) continue;
    const owner =
      row.sheetKey === null
        ? isPast(row)
          ? undefined
          : displayedSheet
        : readByKey.get(row.sheetKey);
    if (isPast(row)) {
      if (hasRows(owner) && owner.candidates.includes(row.rawDate)) {
        deletes.push(row.rawDate);
      }
      continue;
    }
    const unregistered = row.sheetKey !== null && !input.knownKeys.has(row.sheetKey);
    if (unregistered || (hasRows(owner) && !owner.decisions.includes(row.rawDate))) {
      deletes.push(row.rawDate);
    }
  }
  return { writes: [...writes.values()], deletes };
}
