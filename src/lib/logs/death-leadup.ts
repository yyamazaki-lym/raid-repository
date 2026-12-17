/**
 * 死亡の直前を読む (W-8、2026-09-08) の純粋ロジック。
 *
 * ⚠ 2026-09-08 の作りは「`report.events(dataType: Deaths, includeResources:
 * true)` が死亡イベント 1 件ごとに HP / シールド / かかっていた効果を返す」
 * 前提だったが、**本番ではそうならなかった** (時刻しか返らない。L-25)。
 * 2026-12-16 から、死亡ごとの「直前の窓」を別に読む (このファイルの後半)。
 * `parseDeathLeadUp` は以前の想定の形を読む互換の入口として残す。
 *
 * ここは JSON を画面に出す形へ正規化するだけで、fetch には触らない
 * (`scripts/check-death-leadup.mjs` で検証できるように)。
 *
 * ## 軽減率の計算はしない
 *
 * 調査ノート第 4 回 7-A W-8 のデメリット欄は **「What-if 軽減は軽減率
 * テーブルの保守が要る」**。パッチごとに率が変わる表を抱えるのは割に
 * 合わないので、**かかっていた効果を名前のまま並べる**方針にした。
 * 「軽減が乗っていなかった」は一覧に堅陣等が無いことで読める。
 *
 * 例外は **ダメージダウン** の 1 つだけ。「火力が出ていない理由」として
 * 毎回確認する値なので明示する (拾い方は `isDamageDownAura`)。
 */

/**
 * ダメージダウン (被弾ミス等で付く debuff) の ID の 1 つ。2026-12-16 まで
 * 「FFXIV 固定」として 1 つだけ見ていたが、コンテンツごとに別の版がある。
 * 判定は `DAMAGE_DOWN_ABILITY_IDS` と名前で行う (`isDamageDownAura`)。
 */
export const DAMAGE_DOWN_ABILITY_ID = 1002911;

export type LeadUpAura = {
  /** 効果名 (FFLogs が返す名前。日本語 UI でも英名で返ることがある)。 */
  name: string | null;
  id: number | null;
  /** 重ねがけの数 (無ければ null)。 */
  stacks: number | null;
  /**
   * 付け外しの再生で分かった種類 (2026-12-17)。`applydebuff` 系なら弱体、
   * `applybuff` 系なら付与。被弾の `buffs` の列からだけ来たものは分からない (null)。
   */
  kind?: "buff" | "debuff" | null;
};

export type LeadUpDeath = {
  /** pull 開始からの相対 ms。 */
  t: number;
  job: string | null;
  /** 致命技 (FFLogs の ability.name)。 */
  ability: string | null;
  /** 死亡時点の HP (取れなければ null)。 */
  hp: number | null;
  maxHp: number | null;
  /**
   * 致命の一撃の前のシールド。**最大 HP に対する %** (FFLogs の `absorb`。
   * 2026-12-17 に本番で % と確かめた)。0 は「シールド無し」。
   */
  shield: number | null;
  /** 死亡時点でかかっていた効果 (名前のまま)。 */
  auras: LeadUpAura[];
  /** ダメージダウンがかかっていたか。 */
  damageDown: boolean;
};

type Rec = Record<string, unknown>;

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/**
 * `events` の JSON から死亡の直前情報を取り出す。
 *
 * @param raw          `report.events(dataType: Deaths, includeResources: true)`
 *                     の `data` (配列) か、その親オブジェクト
 * @param fightStartMs レポート相対の pull 開始 ms (時刻を pull 相対に直す)
 * @param fightEndMs   レポート相対の pull 終了 ms
 */
