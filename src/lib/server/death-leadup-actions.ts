"use server";

import { createClient } from "@/lib/supabase/server";
import { guardExternalFetch } from "./external-fetch-guard";
import { getValidFflogsOAuthToken } from "./fflogs-oauth";
import {
  buildLeadUpEventsQuery,
  collectLeadUpEventPages,
  leadUpHasResources,
  mergeLeadUpSegments,
  newLeadUpBudget,
  parseDeathLeadUp,
  parseDeathRefs,
  parseLeadUpMaster,
  planLeadUpWindows,
  readLeadUpWindow,
  runLeadUpLimited,
  sumLeadUpPoints,
  type LeadUpDeath,
  type LeadUpEventKind,
  type LeadUpPageResult,
} from "@/lib/logs/death-leadup";

/**
 * 死亡の直前を FFLogs から取る (W-8、2026-09-08)。
 *
 * ## 同期では取らない
 *
 * 調査ノート第 4 回 7-A W-8 のデメリット欄は **「`includeResources` で
 * 帯域大。+1 往復/死亡」**。同期に載せると、直近レポートの取り直しで
 * 毎晩この重いクエリが走る (時間予算を食って pull の取り込み自体が
 * 遅れる) ので、**押されたときだけ 1 pull 分を取りに行く**。
 *
 * 2026-12-16 (L-25) から 2 段: 死亡の一覧 + 名前の表 → 直前の窓の被ダメージと
 * 効果の付け外し。2026-12-17 から 2 段目は、events を 1 つずつ別の問い合わせに
 * して `nextPageTimestamp` をたどる (別名で束ねた 1 本では、本番で被ダメージが
 * 空になった。`lib/logs/death-leadup.ts` の ⚠ の節)。1 回に使ったポイントは
 * 実行時のログに `[death-leadup] points` で残す (画面には出さない)。
 *
 * 保存もしない。振り返りの最中に 1 回見る値で、溜めておく意味が薄く、
 * 「その瞬間に何がかかっていたか」を DB に持つと **個人の立ち回りの記録**
 * になってしまう (§1-F の方針と衝突する)。
 *
 * ## 軽減率の計算はしない
 *
 * かかっていた効果を名前のまま並べるだけ (`lib/logs/death-leadup.ts` の
 * docstring)。パッチごとに変わる軽減率テーブルを抱えないため。
 *
 * ## 前提
 *
 * v2 (OAuth) で読めるレポートだけ。代替経路 (v1 / cookie) で取り込んだ
 * レポートは `events` を引けないので、その旨を返す。
 */

const FFLOGS_GRAPHQL_URL = "https://www.fflogs.com/api/v2/user";
const FETCH_TIMEOUT_MS = 20_000;
/** 1 pull で読む死亡イベントの上限 (FFLogs の `limit`)。 */
const EVENT_LIMIT = 60;

export type DeathLeadUpResult =
  | { ok: true; deaths: LeadUpDeath[] }
  | { ok: false; reason: string };

