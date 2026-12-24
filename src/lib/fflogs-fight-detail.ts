/**
 * pull 単位の付帯情報 — 死亡イベントとフェーズ遷移 (2026-09-06、調査ノート
 * 第 4 回 W-1 / W-2)。純関数のみ (client / server / check script 共用)。
 *
 * **保存するもの**: FFLogs の Summary table (`deathEvents`) と fights の
 * `phaseTransitions` から、pull の開始を 0 とした相対 ms に直したもの。
 * **保存しないもの**: プレイヤー名。死亡は「ジョブ + 何の技で落ちたか」だけ
 * を持ち、誰が落ちたかは持たない (個人を序列化して表示しない、という
 * 練習ログの設計原則の延長。死亡は火力ではないが、名指しにしない粒度で
 * 「どのギミックで崩れるか」に焦点を当てる)。
 */

/** 死亡 1 件の保存形 (jsonb `death_events` の要素)。 */
export type StoredDeathEvent = {
  /** pull 開始からの ms。 */
  t: number;
  /** FFLogs のジョブ名 (例 "WhiteMage")。取れなければ null。 */
  job: string | null;
  /**
   * 致命の一撃 (killing blow) の技名。FFLogs が返した名前 (通常は英語) を
   * そのまま持つ。取れなければ null。
   */
  ability: string | null;
  /**
   * 致命技のゲーム内 action ID (FFLogs の `ability.guid`)。技名の日本語化
   * (XIVAPI) のキー (2026-09-06)。取れなければ省略。
   */
  id?: number | null;
  /**
   * 致命技の日本語名。同期時に XIVAPI の Action シートから解決して入れる
   * (2026-09-06)。解決できなかった / 元から日本語なら省略。
   */
  ja?: string | null;
  /**
   * 致命技の英語名 (L-7、2026-09-08)。`ability` が日本語で入っている
   * レポート (JP クライアントからのアップロード) を英語表示に切り替えた
   * ときに使う。解決できなかった / 元から英語なら省略。
   */
  en?: string | null;
};

/**
 * 表示に使う技名 (L-7 で locale 対応、2026-09-08)。
 *
 * その言語の名前が解決済みならそれを、無ければ **FFLogs が返した名前**を
 * 出す。⚠ 解決できていない言語のために別言語の名前を出すことはしない
 * (英語表示で日本語名が出る / その逆を防ぐ)。
 */
export function deathAbilityLabel(
  d: Pick<StoredDeathEvent, "ability" | "ja" | "en">,
  locale: FightDetailLocale = "ja",
): string | null {
  const localized = locale === "ja" ? d.ja : d.en;
  return localized && localized !== "" ? localized : d.ability;
}

/** フェーズ遷移 1 件の保存形 (jsonb `phase_transitions` の要素)。 */
export type StoredPhaseTransition = {
  /** FFLogs のフェーズ ID (fights.lastPhase と同じ番号体系)。 */
  id: number;
  /** pull 開始からの ms。 */
  t: number;
};

/** 表示用: フェーズごとの滞在区間。 */
export type PhaseSpan = {
  id: number;
  /** pull 開始からの ms。 */
  start: number;
  /** 滞在時間 ms。 */
  dur: number;
};

/** 表示用: 1 pull の「崩れ方」の要約 (wipe のみ、kill は null)。 */
export type WipeSummary = {
  /** 最初の死亡の pull 開始からの ms。 */
  t: number;
  /** 最初に落ちたジョブ (FFLogs 名)。 */
  job: string | null;
  /** 最初の死亡の致命技 (FFLogs が返した名前)。 */
  ability: string | null;
  /**
   * 致命技のゲーム内 action ID (L-7、2026-09-08)。表示時に足りない言語を
   * XIVAPI で引くためのキー。取れなければ省略。
   */
  id?: number | null;
  /** 致命技の日本語名 (解決済みのときだけ)。L-7 (2026-09-08)。 */
  ja?: string | null;
  /** 致命技の英語名 (解決済みのときだけ)。L-7 (2026-09-08)。 */
  en?: string | null;
  /** 最初の死亡から CLUSTER_WINDOW_MS 以内の死亡数 (最初の 1 人を含む)。 */
  cluster: number;
  /** その pull の死亡総数 (ワイプコール後の巻き添え込み)。 */
  total: number;
  /** 最初の死亡が起きたフェーズ ID。遷移情報が無ければ null。 */
  phase: number | null;
};