export function parseDeathLeadUp(
  raw: unknown,
  fightStartMs: number,
  fightEndMs: number,
): LeadUpDeath[] {
  const events = pickEventArray(raw);
  if (!events) return [];
  const out: LeadUpDeath[] = [];
  for (const e of events) {
    if (!e || typeof e !== "object") continue;
    const ev = e as Rec;
    const ts = num(ev["timestamp"]);
    if (ts === null) continue;
    // events の timestamp はレポート相対。pull 相対に直し、範囲外は捨てる。
    const rel = ts - fightStartMs;
    if (rel < -5_000 || rel > fightEndMs - fightStartMs + 5_000) continue;
    // 死亡した側の資源。`targetResources` に無ければ `sourceResources`
    // (FFLogs は視点によってどちらにも入れる)。
    const res =
      (ev["targetResources"] as Rec | undefined) ??
      (ev["sourceResources"] as Rec | undefined) ??
      undefined;
    const abilityObj = ev["ability"] as Rec | undefined;
    const auras = extractAuras(res?.["auras"] ?? ev["auras"]);
    out.push({
      t: Math.max(0, Math.round(rel)),
      // FFXIV ではジョブ名が icon / type に入る (death_events と同じ)。ただし
      // events の `type` は出来事の種類 (`death` など、小文字) のこともあるので、
      // ジョブ名の形 (大文字で始まる) のときだけ使う (下の `jobFromType`)。
      job: str(ev["icon"]) ?? jobFromType(ev["type"]),
      ability: abilityObj ? str(abilityObj["name"]) : null,
      hp: res ? num(res["hitPoints"]) : null,
      maxHp: res ? num(res["maxHitPoints"]) : null,
      shield: res ? num(res["absorb"]) : null,
      auras,
      damageDown: auras.some(isDamageDownAura),
    });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/**
 * `type` をジョブ名として使えるか (2026-12-15)。
 *
 * 本番の実データでは、死亡イベントの `type` は `"death"` (出来事の種類) で、
 * ジョブ名は入っていなかった。そのまま略称にすると「DEA」と出ていた。
 * FFLogs のジョブ名は `WhiteMage` のように大文字で始まり、出来事の種類は
 * 小文字なので、大文字で始まるものだけをジョブ名として読む。
 */
function jobFromType(v: unknown): string | null {
  const s = str(v);
  return s !== null && /^[A-Z]/.test(s) ? s : null;
}

/**
 * 取れた行に、時刻のほかの情報 (ジョブ・致命技・HP・シールド・効果) が 1 つでも
 * あるか (2026-12-15)。
 *
 * 本番の実データでは `events(dataType: Deaths)` が時刻しか返さず、画面には
 * 「8:13 DEA」のような行だけが並んでいた (読んでも何も分からない)。時刻は
 * 上の死亡の一覧に既にあるので、時刻しか無いときは行を出さず、取れなかったと
 * 伝える (`pull-detail-panel.tsx`)。取り方そのものの直しは残っている
 * (`docs/backlog.md` の L-25)。
 */
export function leadUpHasDetail(deaths: readonly LeadUpDeath[]): boolean {
  return deaths.some(
    (d) =>
      d.job !== null ||
      d.ability !== null ||
      d.hp !== null ||
      d.shield !== null ||
      d.auras.length > 0,
  );
}

/** `{data: [...]}` / `{events: {data: [...]}}` / 素の配列を受ける。 */
function pickEventArray(raw: unknown): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Rec;
  if (Array.isArray(r["data"])) return r["data"] as unknown[];
  const events = r["events"];
  if (events && typeof events === "object") {
    const d = (events as Rec)["data"];
    if (Array.isArray(d)) return d as unknown[];
  }
  return null;
}

function extractAuras(v: unknown): LeadUpAura[] {
  if (!Array.isArray(v)) return [];
  const out: LeadUpAura[] = [];
  const seen = new Set<number | string>();
  for (const a of v) {
    if (!a || typeof a !== "object") continue;
    const o = a as Rec;
    const id = num(o["ability"]) ?? num(o["abilityGameID"]) ?? num(o["guid"]);
    const name = str(o["name"]);
    const key = id ?? name ?? "";
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, id, stacks: num(o["stacks"]) });
  }
  return out;
}

/**
 * HP の表示 (`1234 / 56789 (2%)`)。max が無ければ実数だけ。
 *
 * 割合を添えるのは、**「即死だったのか削られていたのか」**を 1 目で
 * 分けるため (数字だけだと最大 HP を覚えていないと判断できない)。
 */
export function formatLeadUpHp(hp: number | null, maxHp: number | null): string | null {
  if (hp === null) return null;
  if (maxHp === null || maxHp <= 0) return String(hp);
  const pct = Math.round((hp / maxHp) * 100);
  return `${hp} / ${maxHp} (${pct}%)`;
}

