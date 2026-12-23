"use client";

import {
  CATEGORY_DESCRIPTION_MAX,
  CATEGORY_NAME_MAX,
} from "@/lib/text-limits";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  Plus,
  Save,
  AlertTriangle,
  Pencil,
  Upload,
  Loader2,
  Shield,
  Hourglass,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  ALL_STATUSES,
  CATEGORY_TAB_IDS,
  clampPercent,
  isCategoryTabId,
  type Category,
  type CategoryStatus,
  type CategoryTabId,
} from "@/lib/supabase/types";
import { DEFAULT_SUB_TAB_LABELS } from "@/components/portal/sub-tabs";
import {
  createCategory,
  updateCategory,
} from "@/lib/categories-client";
import {
  fetchDiscordLinkBlocklist,
  removeDiscordLinkBlocklist,
  type CategoryDiscordBlocklistRow,
} from "@/lib/category-links-client";
import { fetchAvailableGuildRoles } from "@/lib/server/categories-actions";
import type { DiscordGuildRole } from "@/lib/server/discord-roles";
import { isOptimizableImageHost } from "@/lib/url-safe";
import { jstMidnightIso, jstYmdString } from "@/lib/jst-date";
import {
  YOUTUBE_PLAYLIST_MAX,
  parsePlaylistInput,
  playlistUrl,
} from "@/lib/youtube-playlist";
import { cn } from "@/lib/utils";
import {
  DIFFICULTY_LABEL_MAX_LENGTH,
  PROGRESS_MODELS,
  type ProgressModel,
} from "@/lib/content-model";
import { useMessages } from "@/lib/i18n/client";
import { useServerText } from "@/lib/i18n/use-server-text";
import {
  isTakenCategorySlug,
  isValidCategorySlug,
  normalizeCategorySlugInput,
} from "@/lib/category-slug";

/**
 * Format an ISO timestamp as `YYYY-MM-DD` for `<input type="date">`.
 * 閲覧者の壁時計ではなく JST 暦日で組み立てる — first_clear_at は JST 暦日
 * 基準で扱う (動画のクリア日ジャンプ等と統一)。Returns "" for null/invalid.
 */
function isoToDateInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return jstYmdString(d);
}

/**
 * Convert a `<input type="date">` value (`YYYY-MM-DD`) to an ISO timestamp
 * at **JST midnight**, or null if empty. JST 暦日基準なので `isoToDateInput`
 * との round-trip が閲覧者の TZ に依存せず安定する。
 */
function dateInputToIso(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  const [y, m, d] = v.split("-").map(Number);
  if (!y || !m || !d) return null;
  return jstMidnightIso(y, m, d);
}

// Phase 17 (2026-05-13): カテゴリカードから飛ぶ既定タブと、SubTabs 表示
// 設定 (ON/OFF + ラベル上書き)。tabSettings は UI 内部用の Record。
// L-15 (2026-09-09): `loot` タブだけ「欲しい人」行列の表示指定を持つ。
// 2026-10-01 監査 F-8: 同じく `loot` タブだけ週制限の消化チェックの表示指定。
// props も state も読まない純関数なので、コンポーネントの外に置く
// (中に置くと開き直しの useEffect の依存に毎回新しい関数として入る)。
type TabSetting = {
  enabled: boolean;
  label: string;
  wantMatrix: boolean;
  weekly: boolean;
};
function buildInitialTabSettings(
  cfg: Category["tabConfig"] | undefined,
): Record<CategoryTabId, TabSetting> {
  const out = {} as Record<CategoryTabId, TabSetting>;
  for (const id of CATEGORY_TAB_IDS) {
    const c = cfg?.[id];
    out[id] = {
      enabled: c?.enabled !== false,
      wantMatrix: c?.wantMatrix !== false,
      weekly: c?.weekly !== false,
      label: typeof c?.label === "string" ? c.label : "",
    };
  }
  return out;
}

/**
 * 保存の結果。新規作成で「行は出来たが、残りの設定の保存に失敗した」ときは
 * `ok: true` のまま理由を持たせる (行はもうあるので、同じ内容で保存し直すと
 * URL 識別子の重複になる。失敗は別の文言で知らせて編集へ誘導する)。
 * `settingsFailedReason` は表示の言語へ訳したあとの文言。
 */
type SaveResult =
  | { ok: true; settingsFailedReason?: string }
  | { ok: false; reason: string };

type Props = {
  /** Existing category for edit mode; omit for create. */
  category?: Category;
  /** Custom trigger (e.g. menu item). Defaults to "+コンテンツ追加" button.
   *  Ignored in controlled mode. */
  trigger?: React.ReactNode;
  /** Controlled-mode open state. When provided, the dialog skips rendering
   *  its own trigger — useful for wiring open/close from outside (e.g. a
   *  dropdown menu item that needs to close the menu before the dialog
   *  opens, avoiding the focus collision that auto-closes the dialog). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * 既にあるコンテンツの URL 識別子 (作成のときに、打っている途中で重複を
   * 知らせるため。2026-12-21)。最終の判定はサーバーの UNIQUE が持つ
   * (一覧を読んだ後に別の人が作った分は、送ったときに分かる)。
   */
  existingSlugs?: readonly string[];
};

