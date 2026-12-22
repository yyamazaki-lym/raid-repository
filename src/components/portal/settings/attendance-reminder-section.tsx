"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlarmClock, Eye, Loader2, RotateCcw, Save, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  getAttendanceReminderSettingsAction,
  previewAttendanceReminderAction,
  sendAttendanceReminderNowAction,
  setAttendanceReminderButtonsAction,
  setAttendanceReminderChannelAction,
  setAttendanceReminderEnabledAction,
  setAttendanceReminderExcludedAction,
  setAttendanceReminderHourAction,
  setAttendanceReminderLeadDaysAction,
  setAttendanceReminderCadenceAction,
  setAttendanceReminderMemberMapAction,
  setAttendanceReminderTemplateAction,
  type AttendanceReminderSettings,
} from "@/lib/server/attendance-reminder-actions";
import type { ReminderPreview } from "@/lib/server/attendance-reminder";
import {
  REMINDER_CADENCES,
  REMINDER_DEFAULT_TEMPLATE,
  REMINDER_TEMPLATE_MAX,
  REMINDER_TEMPLATE_PLACEHOLDERS,
  type ReminderCadence,
} from "@/lib/schedule/attendance-reminder-keys";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { localizeDateLabel } from "@/lib/schedule/recurring-frames";
import { withWeekday } from "@/lib/schedule/attendance-times";
import {
  CollapsibleSection,
  SectionBadge,
} from "./collapsible-section";
import { safeAction } from "@/lib/safe-action";

/**
 * 出欠催促の設定 (2026-08-30、調査 第3回 D-3)。
 *
 * 「開催の N 日前の指定時刻に、まだ出欠を入れていない人だけをまとめて
 * メンションする」機能の設定一式。メンションは取り消せない副作用なので
 *   - 既定 OFF (明示的に ON にするまで送らない)
 *   - 送信前に「誰に飛ぶか」を確認できるプレビュー
 *   - 常に未入力のメンバーを黙って外す除外リスト
 * の 3 点を UI に必ず出す。
 *
 * 表示名 → Discord ユーザー ID の対応表が要るのは、sync モード
 * (character-sheets) が表示名しか持たないため。ID 未登録の人は
 * メンションされず名前だけ本文に出る (実害なく、設定漏れも見て分かる)。
 */