// ---------------------------------------------------------------------------
// 2026-12-16 (L-25): 死亡ごとの「直前の窓」を読む
// ---------------------------------------------------------------------------
//
// 本番の FFLogs では、`events(dataType: Deaths)` の 1 件は
// `timestamp / type: "death" / sourceID / targetID / killerID /
// killingAbilityGameID / abilityGameID / fight` しか持たない。HP・シールド・
// かかっていた効果は、そもそも死亡イベントに入らない (2026-12-15 の本番の
// 観測と、調査 第 5 回の実物の応答 JSON で確かめた)。
//
// そこで 2 段で取る:
//   1. 死亡の一覧 + レポートの名前の表 (`masterData`: 技・効果の名前、
//      プレイヤーのジョブ)
//   2. 次の events を、**1 つの問い合わせに 1 つずつ**読む
//      - 直前 10 秒〜死亡の 0.5 秒後の被ダメージ (`DamageTaken`、
//        `includeResources: true` で HP・シールド)。重なる窓は 1 つの区間に
//        まとめる (全滅で続けて倒れても往復を増やさない)
//      - pull の開始から最後の死亡までの効果の付け外し (`Buffs` / `Debuffs`)
//
// ⚠ 2026-12-16 の作りは、死亡ごとの 3 本 (被ダメージ・付与・弱体) を別名で
// 束ねて 1 本で読み、`data` だけを見ていた。本番 (2026-12-17) では、被ダメージが
// 8 行とも空で、効果は本人が自分に掛けたものしか出なかった。FFLogs の API の
// 説明 (`limit`) には「同じ問い合わせの互換の events の欄はまとめて扱われる
// ことがあり、欄ごとに頼んだ数より多くも少なくも返り、続きの時刻を共有する。
// data が空でも nextPageTimestamp が null になるまでたどる」とある。なので:
//   - 1 つの問い合わせに events は 1 つだけ
//   - `nextPageTimestamp` が null になるまでたどる (`collectLeadUpEventPages`)
//   - 人では絞らない (`targetID` を付けない)。受けた人 (`targetID` の欄) で手元で
//     絞る。`DamageTaken` / `Buffs` での `targetID` の引数の意味が、生の
//     イベントの `targetID` と同じかは確かめられていないため
//
// 読み方 (公開の実装 2 つと同じ形。コードは転用していない):
//   - 致命の一撃 = 窓の中の最後の `damage`
//   - HP = その一撃と対になる `calculateddamage` (同じ `packetID`) の
//     `targetResources.hitPoints` (= 被弾の前)。無ければ `damage` の
//     被弾後の HP + 受けた量
//   - シールド = 被弾の前の `targetResources.absorb` (**最大 HP に対する %**)。
//     無ければその一撃でシールドが吸った量 (`absorbed`) を % に直す
//   - 効果 = 付け外しを**致命の一撃の時刻の手前まで**再生した集合 + その一撃の
//     `buffs` の ID。死亡の記録の時刻まで再生すると、HP が 0 になった瞬間の
//     一斉の解除で全部消える (2026-12-17 の本番)。名前は `masterData.abilities`
//     の `gameID`

/**
 * ダメージダウンとして扱う効果の ID (2026-12-16)。
 *
 * 1002911 を「FFXIV 固定」としていたが、汎用の版 (1000062) とコンテンツごとの
 * 版があり、API が別の名前で返す例 (1000628) もある (調査 第 5 回。1 つの
 * 実装の観察)。ID の集合と名前の一致の両方で拾う。
 */
export const DAMAGE_DOWN_ABILITY_IDS: ReadonlySet<number> = new Set([
  1000062, 1000628, 1002911,
]);
const DAMAGE_DOWN_NAME =
  /^(damage down|ダメージ低下|ダメージダウン|伤害降低|傷害降低)$/i;

/** ダメージダウンか (ID の集合か名前)。 */
export function isDamageDownAura(a: Pick<LeadUpAura, "id" | "name">): boolean {
  if (a.id !== null && DAMAGE_DOWN_ABILITY_IDS.has(a.id)) return true;
  return a.name !== null && DAMAGE_DOWN_NAME.test(a.name.trim());
}

/** 窓の幅: 死亡の 10 秒前から 0.5 秒後まで。 */
export const LEADUP_WINDOW_BEFORE_MS = 10_000;
export const LEADUP_WINDOW_AFTER_MS = 500;
/** 1 回の「死亡の直前」で読む死亡の上限 (全滅でも 8 人)。 */
export const LEADUP_MAX_DEATHS = 8;
/** events の 1 ページの `limit`。 */
export const LEADUP_PAGE_LIMIT = 5_000;
/** 1 つの events でたどるページの上限 (進まない・終わらない応答で回り続けない)。 */
export const LEADUP_MAX_PAGES = 5;
/**
 * 1 回の押下で FFLogs に送る問い合わせ (ページ) の上限と、読むイベントの上限。
 * 流れ (区間・付与・弱体) ごとではなく**全体で**数える。メンバーの回数制限は
 * 押下 1 回を 1 回と数えるので、1 回の費用に上限を置いて釣り合わせる
 * (2026-12-17 の自動のセキュリティレビューの指摘)。ふつうの pull は
 * 区間 1〜3・付与 1・弱体 1 の数回で収まる。
 */
