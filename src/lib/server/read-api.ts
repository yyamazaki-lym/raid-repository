import "server-only";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

/**
 * Muse 連携の読み取り専用データ取得層。REST (`/api/v1/*`) と MCP
 * (`/api/mcp`) の両方がここを呼ぶ。認可は呼び出し側
 * (`authorizeReadApi`) で済ませた前提で service role で読む
 * (admin export と同じ流儀)。書き込みは一切しない。
 */

type Row = Record<string, unknown>;

export type PageParams = { limit: number; offset: number };

export function parsePageParams(params: URLSearchParams): PageParams {
  const limitRaw = Number(params.get("limit") ?? 50);
  const offsetRaw = Number(params.get("offset") ?? 0);
  return {
    limit: Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50,
    offset: Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0,
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function validDate(value: string | null): string | null {
  return value && DATE_RE.test(value) ? value : null;
}

async function categoryIdBySlug(slug: string | null): Promise<string | null | undefined> {
  if (!slug) return undefined; // フィルタなし
  const supabase = createSupabaseServiceRoleClient();
  const { data } = await supabase.from("categories").select("id").eq("slug", slug).maybeSingle();
  return (data?.id as string | undefined) ?? null; // null = 該当なし
}

export async function listCategories() {
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("categories")
    .select("id, slug, name, status, sort_order, updated_at")
    .order("sort_order", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

type FightRow = {
  category_id: string | null;
  session_date: string | null;
  kill: boolean;
  fight_percentage: number | null;
  last_phase: number | null;
  start_ms: number;
  end_ms: number;
};

export type PracticeSession = {
  sessionDate: string;
  categoryId: string | null;
  pulls: number;
  kills: number;
  bestLastPhase: number | null;
  bestFightPercentage: number | null;
  totalMinutes: number;
  /** フェーズ別の到達プル数。キーはフェーズ番号で、そのフェーズ以上に到達したプル数を数える。 */
  phaseReachCounts: Record<string, number>;
};

/** 練習セッション一覧。fflogs_fights を日付×カテゴリで集計する。 */
export async function listPracticeSessions(input: {
  from: string | null;
  to: string | null;
  categorySlug: string | null;
  page: PageParams;
}): Promise<{ sessions: PracticeSession[]; total: number }> {
  const categoryId = await categoryIdBySlug(input.categorySlug);
  if (categoryId === null) return { sessions: [], total: 0 };
  const supabase = createSupabaseServiceRoleClient();
  let query = supabase
    .from("fflogs_fights")
    .select("category_id, session_date, kill, fight_percentage, last_phase, start_ms, end_ms")
    .not("session_date", "is", null)
    .order("session_date", { ascending: false })
    .limit(5000);
  if (input.from) query = query.gte("session_date", input.from);
  if (input.to) query = query.lte("session_date", input.to);
  if (categoryId) query = query.eq("category_id", categoryId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const byKey = new Map<string, PracticeSession>();
  for (const row of (data ?? []) as FightRow[]) {
    if (!row.session_date) continue;
    const key = `${row.session_date}|${row.category_id ?? ""}`;
    let session = byKey.get(key);
    if (!session) {
      session = {
        sessionDate: row.session_date,
        categoryId: row.category_id,
        pulls: 0,
        kills: 0,
        bestLastPhase: null,
        bestFightPercentage: null,
        totalMinutes: 0,
        phaseReachCounts: {},
      };
      byKey.set(key, session);
    }
    session.pulls += 1;
    if (row.kill) session.kills += 1;
    if (row.last_phase != null) {
      session.bestLastPhase = Math.max(session.bestLastPhase ?? 0, row.last_phase);
      for (let phase = 1; phase <= row.last_phase; phase += 1) {
        const key = String(phase);
        session.phaseReachCounts[key] = (session.phaseReachCounts[key] ?? 0) + 1;
      }
    }
    if (row.fight_percentage != null) {
      session.bestFightPercentage =
        session.bestFightPercentage == null
          ? row.fight_percentage
          : Math.min(session.bestFightPercentage, row.fight_percentage);
    }
    session.totalMinutes += Math.max(0, (row.end_ms - row.start_ms) / 60000);
  }
  const all = [...byKey.values()]
    .map((s) => ({ ...s, totalMinutes: Math.round(s.totalMinutes) }))
    .sort((a, b) => b.sessionDate.localeCompare(a.sessionDate));
  return {
    sessions: all.slice(input.page.offset, input.page.offset + input.page.limit),
    total: all.length,
  };
}

/** カテゴリ別の攻略進捗サマリー。 */
export async function getProgressSummary(categorySlug: string | null) {
  const categories = await listCategories();
  const targets = categorySlug ? categories.filter((c: Row) => c.slug === categorySlug) : categories;
  const summaries = [];
  for (const category of targets) {
    const { sessions, total } = await listPracticeSessions({
      from: null,
      to: null,
      categorySlug: category.slug as string,
      page: { limit: 200, offset: 0 },
    });
    const pulls = sessions.reduce((sum, s) => sum + s.pulls, 0);
    const kills = sessions.reduce((sum, s) => sum + s.kills, 0);
    const bestPhase = sessions.reduce<number | null>(
      (best, s) => (s.bestLastPhase == null ? best : Math.max(best ?? 0, s.bestLastPhase)),
      null,
    );
    const bestPct = sessions.reduce<number | null>(
      (best, s) =>
        s.bestFightPercentage == null ? best : Math.min(best ?? Infinity, s.bestFightPercentage),
      null,
    );
    summaries.push({
      category: { slug: category.slug, name: category.name, status: category.status },
      sessionCount: total,
      pulls,
      kills,
      bestLastPhase: bestPhase,
      bestFightPercentage: bestPct === Infinity ? null : bestPct,
      lastSessionDate: sessions[0]?.sessionDate ?? null,
      recentSessions: sessions.slice(0, 10),
    });
  }
  return summaries;
}

/** 今後のスケジュールと出席。 */
export async function getSchedule(input: { from: string | null; days: number }) {
  const supabase = createSupabaseServiceRoleClient();
  const from = input.from ?? new Date().toISOString().slice(0, 10);
  const toDate = new Date(`${from}T00:00:00Z`);
  toDate.setUTCDate(toDate.getUTCDate() + Math.min(180, Math.max(1, input.days)));
  const to = toDate.toISOString().slice(0, 10);
  const { data: sessions, error } = await supabase
    .from("native_schedule_sessions")
    .select("id, raw_date, parsed_date, start_time, end_time, day_of_week, status, note")
    .gte("parsed_date", `${from}T00:00:00Z`)
    .lte("parsed_date", `${to}T23:59:59Z`)
    .order("parsed_date", { ascending: true })
    .limit(200);
  if (error) throw new Error(error.message);
  const ids = ((sessions ?? []) as Row[]).map((s) => s.id as string);
  const [attendances, members] = await Promise.all([
    ids.length
      ? supabase
          .from("native_schedule_attendances")
          .select("session_id, discord_user_id, symbol, comment")
          .in("session_id", ids)
      : Promise.resolve({ data: [], error: null }),
    supabase
      .from("native_schedule_members")
      .select("discord_user_id, display_name, is_active")
      .order("sort_order", { ascending: true }),
  ]);
  if (attendances.error) throw new Error(attendances.error.message);
  if (members.error) throw new Error(members.error.message);
  const nameById = new Map(
    ((members.data ?? []) as Row[]).map((m) => [m.discord_user_id as string, m.display_name as string]),
  );
  return {
    from,
    to,
    sessions: ((sessions ?? []) as Row[]).map((s) => ({
      ...s,
      attendances: ((attendances.data ?? []) as Row[])
        .filter((a) => a.session_id === s.id)
        .map((a: Row) => ({
          displayName: nameById.get(a.discord_user_id as string) ?? null,
          symbol: a.symbol,
          comment: a.comment,
        })),
    })),
  };
}

/** 軽減表 (フェーズ → エントリ)。 */
export async function getMitigationSheet(categorySlug: string | null) {
  const categoryId = await categoryIdBySlug(categorySlug);
  if (categoryId === null) return { sheets: [] };
  const supabase = createSupabaseServiceRoleClient();
  let phaseQuery = supabase
    .from("mitigation_phases")
    .select("id, category_id, name, sort_order")
    .order("sort_order", { ascending: true })
    .limit(500);
  if (categoryId) phaseQuery = phaseQuery.eq("category_id", categoryId);
  const { data: phases, error } = await phaseQuery;
  if (error) throw new Error(error.message);
  const phaseIds = ((phases ?? []) as Row[]).map((p) => p.id as string);
  const { data: entries, error: entryError } = phaseIds.length
    ? await supabase
        .from("mitigation_entries")
        .select("id, phase_id, time_label, mechanic, player_name, skill, note, sort_order")
        .in("phase_id", phaseIds)
        .order("sort_order", { ascending: true })
        .limit(2000)
    : { data: [], error: null };
  if (entryError) throw new Error(entryError.message);
  return {
    sheets: ((phases ?? []) as Row[]).map((phase) => ({
      phase,
      entries: ((entries ?? []) as Row[]).filter((e) => e.phase_id === phase.id),
    })),
  };
}

/** ロット履歴 (アイテム → エントリ)。 */
export async function getLootHistory(input: {
  categorySlug: string | null;
  status: string | null;
  page: PageParams;
}) {
  const categoryId = await categoryIdBySlug(input.categorySlug);
  if (categoryId === null) return { items: [], total: 0 };
  const supabase = createSupabaseServiceRoleClient();
  let itemQuery = supabase
    .from("loot_items")
    .select("id, category_id, name, slot, sort_order, updated_at", { count: "exact" })
    .order("sort_order", { ascending: true })
    .range(input.page.offset, input.page.offset + input.page.limit - 1);
  if (categoryId) itemQuery = itemQuery.eq("category_id", categoryId);
  const { data: items, error, count } = await itemQuery;
  if (error) throw new Error(error.message);
  const itemIds = ((items ?? []) as Row[]).map((i) => i.id as string);
  let entryQuery = itemIds.length
    ? supabase
        .from("loot_entries")
        .select("id, loot_item_id, player_name, status, note, updated_at")
        .in("loot_item_id", itemIds)
        .order("updated_at", { ascending: false })
        .limit(2000)
    : null;
  if (entryQuery && input.status) entryQuery = entryQuery.eq("status", input.status);
  const { data: entries, error: entryError } = entryQuery
    ? await entryQuery
    : { data: [], error: null };
  if (entryError) throw new Error(entryError.message);
  return {
    items: ((items ?? []) as Row[]).map((item) => ({
      ...item,
      entries: ((entries ?? []) as Row[]).filter((e) => e.loot_item_id === item.id),
    })),
    total: count ?? 0,
  };
}