export async function fetchDeathLeadUpAction(
  reportCode: string,
  fightId: number,
): Promise<DeathLeadUpResult> {
  // 2026-10-01 監査 S-1: 固定運用の FFLogs OAuth トークンでポイントを使う
  // ので、公開デモのゲストは弾き、メンバーも回数を絞る。
  const guard = await guardExternalFetch("fflogs-death-leadup", {
    allowDemoGuest: false,
  });
  if (!guard.ok) return guard;
  const code = (reportCode ?? "").trim();
  if (!/^[A-Za-z0-9]{8,64}$/.test(code) || !Number.isInteger(fightId)) {
    return { ok: false, reason: "pull の指定が不正です" };
  }

  const token = await getValidFflogsOAuthToken();
  if (!token) {
    return {
      ok: false,
      reason:
        "FFLogs OAuth が未接続です — 設定ダイアログから接続すると死亡の直前を読めます",
    };
  }

  // pull のレポート相対の開始 / 終了 (events の timestamp を pull 相対に
  // 直すのに使う)。保存済みの値を使うので FFLogs には聞かない。
  const supabase = await createClient();
  const { data: row } = await supabase
    .from("fflogs_fights")
    .select("start_ms, end_ms, report_start_ms")
    .eq("report_code", code)
    .eq("fight_id", fightId)
    .maybeSingle();
  if (!row) return { ok: false, reason: "この pull は取り込まれていません" };
  const startMs = Number((row as { start_ms: number }).start_ms);
  const endMs = Number((row as { end_ms: number }).end_ms);
  const reportStartMs = (row as { report_start_ms: number | null })
    .report_start_ms;
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    reportStartMs === null
  ) {
    return {
      ok: false,
      reason:
        "この pull はレポート開始時刻を保存できていません (同期をもう一度実行してください)",
    };
  }
  // 保存しているのは絶対時刻。events はレポート相対なので引き戻す。
  const relStart = startMs - Number(reportStartMs);
  const relEnd = endMs - Number(reportStartMs);

  // 2026-12-16 (L-25): 1 往復目 = 死亡の一覧 + レポートの名前の表。
  // 死亡イベントには HP・効果が入らない (本番の観測と調査 第 5 回)。名前の表で
  // 致命技とジョブを出し、2 往復目で死亡ごとの直前の窓を読む。
  const listQuery = `query ($code: String!, $fight: Int!, $limit: Int!) {
    reportData {
      report(code: $code) {
        masterData {
          abilities { gameID name }
          actors(type: "Player") { id subType }
        }
        events(
          dataType: Deaths
          fightIDs: [$fight]
          includeResources: true
          limit: $limit
        ) {
          data
        }
      }
    }
  }`;

  try {
    const first = await postFflogs(token, listQuery, {
      code,
      fight: fightId,
      limit: EVENT_LIMIT,
    });
    if (!first.ok) return first;
    const report = (first.data?.reportData as Rec | undefined)?.report as
      | Rec
      | undefined;
    const eventsData = (report?.events as Rec | undefined)?.data ?? null;
    // 以前の想定の形 (死亡イベントに資源が入っている) ならそのまま使う。
    const legacy = parseDeathLeadUp(eventsData, relStart, relEnd);
    if (leadUpHasResources(legacy)) return { ok: true, deaths: legacy };

    const master = parseLeadUpMaster(report?.masterData ?? null);
    const windows = planLeadUpWindows(
      parseDeathRefs(eventsData),
      relStart,
      relEnd,
    );
    if (windows.length === 0) return { ok: true, deaths: [] };

    // 2 段目 = 被ダメージ (重なる窓をまとめた区間ごと) と、pull の開始から
    // 最後の窓までの付与・弱体。1 つの問い合わせに events は 1 つだけにして、
    // 続きの時刻をたどる。ポイントの内訳 (currentRequest) も取り、本番の
    // スキーマに無い欄だと言われたら、外して取り直す (以後は付けない)。
    // 1 回の押下の費用は、全部の流れで共有する予算で抑える (問い合わせの回数と
    // 読むイベントの数)。流れは同時に 3 つまで。
    const segments = mergeLeadUpSegments(windows);
    const auraEnd = Math.max(...windows.map((w) => w.end));
    const budget = newLeadUpBudget();
    let withCost = true;
    let requests = 0;
    const costs: Rec[] = [];
    const vars = { code, fight: fightId };
    const read = (kind: LeadUpEventKind, start: number, end: number) =>
      collectLeadUpEventPages(
        async (from): Promise<LeadUpPageResult> => {
          requests += 1;
          let r = await postFflogs(
            token,
            buildLeadUpEventsQuery(kind, from, end, withCost),
            vars,
          );
          if (!r.ok && withCost && /currentRequest/.test(r.reason)) {
            withCost = false;
            requests += 1;
            r = await postFflogs(
              token,
              buildLeadUpEventsQuery(kind, from, end, false),
              vars,
            );
          }
          if (!r.ok) return r;
          const cost = r.data?.rateLimitData as Rec | undefined;
          if (cost) costs.push(cost);
          return { ok: true, data: r.data };
        },
        start,
        end,
        budget,
      );
    const results = await runLeadUpLimited([
      ...segments.map((s) => () => read("damage", s.start, s.end)),
      () => read("buffs", relStart, auraEnd),
      () => read("debuffs", relStart, auraEnd),
    ]);
    for (const r of results) if (!r.ok) return r;
    const ok = results.filter(
      (r): r is Extract<(typeof results)[number], { ok: true }> => r.ok,
    );
    const damageParts = ok.slice(0, segments.length);
    const auraParts = ok.slice(segments.length);
    // 1 回の「死亡の直前」で使ったポイント (画面には出さない)。費用を実測で
    // 決めるための記録 (調査 第 5 回の候補 2)。
    console.info(
      "[death-leadup] points",
      JSON.stringify({
        deaths: windows.length,
        segments: segments.length,
        requests,
        truncated: ok.some((r) => r.truncated),
        damageEvents: damageParts.reduce((a, r) => a + r.events.length, 0),
        auraEvents: auraParts.reduce((a, r) => a + r.events.length, 0),
        points: sumLeadUpPoints(costs.map((c) => c.currentRequest)),
        pointsSpentThisHour: costs.reduce<number | null>((a, c) => {
          const v = c.pointsSpentThisHour;
          return typeof v === "number" && Number.isFinite(v)
            ? Math.max(a ?? 0, v)
            : a;
        }, null),
      }),
    );
    const events = {
      damage: damageParts.flatMap((r) => r.events),
      auras: auraParts.flatMap((r) => r.events),
    };
    const deaths = windows.map((w) =>
      readLeadUpWindow(events, w, master, relStart),
    );
    return { ok: true, deaths };
  } catch (e) {
    console.warn("[death-leadup] fetch failed:", e);
    return { ok: false, reason: "FFLogs から取得できませんでした" };
  }
}

type Rec = Record<string, unknown>;

/** FFLogs の GraphQL を 1 回叩く。errors があれば最初の文を理由にする。 */
async function postFflogs(
  token: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<{ ok: true; data: Rec | null } | { ok: false; reason: string }> {
  const res = await fetch(FFLOGS_GRAPHQL_URL, {
    method: "POST",
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    return { ok: false, reason: `FFLogs から取得できませんでした (${res.status})` };
  }
  const json = (await res.json()) as {
    errors?: Array<{ message?: string }>;
    data?: Rec | null;
  };
  if (json.errors?.length) {
    // private / unlisted で読めない場合もここに来る。
    return {
      ok: false,
      reason:
        json.errors[0]?.message?.slice(0, 200) ??
        "FFLogs から取得できませんでした",
    };
  }
  return { ok: true, data: json.data ?? null };
}