export const LEADUP_MAX_REQUESTS = 16;
export const LEADUP_MAX_EVENTS = 40_000;
/** 同時に読む流れの数。 */
export const LEADUP_CONCURRENCY = 3;

/** 1 回の押下の残りの予算 (`collectLeadUpEventPages` が減らす)。 */
export type LeadUpBudget = { requests: number; events: number };

/** 1 回の押下の予算を作る。 */
export function newLeadUpBudget(): LeadUpBudget {
  return { requests: LEADUP_MAX_REQUESTS, events: LEADUP_MAX_EVENTS };
}

/** FFLogs の events の 1 件 (生のまま)。 */
export type LeadUpEvent = Record<string, unknown>;

/** 死亡の一覧の 1 件 (レポート相対の時刻)。 */
export type DeathRef = {
  ts: number;
  targetId: number;
  killingAbilityId: number | null;
};

/** レポートの名前の表。 */
export type LeadUpMaster = {
  /** 技・効果の `gameID` → 名前。 */
  abilities: Map<number, string>;
  /** プレイヤーの actor `id` → ジョブ (`subType`、`WhiteMage` の形)。 */
  jobs: Map<number, string>;
};

/** 窓 1 つ (死亡 1 件)。時刻はレポート相対の ms (整数)。 */
export type LeadUpWindow = {
  index: number;
  ref: DeathRef;
  start: number;
  end: number;
};

function int(v: unknown): number | null {
  const n = num(v);
  return n !== null && Number.isSafeInteger(Math.round(n)) ? Math.round(n) : null;
}

/** `events(dataType: Deaths)` の `data` から死亡の一覧を取る (時刻順)。 */
export function parseDeathRefs(raw: unknown): DeathRef[] {
  const events = pickEventArray(raw);
  if (!events) return [];
  const out: DeathRef[] = [];
  for (const e of events) {
    if (!e || typeof e !== "object") continue;
    const ev = e as Rec;
    if (ev["type"] !== undefined && ev["type"] !== "death") continue;
    const ts = num(ev["timestamp"]);
    const targetId = int(ev["targetID"]);
    if (ts === null || targetId === null || targetId <= 0) continue;
    const k = int(ev["killingAbilityGameID"]);
    out.push({ ts, targetId, killingAbilityId: k !== null && k > 0 ? k : null });
  }
  out.sort((a, b) => a.ts - b.ts);
  return out;
}

/** `masterData` (`abilities { gameID name }` と `actors { id subType }`) を表にする。 */
export function parseLeadUpMaster(raw: unknown): LeadUpMaster {
  const abilities = new Map<number, string>();
  const jobs = new Map<number, string>();
  if (!raw || typeof raw !== "object") return { abilities, jobs };
  const r = raw as Rec;
  if (Array.isArray(r["abilities"])) {
    for (const a of r["abilities"] as unknown[]) {
      if (!a || typeof a !== "object") continue;
      const id = int((a as Rec)["gameID"]);
      const name = str((a as Rec)["name"]);
      if (id !== null && name !== null && !abilities.has(id)) abilities.set(id, name);
    }
  }
  if (Array.isArray(r["actors"])) {
    for (const a of r["actors"] as unknown[]) {
      if (!a || typeof a !== "object") continue;
      const id = int((a as Rec)["id"]);
      const job = jobFromType((a as Rec)["subType"]);
      if (id !== null && job !== null) jobs.set(id, job);
    }
  }
  return { abilities, jobs };
}

/**
 * 死亡の一覧から窓を作る。pull の範囲 (前後 5 秒の余裕) の外は捨て、
 * 先の `LEADUP_MAX_DEATHS` 件だけにする。
 */
export function planLeadUpWindows(
  refs: readonly DeathRef[],
  fightStartMs: number,
  fightEndMs: number,
): LeadUpWindow[] {
  const start = Math.round(fightStartMs);
  const out: LeadUpWindow[] = [];
  for (const ref of refs) {
    if (ref.ts < fightStartMs - 5_000 || ref.ts > fightEndMs + 5_000) continue;
    const ts = Math.round(ref.ts);
    out.push({
      index: out.length,
      ref,
      start: Math.max(start, ts - LEADUP_WINDOW_BEFORE_MS),
      end: ts + LEADUP_WINDOW_AFTER_MS,
    });
    if (out.length >= LEADUP_MAX_DEATHS) break;
  }
  return out;
}

/** 被ダメージを読む区間 (重なる窓をまとめたもの)。時刻はレポート相対の ms。 */
export type LeadUpSegment = { start: number; end: number };

/**
 * 重なる (接する) 窓を 1 つの区間にまとめる。全滅では 8 人が数秒のうちに
 * 倒れるので、窓ごとに読むと同じ時間帯を何度も取ることになる。
 */