/**
 * 「同じギミックで崩れた」とみなす窓 (ms)。Wipefest は終了 30 秒前以降の
 * 最初の死亡クラスタだけを原因として採用する。ここでは最初の死亡から
 * 10 秒以内を 1 クラスタとし、以降 (ワイプコール後の巻き添え) は
 * `total` にだけ含める。
 */
export const CLUSTER_WINDOW_MS = 10_000;

/** 保存する死亡イベントの上限 (8 人 PT で蘇生込みでも十分)。 */
const MAX_DEATH_EVENTS = 24;
/** 保存するフェーズ遷移の上限。 */
const MAX_PHASE_TRANSITIONS = 32;

/**
 * FFLogs のジョブ名 → 3 文字略称。表示は略称で行う (JP の固定でも
 * WHM / SCH などの略称は共通語)。未知は先頭 3 文字を大文字化。
 */
export const JOB_ABBR: Record<string, string> = {
  Paladin: "PLD",
  Warrior: "WAR",
  DarkKnight: "DRK",
  Gunbreaker: "GNB",
  WhiteMage: "WHM",
  Scholar: "SCH",
  Astrologian: "AST",
  Sage: "SGE",
  Monk: "MNK",
  Dragoon: "DRG",
  Ninja: "NIN",
  Samurai: "SAM",
  Reaper: "RPR",
  Viper: "VPR",
  Bard: "BRD",
  Machinist: "MCH",
  Dancer: "DNC",
  BlackMage: "BLM",
  Summoner: "SMN",
  RedMage: "RDM",
  Pictomancer: "PCT",
  BlueMage: "BLU",
};

export function jobAbbr(job: string | null | undefined): string {
  if (!job) return "—";
  const hit = JOB_ABBR[job];
  if (hit) return hit;
  // "Dark Knight" のようにスペース入りで来た場合も吸収する。
  const compact = job.replace(/[\s_-]/g, "");
  const hit2 = JOB_ABBR[compact];
  if (hit2) return hit2;
  return compact.slice(0, 3).toUpperCase() || "—";
}

/**
 * FFLogs の時刻 (レポート開始からの相対 ms) を pull 開始からの相対 ms に直す。
 *
 * fights の `phaseTransitions[].startTime` はレポート相対で、fight の
 * `startTime` / `endTime` も同じ基準。念のため「既に pull 相対 (0 〜 戦闘時間)
 * で来た」場合も受け付け、どちらにも収まらない値は捨てる (範囲外の値を保存して
 * 表示を壊さない)。
 *
 * ⚠ Summary table の `deathTime` には使わない (下の `deathTimeToFightRelativeMs`)。
 * あちらは pull 相対で返るので、レポート相対を先に試すこの関数に通すと、
 * レポートの 1 本目の pull で時刻がずれる。
 */
export function toFightRelativeMs(
  value: number,
  fightStartMs: number,
  fightEndMs: number,
): number | null {
  if (!Number.isFinite(value)) return null;
  const duration = Math.max(0, fightEndMs - fightStartMs);
  // 戦闘終了直後の死亡 (ワイプ判定の後に倒れる) を拾うための余白。
  const slack = 5_000;
  if (value >= fightStartMs - slack && value <= fightEndMs + slack) {
    return Math.max(0, Math.round(value - fightStartMs));
  }
  if (value >= 0 && value <= duration + slack) {
    return Math.round(value);
  }
  return null;
}

/**
 * Summary table の `deathEvents[].deathTime` を pull 開始からの相対 ms に直す
 * (2026-12-15)。**pull 相対を先に試す。**
 *
 * `deathTime` は pull の開始からの ms で返る。以前は `toFightRelativeMs`
 * (レポート相対を先に試す) に通していたので、レポートの 1 本目の pull
 * (レポートの開始から数十秒で始まる) では、pull 相対の値が「レポート相対の
 * 範囲」にも収まってしまい、pull の開始までの秒数ぶん早い時刻で保存していた。
 * 本番の 2 つのレポートで、1 本目の pull の死亡が 43〜45 秒早く、全滅の最後の
 * 死亡が pull の終わりの 45 秒前に並んでいた (2 本目以降は合っていた。
 * 死亡の直前の読み取り = events API の時刻とも、1 本目だけ食い違っていた)。
 * 2 本目以降でも、pull の中の経過時間が「その pull がレポートの何秒目に
 * 始まったか」を超えると同じずれが起きる (20 分のレポートの 2 本目が 12 分
 * 続いた場合など)。
 *
 * レポート相対の値が来た場合 (pull 相対の範囲に収まらない大きな値) は、
 * 従来どおりレポート相対として読む。
 */
