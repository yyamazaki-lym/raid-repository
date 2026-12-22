"use client";

import { useEffect, useState } from "react";
import { onOpenSettings } from "@/lib/portal-commands";
import { openSettingsSection } from "./settings/collapsible-section";
import { useRouter } from "next/navigation";
import { Settings } from "lucide-react";
import { toast } from "sonner";
import { whenToasterReady } from "@/lib/toaster-ready";
import { isFflogsOauthErrorCode } from "@/lib/fflogs-oauth-error";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { getScheduleSourceModeFromDb } from "@/lib/schedule-url-store";
import type { ScheduleSourceMode } from "@/lib/schedule/source-mode";
import {
  fetchNativeScheduleAdminAux,
  type NativeAdminAux,
} from "@/lib/schedule/native-admin-client";
import { ScheduleSourceModeSection } from "./settings/schedule-source-mode-section";
import { ScheduleSourceSection } from "./settings/schedule-source-section";
import { NativeSchedulesSection } from "./settings/native-schedules-section";
import { DEFAULT_NATIVE_SCHEDULE_ID } from "@/lib/schedule/settings-keys";
import { PastSessionsSection } from "./settings/past-sessions-section";
import { NativeMembersSection } from "./settings/native-members-section";
import { NativeChoiceValuesSection } from "./settings/native-choice-values-section";
import { NativeCancelledSessionsSection } from "./settings/native-cancelled-sessions-section";
import { NativeDefaultRaidTimeSection } from "./settings/native-default-raid-time-section";
import { NativeRecurringFrameSection } from "./settings/native-recurring-frame-section";
import { NativeDiscordNotifySection } from "./settings/native-discord-notify-section";
import { AttendanceReminderSection } from "./settings/attendance-reminder-section";
import { NativeAutoConfirmSection } from "./settings/native-auto-confirm-section";
import { LootWindowSection } from "./settings/loot-window-section";
import { MaintenanceSection } from "./settings/maintenance-section";
import { LogsNotifySection } from "./settings/logs-notify-section";
import { FflogsSyncSection } from "./settings/fflogs-sync-section";
import { CronStatusSection } from "./settings/cron-status-section";
import { ClientErrorsSection } from "./settings/client-errors-section";
import { ExternalIntegrationsSection } from "./settings/external-integrations-section";
import { ChangelogFooter } from "./settings/changelog-footer";
import { DangerZoneSection } from "./settings/danger-zone-section";
import { DataExportSection } from "./settings/data-export-section";
import { useMessages } from "@/lib/i18n/client";
import { SettingsMessagesProvider } from "./settings/settings-messages";

/**
 * Settings dialog: shared global configuration that all members see
 * once any one of them saves.
 *
 * TODO #66 (2026-05-02): 1,723 行 / 88 KB の単一ファイルから 5 つの
 * sub-component に分割。本体はシェル (Dialog 制御 + 閉じるボタン) のみ
 * 保持。各 section 固有の state は section 内部で完結 (2026-12-08 RC-8 で
 * 最後に残っていた Discord チャンネル ID も節の中へ移した)。
 *
 * Sections:
 *   - ScheduleSourceSection: character-sheets スケジュールの登録 / 切替
 *     (canEdit only、2026-09-18 に複数登録化して節内で即時保存)
 *   - PastSessionsSection: Discord channel ID + 取り込み / snapshot (canEdit only)
 *   - FflogsSyncSection: v1 username + v2 OAuth + Cookie + 連動実行
 *   - ChangelogFooter: 更新履歴 + GitHub / Lodestone / Sign out
 *     (demo ゲスト時は Sign out の代わりに Sign in 導線、TODO #91 follow-up)
 *   - DangerZoneSection: 全データ初期化 (canEdit only)
 *
 * 2026-09-08 実機要望「Settings が長くなってきたので、折り畳めそうなものは
 * 折り畳めるようにする」。節が 15 を超えて目的の節まで縦に長くスクロール
 * する状態だったので、**長い節を `CollapsibleSection` で畳めるようにした**
 * (既定は畳む / 開閉は端末ごとに localStorage で覚える)。
 *
 * 畳まないまま残してあるのは、**短くて開閉の手間が中身より大きい節**:
 * モードの選択 (これを畳むと下の節が出る理由が読めなくなる) / URL /
 * 既定時刻 / 定期枠 / 自動成立 / 更新履歴のフッタ。
 */