export function mergeLeadUpSegments(
  windows: readonly LeadUpWindow[],
): LeadUpSegment[] {
  const sorted = [...windows].sort((a, b) => a.start - b.start);
  const out: LeadUpSegment[] = [];
  for (const w of sorted) {
    const last = out[out.length - 1];
    if (last && w.start <= last.end) {
      last.end = Math.max(last.end, w.end);
    } else {
      out.push({ start: w.start, end: w.end });
    }
  }
  return out;
}

/** 読む events の種類。 */
export type LeadUpEventKind = "damage" | "buffs" | "debuffs";

const KIND_DATA_TYPE: Record<LeadUpEventKind, string> = {
  damage: "DamageTaken",
  buffs: "Buffs",
  debuffs: "Debuffs",
};

/**
 * events を **1 つだけ**入れた問い合わせ (2026-12-17)。数はどれも整数に
 * 直してから埋める。人では絞らない (`targetID` を付けない。上の ⚠ の節)。
 *
 * `withCost` のときは `rateLimitData { pointsSpentThisHour currentRequest }`
 * (その問い合わせのポイントの内訳) も取る。本番では返ることを 2026-12-16 に
 * 確かめた (`currentRequest` は `{ application, user, total }` の形)。無いと
 * 言われたら呼び出し側が外して取り直す。
 */
export function buildLeadUpEventsQuery(
  kind: LeadUpEventKind,
  startTime: number,
  endTime: number,
  withCost: boolean,
): string {
  const n = (v: number) => String(Math.round(v));
  const resources = kind === "damage" ? ", includeResources: true" : "";
  const cost = withCost
    ? "\n  rateLimitData { pointsSpentThisHour currentRequest }"
    : "";
  return `query ($code: String!, $fight: Int!) {
  reportData {
    report(code: $code) {
      events(dataType: ${KIND_DATA_TYPE[kind]}, fightIDs: [$fight], startTime: ${n(startTime)}, endTime: ${n(endTime)}${resources}, limit: ${LEADUP_PAGE_LIMIT}) { data nextPageTimestamp }
    }
  }${cost}
}`;
}

/** 1 ページの応答の `data` から、イベントと続きの時刻 (無ければ null) を取る。 */
export function readLeadUpEventPage(data: unknown): {
  events: LeadUpEvent[];
  next: number | null;
} {
  const reportData = (data as Rec | null | undefined)?.["reportData"] as
    | Rec
    | undefined;
  const report = reportData?.["report"] as Rec | undefined;
  const ev = report?.["events"] as Rec | undefined;
  const events = (pickEventArray(ev ?? null) ?? []).filter(
    (e): e is LeadUpEvent => !!e && typeof e === "object",
  );
  return { events, next: num(ev?.["nextPageTimestamp"]) };
}

/** 1 ページの取得の結果 (`postFflogs` と同じ形)。 */
export type LeadUpPageResult =
  | { ok: true; data: unknown }
  | { ok: false; reason: string };

/**
 * `nextPageTimestamp` が null になるまでページをたどって、イベントを集める。
 *
 * - data が空でも、続きの時刻があればたどる (FFLogs の API の説明どおり)
 * - 続きの時刻が区間の終わり以降なら終える
 * - 続きの時刻が進まない、ページの上限に達した、または 1 回の押下の予算
 *   (`budget`。全部の流れで共有) が尽きたら打ち切る (`truncated`)
 * - 1 ページでも失敗したら、その理由を返す
 *
 * `fetchPage(startTime)` は、その開始時刻で 1 ページを取る (fetch はここでは
 * しない。検査で偽のページを渡せるように)。
 */
export async function collectLeadUpEventPages(
  fetchPage: (startTime: number) => Promise<LeadUpPageResult>,
  startTime: number,
  endTime: number,
  budget: LeadUpBudget,
  maxPages: number = LEADUP_MAX_PAGES,
): Promise<
  | { ok: true; events: LeadUpEvent[]; truncated: boolean }
  | { ok: false; reason: string }
> {
  const events: LeadUpEvent[] = [];
  let from = startTime;
  for (let page = 0; page < maxPages; page++) {
    if (budget.requests <= 0 || budget.events <= 0) {
      return { ok: true, events, truncated: true };
    }
    budget.requests -= 1;
    const r = await fetchPage(from);
    if (!r.ok) return r;
    const { events: got, next } = readLeadUpEventPage(r.data);
    budget.events -= got.length;
    events.push(...got);
    if (next === null || next >= endTime) {
      return { ok: true, events, truncated: false };
    }
    if (next <= from) return { ok: true, events, truncated: true };
    from = next;
  }
  return { ok: true, events, truncated: true };
}

