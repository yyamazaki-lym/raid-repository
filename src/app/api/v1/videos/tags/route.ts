import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { apiError, authorizeApiKey } from "@/lib/server/api-keys";
import { clientErrorText } from "@/lib/server/api-error-text";
import { loadContentScope } from "@/lib/server/api-content-scope";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import {
  LINK_TAG_MAX_LENGTH,
  LINK_TAG_MAX_PER_LINK,
  linkTagError,
  normalizeLinkTag,
  sameLinkTag,
} from "@/lib/link-tags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST / DELETE /api/v1/videos/tags — 動画 (category_links) のタグ付け・外し
 * (write:videos)。
 *
 * 既存 UI (category-link-actions.ts の add/removeCategoryLinkTagAction) と
 * 同じ制約に合わせる: ラベルは正規化後 24 字以内・空不可、1 リンク
 * 8 個まで、大文字小文字だけ違うラベルは同じタグとして扱う (重複追加は
 * 冪等に無視)。タグは共有物なので、付け外しの主体はキー所有者として
 * 記録しない (created_by_name は UI 経路と同じく NULL)。
 * MCP には書き込みツールを出さない (REST のみ、write:memo と同方針)。
 *
 * body は単体と一括の両形式:
 *   { videoId?: string, url?: string, tags: string[] }
 *   { items: [{ videoId?: string, url?: string, tags: string[] }] }
 * videoId は category_links.id (UUID)、url は category_links.url の
 * 完全一致で引く (複数一致は曖昧としてエラー)。キーを作った人が画面で見られない
 * コンテンツ (ロール限定) の動画は、無いものとして扱う (2026-12-23)。
 *
 * 上限: 1 回 20 動画まで、1 動画あたりタグ 10 個まで (指定分)。
 * 検証は書き込み前に全件行い、1 件でも不正 (タグ名・動画不在・
 * 上限超過) なら全体を 400 で失敗させ、何も書かない。
 * 成功時は 200 で動画ごとの結果 (added / removed と適用後の tags) を返す。
 */

const MAX_ITEMS = 20;
const MAX_TAGS_PER_ITEM = 10;
const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
// 空白類は正規化で畳むので許可し、それ以外の制御文字を弾く。
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

type TagItemInput = { videoId: string | null; url: string | null; tags: string[] };
type ResolvedItem = TagItemInput & { linkId: string; linkUrl: string };

function parseItems(
  payload: Record<string, unknown>,
): { ok: true; items: TagItemInput[] } | { ok: false; message: string } {
  const rawItems = Array.isArray(payload.items) ? payload.items : [payload];
  if (rawItems.length === 0 || rawItems.length > MAX_ITEMS) {
    return { ok: false, message: `items must contain 1-${MAX_ITEMS} entries` };
  }
  const items: TagItemInput[] = [];
  for (const raw of rawItems) {
    if (typeof raw !== "object" || raw === null) {
      return { ok: false, message: "each item must be an object" };
    }
    const item = raw as Record<string, unknown>;
    const videoId =
      typeof item.videoId === "string" && item.videoId.trim() ? item.videoId.trim() : null;
    const url = typeof item.url === "string" && item.url.trim() ? item.url.trim() : null;
    if (!videoId && !url) {
      return { ok: false, message: "each item requires videoId or url" };
    }
    if (videoId && !UUID_RE.test(videoId)) {
      return { ok: false, message: `invalid videoId: ${videoId}` };
    }
    if (!Array.isArray(item.tags) || item.tags.length === 0 || item.tags.length > MAX_TAGS_PER_ITEM) {
      return {
        ok: false,
        message: `tags must contain 1-${MAX_TAGS_PER_ITEM} entries per item`,
      };
    }
    const tags: string[] = [];
    for (const rawTag of item.tags) {
      if (typeof rawTag !== "string" || CONTROL_RE.test(rawTag)) {
        return { ok: false, message: "tag must be a string without control chars" };
      }
      const err = linkTagError(rawTag);
      if (err === "empty") return { ok: false, message: "tag must not be empty" };
      if (err === "too_long") {
        return { ok: false, message: `tag must be at most ${LINK_TAG_MAX_LENGTH} chars` };
      }
      const normalized = normalizeLinkTag(rawTag);
      // 指定内での重複 (大文字小文字違い含む) は 1 つに畳む。
      if (!tags.some((t) => sameLinkTag(t, normalized))) tags.push(normalized);
    }
    items.push({ videoId, url, tags });
  }
  // 同じ動画への複数 item は上限判定がずれるので弾く。
  const seen = new Set<string>();
  for (const item of items) {
    const key = item.videoId ?? `url:${item.url}`;
    if (seen.has(key)) return { ok: false, message: "duplicate item for the same video" };
    seen.add(key);
  }
  return { ok: true, items };
}