export function CategoryFormDialog({
  category,
  trigger,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  existingSlugs = [],
}: Props) {
  const router = useRouter();
  const m = useMessages();
  // ダイアログの中に出す保存失敗の理由を表示言語に訳す (2026-12-08 監査 RC-5)。
  const sr = useServerText();
  const isEdit = !!category;
  const isControlled = controlledOpen !== undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  const open = isControlled ? controlledOpen! : internalOpen;
  const setOpen = (next: boolean) => {
    if (isControlled) controlledOnOpenChange?.(next);
    else setInternalOpen(next);
  };
  const [name, setName] = useState(category?.name ?? "");
  const [slug, setSlug] = useState(category?.slug ?? "");
  const slugInputRef = useRef<HTMLInputElement>(null);
  // 2026-12-21: 作成のときは、打っている途中から形の誤りと重複をその欄の下に出し、
  // 誤りがある間は作成を押せなくする (前は押した後に、ダイアログの一番下に出た)。
  // 判定はそろえた後の値で (変換中は欄の値をそろえないため)。
  const trimmedSlugInput = normalizeCategorySlugInput(slug).trim();
  const slugProblem: string | null =
    isEdit || trimmedSlugInput === ""
      ? null
      : !isValidCategorySlug(trimmedSlugInput)
        ? m.categoryForm.slugInvalid
        : isTakenCategorySlug(trimmedSlugInput, existingSlugs)
          ? m.categoryForm.slugDuplicate
          : null;
  // W-33 ① (2026-09-07): 難易度ラベル (自由記述) と進行モデルの上書き。
  // 8.0 の新難易度は名称未発表なので enum を増やさず設定値で吸収する。
  const [difficultyLabel, setDifficultyLabel] = useState(
    category?.difficultyLabel ?? "",
  );
  const [progressModel, setProgressModel] = useState<ProgressModel>(
    category?.progressModel ?? "auto",
  );
  const [status, setStatus] = useState<CategoryStatus>(
    category?.status ?? "未着手",
  );
  const [mitigationUrl, setMitigationUrl] = useState(
    category?.mitigationSheetUrl ?? "",
  );
  const [lootUrl, setLootUrl] = useState(category?.lootSheetUrl ?? "");
  const [discordStrategy, setDiscordStrategy] = useState(
    category?.discordStrategyChannelId ?? "",
  );
  const [discordVideo, setDiscordVideo] = useState(
    category?.discordVideoChannelId ?? "",
  );
  const [discordEnabled, setDiscordEnabled] = useState(
    category?.discordImportEnabled ?? true,
  );
  // 2026-10-02: 動画を取り込む YouTube の再生リスト。1 行に 1 本の URL。
  const [playlistInput, setPlaylistInput] = useState(
    (category?.youtubePlaylistIds ?? []).map(playlistUrl).join("\n"),
  );
  // Manual override for the first-clear date. Stored on `categories` as
  // `timestamptz`. UI is `<input type="date">` so the user only deals with
  // a calendar; we serialize the date as midnight local time.
  const [firstClearDate, setFirstClearDate] = useState(
    isoToDateInput(category?.firstClearAt ?? null),
  );
  const [backgroundImageUrl, setBackgroundImageUrl] = useState(
    category?.backgroundImageUrl ?? "",
  );
  // 2026-09-03 実機要望「カードに映す位置を指定できないか」。カードは横長で
  // 画像は object-cover で切り取られるため、中央固定だと出したい部分が
  // 切れる。焦点 (object-position の %) を持たせる。50/50 = 中央 = 従来。
  const [bgPos, setBgPos] = useState({
    x: category?.backgroundPosX ?? 50,
    y: category?.backgroundPosY ?? 50,
  });
  const [uploadingBg, setUploadingBg] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 2026-06-15: Discord 取り込み除外 URL の管理 (編集時のみ)。<details> を開いた
  // ときに lazy fetch する。null = 未取得。
  //
  // 2026-12-09 監査 RE-2: 一覧は「どのコンテンツのものか」と一緒に持つ。この
  // ダイアログは 1 つを使い回すので、一覧だけを持つと、A で開いた一覧が B の
  // 編集にも出て、B の画面から A の除外を解除できた。違うコンテンツの一覧
  // (遅れて返った応答を含む) は未取得として扱う。
  const [blocklistState, setBlocklistState] = useState<{
    categoryId: string;
    items: CategoryDiscordBlocklistRow[];
  } | null>(null);
  const blocklist =
    blocklistState && blocklistState.categoryId === category?.id
      ? blocklistState.items
      : null;
  const [blocklistLoading, setBlocklistLoading] = useState(false);
  const loadBlocklist = async () => {
    if (!category) return;
    const categoryId = category.id;
    setBlocklistLoading(true);
    const r = await fetchDiscordLinkBlocklist(categoryId);
    setBlocklistLoading(false);
    if (r.ok) setBlocklistState({ categoryId, items: r.items });
    else toast.error(m.categoryForm.blocklistFetchFailed(r.reason));
  };
  // 2026-12-08 監査 RC-11: 解除の処理中は押せなくする (2 度押しで同じ行に
  // 2 回 Server Action が飛んでいた)。処理中の行にはスピナーを出す。
  const [removingBlockId, setRemovingBlockId] = useState<string | null>(null);
  const onRemoveBlocklist = async (id: string) => {
    if (removingBlockId) return;
    setRemovingBlockId(id);
    const r = await removeDiscordLinkBlocklist(id).finally(() =>
      setRemovingBlockId(null),
    );
    if (!r.ok) {
      toast.error(m.categoryForm.unblockFailed(r.reason));
      return;
    }
    setBlocklistState((prev) =>
      prev ? { ...prev, items: prev.items.filter((x) => x.id !== id) } : prev,
    );
    toast.success(m.categoryForm.unblocked);
  };

  // TODO #26 (2.1, 2026-04-29): 自由記述の説明文。空欄なら DB 保存時 null。
  const [description, setDescription] = useState(category?.description ?? "");

  // TODO #25 (2.1, 2026-04-29): クリアまでの累計時間 (秒) の手動入力。
  // UI は時間/分の 2 入力で扱い、秒換算で保存。両方 0/空 → null として
  // 保存し、自動計算 (動画 duration 集計) を優先させる。
  const initialManualHours = category?.manualTimeToClearSeconds
    ? Math.floor(category.manualTimeToClearSeconds / 3600)
    : 0;
  const initialManualMinutes = category?.manualTimeToClearSeconds
    ? Math.floor((category.manualTimeToClearSeconds % 3600) / 60)
    : 0;
  const [manualHours, setManualHours] = useState<string>(
    initialManualHours > 0 ? String(initialManualHours) : "",
  );
  const [manualMinutes, setManualMinutes] = useState<string>(
    initialManualMinutes > 0 ? String(initialManualMinutes) : "",
  );

  // TODO #45 (2.1, 2026-04-29): FFLogs auto-link 用カスタムマッチワード。
  // カンマ区切りで textarea に表示、保存時に分割 + trim + 重複除去。
  // 空文字なら null として保存し従来挙動に戻す。
  const matchKeywordsToString = (kws: string[] | null | undefined) =>
    (kws ?? []).join(", ");
  const [matchKeywordsInput, setMatchKeywordsInput] = useState<string>(
    matchKeywordsToString(category?.fflogsMatchKeywords),
  );

  // Phase 13 (2.1, 2026-05-13): Discord 取り込みフィルタワード (kind 別)。
  // カンマ区切り入力 → string[] (trim+空除去+重複排除) で保存。空 → DB は NULL
  // (= フィルタ無効 = 従来通り全件取り込み)。文字列 ↔ 配列の変換は
  // `matchKeywordsToString` (fflogs と同形) を流用。
  const [videoFilterInput, setVideoFilterInput] = useState<string>(
    matchKeywordsToString(category?.discordVideoFilterKeywords),
  );
  const [strategyFilterInput, setStrategyFilterInput] = useState<string>(
    matchKeywordsToString(category?.discordStrategyFilterKeywords),
  );


  // TODO #19: role gating. `selectedRoleIds` is the working set; on save
  // it's persisted as `required_role_ids`. Empty array = open to all
  // guild members. `availableRoles` is fetched from Discord on open via
  // a Server Action (bot-token-backed) — failure leaves an empty list
  // and the section degrades to "ロール一覧を取得できません" hint.
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>(
    category?.requiredRoleIds ?? [],
  );
  const [availableRoles, setAvailableRoles] = useState<DiscordGuildRole[]>([]);
  const [rolesLoading, setRolesLoading] = useState(false);

  // Phase 17: 既定タブと SubTabs の表示設定 (型と初期値は上の buildInitialTabSettings)
  const [defaultTab, setDefaultTab] = useState<CategoryTabId>(
    category?.defaultTab && isCategoryTabId(category.defaultTab)
      ? category.defaultTab
      : "mitigation",
  );
  const [tabSettings, setTabSettings] = useState<
    Record<CategoryTabId, TabSetting>
  >(buildInitialTabSettings(category?.tabConfig));

  const onPickBackgroundFile = () => {
    fileInputRef.current?.click();
  };

  const onBackgroundFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setError(m.upload.selectImageFile);
      return;
    }
    const MAX_BYTES = 5 * 1024 * 1024;
    if (file.size > MAX_BYTES) {
      setError(m.upload.maxSize);
      return;
    }

    setError(null);
    setUploadingBg(true);
    try {
      const supabase = createClient();
      const ext = (file.name.split(".").pop() || "bin")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
        .slice(0, 8) || "bin";
      const path = `${slug.trim() || "untagged"}/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from("category-backgrounds")
        .upload(path, file, {
          cacheControl: "3600",
          upsert: false,
          contentType: file.type,
        });
      if (upErr) {
        setError(m.upload.failed(upErr.message));
        return;
      }
      const { data } = supabase.storage
        .from("category-backgrounds")
        .getPublicUrl(path);
      setBackgroundImageUrl(data.publicUrl);
      toast.success(m.upload.done);
    } finally {
      setUploadingBg(false);
    }
  };

  useEffect(() => {
    if (open) {
      setName(category?.name ?? "");
      setSlug(category?.slug ?? "");
      setStatus(category?.status ?? "未着手");
      setMitigationUrl(category?.mitigationSheetUrl ?? "");
      setLootUrl(category?.lootSheetUrl ?? "");
      setDiscordStrategy(category?.discordStrategyChannelId ?? "");
      setDiscordVideo(category?.discordVideoChannelId ?? "");
      setDiscordEnabled(category?.discordImportEnabled ?? true);
      setPlaylistInput(
        (category?.youtubePlaylistIds ?? []).map(playlistUrl).join("\n"),
      );
      setFirstClearDate(isoToDateInput(category?.firstClearAt ?? null));
      setBackgroundImageUrl(category?.backgroundImageUrl ?? "");
      setBgPos({
        x: category?.backgroundPosX ?? 50,
        y: category?.backgroundPosY ?? 50,
      });
      setSelectedRoleIds(category?.requiredRoleIds ?? []);
      setDescription(category?.description ?? "");
      const ih = category?.manualTimeToClearSeconds
        ? Math.floor(category.manualTimeToClearSeconds / 3600)
        : 0;
      const im = category?.manualTimeToClearSeconds
        ? Math.floor((category.manualTimeToClearSeconds % 3600) / 60)
        : 0;
      setManualHours(ih > 0 ? String(ih) : "");
      setManualMinutes(im > 0 ? String(im) : "");
      setMatchKeywordsInput(
        matchKeywordsToString(category?.fflogsMatchKeywords),
      );
      setVideoFilterInput(
        matchKeywordsToString(category?.discordVideoFilterKeywords),
      );
      setStrategyFilterInput(
        matchKeywordsToString(category?.discordStrategyFilterKeywords),
      );
      setDefaultTab(
        category?.defaultTab && isCategoryTabId(category.defaultTab)
          ? category.defaultTab
          : "mitigation",
      );
      setTabSettings(buildInitialTabSettings(category?.tabConfig));
      // W-33 ① (2026-09-07): 開き直したときも DB の値へ戻す。
      setDifficultyLabel(category?.difficultyLabel ?? "");
      setProgressModel(category?.progressModel ?? "auto");
      setError(null);
    }
  }, [open, category]);

  // Fetch the Discord guild role list once per dialog open. Server Action
  // re-validates auth so we can call it from a client component without
  // exposing the bot token. Failures (missing env, Discord 403/5xx) are
  // swallowed to an empty array — the UI handles that case below.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setRolesLoading(true);
    fetchAvailableGuildRoles()
      .then((roles) => {
        if (cancelled) return;
        setAvailableRoles(roles);
      })
      .catch((e) => {
        console.warn("[category-form] fetch roles failed", e);
      })
      .finally(() => {
        if (!cancelled) setRolesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 選択中なのに Discord の一覧に無い ID。一覧が取れたときだけ数える。
  const missingRoleIds =
    !rolesLoading && availableRoles.length > 0
      ? selectedRoleIds.filter((id) => !availableRoles.some((r) => r.id === id))
      : [];

  const toggleRole = (id: string) => {
    setSelectedRoleIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const validateUrl = (raw: string): string | null => {
    if (!raw.trim()) return null;
    if (!/^https?:\/\//i.test(raw)) return m.categoryForm.urlScheme;
    try {
      new URL(raw);
      return null;
    } catch {
      return m.crud.invalidUrl;
    }
  };

  const onSubmit = async () => {
    setError(null);
    const trimmedName = name.trim();
    const trimmedSlug = normalizeCategorySlugInput(slug).trim();
    const trimmedMitigation = mitigationUrl.trim();
    const trimmedLoot = lootUrl.trim();
    const trimmedDiscordStrategy = discordStrategy.trim();
    const trimmedDiscordVideo = discordVideo.trim();
    const trimmedBackgroundImage = backgroundImageUrl.trim();

    if (!trimmedName) return setError(m.categoryForm.enterName);
    // 形はサーバーと同じ式 (`@/lib/category-slug`) で見る。
    if (!isValidCategorySlug(trimmedSlug)) {
      slugInputRef.current?.focus();
      return setError(m.categoryForm.slugInvalid);
    }
    const mitigationErr = validateUrl(trimmedMitigation);
    if (mitigationErr)
      return setError(m.categoryForm.mitigationUrlPrefix + mitigationErr);
    const lootErr = validateUrl(trimmedLoot);
    if (lootErr) return setError(m.categoryForm.lootUrlPrefix + lootErr);
    const bgImageErr = validateUrl(trimmedBackgroundImage);
    if (bgImageErr) return setError(m.categoryForm.bgUrlPrefix + bgImageErr);

    // Discord channel IDs are 17–20 digit snowflakes.
    const SNOWFLAKE_RE = /^\d{17,20}$/;
    if (trimmedDiscordStrategy && !SNOWFLAKE_RE.test(trimmedDiscordStrategy)) {
      return setError(m.categoryForm.strategyChannelInvalid);
    }
    if (trimmedDiscordVideo && !SNOWFLAKE_RE.test(trimmedDiscordVideo)) {
      return setError(m.categoryForm.videoChannelInvalid);
    }
    // 2026-10-02: 再生リスト。読めなかった入力は 1 つ目を見せて止める
    // (保存側 `updateCategoryAction` でも同じ検査をする)。
    const parsedPlaylists = parsePlaylistInput(playlistInput);
    if (parsedPlaylists.invalid.length > 0) {
      return setError(
        m.categoryForm.playlistInvalid(parsedPlaylists.invalid[0]!),
      );
    }
    if (parsedPlaylists.ids.length > YOUTUBE_PLAYLIST_MAX) {
      return setError(m.categoryForm.playlistTooMany(YOUTUBE_PLAYLIST_MAX));
    }

    setBusy(true);
    // 2026-12-23: 日付を変えていなければ送らない。以前は、別の項目を直して保存する
    // たびに、クリアした動画の時刻まで入っていた値が JST 0:00 に書き換わっていた。
    const firstClearChanged =
      firstClearDate.trim() !== isoToDateInput(category?.firstClearAt ?? null);
    // TODO #25: 手動クリア時間。両方とも空 (or 0) のときは null として保存し、
    // 自動計算側を優先させる。負値 / 非数値は 0 扱い。
    const hourNum = Number.parseInt(manualHours.trim() || "0", 10);
    const minuteNum = Number.parseInt(manualMinutes.trim() || "0", 10);
    const safeHour = Number.isFinite(hourNum) && hourNum >= 0 ? hourNum : 0;
    const safeMinute =
      Number.isFinite(minuteNum) && minuteNum >= 0 ? minuteNum : 0;
    const manualSeconds = safeHour * 3600 + safeMinute * 60;
    const trimmedDescription = description.trim();
    // TODO #45 (2.1): カンマ区切り文字列 → string[] 変換。trim、空除去、重複除去。
    const parseCsvKeywords = (raw: string): string[] =>
      Array.from(
        new Set(
          raw.split(/[,、，\n]/).map((s) => s.trim()).filter((s) => s.length > 0),
        ),
      );
    const parsedKeywords = parseCsvKeywords(matchKeywordsInput);
    // Phase 13 (2.1, 2026-05-13): Discord 取り込みフィルタ (kind 別) も同じパース。
    const parsedVideoFilter = parseCsvKeywords(videoFilterInput);
    const parsedStrategyFilter = parseCsvKeywords(strategyFilterInput);

    // Phase 17 (2026-05-13): tab_config を patch 用に組み立てる。デフォルト
    // 状態 (enabled=true, label 空) のキーは jsonb に残しても害はないが、
    // 「設定されたタブだけ」を残す方が読み取り側でデフォルトとの差分を
    // 見つけやすいので、デフォルト状態の key は省いて保存する。
    const tabConfigPatch: Record<
      string,
      {
        enabled?: boolean;
        label?: string | null;
        wantMatrix?: boolean;
        weekly?: boolean;
      }
    > = {};
    for (const id of CATEGORY_TAB_IDS) {
      const s = tabSettings[id];
      const trimmedLabel = s.label.trim();
      // 既定 (表示 ON / ラベル未指定 / 行列も週制限チェックも ON) なら書かない。
      const isDefault = s.enabled && !trimmedLabel && s.wantMatrix && s.weekly;
      if (isDefault) continue;
      tabConfigPatch[id] = {
        // 既定値 (true) は書かず、false のときだけ持たせる
        // (jsonb を無駄に太らせない)。
        ...(id === "loot" && !s.wantMatrix ? { wantMatrix: false } : {}),
        ...(id === "loot" && !s.weekly ? { weekly: false } : {}),
        enabled: s.enabled,
        label: trimmedLabel ? trimmedLabel : null,
      };
    }
    // defaultTab が disabled になっている場合は最初の enabled タブに
    // フォールバック。それも無ければ mitigation。
    const defaultTabValid =
      tabSettings[defaultTab]?.enabled !== false ? defaultTab : null;
    const firstEnabled = (CATEGORY_TAB_IDS.find(
      (id) => tabSettings[id].enabled !== false,
    ) ?? "mitigation") as CategoryTabId;
    const effectiveDefaultTab: CategoryTabId =
      defaultTabValid ?? firstEnabled;

    // 背景画像の焦点。0-100 の整数にクランプし、中央は NULL に落とす。
    const bgPosPatch = {
      x: clampPercent(bgPos.x) === 50 ? null : clampPercent(bgPos.x),
      y: clampPercent(bgPos.y) === 50 ? null : clampPercent(bgPos.y),
    };

    const patch = {
      name: trimmedName,
      slug: trimmedSlug,
      status,
      // 空文字列は「名前から推測」に戻す意味なので NULL で保存する。
      difficulty_label: difficultyLabel.trim() || null,
      progress_model: progressModel,
      mitigation_sheet_url: trimmedMitigation || null,
      loot_sheet_url: trimmedLoot || null,
      discord_strategy_channel_id: trimmedDiscordStrategy || null,
      discord_video_channel_id: trimmedDiscordVideo || null,
      discord_import_enabled: discordEnabled,
      youtube_playlist_ids:
        parsedPlaylists.ids.length > 0 ? parsedPlaylists.ids : null,
      ...(firstClearChanged
        ? { first_clear_at: dateInputToIso(firstClearDate) }
        : {}),
      background_image_url: trimmedBackgroundImage || null,
      // 中央 (50/50) は「未設定」と同義なので NULL で保存して行を汚さない。
      background_pos_x: bgPosPatch.x,
      background_pos_y: bgPosPatch.y,
      required_role_ids: selectedRoleIds.length > 0 ? selectedRoleIds : null,
      description: trimmedDescription || null,
      manual_time_to_clear_seconds: manualSeconds > 0 ? manualSeconds : null,
      fflogs_match_keywords: parsedKeywords.length > 0 ? parsedKeywords : null,
      discord_video_filter_keywords:
        parsedVideoFilter.length > 0 ? parsedVideoFilter : null,
      discord_strategy_filter_keywords:
        parsedStrategyFilter.length > 0 ? parsedStrategyFilter : null,
      default_tab: effectiveDefaultTab,
      tab_config: tabConfigPatch,
    };

    // 新規作成は「最小の列で行を作る → 残りの設定を同じ patch で入れる」の
    // 2 段。
    //
    // 2026-12-09 監査 RE-6: 以前は 2 段目に入れる列を 1 つずつ書き写していて、
    // Discord のチャンネル ID・取り込みの ON/OFF・難易度・進行モデル・既定の
    // タブ・タブの設定が抜けていた (入力したのに保存されず、成功の表示だけ
    // 出た)。編集と同じ patch を渡して、列を足したときの写し忘れを無くす。
    // 2 段目の結果も見る (行は出来ているので、失敗は別の文言で知らせる)。
    const result: SaveResult = isEdit
      ? await updateCategory(category!.id, patch)
      : await createCategory({
          slug: trimmedSlug,
          name: trimmedName,
          status,
        }).then(async (r): Promise<SaveResult> => {
          if (!r.ok) return r;
          const settings = await updateCategory(r.category.id, patch);
          return settings.ok
            ? { ok: true }
            : { ok: true, settingsFailedReason: sr(settings.reason) };
        });
    setBusy(false);
    const settingsFailedReason = result.ok
      ? (result.settingsFailedReason ?? null)
      : null;

    if (!result.ok) {
      const duplicate = result.reason.includes("duplicate");
      setError(
        duplicate
          ? m.categoryForm.slugDuplicate
          : m.crud.saveFailed(sr(result.reason)),
      );
      // 一覧を読んだ後に別の人が同じ識別子で作った場合など。欄へ戻して直させる。
      if (duplicate) slugInputRef.current?.focus();
      return;
    }

    if (settingsFailedReason !== null) {
      toast.error(
        m.categoryForm.createdSettingsFailed(trimmedName, settingsFailedReason),
      );
    } else {
      toast.success(
        isEdit ? m.crud.updated : m.categoryForm.created(trimmedName),
      );
    }
    setOpen(false);
    // 2.1 (2026-04-29) hot-fix: realtime ハンドラだけだと server-rendered
    // RSC が再実行されないため、ロール制限の追加/解除が UI に即時反映
    // されない事象があった。明示的に server side cache を再評価。
    router.refresh();
  };

  const defaultTrigger = (
    <DialogTrigger className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-background/30 px-3 py-1.5 text-[11px] tracking-normal text-muted-foreground transition-colors hover:border-[var(--neon-cyan)]/60 hover:text-foreground">
      <Plus className="h-3.5 w-3.5" aria-hidden />
      {m.categoryForm.addTrigger}
    </DialogTrigger>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Skip trigger render entirely in controlled mode — caller owns the
          state, presumably driven by a menu item or other affordance that
          doesn't need a Base UI Trigger wrapper. */}
      {!isControlled &&
        (trigger ? (
          <DialogTrigger render={trigger as React.ReactElement} />
        ) : (
          defaultTrigger
        ))}

      {/* 2026-12-23: 全体に「画面の下端まで」の上限を置き、本文だけを縮める
          (設定のダイアログと同じ。以前は低い画面で保存のボタンが外に出た)。 */}
      <DialogContent className="glass top-[8svh] flex max-h-[calc(92svh-0.75rem)] max-w-[calc(100%-1.5rem)] translate-y-0 flex-col gap-0 p-0 sm:top-20 sm:max-h-[calc(100svh-6rem)] sm:max-w-xl">
        <DialogHeader className="shrink-0 flex-row items-start gap-3 border-b border-border/40 p-5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[var(--neon-cyan)]/40 bg-background/40 text-[var(--neon-cyan)] shadow-[0_0_18px_-6px_var(--neon-cyan)]">
            {isEdit ? (
              <Pencil className="h-4 w-4" aria-hidden />
            ) : (
              <Plus className="h-4 w-4" aria-hidden />
            )}
          </span>
          <div className="flex flex-col gap-0.5">
            <DialogTitle className="font-display text-base tracking-[0.16em] uppercase">
              {isEdit ? "Edit" : "New"} Category
            </DialogTitle>
            <DialogDescription className="text-xs">
              {isEdit ? m.categoryForm.descEdit : m.categoryForm.descNew}
            </DialogDescription>
          </div>
        </DialogHeader>

        <div className="flex max-h-[70svh] min-h-0 flex-col gap-4 overflow-y-auto p-5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="category-name" className="text-xs text-foreground/80">
              {m.categoryForm.nameLabel}
            </Label>
            <Input
              id="category-name"
              value={name}
              maxLength={CATEGORY_NAME_MAX}
              onChange={(e) => setName(e.target.value)}
              placeholder={m.categoryForm.namePlaceholder}
              autoFocus
              spellCheck={false}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="category-slug" className="text-xs text-foreground/80">
              {m.categoryForm.slugLabel}
            </Label>
            <Input
              id="category-slug"
              ref={slugInputRef}
              value={slug}
              // 全角の英数字・大文字は半角の小文字にそろえて受け付ける (2026-12-21)。
              // 日本語入力の変換中に書き換えると変換が崩れるので、変換中はそのまま持ち、
              // 確定したときにそろえる。
              onChange={(e) => {
                const composing = (e.nativeEvent as InputEvent).isComposing === true;
                setSlug(composing ? e.target.value : normalizeCategorySlugInput(e.target.value));
              }}
              onCompositionEnd={(e) =>
                setSlug(normalizeCategorySlugInput(e.currentTarget.value))
              }
              placeholder={m.categoryForm.slugPlaceholder}
              className="font-mono text-[12px]"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={isEdit}
              aria-invalid={slugProblem !== null ? true : undefined}
              aria-describedby={slugProblem !== null ? "category-slug-problem" : undefined}
            />
            {slugProblem !== null && (
              <p
                id="category-slug-problem"
                aria-live="polite"
                className="text-[11px] leading-relaxed text-destructive"
              >
                {slugProblem}
              </p>
            )}
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.slugHelp}
              {isEdit && m.categoryForm.slugReadOnly}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="category-description" className="text-xs text-foreground/80">
              {m.categoryForm.descriptionLabel}
            </Label>
            <Textarea
              id="category-description"
              value={description}
              maxLength={CATEGORY_DESCRIPTION_MAX}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={m.categoryForm.descriptionPlaceholder}
              rows={2}
              className="text-sm"
              spellCheck={false}
            />
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.descriptionHelp}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-foreground/80">
              {m.categoryForm.statusHeading}
            </Label>
            <div className="flex flex-wrap gap-1.5">
              {ALL_STATUSES.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={status === s}
                  onClick={() => setStatus(s)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[11px] tracking-normal transition-colors",
                    status === s
                      ? "border-[var(--neon-cyan)]/60 bg-[var(--neon-cyan)]/10 text-foreground"
                      : "border-border bg-background/30 text-muted-foreground hover:text-foreground/80",
                  )}
                >
                  {m.categoryForm.statusLabel(s)}
                </button>
              ))}
            </div>
          </div>

          {/* W-33 ① (2026-09-07): 難易度と進行モデル。
              練習ログはこれまでカテゴリ名の文字列マッチだけで層 / フェーズを
              決めていたが、8.0「白銀のワンダラー」(2027-01) の新難易度は
              2026-09 時点で正式名称が未発表で辞書に足せない。名前から拾えない
              コンテンツを人が直せるようにする (enum は増やさない)。 */}
          <div className="flex flex-col gap-3 border-t border-border/30 pt-4">
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="category-difficulty"
                className="text-xs text-foreground/80"
              >
                {m.categoryForm.difficultyLabel}
              </Label>
              <Input
                id="category-difficulty"
                value={difficultyLabel}
                maxLength={DIFFICULTY_LABEL_MAX_LENGTH}
                placeholder={m.categoryForm.difficultyPlaceholder}
                onChange={(e) => setDifficultyLabel(e.target.value)}
                className="text-sm"
              />
              <p className="text-muted-foreground text-[11px] leading-relaxed">
                {m.categoryForm.difficultyHelp}
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs text-foreground/80">
                {m.categoryForm.progressModelLabel}
              </Label>
              <div className="flex flex-wrap gap-1.5">
                {PROGRESS_MODELS.map((pm) => (
                  <button
                    key={pm}
                    type="button"
                    aria-pressed={progressModel === pm}
                    onClick={() => setProgressModel(pm)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[11px] tracking-normal transition-colors",
                      progressModel === pm
                        ? "border-[var(--neon-cyan)]/60 bg-[var(--neon-cyan)]/10 text-foreground"
                        : "border-border bg-background/30 text-muted-foreground hover:text-foreground/80",
                    )}
                  >
                    {m.categoryForm.progressModelOption(pm)}
                  </button>
                ))}
              </div>
              <p className="text-muted-foreground text-[11px] leading-relaxed">
                {m.categoryForm.progressModelHelp}
              </p>
            </div>
          </div>

          {/* Phase 17 (2026-05-13): タブ設定。カテゴリカードから飛ぶ既定タブと、
              各 SubTab の表示 ON/OFF + ラベル上書き。details で折りたためる。 */}
          <details className="flex flex-col gap-1.5 border-t border-border/30 pt-4">
            <summary className="cursor-pointer select-none text-xs text-foreground/80">
              {m.categoryForm.tabSettingsSummary}
            </summary>
            <div className="mt-2 flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs text-foreground/80">
                  {m.categoryForm.defaultTabLabel}
                </Label>
                <div className="flex flex-wrap gap-1.5">
                  {CATEGORY_TAB_IDS.map((id) => {
                    const labelOverride = tabSettings[id].label.trim();
                    const label = labelOverride
                      ? labelOverride
                      : (m.categories.tabs[id] ?? DEFAULT_SUB_TAB_LABELS[id]);
                    const disabled = tabSettings[id].enabled === false;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={defaultTab === id}
                        onClick={() => setDefaultTab(id)}
                        disabled={disabled}
                        title={
                          disabled ? m.categoryForm.tabHiddenTitle : undefined
                        }
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[11px] tracking-normal transition-colors",
                          defaultTab === id
                            ? "border-[var(--neon-cyan)]/60 bg-[var(--neon-cyan)]/10 text-foreground"
                            : "border-border bg-background/30 text-muted-foreground hover:text-foreground/80",
                          disabled && "opacity-40",
                        )}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-muted-foreground text-[11px] leading-relaxed">
                  {m.categoryForm.defaultTabHelp}
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <Label className="text-xs text-foreground/80">
                  {m.categoryForm.tabVisibilityLabel}
                </Label>
                <ul className="flex flex-col gap-2">
                  {CATEGORY_TAB_IDS.map((id) => {
                    const s = tabSettings[id];
                    return (
                      <li
                        key={id}
                        className="flex items-center gap-2 rounded-sm border border-border/40 bg-background/30 p-2"
                      >
                        <label className="inline-flex items-center gap-1.5 text-[11px] tracking-normal">
                          <input
                            type="checkbox"
                            checked={s.enabled}
                            onChange={(e) =>
                              setTabSettings((prev) => ({
                                ...prev,
                                [id]: { ...prev[id], enabled: e.target.checked },
                              }))
                            }
                            className="h-3.5 w-3.5 cursor-pointer accent-[var(--neon-cyan)]"
                          />
                          <span className="w-16 text-muted-foreground">
                            {m.categories.tabs[id] ?? DEFAULT_SUB_TAB_LABELS[id]}
                          </span>
                        </label>
                        <Input
                          type="text"
                          value={s.label}
                          onChange={(e) =>
                            setTabSettings((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], label: e.target.value },
                            }))
                          }
                          placeholder={m.categoryForm.tabRenamePlaceholder(
                            m.categories.tabs[id] ?? DEFAULT_SUB_TAB_LABELS[id],
                          )}
                          // 2026-12-09 監査 RI-7: 欄の名前が placeholder だけだった。
                          aria-label={m.categoryForm.tabRenamePlaceholder(
                            m.categories.tabs[id] ?? DEFAULT_SUB_TAB_LABELS[id],
                          )}
                          className="text-[11px] tracking-normal"
                          disabled={!s.enabled}
                        />
                        {/* L-15 (2026-09-09): ロットタブだけ「欲しい人」行列の
                            表示指定。零式と絶では取得する装備が違うので、
                            使わない固定では出さない (実機報告)。 */}
                        {id === "loot" && (
                          <label className="inline-flex shrink-0 items-center gap-1.5 text-[11px] tracking-normal">
                            <input
                              type="checkbox"
                              checked={s.wantMatrix}
                              onChange={(e) =>
                                setTabSettings((prev) => ({
                                  ...prev,
                                  [id]: {
                                    ...prev[id],
                                    wantMatrix: e.target.checked,
                                  },
                                }))
                              }
                              disabled={!s.enabled}
                              className="h-3.5 w-3.5 cursor-pointer accent-[var(--neon-cyan)]"
                            />
                            <span className="text-muted-foreground">
                              {m.categoryForm.lootWantMatrixLabel}
                            </span>
                          </label>
                        )}
                        {/* 2026-10-01 監査 F-8: 週制限の消化チェックの表示指定。 */}
                        {id === "loot" && (
                          <label className="inline-flex shrink-0 items-center gap-1.5 text-[11px] tracking-normal">
                            <input
                              type="checkbox"
                              checked={s.weekly}
                              onChange={(e) =>
                                setTabSettings((prev) => ({
                                  ...prev,
                                  [id]: {
                                    ...prev[id],
                                    weekly: e.target.checked,
                                  },
                                }))
                              }
                              disabled={!s.enabled}
                              className="h-3.5 w-3.5 cursor-pointer accent-[var(--neon-cyan)]"
                            />
                            <span className="text-muted-foreground">
                              {m.categoryForm.lootWeeklyLabel}
                            </span>
                          </label>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </details>

          <div className="flex flex-col gap-1.5 border-t border-border/30 pt-4">
            <Label htmlFor="mitigation-url" className="text-xs text-foreground/80">
              {m.categoryForm.mitigationUrlLabel}
            </Label>
            <Input
              id="mitigation-url"
              type="url"
              inputMode="url"
              value={mitigationUrl}
              onChange={(e) => setMitigationUrl(e.target.value)}
              placeholder="https://docs.google.com/spreadsheets/d/.../pubhtml"
              className="font-mono text-[12px]"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.mitigationUrlHelp}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="loot-url" className="text-xs text-foreground/80">
              {m.categoryForm.lootUrlLabel}
            </Label>
            <Input
              id="loot-url"
              type="url"
              inputMode="url"
              value={lootUrl}
              onChange={(e) => setLootUrl(e.target.value)}
              placeholder="https://docs.google.com/spreadsheets/d/.../pubhtml"
              className="font-mono text-[12px]"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.lootUrlHelp}
            </p>
          </div>

          <div className="flex flex-col gap-1.5 border-t border-border/30 pt-4">
            <Label
              htmlFor="discord-strategy"
              className="text-xs text-foreground/80"
            >
              {m.categoryForm.strategyChannelLabel}
            </Label>
            <Input
              id="discord-strategy"
              inputMode="numeric"
              value={discordStrategy}
              onChange={(e) => setDiscordStrategy(e.target.value)}
              placeholder={m.categoryForm.channelPlaceholder}
              className="font-mono text-[12px]"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.strategyChannelHelp}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label
              htmlFor="discord-strategy-filter"
              className="text-xs text-foreground/80"
            >
              {m.categoryForm.strategyFilterLabel}
            </Label>
            <Input
              id="discord-strategy-filter"
              value={strategyFilterInput}
              onChange={(e) => setStrategyFilterInput(e.target.value)}
              placeholder={m.categoryForm.strategyFilterPlaceholder}
              className="text-[12px]"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.strategyFilterHelp}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label
              htmlFor="discord-video"
              className="text-xs text-foreground/80"
            >
              {m.categoryForm.videoChannelLabel}
            </Label>
            {/* 動画ch だけ、フィルタワード説明にタイトル判定の有効化を明記 */}
            <Input
              id="discord-video"
              inputMode="numeric"
              value={discordVideo}
              onChange={(e) => setDiscordVideo(e.target.value)}
              placeholder={m.categoryForm.channelPlaceholder}
              className="font-mono text-[12px]"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.videoChannelHelp}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label
              htmlFor="discord-video-filter"
              className="text-xs text-foreground/80"
            >
              {m.categoryForm.videoFilterLabel}
            </Label>
            <Input
              id="discord-video-filter"
              value={videoFilterInput}
              onChange={(e) => setVideoFilterInput(e.target.value)}
              placeholder={m.categoryForm.videoFilterPlaceholder}
              className="text-[12px]"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.videoFilterHelp}
            </p>
          </div>

          <label className="mt-1 flex cursor-pointer items-start gap-3 rounded-md border border-border/40 bg-secondary/20 px-3 py-2.5">
            <input
              type="checkbox"
              checked={discordEnabled}
              onChange={(e) => setDiscordEnabled(e.target.checked)}
              className="mt-0.5 h-4 w-4 cursor-pointer accent-[var(--neon-cyan)]"
            />
            <div className="flex-1">
              <span className="block text-xs text-foreground/90">
                {m.categoryForm.discordEnabledLabel}
              </span>
              <p className="text-muted-foreground text-[11px] leading-relaxed">
                {m.categoryForm.discordEnabledHelp}
              </p>
            </div>
          </label>

          {/* 2026-10-02: 限定公開の動画はチャンネルの一覧に出ないので、
              再生リストで指定する。Discord の取り込みとは別に毎晩読む
              (上の ON/OFF は Discord だけに効く。止めるときは欄を空にする)。 */}
          <div className="flex flex-col gap-1.5">
            <Label
              htmlFor="youtube-playlists"
              className="text-xs text-foreground/80"
            >
              {m.categoryForm.playlistLabel}
            </Label>
            <Textarea
              id="youtube-playlists"
              value={playlistInput}
              onChange={(e) => setPlaylistInput(e.target.value)}
              placeholder="https://www.youtube.com/playlist?list=PL..."
              rows={2}
              className="font-mono text-[12px]"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.playlistHelp(YOUTUBE_PLAYLIST_MAX)}
            </p>
          </div>

          {isEdit && (
            <details
              className="rounded-md border border-border/40 bg-secondary/15 px-3 py-2"
              onToggle={(e) => {
                if (
                  (e.currentTarget as HTMLDetailsElement).open &&
                  blocklist === null
                ) {
                  void loadBlocklist();
                }
              }}
            >
              <summary className="cursor-pointer text-xs text-foreground/80">
                {m.categoryForm.blocklistSummary}
                {blocklist ? `（${blocklist.length}）` : ""}
              </summary>
              <p className="text-muted-foreground mt-1.5 text-[11px] leading-relaxed">
                {m.categoryForm.blocklistHelp}
              </p>
              {blocklistLoading ? (
                <p className="text-muted-foreground mt-2 text-[11px]">
                  {m.common.loading}
                </p>
              ) : blocklist && blocklist.length > 0 ? (
                <ul className="mt-2 flex flex-col gap-1">
                  {blocklist.map((b) => (
                    <li
                      key={b.id}
                      className="flex items-center gap-2 rounded-sm border border-border/40 bg-background/30 px-2 py-1"
                    >
                      <span
                        className="flex-1 truncate font-mono text-[11px] text-foreground/80"
                        title={b.url}
                      >
                        {b.url}
                      </span>
                      <button
                        type="button"
                        onClick={() => void onRemoveBlocklist(b.id)}
                        disabled={removingBlockId !== null}
                        aria-busy={removingBlockId === b.id}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/50 px-2 py-0.5 text-[11px] tracking-normal text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground disabled:opacity-50"
                      >
                        {removingBlockId === b.id && (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                        )}
                        {m.categoryForm.unblock}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : blocklist ? (
                <p className="text-muted-foreground mt-2 text-[11px]">
                  {m.categoryForm.blocklistEmpty}
                </p>
              ) : null}
            </details>
          )}

          <div className="flex flex-col gap-1.5 border-t border-border/30 pt-4">
            <Label
              htmlFor="background-image-url"
              className="text-xs text-foreground/80"
            >
              {m.categoryForm.bgLabel}
            </Label>
            <div className="flex gap-1.5">
              <Input
                id="background-image-url"
                type="url"
                inputMode="url"
                value={backgroundImageUrl}
                onChange={(e) => setBackgroundImageUrl(e.target.value)}
                placeholder="https://example.com/path/to/image.jpg"
                className="font-mono text-[12px]"
                autoComplete="off"
                spellCheck={false}
                disabled={uploadingBg}
              />
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={onBackgroundFileChange}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onPickBackgroundFile}
                disabled={uploadingBg}
                className="shrink-0 gap-1.5 text-[11px] tracking-normal"
              >
                {uploadingBg ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Upload className="h-3.5 w-3.5" aria-hidden />
                )}
                {uploadingBg ? m.upload.sending : m.upload.button}
              </Button>
              {backgroundImageUrl && !uploadingBg && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setBackgroundImageUrl("")}
                  className="shrink-0 text-[11px] tracking-normal"
                >
                  {m.common.clear}
                </Button>
              )}
            </div>
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.bgHelp}
            </p>
            {backgroundImageUrl.trim() &&
              /^https?:\/\//i.test(backgroundImageUrl.trim()) && (
                <BackgroundFocalPicker
                  url={backgroundImageUrl.trim()}
                  pos={bgPos}
                  onChange={setBgPos}
                />
              )}
          </div>

          {/* 2.1 (2026-04-29): 閲覧可能ロールは大きい UI なので初期状態で
              折りたたむ。`<details>` (open 属性なし) で素直な native 折り
              たたみ。選択済みロールがある場合は要素数バッジを summary に
              出して「設定中ですよ」のヒントを残す。 */}
          <details className="flex flex-col gap-1.5 border-t border-border/30 pt-4">
            <summary className="flex cursor-pointer items-center gap-1.5 text-xs text-foreground/80 list-none [&::-webkit-details-marker]:hidden">
              <Shield className="h-3 w-3" aria-hidden />
              {m.categoryForm.rolesSummary}
              {selectedRoleIds.length > 0 && (
                <span className="inline-flex items-center rounded-sm border border-[var(--neon-cyan)]/40 bg-[var(--neon-cyan)]/10 px-1.5 py-px text-[11px] tracking-normal text-[var(--neon-cyan)]">
                  {m.categoryForm.rolesSelected(selectedRoleIds.length)}
                </span>
              )}
              <span className="ml-auto text-[11px] tracking-normal text-muted-foreground">
                {m.categoryForm.clickToExpand}
              </span>
            </summary>
            <div className="mt-2 flex flex-col gap-1.5">
              <p className="text-muted-foreground text-[11px] leading-relaxed">
                {m.categoryForm.rolesHelp}
              </p>
              {rolesLoading ? (
                <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                  {m.categoryForm.rolesLoading}
                </div>
              ) : availableRoles.length === 0 ? (
                <div className="rounded-md border border-border/30 bg-secondary/20 px-3 py-2 text-[11px] text-muted-foreground">
                  {m.categoryForm.rolesUnavailable}
                  <span className="opacity-60">
                    {m.categoryForm.rolesUnavailableHint}
                  </span>
                </div>
              ) : (
                <div className="flex max-h-44 flex-col gap-0.5 overflow-y-auto rounded-md border border-border/30 bg-secondary/10 p-1">
                  {availableRoles.map((role) => {
                    const checked = selectedRoleIds.includes(role.id);
                    return (
                      <label
                        key={role.id}
                        className={cn(
                          "flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs transition-colors hover:bg-secondary/30",
                          checked && "bg-[var(--neon-cyan)]/10",
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRole(role.id)}
                          className="h-3.5 w-3.5 cursor-pointer accent-[var(--neon-cyan)]"
                        />
                        {role.color > 0 && (
                          <span
                            aria-hidden
                            className="h-2.5 w-2.5 shrink-0 rounded-full border border-border/40"
                            style={{
                              backgroundColor: `#${role.color
                                .toString(16)
                                .padStart(6, "0")}`,
                            }}
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate">{role.name}</span>
                        {role.managed && (
                          <span className="shrink-0 rounded border border-border/40 px-1 text-[11px] tracking-[0.16em] text-muted-foreground uppercase">
                            managed
                          </span>
                        )}
                      </label>
                    );
                  })}
                  {/* 2026-12-10 (監査 RG-12): 選択中なのに一覧に無い ID (Discord 側で
                      消されたロール)。以前は「N 選択中」に数えられるだけで行が無く、
                      「選択をクリア」で全部外す以外に消す方法が無かった。一覧が
                      取れたときだけ出す (取れなかったときは全部が「無い」に見える)。 */}
                  {missingRoleIds.map((id) => (
                    <label
                      key={id}
                      className="flex cursor-pointer items-center gap-2 rounded border border-dashed border-border/50 px-2 py-1 text-xs transition-colors hover:bg-secondary/30"
                    >
                      <input
                        type="checkbox"
                        checked
                        onChange={() => toggleRole(id)}
                        className="h-3.5 w-3.5 cursor-pointer accent-[var(--neon-cyan)]"
                      />
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {m.categoryForm.roleMissing(id)}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {missingRoleIds.length > 0 && (
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {m.categoryForm.roleMissingHelp}
                </p>
              )}
              {selectedRoleIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedRoleIds([])}
                  className="self-start text-[11px] tracking-normal text-muted-foreground hover:text-foreground"
                >
                  {m.categoryForm.clearSelection}
                </button>
              )}
            </div>
          </details>

          <div className="flex flex-col gap-1.5 border-t border-border/30 pt-4">
            <Label htmlFor="first-clear" className="text-xs text-foreground/80">
              {m.categoryForm.firstClearLabel}
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="first-clear"
                type="date"
                value={firstClearDate}
                onChange={(e) => setFirstClearDate(e.target.value)}
                className="font-mono text-[12px]"
              />
              {firstClearDate && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setFirstClearDate("")}
                  className="text-[11px] tracking-normal"
                >
                  {m.common.clear}
                </Button>
              )}
            </div>
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.firstClearHelp}
            </p>
          </div>

          {/* TODO #25 (2.1, 2026-04-29): 手動クリア時間 (累計練習時間) 入力欄。
              空欄 / 0 のままなら自動計算 (動画 duration 集計) を優先表示。 */}
          <div className="flex flex-col gap-1.5 border-t border-border/30 pt-4">
            <Label className="flex items-center gap-1.5 text-xs text-foreground/80">
              <Hourglass className="h-3 w-3" aria-hidden />
              {m.categoryForm.manualClearLabel}
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="manual-clear-hours"
                type="number"
                inputMode="numeric"
                min={0}
                max={9999}
                value={manualHours}
                onChange={(e) => setManualHours(e.target.value)}
                aria-label={`${m.categoryForm.manualClearLabel} (${m.categoryForm.hours})`}
                placeholder="0"
                className="w-20 font-mono text-[12px]"
                autoComplete="off"
              />
              <span className="text-xs text-muted-foreground">
                {m.categoryForm.hours}
              </span>
              <Input
                id="manual-clear-minutes"
                type="number"
                inputMode="numeric"
                min={0}
                max={59}
                value={manualMinutes}
                onChange={(e) => setManualMinutes(e.target.value)}
                aria-label={`${m.categoryForm.manualClearLabel} (${m.categoryForm.minutes})`}
                placeholder="0"
                className="w-20 font-mono text-[12px]"
                autoComplete="off"
              />
              <span className="text-xs text-muted-foreground">
                {m.categoryForm.minutes}
              </span>
              {(manualHours.trim() || manualMinutes.trim()) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setManualHours("");
                    setManualMinutes("");
                  }}
                  className="text-[11px] tracking-normal"
                >
                  {m.common.clear}
                </Button>
              )}
            </div>
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.manualClearHelp}
            </p>
          </div>

          {/* TODO #45 (2.1, 2026-04-29): FFLogs auto-link カスタムマッチ
              ワード。標準キーワード (CONTENT_GROUPS) で分類できないユーザー
              独自の report 命名 (例: 「4 層しょーか」「LH しょか」) を
              紐づくよう救済する escape hatch。空欄なら従来挙動。 */}
          <div className="flex flex-col gap-1.5 border-t border-border/30 pt-4">
            <Label
              htmlFor="fflogs-match-keywords"
              className="text-xs text-foreground/80"
            >
              {m.categoryForm.fflogsKeywordsLabel}
            </Label>
            <Textarea
              id="fflogs-match-keywords"
              value={matchKeywordsInput}
              onChange={(e) => setMatchKeywordsInput(e.target.value)}
              placeholder={m.categoryForm.fflogsKeywordsPlaceholder}
              className="min-h-[2.4rem] text-[12px] leading-relaxed"
              autoComplete="off"
              spellCheck={false}
              rows={2}
            />
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {m.categoryForm.fflogsKeywordsHelp}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground/90"
            >
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive"
                aria-hidden
              />
              <span>{error}</span>
            </div>
          )}
        </div>

        <DialogFooter className="-mx-0 -mb-0 mt-0 shrink-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t border-border/40 bg-secondary/30 p-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
            disabled={busy}
            className="text-[11px] tracking-normal"
          >
            {m.common.cancel}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={onSubmit}
            // 識別子に誤り (形・重複) がある間は押せない (理由は欄の下に出ている)
            disabled={busy || slugProblem !== null}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Save className="h-3.5 w-3.5" aria-hidden />
            )}
            {busy ? m.common.saving : isEdit ? m.crud.update : m.common.add}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 背景画像の焦点ピッカー (2026-09-03 実機要望「カードに映す位置を
 * 指定できないか」)。
 *
 * カードは横長 (おおよそ 5:2) で、背景画像は `object-cover` で切り取られる。
 * 既定は中央固定なので、縦長の画像だと出したい部分 (顔など) が切れていた。
 *
 * 操作は **カードと同じ比率のプレビューを直接クリック / ドラッグ** して
 * 表示を寄せる方式にした。「どこが映るか」を見ながら決められるのが要点。
 * 値は CSS の `object-position` そのままなので、意味は「画像の X%/Y% の点を
 * カードの X%/Y% の位置に合わせる」= 上をクリックすれば画像の上の方が出る
 * (クリックした点が中心に来るわけではない)。
 * キーボード操作と微調整のために横/縦のスライダーも併置する
 * (プレビューの div 自体はポインタ専用なので、スライダー側が
 * アクセシブルな入口になる)。
 */
function BackgroundFocalPicker({
  url,
  pos,
  onChange,
}: {
  url: string;
  pos: { x: number; y: number };
  onChange: (pos: { x: number; y: number }) => void;
}) {
  const m = useMessages();
  const isCenter = pos.x === 50 && pos.y === 50;

  const setFromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    onChange({
      x: clampPercent(((e.clientX - rect.left) / rect.width) * 100),
      y: clampPercent(((e.clientY - rect.top) / rect.height) * 100),
    });
  };

  return (
    <div className="mt-1 flex flex-col gap-1.5">
      {/* aspect-[5/2] = コンテンツ一覧のカードのおおよその形。完全一致では
          ないので「目安」と明記する (カードの高さは中身で伸縮する)。 */}
      <div
        className="relative aspect-[5/2] w-full cursor-crosshair touch-none overflow-hidden rounded-md border border-border/40"
        title={m.categoryForm.focalTitle}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setFromPointer(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) setFromPointer(e);
        }}
      >
        <Image
          src={url}
          alt=""
          aria-hidden
          fill
          sizes="100vw"
          unoptimized={!isOptimizableImageHost(url)}
          className="pointer-events-none object-cover"
          style={{ objectPosition: `${pos.x}% ${pos.y}%` }}
        />
        {/* 焦点マーカー。画像の明暗どちらでも見えるよう白リング + 影。 */}
        <span
          aria-hidden
          className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
          style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
        />
      </div>
      <div className="flex flex-col gap-1">
        {(
          [
            { axis: "x" as const, label: m.categoryForm.focalX },
            { axis: "y" as const, label: m.categoryForm.focalY },
          ]
        ).map(({ axis, label }) => (
          <div key={axis} className="flex items-center gap-2">
            <Label
              htmlFor={`bg-pos-${axis}`}
              className="w-12 shrink-0 text-[11px] text-muted-foreground"
            >
              {label}
            </Label>
            <input
              id={`bg-pos-${axis}`}
              type="range"
              min={0}
              max={100}
              step={1}
              value={pos[axis]}
              onChange={(e) =>
                onChange({ ...pos, [axis]: clampPercent(e.target.value) })
              }
              className="h-1.5 min-w-0 flex-1 accent-[var(--neon-cyan)]"
            />
            <span className="w-9 shrink-0 text-right font-mono text-[11px] text-foreground/75 tabular-nums">
              {pos[axis]}%
            </span>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-[11px] leading-relaxed">
          {m.categoryForm.focalHelp}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isCenter}
          onClick={() => onChange({ x: 50, y: 50 })}
          className="shrink-0 text-[11px] tracking-normal"
        >
          {m.categoryForm.focalReset}
        </Button>
      </div>
    </div>
  );
}