/**
 * `rateLimitData.currentRequest` を足し合わせる。数か `{ total }` の形を読み、
 * 読めるものが 1 つも無ければ null。
 */
export function sumLeadUpPoints(values: readonly unknown[]): number | null {
  let total: number | null = null;
  for (const v of values) {
    const n =
      v !== null && typeof v === "object"
        ? num((v as Rec)["total"])
        : num(v);
    if (n !== null) total = (total ?? 0) + n;
  }
  return total;
}

/**
 * 仕事を同時に `limit` 個までで流し、結果を渡した順に返す (`Promise.all` で
 * 全部を一度に投げない)。
 */
export async function runLeadUpLimited<T>(
  tasks: ReadonlyArray<() => Promise<T>>,
  limit: number = LEADUP_CONCURRENCY,
): Promise<T[]> {
  const out = new Array<T>(tasks.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < tasks.length) {
      const i = nextIndex;
      nextIndex += 1;
      out[i] = await tasks[i]!();
    }
  };
  const n = Math.max(1, Math.min(limit, tasks.length));
  await Promise.all(Array.from({ length: n }, worker));
  return out;
}

/**
 * 効果の付け外しを、`untilTs` の**手前まで**再生した集合。`untilTs` と同じか
 * 後のものは見ない。
 *
 * `untilTs` は致命の一撃の時刻 (2026-12-17)。死亡の記録の時刻まで再生すると、
 * 本番では効果が全部外れていた: FFLogs では、HP が 0 になった瞬間に効果が
 * 一斉に外れ、「死亡」の記録はその約 2 秒後に出る (12-15 の BRD: Troubadour の
 * 解除 12:22.081、致命の一撃 12:22.0 ごろ、死亡の記録 12:24)。蘇生待ちの
 * Raise も、致命の一撃の後・死亡の記録の前に掛かる。
 */
function replayAuras(
  events: readonly Rec[],
  targetId: number,
  untilTs: number,
  names: Map<number, string>,
): LeadUpAura[] {
  const rows = events
    .map((e) => ({ e, ts: num(e["timestamp"]) }))
    .filter(
      (x): x is { e: Rec; ts: number } =>
        x.ts !== null && x.ts < untilTs && int(x.e["targetID"]) === targetId,
    )
    .sort((a, b) => a.ts - b.ts);
  const active = new Map<number, number | null>();
  const kinds = new Map<number, "buff" | "debuff">();
  for (const { e } of rows) {
    const id = int(e["abilityGameID"]);
    if (id === null) continue;
    const type = e["type"];
    if (typeof type === "string" && /^(apply|refresh)(de)?buff/.test(type)) {
      kinds.set(id, type.includes("debuff") ? "debuff" : "buff");
    }
    switch (type) {
      case "applybuff":
      case "applydebuff":
      case "refreshbuff":
      case "refreshdebuff":
        active.set(id, int(e["stack"]) ?? active.get(id) ?? null);
        break;
      case "applybuffstack":
      case "applydebuffstack":
      case "removebuffstack":
      case "removedebuffstack":
        active.set(id, int(e["stack"]));
        break;
      case "removebuff":
      case "removedebuff":
        active.delete(id);
        break;
      default:
        break;
    }
  }
  return [...active].map(([id, stacks]) => ({
    id,
    name: names.get(id) ?? null,
    stacks,
    kind: kinds.get(id) ?? null,
  }));
}

/**
 * 軽減・防御の効果の名前 (2026-12-17。利用者の要望「死亡の直前は防御に関係する
 * 効果だけ出したい (攻撃用のバフを除く)」)。
 *
 * FFLogs が返す英名 (7.x) で持つ。自分・味方に付く軽減・シールド・無敵・最大 HP の
 * 上昇と、敵に付けて被ダメージを下げるもの (リプライザル・アドル・牽制・
 * ディスマントル)。回復 (リジェネ・回復量アップ)・食事・攻撃用のバフは入れない。
 *
 * ⚠ パッチで名前・効果が変わる (8.0 の初週に見直す)。漏れても、画面の
 * 「ほかの効果も出す」で全部を見られるので、致命的な取りこぼしにはならない。
 */