export function deathTimeToFightRelativeMs(
  value: number,
  fightStartMs: number,
  fightEndMs: number,
): number | null {
  if (!Number.isFinite(value)) return null;
  const duration = Math.max(0, fightEndMs - fightStartMs);
  // 戦闘終了直後の死亡 (ワイプ判定の後に倒れる) を拾うための余白。
  const slack = 5_000;
  if (value >= 0 && value <= duration + slack) {
    return Math.round(value);
  }
  if (value >= fightStartMs - slack && value <= fightEndMs + slack) {
    return Math.max(0, Math.round(value - fightStartMs));
  }
  return null;
}

/**
 * Summary table の `deathEvents` を保存形に変換する。
 * 入力は FFLogs の JSON そのまま (形が違う要素は黙って捨てる)。
 */
export function extractDeathEvents(
  deathEvents: unknown,
  fightStartMs: number,
  fightEndMs: number,
): StoredDeathEvent[] {
  if (!Array.isArray(deathEvents)) return [];
  const out: StoredDeathEvent[] = [];
  for (const raw of deathEvents) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    // `deathTime` は pull 相対 (上の注記)。`timestamp` しか無い形は events API と
    // 同じレポート相対として読む。
    const deathTime = numberOrNull(e["deathTime"]);
    const timestamp = deathTime === null ? numberOrNull(e["timestamp"]) : null;
    if (deathTime === null && timestamp === null) continue;
    const t =
      deathTime !== null
        ? deathTimeToFightRelativeMs(deathTime, fightStartMs, fightEndMs)
        : toFightRelativeMs(timestamp as number, fightStartMs, fightEndMs);
    if (t === null) continue;
    // FFXIV では `icon` / `type` の両方にジョブ名が入る (WCL 由来の
    // フィールド名)。どちらか文字列であればそれを使う。
    const job =
      stringOrNull(e["icon"]) ?? stringOrNull(e["type"]) ?? null;
    const abilityRaw = e["ability"];
    const abilityObj =
      abilityRaw && typeof abilityRaw === "object"
        ? (abilityRaw as Record<string, unknown>)
        : null;
    const ability = abilityObj ? stringOrNull(abilityObj["name"]) : null;
    // guid = ゲーム内 action ID。0 / 負値は「無し」扱い (FFLogs は不明技を 0 で返す)。
    const id = abilityObj ? numberOrNull(abilityObj["guid"]) : null;
    out.push(
      id !== null && id > 0 ? { t, job, ability, id } : { t, job, ability },
    );
    if (out.length >= MAX_DEATH_EVENTS) break;
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/**
 * jsonb `death_events` の防御的パース (UI-14 で純モジュールへ移設、
 * 2026-09-08)。要素の形が違えば捨てる。配列でなければ null
 * (= 「未取得」と「0 件だった」を呼び出し側で区別できるようにする)。
 *
 * 元は `supabase/fflogs-fights.ts` の private 関数だったが、pull 詳細の
 * Server Action (`server/pull-detail-actions.ts`) からも同じ形で読む
 * 必要が出たので、保存形を定義しているこのファイルへ寄せた。
 */
export function asDeathEvents(v: unknown): StoredDeathEvent[] | null {
  if (!Array.isArray(v)) return null;
  const out: StoredDeathEvent[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    const t = numberOrNull(o.t);
    if (t === null) continue;
    const id = numberOrNull(o.id);
    out.push({
      t,
      job: typeof o.job === "string" ? o.job : null,
      ability: typeof o.ability === "string" ? o.ability : null,
      ...(id !== null ? { id } : {}),
      ...(typeof o.ja === "string" && o.ja !== "" ? { ja: o.ja } : {}),
      ...(typeof o.en === "string" && o.en !== "" ? { en: o.en } : {}),
    });
  }
  return out;
}

/** jsonb `phase_transitions` の防御的パース (0 件は null)。 */
export function asPhaseTransitions(v: unknown): StoredPhaseTransition[] | null {
  if (!Array.isArray(v)) return null;
  const out: StoredPhaseTransition[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    const id = numberOrNull(o.id);
    const t = numberOrNull(o.t);
    if (id === null || t === null) continue;
    out.push({ id, t });
  }
  return out.length > 0 ? out : null;
}

/**
 * Summary table の配列 (`composition` or `damageDone`) から参加者名を拾う
 * (W-6、2026-09-08)。
 *
 * ⚠ **この名前は DB に保存しない。** 同期処理のメモリ内で対応表に解決し、
 * `(JST 暦日, メンバーキー, pull 数)` にしてから保存する
 * (詳細は `schema.sql` 6b-9 節と `schedule/attendance-actuals.ts`)。
 *
 * `composition` (PT 構成の配列) と `damageDone` (個人別の内訳) のどちらが
 * 名前を持つかは**実データでしか確かめられない**ので、呼び出し側が両方を
 * 順に試せる形にしてある。名前が 1 つも取れなければ `null` — 「0 人だった」
 * (= その日は誰も映っていない、異常) と「そもそも名前を持たない形だった」
 * (= 機能が使えない) を呼び出し側で区別するため。
 *
 * ペット / NPC 行 (`type: "Pet"` / `"NPC"`) は落とす。FFXIV ではジョブ名が
 * `type` に入るので、その 2 語以外は素通しでよい。
 */
export function extractPlayerNames(rows: unknown): string[] | null {
  if (!Array.isArray(rows)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const type = stringOrNull(r["type"]) ?? "";
    if (type === "Pet" || type === "NPC") continue;
    const name = (stringOrNull(r["name"]) ?? "").trim();
    // 64 字超はキャラ名ではない (FFXIV の上限は 20 字程度)。制御文字入りも落とす。
    if (!name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out.length > 0 ? out : null;
}

/**
 * fights の `phaseTransitions` を保存形に変換する。
 * - 時刻は pull 相対に直し、昇順に並べる
 * - 同じ ID が連続する遷移は 1 つに畳む
 * - 先頭が 0 から始まらない場合、最初のフェーズが 0 で始まったものとして
 *   補う (FFLogs が開始フェーズを遷移として含めない場合の保険)
 * 遷移が 1 件も取れなければ null。
 */
export function normalizePhaseTransitions(
  raw: unknown,
  fightStartMs: number,
  fightEndMs: number,
): StoredPhaseTransition[] | null {
  if (!Array.isArray(raw)) return null;
  const list: StoredPhaseTransition[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const id = numberOrNull(o["id"]);
    const startTime = numberOrNull(o["startTime"] ?? o["t"]);
    if (id === null || startTime === null) continue;
    if (!Number.isInteger(id) || id < 0) continue;
    const t = toFightRelativeMs(startTime, fightStartMs, fightEndMs);
    if (t === null) continue;
    list.push({ id, t });
    if (list.length >= MAX_PHASE_TRANSITIONS) break;
  }
  if (list.length === 0) return null;
  list.sort((a, b) => a.t - b.t || a.id - b.id);
  const merged: StoredPhaseTransition[] = [];
  for (const p of list) {
    const last = merged[merged.length - 1];
    if (last && last.id === p.id) continue;
    merged.push(p);
  }
  const first = merged[0]!;
  if (first.t > 0) {
    if (first.id > 1) {
      merged.unshift({ id: first.id - 1, t: 0 });
    } else {
      first.t = 0;
    }
  }
  return merged;
}

/** 遷移列 → 滞在区間。戦闘時間を超える区間は切り詰める。 */
export function phaseSpans(
  transitions: StoredPhaseTransition[] | null,
  fightDurationMs: number,
): PhaseSpan[] | null {
  if (!transitions || transitions.length === 0) return null;
  const total = Math.max(0, fightDurationMs);
  const out: PhaseSpan[] = [];
  for (let i = 0; i < transitions.length; i++) {
    const cur = transitions[i]!;
    const next = transitions[i + 1];
    const start = Math.min(cur.t, total);
    const end = Math.min(next ? next.t : total, total);
    const dur = Math.max(0, end - start);
    // 0 秒の区間 (同時刻の遷移、戦闘終了後の遷移) は表示に意味が無いので
    // 落とす。全部 0 なら null (戦闘時間 0 の壊れた行)。
    if (dur === 0) continue;
    out.push({ id: cur.id, start, dur });
  }
  return out.length > 0 ? out : null;
}

/** 時刻 t が属するフェーズ ID (遷移列から)。 */
export function phaseAt(
  transitions: StoredPhaseTransition[] | null,
  t: number,
): number | null {
  if (!transitions || transitions.length === 0) return null;
  let cur: number | null = null;
  for (const p of transitions) {
    if (p.t <= t) cur = p.id;
    else break;
  }
  return cur;
}

/**
 * 死亡イベント列 → ワイプ原因の要約。kill の pull や死亡 0 の pull は null。
 */
export function summarizeWipe(
  deaths: StoredDeathEvent[] | null,
  transitions: StoredPhaseTransition[] | null,
  kill: boolean,
): WipeSummary | null {
  if (kill || !deaths || deaths.length === 0) return null;
  const sorted = [...deaths].sort((a, b) => a.t - b.t);
  const first = sorted[0]!;
  const cluster = sorted.filter((d) => d.t - first.t <= CLUSTER_WINDOW_MS).length;
  return {
    t: first.t,
    job: first.job,
    // ⚠ ここで表示言語を決めない (この関数は DB 行を読む server 側で
    //   locale を知らないまま呼ばれる)。言語の選択は表示直前に
    //   `wipeAbilityLabel()` で行う。
    ability: first.ability,
    ...(typeof first.id === "number" ? { id: first.id } : {}),
    ...(first.ja ? { ja: first.ja } : {}),
    ...(first.en ? { en: first.en } : {}),
    cluster,
    total: sorted.length,
    phase: phaseAt(transitions, first.t),
  };
}

/**
 * 表示言語。辞書 (`@/lib/i18n`) はこのファイルから import しない
 * (check スクリプトが単体で tsc するため) — 技名不明の代替語だけ locale で選ぶ。
 */
export type FightDetailLocale = "ja" | "en";

/** 技名が取れなかったときの代替語 (「不明」)。 */
export function unknownAbilityLabel(locale: FightDetailLocale = "ja"): string {
  return locale === "en" ? "Unknown" : "不明";
}

type DeathCause = Pick<WipeSummary, "ability" | "ja" | "en" | "id">;

/**
 * 敵の技でない死亡 (落下・外周の壁など) か (2026-12-24)。
 *
 * 本番では最初の死亡の 27% が「不明」と出ていた。FFLogs の画面で 6 本の pull を
 * 突き合わせると、技名の無い死亡 26 件は全部、イベントの相手が「Environment」で、
 * 致命の一撃の欄も空だった。取り込みの漏れではなく、敵の技名が元から無い。
 * 名前も ID も無いものだけを環境とみなす (ID だけある技は、名前が引けていないだけ)。
 */
export function isEnvironmentDeath(d: DeathCause): boolean {
  return !d.ability && !d.ja && !d.en && !(typeof d.id === "number" && d.id > 0);
}

/** 敵の技でない死亡の呼び名。 */
export function environmentDeathLabel(locale: FightDetailLocale = "ja"): string {
  return locale === "en" ? "Environment (falls etc.)" : "環境 (落下など)";
}

/** 死因の表示名。技名 → 環境 → 不明の順で、必ず何か返す。 */
export function deathCauseLabel(d: DeathCause, locale: FightDetailLocale = "ja"): string {
  return (
    deathAbilityLabel(d, locale) ??
    (isEnvironmentDeath(d) ? environmentDeathLabel(locale) : unknownAbilityLabel(locale))
  );
}

/** ワイプ原因の技名を表示言語で選ぶ (L-7、2026-09-08)。 */
export function wipeAbilityLabel(
  w: Pick<WipeSummary, "ability" | "ja" | "en">,
  locale: FightDetailLocale = "ja",
): string | null {
  return deathAbilityLabel(w, locale);
}

/** ワイプ原因の表示ラベル (`WHM ← 技名 +2` の形)。 */
export function formatWipeLabel(
  w: WipeSummary,
  locale: FightDetailLocale = "ja",
): string {
  const extra = w.cluster > 1 ? ` +${w.cluster - 1}` : "";
  const ability = deathCauseLabel(w, locale);
  return `${jobAbbr(w.job)} ← ${ability}${extra}`;
}

export type WipeCauseCount = { ability: string; count: number };

/**
 * 複数 pull のワイプ原因を技名で集計する (多い順、同数は名前順)。
 * 「どのギミックで一番崩れているか」の 1 行サマリ用。
 */
export function wipeCauseCounts(
  wipes: Array<WipeSummary | null | undefined>,
  limit = 5,
  locale: FightDetailLocale = "ja",
): WipeCauseCount[] {
  const counts = new Map<string, number>();
  for (const w of wipes) {
    if (!w) continue;
    const key = deathCauseLabel(w, locale);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([ability, count]) => ({ ability, count }))
    .sort((a, b) => b.count - a.count || a.ability.localeCompare(b.ability, "ja"))
    .slice(0, limit);
}

export type PhaseTimeTotal = { id: number; ms: number; share: number };

/**
 * 複数 pull のフェーズ滞在時間を合計する (フェーズ ID 昇順)。
 * `share` は全体に対する割合 (0-1)。区間情報の無い pull は無視する。
 */
export function phaseTimeTotals(
  spansList: Array<PhaseSpan[] | null | undefined>,
): PhaseTimeTotal[] {
  const totals = new Map<number, number>();
  let all = 0;
  for (const spans of spansList) {
    if (!spans) continue;
    for (const s of spans) {
      totals.set(s.id, (totals.get(s.id) ?? 0) + s.dur);
      all += s.dur;
    }
  }
  if (all <= 0) return [];
  return [...totals.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([id, ms]) => ({ id, ms, share: ms / all }));
}

/** ms → `m:ss` / `h:mm:ss`。 */
export function formatMs(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

function numberOrNull(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function stringOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** 表示用: あるフェーズに初めて到達した時点 (2026-09-07)。 */
export type PhaseFirstReach = {
  /** フェーズ ID (P2 以降。P1 は 1 本目で必ず到達するので出さない)。 */
  id: number;
  /** そこまでの累計戦闘時間 (ms、到達した pull 自身を含む)。 */
  ms: number;
  /** 到達したのが何本目の pull か (1 始まり)。 */
  pulls: number;
  /** その pull のセッション日 (`YYYY-MM-DD`)。取れなければ null。 */
  date: string | null;
};

/**
 * 各フェーズに **初めて到達するまで** の累計戦闘時間 / pull 数 / 日付
 * (2026-09-07 実機要望「フェーズ滞在時間の下に、はじめて次のフェーズに到達
 * までの時間も表示できるか」)。
 *
 * 入力は pull の集合 (順不同で良い — ここで開始時刻の昇順に並べ替える)。
 * `reachedPhase` はその pull で到達した最大フェーズ (FFLogs の `lastPhase`、
 * 無ければフェーズ遷移の最大 ID)。P2 以降について「初めてその値に達した
 * pull」を 1 つずつ記録する。1 本の pull で P2 と P3 を飛ばして到達した場合は
 * 両方ともその pull で記録する (実際に通過しているため)。
 */
export function firstPhaseReaches(
  fights: ReadonlyArray<{
    startMs: number;
    durationMs: number;
    reachedPhase: number | null;
    date: string | null;
  }>,
): PhaseFirstReach[] {
  const sorted = [...fights].sort((a, b) => a.startMs - b.startMs);
  const out = new Map<number, PhaseFirstReach>();
  let cumulativeMs = 0;
  let pulls = 0;
  for (const f of sorted) {
    pulls += 1;
    cumulativeMs += Math.max(0, f.durationMs);
    const reached = f.reachedPhase;
    if (reached === null || !Number.isFinite(reached)) continue;
    for (let p = 2; p <= reached; p++) {
      if (out.has(p)) continue;
      out.set(p, { id: p, ms: cumulativeMs, pulls, date: f.date });
    }
  }
  return [...out.values()].sort((a, b) => a.id - b.id);
}