export function AttendanceReminderSection({
  open,
  canEdit,
}: {
  open: boolean;
  canEdit: boolean;
}) {
  const router = useRouter();
  const m = useMessages();
  const locale = useLocale();
  const [pending, startTransition] = useTransition();
  const [loaded, setLoaded] = useState(false);
  const [settings, setSettings] = useState<AttendanceReminderSettings | null>(
    null,
  );
  // 2026-10-02: 対象日の予定が全スケジュール分になったので予定ごとに持つ。
  const [previews, setPreviews] = useState<ReminderPreview[]>([]);
  const [previewChecked, setPreviewChecked] = useState(false);
  const [previewing, startPreview] = useTransition();
  const [sending, startSend] = useTransition();

  // draft 群 (保存ボタン押下まで反映しない)
  const [channelDraft, setChannelDraft] = useState("");
  const [hourDraft, setHourDraft] = useState("21");
  const [leadDraft, setLeadDraft] = useState("1");
  const [mapDraft, setMapDraft] = useState<Record<string, string>>({});
  const [excludedDraft, setExcludedDraft] = useState<string[]>([]);
  // 2026-12-10: 文面の下書き。保存値 (`settings.template`) は空 = 既定の文面。
  const [templateDraft, setTemplateDraft] = useState("");

  useEffect(() => {
    if (!open || !canEdit || loaded) return;
    let cancelled = false;
    void safeAction(getAttendanceReminderSettingsAction()).then((r) => {
      if (cancelled) return;
      setLoaded(true);
      if (!r.ok) return;
      setSettings(r.settings);
      setChannelDraft(r.settings.channelId);
      setHourDraft(String(r.settings.hour));
      setLeadDraft(String(r.settings.leadDays));
      setMapDraft(r.settings.memberMap);
      setExcludedDraft(r.settings.excluded);
      setTemplateDraft(r.settings.template);
    });
    return () => {
      cancelled = true;
    };
  }, [open, canEdit, loaded]);

  const onSaveCadence = (cadence: ReminderCadence) => {
    if ((settings?.cadence ?? "once") === cadence) return;
    startTransition(async () => {
      const r = await safeAction(setAttendanceReminderCadenceAction(cadence));
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      setSettings((s) => (s ? { ...s, cadence } : s));
      toast.success(
        m.attendanceReminder.cadenceSaved(
          m.attendanceReminder.cadenceOption(cadence),
        ),
      );
    });
  };

  if (!canEdit) return null;

  const enabled = settings?.enabled ?? false;
  // 候補名: スケジュールソース由来 + 既に対応表 / 除外に入っている名前。
  const names = Array.from(
    new Set([
      ...(settings?.memberNames ?? []),
      ...Object.keys(mapDraft),
      ...excludedDraft,
    ]),
  );

  const onToggle = (next: boolean) => {
    startTransition(async () => {
      const r = await safeAction(setAttendanceReminderEnabledAction(next));
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      setSettings((s) => (s ? { ...s, enabled: next } : s));
      toast.success(
        next ? m.attendanceReminder.toastOn : m.attendanceReminder.toastOff,
      );
      router.refresh();
    });
  };

  // W-21 (2026-10-05): 回答ボタン。押した時点で保存する (ON/OFF と同じ)。
  const onToggleButtons = (next: boolean) => {
    startTransition(async () => {
      const r = await safeAction(setAttendanceReminderButtonsAction(next));
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      setSettings((s) => (s ? { ...s, buttonsEnabled: next } : s));
      toast.success(
        next ? m.attendanceReminder.buttonsToastOn : m.attendanceReminder.buttonsToastOff,
      );
    });
  };

  const onSaveBasics = () => {
    const hour = Number.parseInt(hourDraft, 10);
    const lead = Number.parseInt(leadDraft, 10);
    startTransition(async () => {
      const results = await Promise.all([
        safeAction(setAttendanceReminderChannelAction(channelDraft)),
        safeAction(setAttendanceReminderHourAction(hour)),
        safeAction(setAttendanceReminderLeadDaysAction(lead)),
      ]);
      const failed = results.find((r) => !r.ok);
      if (failed && !failed.ok) {
        toast.error(failed.reason);
        return;
      }
      setSettings((s) =>
        s ? { ...s, channelId: channelDraft, hour, leadDays: lead } : s,
      );
      toast.success(m.attendanceReminder.toastBasicsSaved);
      router.refresh();
    });
  };

  const onSaveMembers = () => {
    startTransition(async () => {
      const entries = Object.entries(mapDraft).map(([name, discordUserId]) => ({
        name,
        discordUserId,
      }));
      const [mapResult, excludedResult] = await Promise.all([
        safeAction(setAttendanceReminderMemberMapAction(entries)),
        safeAction(setAttendanceReminderExcludedAction(excludedDraft)),
      ]);
      if (!mapResult.ok) {
        toast.error(mapResult.reason);
        return;
      }
      if (!excludedResult.ok) {
        toast.error(excludedResult.reason);
        return;
      }
      toast.success(m.attendanceReminder.toastMembersSaved);
      router.refresh();
    });
  };

  // 2026-12-10: 文面の保存。空 (空白だけ) で保存すると既定の文面に戻る。
  // 開催通知の文面 (native-discord-notify-section.tsx) と同じ操作にしてある。
  const templateDirty = templateDraft !== (settings?.template ?? "");
  const onSaveTemplate = () => {
    const value = templateDraft;
    if (value.length > REMINDER_TEMPLATE_MAX) {
      toast.error(m.attendanceReminder.errTemplateTooLong);
      return;
    }
    startTransition(async () => {
      const r = await safeAction(setAttendanceReminderTemplateAction(value));
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      const saved = value.trim() ? value : "";
      setSettings((s) => (s ? { ...s, template: saved } : s));
      setTemplateDraft(saved);
      toast.success(
        saved
          ? m.attendanceReminder.toastTemplateSaved
          : m.attendanceReminder.toastTemplateCleared,
      );
    });
  };

  const onPreview = () => {
    startPreview(async () => {
      const r = await safeAction(previewAttendanceReminderAction());
      setPreviewChecked(true);
      if (!r.ok) {
        toast.error(r.reason);
        setPreviews([]);
        return;
      }
      setPreviews(r.previews);
    });
  };

  const onSendNow = () => {
    startSend(async () => {
      const r = await safeAction(sendAttendanceReminderNowAction());
      if (!r.ok) {
        toast.error(m.attendanceReminder.toastSendFailed(r.reason));
        return;
      }
      toast.success(
        r.posted > 0
          ? m.attendanceReminder.toastSent
          : m.attendanceReminder.toastNotSent(
              r.reason ?? m.attendanceReminder.noTargets,
            ),
      );
    });
  };

  return (
    // 2026-09-04 実機要望「出欠の催促が長いので折り畳めるように」。設定
    // ダイアログの中でこの節だけ縦に長く、下の節までスクロールするのが
    // 手間だった。2026-09-08 に畳める節を全体へ広げたので、手書きの
    // <details> を共通の殻へ寄せてある (開閉が localStorage に残るように
    // なったのが差分)。畳んだままでも「送っているのか」が読めるよう、
    // 見出しの ON/OFF はそのまま残す。
    <CollapsibleSection
      id="attendance-reminder"
      icon={
        <AlarmClock
          className="h-3.5 w-3.5 text-[var(--neon-violet)]"
          aria-hidden
        />
      }
      title={m.attendanceReminder.title}
      badge={
        <SectionBadge state={!loaded ? "loading" : enabled ? "on" : "off"}>
          {!loaded ? "…" : enabled ? "ON" : "OFF"}
        </SectionBadge>
      }
    >
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {m.attendanceReminder.descriptionBefore}
        <strong>{m.attendanceReminder.descriptionStrong}</strong>
        {m.attendanceReminder.descriptionAfter}
      </p>

      {/* ON/OFF */}
      <div className="flex items-center justify-between gap-2 rounded-md border border-border/40 bg-secondary/15 px-3 py-2">
        <div className="flex flex-col">
          <span className="text-xs">{m.attendanceReminder.cronLabel}</span>
          <span className="text-[12px] text-muted-foreground/80">
            {!loaded
              ? m.common.loading
              : enabled
                ? m.attendanceReminder.cronOn(
                    settings?.leadDays ?? 1,
                    settings?.hour ?? 21,
                  )
                : m.attendanceReminder.cronOff}
          </span>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            className="h-4 w-4 accent-[var(--neon-violet)]"
            checked={enabled}
            disabled={pending || !loaded}
            onChange={(e) => onToggle(e.target.checked)}
            aria-label={m.attendanceReminder.toggleAria}
          />
        </label>
      </div>

      {/* W-21 (2026-10-05): 回答ボタン。Discord 側の設定 (Endpoint URL) と
          サーバーの公開鍵が要るので、鍵が無い間はそう表示する。 */}
      <div className="flex flex-col gap-1 rounded-md border border-border/40 bg-secondary/15 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs">{m.attendanceReminder.buttonsLabel}</span>
          <input
            type="checkbox"
            className="h-4 w-4 shrink-0 accent-[var(--neon-violet)]"
            checked={settings?.buttonsEnabled ?? false}
            disabled={pending || !loaded}
            onChange={(e) => onToggleButtons(e.target.checked)}
            aria-label={m.attendanceReminder.buttonsLabel}
          />
        </div>
        <p className="text-[12px] leading-relaxed text-muted-foreground/80">
          {m.attendanceReminder.buttonsHint}
        </p>
        {loaded && settings && !settings.buttonsReady ? (
          <p className="text-[12px] leading-relaxed text-amber-200/90">
            {m.attendanceReminder.buttonsNotReady}
          </p>
        ) : null}
      </div>

      {/* 送信設定 */}
      <div className="flex flex-col gap-2 rounded-md border border-border/40 bg-secondary/10 px-3 py-2.5">
        {/* W-20 (2026-09-07): 催促の頻度。既定 `once` は現行挙動なので、
            既存の設定を変えずに「前日 + 当日」「毎日」へ広げられる。
            押した時点で保存する (他の 3 項目は「保存」ボタン方式だが、
            頻度は 3 択のトグルなので即時が自然)。 */}
        <div className="flex flex-col gap-1">
          <Label className="text-[11px]">
            {m.attendanceReminder.cadenceLabel}
          </Label>
          <div className="flex flex-wrap gap-1.5">
            {REMINDER_CADENCES.map((c) => {
              const active = (settings?.cadence ?? "once") === c;
              return (
                <button
                  key={c}
                  type="button"
                  aria-pressed={active}
                  disabled={pending || !loaded}
                  onClick={() => onSaveCadence(c)}
                  className={
                    "rounded-md border px-2 py-1 text-[11px] whitespace-nowrap transition-colors disabled:opacity-50 " +
                    (active
                      ? "border-[var(--neon-violet)]/60 bg-[var(--neon-violet)]/12 text-[var(--neon-violet)]"
                      : "border-border/40 bg-background/30 text-muted-foreground hover:text-foreground")
                  }
                >
                  {m.attendanceReminder.cadenceOption(c)}
                </button>
              );
            })}
          </div>
          <p className="text-[12px] leading-relaxed text-muted-foreground/80">
            {m.attendanceReminder.cadenceHint(settings?.cadence ?? "once")}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="reminder-lead" className="text-[11px]">
              {m.attendanceReminder.leadLabel}
            </Label>
            <Input
              id="reminder-lead"
              value={leadDraft}
              inputMode="numeric"
              onChange={(e) => setLeadDraft(e.target.value)}
              className="h-7 font-mono text-[12px]"
              placeholder="1"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="reminder-hour" className="text-[11px]">
              {m.attendanceReminder.hourLabel}
            </Label>
            <Input
              id="reminder-hour"
              value={hourDraft}
              inputMode="numeric"
              onChange={(e) => setHourDraft(e.target.value)}
              className="h-7 font-mono text-[12px]"
              placeholder="21"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="reminder-channel" className="text-[11px]">
              {m.attendanceReminder.channelLabel}
            </Label>
            <Input
              id="reminder-channel"
              value={channelDraft}
              onChange={(e) => setChannelDraft(e.target.value)}
              className="h-7 font-mono text-[12px]"
              placeholder={m.attendanceReminder.channelPlaceholder}
              spellCheck={false}
            />
          </div>
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSaveBasics}
            disabled={pending}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            <Save className="h-3 w-3" aria-hidden />
            {m.attendanceReminder.saveBasics}
          </Button>
        </div>
      </div>

      {/* メンバー: メンション先 ID + 除外 */}
      <div className="flex flex-col gap-2 rounded-md border border-border/40 bg-secondary/10 px-3 py-2.5">
        <p className="text-[11px] text-muted-foreground">
          {m.attendanceReminder.membersDescriptionBefore}
          <strong>{m.attendanceReminder.membersDescriptionStrong}</strong>
          {m.attendanceReminder.membersDescriptionAfter}
        </p>
        {names.length === 0 ? (
          <p className="text-[11px] text-muted-foreground/70">
            {loaded ? m.attendanceReminder.noMembers : m.common.loading}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {names.map((name) => {
              const isExcluded = excludedDraft.includes(name);
              return (
                <li key={name} className="flex items-center gap-2">
                  <span
                    className="w-24 shrink-0 truncate text-[11px] text-foreground/85"
                    title={name}
                  >
                    {name}
                  </span>
                  <Input
                    value={mapDraft[name] ?? ""}
                    onChange={(e) =>
                      setMapDraft((m) => ({ ...m, [name]: e.target.value }))
                    }
                    placeholder={m.attendanceReminder.userIdPlaceholder}
                    disabled={isExcluded}
                    spellCheck={false}
                    className="h-7 min-w-0 flex-1 font-mono text-[11px] disabled:opacity-40"
                    aria-label={m.attendanceReminder.userIdAria(name)}
                  />
                  <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[12px] text-muted-foreground">
                    <input
                      type="checkbox"
                      className="h-3 w-3 accent-rose-400"
                      checked={isExcluded}
                      onChange={(e) =>
                        setExcludedDraft((prev) =>
                          e.target.checked
                            ? [...prev, name]
                            : prev.filter((n) => n !== name),
                        )
                      }
                      aria-label={m.attendanceReminder.excludeAria(name)}
                    />
                    {m.attendanceReminder.exclude}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSaveMembers}
            disabled={pending || names.length === 0}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            <Save className="h-3 w-3" aria-hidden />
            {m.attendanceReminder.saveMembers}
          </Button>
        </div>
      </div>

      {/* 文面 (2026-12-10)。読む側は前からあったが、変える画面が無かった。
          空欄で保存すると既定の文面 (placeholder に出している文) に戻る。 */}
      <div
        data-reminder-template
        className="flex flex-col gap-1.5 rounded-md border border-border/40 bg-secondary/10 px-3 py-2.5"
      >
        <Label htmlFor="reminder-template" className="text-[11px]">
          {m.attendanceReminder.templateLabel}
        </Label>
        <Textarea
          id="reminder-template"
          value={templateDraft}
          onChange={(e) => setTemplateDraft(e.target.value)}
          disabled={pending || !loaded}
          placeholder={REMINDER_DEFAULT_TEMPLATE}
          rows={6}
          className="font-mono text-xs"
          spellCheck={false}
          // Discord の本文の上限と同じ (サーバーの保存の上限とも揃える)。
          maxLength={REMINDER_TEMPLATE_MAX}
        />
        <p className="text-[12px] leading-relaxed text-muted-foreground/80">
          {m.attendanceReminder.templatePlaceholdersLabel}
          {REMINDER_TEMPLATE_PLACEHOLDERS.map((name, i) => (
            <span key={name}>
              {i > 0 && ","}
              <code className="ml-1 font-mono">{`{${name}}`}</code>
            </span>
          ))}
          <br />
          {m.attendanceReminder.templateHint}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending || !loaded}
            onClick={() => setTemplateDraft(REMINDER_DEFAULT_TEMPLATE)}
            className="h-7 gap-1 px-2 text-[11px] tracking-normal"
            title={m.attendanceReminder.templateFillDefaultTitle}
          >
            <RotateCcw className="h-3 w-3" aria-hidden />
            {m.attendanceReminder.templateFillDefault}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending || !loaded || !templateDraft}
            onClick={() => setTemplateDraft("")}
            className="h-7 px-2 text-[11px] tracking-normal"
            title={m.attendanceReminder.templateClearTitle}
          >
            {m.common.clear}
          </Button>
          <div className="flex-1" />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSaveTemplate}
            disabled={pending || !loaded || !templateDirty}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            <Save className="h-3 w-3" aria-hidden />
            {m.attendanceReminder.saveTemplate}
          </Button>
        </div>
      </div>

      {/* プレビュー + 手動送信 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onPreview}
          disabled={previewing}
          className="gap-1.5 text-[11px] tracking-normal"
          title={m.attendanceReminder.previewTitle}
        >
          {previewing ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          ) : (
            <Eye className="h-3 w-3" aria-hidden />
          )}
          {m.attendanceReminder.previewButton}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onSendNow}
          disabled={sending}
          className="gap-1.5 text-[11px] tracking-normal"
          title={m.attendanceReminder.sendNowTitle}
        >
          {sending ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          ) : (
            <Send className="h-3 w-3" aria-hidden />
          )}
          {m.attendanceReminder.sendNowButton}
        </Button>
      </div>

      {previewChecked && (
        <div className="rounded-sm border border-border/40 bg-secondary/20 px-2.5 py-1.5 text-[11px] leading-relaxed">
          {previews.length === 0 ? (
            <p className="text-muted-foreground">
              {m.attendanceReminder.previewEmpty(leadDraft)}
            </p>
          ) : (
            previews.map((preview, pi) => (
            <div
              key={`${preview.scheduleId ?? ""}|${preview.rawDate}`}
              className={pi > 0 ? "mt-1.5 border-t border-border/30 pt-1.5" : undefined}
            >
              {/* 2026-10-02: スケジュールが 2 つ以上あるときだけ名前が入る。 */}
              {preview.scheduleName && (
                <p className="font-medium text-foreground/90">
                  【{preview.scheduleName}】
                </p>
              )}
              <p>
                {/* 2026-12-14: 英語表示では曜日を英語にする (表示だけ)。
                    2026-12-18: 日付の文字は曜日を含むので、曜日は無いときだけ足す
                    (以前は「(土) 21:30~0:00 (土)」と 2 回出ていた)。 */}
                <strong>
                  {localizeDateLabel(withWeekday(preview.rawDate, preview.dayOfWeek), locale)}
                </strong>{" "}
                {m.attendanceReminder.previewAnswered(
                  preview.answered,
                  preview.total,
                )}
              </p>
              <p className="mt-0.5">
                {m.attendanceReminder.previewTargetsBefore}{" "}
                <strong>{preview.targets.length}</strong>{" "}
                {m.attendanceReminder.previewTargetsAfter}{" "}
                {preview.targets.length === 0 ? (
                  <span className="text-emerald-300">
                    {m.attendanceReminder.previewNone}
                  </span>
                ) : (
                  preview.targets.map((t, i) => (
                    <span key={t.name}>
                      {i > 0 && ", "}
                      <span
                        className={
                          t.discordUserId
                            ? "text-[var(--neon-violet)]"
                            : "text-amber-300"
                        }
                        title={
                          t.discordUserId
                            ? m.attendanceReminder.willMention
                            : m.attendanceReminder.noIdNameOnly
                        }
                      >
                        {t.name}
                      </span>
                    </span>
                  ))
                )}
              </p>
              {preview.excluded.length > 0 && (
                <p className="mt-0.5 text-[12px] text-muted-foreground">
                  {m.attendanceReminder.previewExcluded(
                    preview.excluded.join(", "),
                  )}
                </p>
              )}
            </div>
            ))
          )}
        </div>
      )}
    </CollapsibleSection>
  );
}