export const DEFENSIVE_AURA_NAMES: ReadonlySet<string> = new Set(
  [
    // ロール
    "Rampart", "Reprisal", "Addle", "Feint", "Dismantle", "Dismantled",
    // ナイト
    "Sentinel", "Guardian", "Guardian's Will", "Hallowed Ground", "Bulwark",
    "Sheltron", "Holy Sheltron", "Knight's Resolve", "Knight's Benediction",
    "Intervention", "Cover", "Covered", "Divine Veil", "Passage of Arms",
    // 戦士
    "Vengeance", "Damnation", "Primeval Impulse", "Holmgang", "Thrill of Battle",
    "Raw Intuition", "Bloodwhetting", "Stem the Flow", "Stem the Tide",
    "Nascent Flash", "Nascent Glint", "Shake It Off",
    // 暗黒騎士
    "Shadow Wall", "Shadowed Vigil", "Vigilant", "Living Dead", "Walking Dead",
    "Dark Mind", "Blackest Night", "The Blackest Night", "Oblation",
    "Dark Missionary",
    // ガンブレイカー
    "Nebula", "Great Nebula", "Camouflage", "Superbolide", "Heart of Stone",
    "Heart of Corundum", "Clarity of Corundum", "Catharsis of Corundum",
    "Brutal Shell", "Heart of Light",
    // 白魔道士
    "Temperance", "Divine Benison", "Aquaveil", "Divine Caress",
    // 学者
    "Galvanize", "Catalyze", "Sacred Soil", "Fey Illumination",
    "Seraphic Illumination", "Desperate Measures", "Protraction", "Seraphic Veil",
    // 占星術師
    "Collective Unconscious", "Neutral Sect", "Exaltation", "Intersection",
    "Sun Sign", "The Bole", "The Spire",
    // 賢者
    "Kerachole", "Holos", "Holosakos", "Panhaima", "Panhaimatinon", "Haima",
    "Haimatinon", "Taurochole", "Eukrasian Diagnosis", "Differential Diagnosis",
    "Eukrasian Prognosis",
    // DPS
    "Shield Samba", "Improvised Finish", "Troubadour", "Tactician",
    "Magick Barrier", "Radiant Aegis", "Manaward", "Tempera Coat",
    "Tempera Grassa", "Arcane Crest", "Crest of Time Borrowed", "Third Eye",
    "Tengentsu", "Riddle of Earth", "Earth's Resolve", "Shade Shift",
    // 蘇生直後の無敵
    "Transcendent",
  ].map((n) => n.toLowerCase()),
);

/** 軽減・防御の効果か (名前で見る。前後の空白と大文字小文字は問わない)。 */
export function isDefensiveAura(a: Pick<LeadUpAura, "name">): boolean {
  return a.name !== null && DEFENSIVE_AURA_NAMES.has(a.name.trim().toLowerCase());
}

/**
 * 効果を「軽減・防御」「弱体」「ほか」に分ける (2026-12-17)。
 *
 * - 軽減・防御: `isDefensiveAura`
 * - 弱体: 付け外しの再生で弱体と分かったもの (被ダメージ上昇・衰弱・ギミックの
 *   印など)。ダメージダウンは画面が別の印で出すので入れない
 * - ほか: 攻撃用のバフ・食事・回復・構え・名前の無いものなど (既定では数だけ出す)
 */
export function splitLeadUpAuras(auras: readonly LeadUpAura[]): {
  defense: LeadUpAura[];
  debuffs: LeadUpAura[];
  others: LeadUpAura[];
} {
  const defense: LeadUpAura[] = [];
  const debuffs: LeadUpAura[] = [];
  const others: LeadUpAura[] = [];
  for (const a of auras) {
    if (isDefensiveAura(a)) defense.push(a);
    else if (isDamageDownAura(a)) continue;
    else if (a.kind === "debuff") debuffs.push(a);
    else others.push(a);
  }
  return { defense, debuffs, others };
}

/** 集めたイベント (被ダメージは区間をまとめたもの、効果は付与 + 弱体)。 */
export type LeadUpEvents = {
  damage: readonly LeadUpEvent[];
  auras: readonly LeadUpEvent[];
};

/**
 * 死亡 1 件を、画面に出す 1 行にする。被ダメージは、その人が受けたもので
 * その窓の中のものだけを読む (区間には他の人・他の死亡の窓のものも入る)。
 */