/**
 * 設定ダイアログ。
 *
 * ⚠ **本体は `SettingsMessagesProvider` の中に置く** (2026-09-09)。設定辞書は
 * この chunk にしか載せない構成にしたので、`useMessages()` で設定セクション
 * (`m.settings` / `m.nativeMembers` / …) を読めるのは Provider の内側だけ。
 * トリガーボタンの aria も設定辞書なので、**分割した本体ごと**包む必要がある
 * (Provider を本体の JSX の中に置くと、本体自身の `useMessages()` は
 * Provider の外側になり `undefined` を読む)。理由は
 * `lib/i18n/messages.ts` の docstring を参照。
 */
export function SettingsDialog(props: SettingsDialogProps) {
  return (
    <SettingsMessagesProvider>
      <SettingsDialogBody {...props} />
    </SettingsMessagesProvider>
  );
}

type SettingsDialogProps = {
  canEdit: boolean;
  showSignIn?: boolean;
  defaultOpen?: boolean;
  defaultSection?: string;
};

function SettingsDialogBody({
  canEdit,
  showSignIn = false,
  defaultOpen = false,
  defaultSection,
}: {
  canEdit: boolean;
  showSignIn?: boolean;
  /**
   * 2.14 (2026-09-06): `settings-dialog-lazy` がトリガーボタンのクリックを
   * 受けてから本体 chunk を読み込む構成になったため、読み込み完了直後に
   * そのまま開いた状態で mount する経路が必要。初期値にのみ使う。
   */
  defaultOpen?: boolean;
  /**
   * UI-8 (2026-09-08): mount 直後に開いてスクロールする節の id
   * (`CollapsibleSection` の `id`)。コマンドパレットの「設定 → <節>」から
   * 開いたときだけ渡る。lazy ラッパー側で受けたイベントの引き継ぎで、
   * 本体が mount していない 1 回目もここを通る。
   */
  defaultSection?: string;
}) {
  const router = useRouter();
  const m = useMessages();
  const [open, setOpen] = useState(defaultOpen);
  // TODO #2 phase 1 (2026-05-07): mode で sync 専用セクションの表示を
  // 切替える。`sync` 以外では URL / Discord channel ID は無関係なので
  // 折り畳んで UI ノイズを減らす。
  const [mode, setMode] = useState<ScheduleSourceMode>("sync");
  // TODO #2 phase 2-C (2026-05-07): native 用 admin section が必要とする
  // 集合 (全 member / CANCELLED 行 / 凡例 CSV) を mode='native' のとき
  // だけ client SELECT する。`adminAuxTick` を CRUD 後に bump して再 fetch。
  const [adminAux, setAdminAux] = useState<NativeAdminAux | null>(null);
  const [adminAuxTick, setAdminAuxTick] = useState(0);

  // OAuth callback handler — when the user returns from FFLogs to
  // /api/auth/fflogs/callback, we redirect back to "/" with either
  // ?fflogs_oauth_connected=1 or ?fflogs_oauth_error=<reason>. Toast
  // the result, auto-open the settings dialog so the user sees the
  // connected state, and clean the query params from the URL.
  //
  // 2.14 (2026-09-06): トーストは `whenToasterReady()` を待ってから発火する。
  // Toaster (`toaster-dynamic.tsx`, `ssr: false` の遅延 chunk) が mount する
  // 前に `toast()` を呼ぶと sonner は再送せず黙って捨てるため、OAuth 復帰
  // 直後のトーストが表示されないことがあった (Playwright 計測 3 回中 0〜1
  // 回)。自動オープンと query 除去は従来どおり同期で行う。cleanup での
  // キャンセルは意図的にしない: dev の StrictMode は effect を mount →
  // unmount → mount と二重実行し、2 回目は query が既に剥がれていて早期
  // return するため、1 回目の pending をキャンセルすると通知が出なくなる。
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const connected = params.get("fflogs_oauth_connected");
    const errParam = params.get("fflogs_oauth_error");
    if (!connected && !errParam) return;
    if (connected) {
      void whenToasterReady().then(() => {
        toast.success(m.settingsDialog.toastOauthConnected);
      });
      setOpen(true);
    } else if (errParam) {
      // 2026-10-07 セキュリティ精査: URL の値はそのまま出さず、既知のコード
      // だけを辞書の文言に変える (任意の文を出させない)。
      const text = isFflogsOauthErrorCode(errParam)
        ? m.settingsDialog.oauthErrors[errParam]
        : m.settingsDialog.oauthErrorUnknown;
      void whenToasterReady().then(() => {
        toast.error(m.settingsDialog.toastOauthError(text));
      });
      setOpen(true);
    }
    // Strip the params so reload doesn't re-fire the toast.
    params.delete("fflogs_oauth_connected");
    params.delete("fflogs_oauth_error");
    const cleanQuery = params.toString();
    const cleanUrl =
      window.location.pathname + (cleanQuery ? `?${cleanQuery}` : "");
    window.history.replaceState({}, "", cleanUrl);
  }, [m]);

  // UI-8 (2026-09-08): コマンドパレットからの「設定を開く / 設定 → <節>」。
  // 合図は window の CustomEvent (理由は @/lib/portal-commands の docstring)。
  // 本体が mount する前の 1 回目は lazy ラッパーが受け、`defaultSection`
  // として引き継がれる (下の effect)。
  useEffect(() => {
    return onOpenSettings(({ section }) => {
      setOpen(true);
      if (section) openSettingsSection(section);
    });
  }, []);

  // mount 時に節が指定されていれば開いてスクロールする (上のイベントの
  // 1 回目ぶん)。`defaultSection` は mount 中変わらないので 1 回だけ走る。
  useEffect(() => {
    if (defaultSection) openSettingsSection(defaultSection);
  }, [defaultSection]);

  // Initial fetch of mode on open. mode は ScheduleSourceModeSection 内で
  // 即時保存。ここでは現在値を読み出して表示制御に使うのみ。
  //
  // 2026-09-18: スケジュール URL は複数登録 + 切替になり、読み書きとも
  // ScheduleSourceSection の中で完結するので、ここでは扱わない。
  // 2026-12-08 (RC-8): Discord チャンネル ID も PastSessionsSection の中で
  // 読み書きするようにしたので、ここでは扱わない。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const currentMode = await getScheduleSourceModeFromDb();
      if (!cancelled) {
        if (
          currentMode === "native" ||
          currentMode === "disabled" ||
          currentMode === "sync"
        ) {
          setMode(currentMode);
        } else {
          setMode("sync");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  // TODO #2 phase 2-C: admin aux (全 member / CANCELLED 行 / 凡例 CSV) を
  // fetch。CRUD 後は section から `onChanged` で `adminAuxTick` を bump →
  // このフックが再走して最新値を反映。
  //
  // 2026-10-01 監査 F-1: 以前は native mode のときだけ読んでいたが、メンバー
  // 一覧は自分のページ・BiS・欲しい人行列・軽減表の「自分のロール」・出席
  // サマリーが全モードでキーにしている。既定の同期式では登録する入口が
  // 無く、これらが黙って空になっていたので、どのモードでも読む。
  useEffect(() => {
    if (!open) {
      setAdminAux(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const aux = await fetchNativeScheduleAdminAux();
      if (!cancelled) setAdminAux(aux);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, mode, adminAuxTick]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className="flex h-8 w-8 items-center justify-center rounded-md border border-border/40 bg-background/30 text-muted-foreground transition-colors hover:border-[var(--neon-cyan)]/40 hover:text-foreground"
        aria-label={m.settings.aria}
      >
        <Settings className="h-3.5 w-3.5" aria-hidden />
      </DialogTrigger>

      {/* 2026-12-22: ダイアログ全体に「画面の下端まで」の上限を置き、縦に並べて
          本文だけを縮める。以前は本文に 80svh (PC は 70svh) の上限だけがあり、
          上の余白 8svh + ヘッダー + フッター (約 140px) を足すと画面より高く
          なって、スマホではフッターの「閉じる」が画面の外に出ていた
          (360×800 で 42px。高さ 650px ほどの PC の窓でも一部切れた)。 */}
      <DialogContent className="glass top-[8svh] flex max-h-[calc(92svh-0.75rem)] max-w-[calc(100%-1.5rem)] translate-y-0 flex-col gap-0 p-0 sm:top-20 sm:max-h-[calc(100svh-6rem)] sm:max-w-xl">
        <DialogHeader className="shrink-0 flex-row items-start gap-3 border-b border-border/40 p-5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[var(--neon-cyan)]/40 bg-background/40 text-[var(--neon-cyan)] shadow-[0_0_18px_-6px_var(--neon-cyan)]">
            <Settings className="h-4 w-4" aria-hidden />
          </span>
          <div className="flex flex-col gap-0.5">
            <DialogTitle className="font-display text-base tracking-[0.16em] uppercase">
              Settings
            </DialogTitle>
            <DialogDescription className="text-xs">
              {m.settings.description}
            </DialogDescription>
          </div>
        </DialogHeader>

        {/* Responsive viewport cap: shorter phones get more headroom
            (80svh) while desktop stays at 70svh so the dialog doesn't
            dominate the viewport on large monitors.
            `min-h-0` + 既定の縮み: 上のダイアログ全体の上限に当たったら、
            ここだけが縮んで中を送れる (ヘッダーとフッターは縮めない)。 */}
        <div className="flex max-h-[80svh] min-h-0 flex-col gap-5 overflow-y-auto p-5 sm:max-h-[70svh]">
          {!canEdit && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
              {m.settings.readOnlyNotice}
            </div>
          )}
          <ScheduleSourceModeSection
            open={open}
            canEdit={canEdit}
            onModeChange={setMode}
          />
          {canEdit && mode === "sync" && (
            <ScheduleSourceSection open={open} canEdit={canEdit} />
          )}
          {canEdit && mode === "sync" && (
            <PastSessionsSection open={open} />
          )}
          {/* 2026-09-18 (段階 1): どのスケジュールを見ているかが、下の節
              (メンバー / 中止した日程 / 既定時刻…) の意味を決めるので、
              native の節の先頭に置く。 */}
          {mode === "native" && (
            <NativeSchedulesSection
              canEdit={canEdit}
              schedules={adminAux?.schedules ?? []}
              activeScheduleId={
                adminAux?.activeScheduleId ?? DEFAULT_NATIVE_SCHEDULE_ID
              }
              loaded={adminAux !== null}
              onChanged={() => setAdminAuxTick((t) => t + 1)}
            />
          )}
          {/* 2026-10-01 監査 F-1: メンバーはスケジュールの方式に関係なく
              使うので、どのモードでも出す (同期式では出欠列には出ない —
              節の説明文で区別する)。 */}
          <NativeMembersSection
            canEdit={canEdit}
            mode={mode}
            members={adminAux?.allMembers ?? []}
            loaded={adminAux !== null}
            onChanged={() => setAdminAuxTick((t) => t + 1)}
          />
          {mode === "native" && (
            <NativeChoiceValuesSection
              canEdit={canEdit}
              currentChoiceCsv={adminAux?.currentChoiceCsv ?? null}
              loaded={adminAux !== null}
              onChanged={() => setAdminAuxTick((t) => t + 1)}
            />
          )}
          {mode === "native" && (
            <NativeCancelledSessionsSection
              canEdit={canEdit}
              cancelledSessions={adminAux?.cancelledSessions ?? []}
              loaded={adminAux !== null}
              onChanged={() => setAdminAuxTick((t) => t + 1)}
            />
          )}
          {mode === "native" && (
            <NativeDefaultRaidTimeSection
              canEdit={canEdit}
              loaded={adminAux !== null}
              defaultStartTime={adminAux?.defaultStartTime ?? "21:00"}
              defaultEndTime={adminAux?.defaultEndTime ?? "23:00"}
              onChanged={() => setAdminAuxTick((t) => t + 1)}
            />
          )}
          {/* W-15 (2026-09-08): 定期枠。既定時刻のすぐ下に置く — 「毎週いつ /
              何時から」は 1 組の設定として読まれるため。 */}
          {mode === "native" && (
            <NativeRecurringFrameSection
              canEdit={canEdit}
              loaded={adminAux !== null}
              recurringDows={adminAux?.recurringDows ?? null}
              onChanged={() => setAdminAuxTick((t) => t + 1)}
            />
          )}
          {mode === "native" && (
            <NativeDiscordNotifySection
              canEdit={canEdit}
              loaded={adminAux !== null}
              enabled={adminAux?.discordNotifyEnabled ?? true}
              channelId={adminAux?.discordNotifyChannelId ?? null}
              roleId={adminAux?.discordNotifyRoleId ?? null}
              hour={adminAux?.discordNotifyHour ?? "12"}
              template={adminAux?.discordNotifyTemplate ?? null}
              onDecision={adminAux?.discordNotifyOnDecision ?? false}
              onChanged={() => setAdminAuxTick((t) => t + 1)}
            />
          )}
          {mode === "native" && (
            <NativeAutoConfirmSection
              canEdit={canEdit}
              loaded={adminAux !== null}
              enabled={adminAux?.autoConfirmEnabled ?? false}
              minAvailable={adminAux?.autoConfirmMinAvailable ?? "8"}
              onChanged={() => setAdminAuxTick((t) => t + 1)}
            />
          )}
          {/* 2026-08-30: 出欠催促は sync / native どちらのモードでも使える
              (未入力判定はソースを問わず同じ)。disabled のときだけ隠す。 */}
          {mode !== "disabled" && (
            <AttendanceReminderSection open={open} canEdit={canEdit} />
          )}
          {/* W-33 ② (2026-09-07): 週制限の消化ウィンドウ。スケジュールの
              モードとは無関係 (ロット管理の設定) なので mode で出し分けない。 */}
          <LootWindowSection open={open} canEdit={canEdit} />
          {/* W-30 (2026-09-07): 公式メンテ日程。スケジュールのモードに
              関係なく使える (衝突警告は次回開催カードに出る)。 */}
          <MaintenanceSection open={open} canEdit={canEdit} />
          {/* W-35 (2026-09-07): 練習ログのイベント通知。全部既定 OFF。
              投稿先は上の Discord 通知と同じチャンネル設定を使う。 */}
          <LogsNotifySection open={open} canEdit={canEdit} />
          <FflogsSyncSection open={open} canEdit={canEdit} />
          {/* 2026-10-01 監査 F-2: 自動処理の最終実行と成否。 */}
          <CronStatusSection open={open} canEdit={canEdit} />
          {/* 2026-12-14: エラー画面が出たときにブラウザが送った記録 (admin のみ)。 */}
          <ClientErrorsSection open={open} canEdit={canEdit} />
          {/* 外部連携: 読み取り専用 API キーの発行・失効 (admin のみ)。 */}
          <ExternalIntegrationsSection open={open} canEdit={canEdit} />
          <ChangelogFooter showSignIn={showSignIn} />
          {/* 2026-10-01 監査 F-3: 全データ初期化の直前に、消す前に書き出す経路。 */}
          <DataExportSection canEdit={canEdit} />
          {canEdit && (
            <DangerZoneSection
              onComplete={(result) => {
                if (result.ok) {
                  // 初期化後は settings dialog 自体も閉じてリロード相当の
                  // 状態に戻す。サーバ側で revalidatePath 済みなので
                  // router.refresh() で次回 fetch から空状態を取り直す。
                  setOpen(false);
                  router.refresh();
                }
              }}
            />
          )}
        </div>

        {/* 2026-12-08 監査 RC-8: フッターは「閉じる」だけ。以前の「保存」は
            Discord チャンネル ID 1 欄しか保存せず (他の節は節ごとに即時保存)、
            「キャンセル」は何も戻さず、ADMIN 以外にも出て押すと失敗していた。
            チャンネル ID の保存は PastSessionsSection の中の「保存」へ移した。 */}
        <DialogFooter className="-mx-0 -mb-0 mt-0 shrink-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t border-border/40 bg-secondary/30 p-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
            className="text-[11px] tracking-normal"
          >
            {m.common.close}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