/** 中の事情による失敗。DB の文は記録に残し、外へは決まった文だけを返す。 */
const internalError = (err: unknown) =>
  apiError(500, "internal", clientErrorText("api-v1 video-tags", err));

async function handle(req: NextRequest, mode: "add" | "remove") {
  const auth = await authorizeApiKey(req, "write:videos");
  if (!auth.ok) return auth.response;

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return apiError(400, "bad_request", "JSON body required");
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return apiError(400, "bad_request", "JSON object required");
  }
  const parsed = parseItems(payload as Record<string, unknown>);
  if (!parsed.ok) return apiError(400, "bad_request", parsed.message);

  const supabase = createSupabaseServiceRoleClient();

  // 対象動画の解決。1 件でも引けなければ全体を失敗させる (何も書かない)。
  let hidden: Set<string>;
  try {
    hidden = new Set((await loadContentScope(auth.principal.ownerRoles)).hiddenIds);
  } catch (err) {
    return internalError(err);
  }
  const resolved: ResolvedItem[] = [];
  for (const item of parsed.items) {
    let query = supabase.from("category_links").select("id, url, category_id");
    query = item.videoId ? query.eq("id", item.videoId) : query.eq("url", item.url as string);
    // 見られないコンテンツの分を除いてから、1 本に決まるかを見る。
    const { data, error } = await query.limit(100);
    if (error) return internalError(error);
    const rows = ((data ?? []) as Array<{ id: string; url: string; category_id: string }>).filter(
      (r) => !hidden.has(r.category_id),
    );
    if (rows.length === 0) {
      return apiError(
        400,
        "bad_request",
        `video not found: ${item.videoId ?? item.url}`,
      );
    }
    if (rows.length > 1) {
      return apiError(400, "bad_request", `url matches multiple videos: ${item.url}`);
    }
    resolved.push({ ...item, linkId: rows[0]!.id, linkUrl: rows[0]!.url });
  }
  // videoId 指定と url 指定で同じ動画を指す重複も弾く。
  if (new Set(resolved.map((r) => r.linkId)).size !== resolved.length) {
    return apiError(400, "bad_request", "duplicate item for the same video");
  }

  // 現在のタグを全件引いて、追加時の上限超過も書き込み前に判定する。
  const { data: existingRows, error: readError } = await supabase
    .from("tags")
    .select("target_id, label")
    .eq("target_type", "category_link")
    .in(
      "target_id",
      resolved.map((r) => r.linkId),
    );
  if (readError) return internalError(readError);
  const existingByLink = new Map<string, string[]>();
  for (const row of (existingRows ?? []) as Array<{ target_id: string; label: string }>) {
    const list = existingByLink.get(row.target_id) ?? [];
    list.push(row.label);
    existingByLink.set(row.target_id, list);
  }

  const results: Array<{
    videoId: string;
    url: string;
    added: string[];
    removed: string[];
    tags: string[];
  }> = [];

  for (const item of resolved) {
    const existing = existingByLink.get(item.linkId) ?? [];
    if (mode === "add") {
      const added = item.tags.filter((t) => !existing.some((e) => sameLinkTag(e, t)));
      if (existing.length + added.length > LINK_TAG_MAX_PER_LINK) {
        return apiError(
          400,
          "bad_request",
          `too many tags for video ${item.linkId} (max ${LINK_TAG_MAX_PER_LINK} per video)`,
        );
      }
      results.push({
        videoId: item.linkId,
        url: item.linkUrl,
        added,
        removed: [],
        tags: [...existing, ...added],
      });
    } else {
      const removed = existing.filter((e) => item.tags.some((t) => sameLinkTag(e, t)));
      results.push({
        videoId: item.linkId,
        url: item.linkUrl,
        added: [],
        removed,
        tags: existing.filter((e) => !removed.includes(e)),
      });
    }
  }

  // ここまでで全件検証済み。書き込みは動画ごとにまとめて行う。
  for (const result of results) {
    if (mode === "add" && result.added.length > 0) {
      const { error } = await supabase.from("tags").insert(
        result.added.map((label) => ({
          target_type: "category_link",
          target_id: result.videoId,
          label,
        })),
      );
      if (error) return internalError(error);
    }
    if (mode === "remove") {
      for (const label of result.removed) {
        // 今付いている名前そのもので消す (`ilike` は `*` も「何でも」と読み、逃がす
        // 書き方が無いので、`*` を含むタグを外すとほかのタグまで消える)。
        const { error } = await supabase
          .from("tags")
          .delete()
          .eq("target_type", "category_link")
          .eq("target_id", result.videoId)
          .eq("label", label);
        if (error) return internalError(error);
      }
    }
  }

  return NextResponse.json(
    { data: { results } },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest) {
  return handle(req, "add");
}

export async function DELETE(req: NextRequest) {
  return handle(req, "remove");
}