export function readLeadUpWindow(
  events: LeadUpEvents,
  w: LeadUpWindow,
  master: LeadUpMaster,
  fightStartMs: number,
): LeadUpDeath {
  const x = w.ref.targetId;
  const deathTs = w.ref.ts;
  const dmg = events.damage.filter((e) => {
    if (int(e["targetID"]) !== x) return false;
    const ts = num(e["timestamp"]);
    return ts !== null && ts >= w.start && ts <= w.end;
  });
  const hits = dmg
    .filter((e) => e["type"] === "damage")
    .map((e) => ({ e, ts: num(e["timestamp"]) }))
    .filter(
      (h): h is { e: Rec; ts: number } =>
        h.ts !== null && h.ts <= deathTs + LEADUP_WINDOW_AFTER_MS,
    )
    .sort((a, b) => a.ts - b.ts);
  const kill = hits.length > 0 ? hits[hits.length - 1].e : null;
  const packet = kill ? int(kill["packetID"]) : null;
  const calc =
    packet !== null
      ? dmg.find(
          (e) =>
            e["type"] === "calculateddamage" && int(e["packetID"]) === packet,
        ) ?? null
      : null;
  const before = (calc?.["targetResources"] as Rec | undefined) ?? null;
  const after = (kill?.["targetResources"] as Rec | undefined) ?? null;
  const maxHp = num(before?.["maxHitPoints"]) ?? num(after?.["maxHitPoints"]);
  let hp = num(before?.["hitPoints"]);
  if (hp === null && after) {
    const left = num(after["hitPoints"]);
    const took = num(kill?.["amount"]);
    if (left !== null && took !== null) {
      hp = maxHp !== null ? Math.min(maxHp, left + took) : left + took;
    }
  }
  // シールドは最大 HP に対する % (FFLogs の `absorb`。ゲームが % で送る)。
  // 2026-12-17 に本番で確かめた: BRD の致命の一撃を Tempera Grassa が 16,219
  // 吸収し、最大 HP 162,194 のちょうど 10% だった (`absorb` は 9)。対の
  // `calculateddamage` が無いときは、その一撃で吸った量を % に直す。
  let shield = num(before?.["absorb"]);
  if (shield === null && kill) {
    const absorbed = num(kill["absorbed"]);
    shield =
      absorbed !== null && absorbed > 0 && maxHp !== null && maxHp > 0
        ? Math.round((absorbed / maxHp) * 100)
        : num(after?.["absorb"]);
  }
  // 効果は致命の一撃の時刻の手前まで (対の calculateddamage があればその時刻 =
  // 軽減が乗る時点)。一撃が取れなければ死亡の記録の時刻まで。
  const hitTs =
    num(calc?.["timestamp"]) ?? num(kill?.["timestamp"]) ?? deathTs;
  const replayed = replayAuras(events.auras, x, hitTs, master.abilities);
  // その一撃が持つ `buffs` (そのとき掛かっていた効果の ID をピリオドで
  // つないだ文字列) も合わせる。pull の前から掛かっている効果 (食事など) は
  // 付け外しの再生では拾えない。計算 (calculateddamage) と当たり (damage) の
  // **両方**を読む: FFLogs の画面の被弾の行のアイコンは当たりの方の `buffs` で、
  // 計算の後・当たりの前に掛かった効果は計算の方に無い (2026-12-17 の本番。
  // 12-15 の BRD の Troubadour は 12:21.279 に掛かり、計算の時刻より後だった)。
  const fromHit = [
    ...parseHitBuffs(calc?.["buffs"]),
    ...parseHitBuffs(kill?.["buffs"]),
  ];
  const seen = new Set(replayed.map((a) => a.id));
  const auras = [...replayed];
  for (const id of fromHit) {
    if (seen.has(id)) continue;
    seen.add(id);
    auras.push({ id, name: master.abilities.get(id) ?? null, stacks: null, kind: null });
  }
  const abilityId = w.ref.killingAbilityId ?? int(kill?.["abilityGameID"]);
  return {
    t: Math.max(0, Math.round(deathTs - fightStartMs)),
    job: master.jobs.get(x) ?? null,
    ability: abilityId !== null ? master.abilities.get(abilityId) ?? null : null,
    hp,
    maxHp,
    shield,
    auras,
    damageDown: auras.some(isDamageDownAura),
  };
}

/**
 * 被弾のイベントの `buffs` (`"1001191.1001362."` の形) を効果の ID の列にする。
 * 形が違えば空。同じ ID は 1 つにする。
 */
export function parseHitBuffs(v: unknown): number[] {
  if (typeof v !== "string") return [];
  const out: number[] = [];
  for (const part of v.split(".")) {
    if (!/^[0-9]+$/.test(part)) continue;
    const id = Number(part);
    if (Number.isSafeInteger(id) && id > 0 && !out.includes(id)) out.push(id);
  }
  return out;
}

/** 死亡イベントそのものに資源が入っていたか (以前の想定の形。互換のため)。 */
export function leadUpHasResources(deaths: readonly LeadUpDeath[]): boolean {
  return deaths.some((d) => d.hp !== null || d.shield !== null || d.auras.length > 0);
}
