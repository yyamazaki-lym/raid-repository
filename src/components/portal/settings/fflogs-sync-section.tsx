"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import {
  BarChart3,
  CopyMinus,
  Save,
  Link2,
  Loader2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { useConfirm } from "@/components/portal/confirm-dialog";
import {
  dedupeSessionLogs,
  disconnectFflogsOAuthAction,
  fetchFflogsOAuthStatus,
  getFflogsCronEnabled,
  getFflogsSessionCookieStatus,
  linkFflogsReports,
  setFflogsCronEnabledAction,
  setFflogsSessionCookie,
  setFflogsUsernameAction,
} from "@/lib/server/categories-actions";
import { getFflogsUsername } from "@/lib/schedule-url-store";
import { useMessages } from "@/lib/i18n/client";
import { useServerText } from "@/lib/i18n/use-server-text";
import { jstDateTimeString } from "@/lib/jst-date";
import { CollapsibleSection } from "./collapsible-section";
import { ReportDiscovery } from "./report-discovery";
import { safeAction, safeActionOr, safeRead } from "@/lib/safe-action";

/**
 * TODO #68 (2026-05-02): 詳細診断パネル (~190 行) を別 chunk に分離。
 * `logsResult.diag` が描画される条件 (FFLogs 連動を実行 + 診断 details
 * を開く) は通常運用で稀なため、`next/dynamic({ ssr: false })` で
 * 「初期 client bundle に含めず開いた瞬間に fetch」する true lazy load。
 */
const FflogsDiagnosticsPanel = dynamic(
  () =>
    import("./fflogs-diagnostics-panel").then((m) => ({
      default: m.FflogsDiagnosticsPanel,
    })),
  { ssr: false },
);

type FflogsLinkResultLite = {
  ok: boolean;
  reason?: string;
  reportsScanned: number;
  videosScanned: number;
  matched: number;
  sessionsScanned: number;
  sessionsMatched: number;
  /** 第4ステップ (2026-07-12): 日付登録 Logs → 同日動画への橋渡し件数。 */
  manualLogsBridged?: number;
  /** 第4ステップ: manual log を持つ対象日数。 */
  manualLogDaysScanned?: number;
  details: Array<{
    kind: "video" | "session";
    label: string;
    reportTitle: string;
    reportUrl: string;
    videoDate?: string;
    reportDate?: string;
    /** Report start formatted in JST (YYYY-MM-DD HH:mm). */
    reportStartJst?: string;
  }>;
  reportsDateRange?: { earliest: string; latest: string };
  videosDateRange?: { earliest: string; latest: string };
  sessionsDateRange?: { earliest: string; latest: string };
  reportSamples?: Array<{ date: string; title: string; url: string }>;
  queriedUsername?: string;
  apiPath?: "v1" | "v2";
  diag?: {
    v2RawCount?: number;
    v2OwnedCount?: number;
    v2Me?: { id: number; name: string };
    v2OwnersSample?: Array<{
      id: number | null;
      name: string | null;
      count: number;
    }>;
    htmlPageSize?: number;
    htmlCodesFound?: number;
    cookieUsed?: boolean;
    cookieDeleted?: boolean;
    htmlReportCount?: number;
    htmlScrapeError?: string;
    htmlSample?: string;
    videosSkippedNoPostedAt?: number;
    titleDateHitCount?: number;
    titleDateMissCount?: number;
    titleDateMissSample?: string[];
  };
  userTypeFields?: string[];
};

/**
 * TODO #66 (2026-05-02): settings-dialog.tsx 分割の一部。
 * FFLogs 連携 (v1 username + v2 OAuth + Session Cookie + 連動実行 +
 * 結果パネル + 詳細診断) を担当。最も巨大なセクション。
 *
 * 三 sources スタック:
 *   ① v1 表示名 (基本・常時表示) — Public のみ取得
 *   ② v2 OAuth (オプション・畳んで表示)
 *   ③ Session Cookie (オプション・Private/Unlisted 用、畳んで表示)
 */
export function FflogsSyncSection({
  open,
  canEdit,
}: {
  open: boolean;
  canEdit: boolean;
}) {
  const router = useRouter();
  const m = useMessages();
  // 結果の枠に出す失敗理由を表示言語に訳す (2026-12-08 監査 RC-5)。
  const sr = useServerText();
  const confirm = useConfirm();
  const [fflogsUsername, setFflogsUsernameState] = useState("");
  const [savingUsername, startSaveUsername] = useTransition();
  const [linkingLogs, startLinkLogs] = useTransition();
  const [logsResult, setLogsResult] = useState<FflogsLinkResultLite | null>(
    null,
  );
  // 2026-08-30: 重複 Logs 整理 (dedupeSessionLogs)。自動判断できず残った
  // 競合 (同一日付に別レポートの manual 行など) はボタン下に列挙する。
  const [dedupingLogs, startDedupeLogs] = useTransition();
  const [dedupeConflicts, setDedupeConflicts] = useState<
    Array<{ label: string; urls: string[] }> | null
  >(null);
  // FFLogs OAuth state — fetched from server when dialog opens. Lets
  // us show "Connected as XYZ" vs "Connect" in the OAuth section.
  const [oauthStatus, setOauthStatus] = useState<{
    connected: boolean;
    userName: string | null;
    expiresAt: string | null;
  } | null>(null);
  const [disconnecting, startDisconnect] = useTransition();
  // FFLogs session cookie — opt-in for retrieving Private/Unlisted
  // reports. Auto-deleted after each sync run (server-side) so the
  // window of exposure is minimized.
  const [sessionCookieInput, setSessionCookieInput] = useState("");
  const [cookieStatus, setCookieStatus] = useState<{
    set: boolean;
  } | null>(null);
  const [savingCookie, startSaveCookie] = useTransition();
  // TODO #68 part10: 詳細診断 details の open 状態を React state に同期。
  // open 時のみ FflogsDiagnosticsPanel を mount する → details を開いた
  // 瞬間にだけ dynamic chunk が fetch される (連動実行のみで開かない場合
  // chunk fetch されない、PR #24 比でさらに lazy 度を 1 段引き上げ)。
  const [diagOpen, setDiagOpen] = useState(false);
  // 日次自動連動 cron (fflogs_cron_enabled) の ON/OFF。null = 読み込み中。
  const [cronEnabled, setCronEnabled] = useState<boolean | null>(null);
  const [togglingCron, startToggleCron] = useTransition();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      // 通信が切れて 1 つも取れなかったときは、読み込み中の表示のまま
      // (開き直すと取り直す)。受け止めないと未処理の例外になる。
      const loaded = await safeRead(
        Promise.all([
          fetchFflogsOAuthStatus(),
          getFflogsSessionCookieStatus(),
          getFflogsUsername(),
          getFflogsCronEnabled(),
        ]),
        null,
      );
      if (!loaded) return;
      const [currentOauth, currentCookie, currentUsername, currentCron] = loaded;
      if (!cancelled) {
        setOauthStatus(currentOauth);
        setCookieStatus(currentCookie);
        setFflogsUsernameState(currentUsername ?? "");
        setSessionCookieInput("");
        setLogsResult(null);
        setCronEnabled(currentCron);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const onToggleCron = (next: boolean) => {
    if (cronEnabled === null || next === cronEnabled) return;
    startToggleCron(async () => {
      const r = await safeAction(setFflogsCronEnabledAction(next));
      if (!r.ok) {
        toast.error(r.reason);
        return;
      }
      setCronEnabled(next);
      toast.success(next ? m.fflogsSync.toastCronOn : m.fflogsSync.toastCronOff);
    });
  };

  const onLinkLogs = () => {
    setLogsResult(null);
    startLinkLogs(async () => {
      // 結果をそのまま状態に入れるので、通信の失敗も同じ形 (件数 0) に直す。
      const r = await safeActionOr(linkFflogsReports(), (reason) => ({
        ok: false,
        reason,
        reportsScanned: 0,
        videosScanned: 0,
        matched: 0,
        sessionsScanned: 0,
        sessionsMatched: 0,
        nativeSessionsScanned: 0,
        nativeSessionsMatched: 0,
        details: [],
      }));
      setLogsResult(r);
      if (!r.ok) {
        toast.error(
          m.fflogsSync.toastLinkFailed(r.reason ?? m.fflogsSync.unknownReason),
        );
        return;
      }
      const bridged = r.manualLogsBridged ?? 0;
      const totalMatched = r.matched + r.sessionsMatched + bridged;
      toast.success(
        totalMatched > 0
          ? m.fflogsSync.toastLinked(r.matched, r.sessionsMatched) +
              (bridged > 0 ? m.fflogsSync.toastBridged(bridged) : "")
          : r.videosScanned === 0 && r.sessionsScanned === 0
            ? m.fflogsSync.toastNothingToLink
            : m.fflogsSync.toastNoMatch(
                r.reportsScanned,
                r.videosScanned,
                r.sessionsScanned,
              ),
      );
      // 連動完了直後 — session cookie は使われていれば server 側で
      // 自動削除されているはず。UI のステータスを再フェッチ。
      void safeRead(getFflogsSessionCookieStatus(), null).then((s) => {
        if (s) setCookieStatus(s);
      });
      router.refresh();
    });
  };

  const onDedupeLogs = async () => {
    // 2026-10-01 監査 U-16: 消した行は戻せないので確かめる。
    const ok = await confirm({
      title: m.legend.dedupeConfirmTitle,
      description: m.legend.dedupeConfirmDescription,
      confirmText: m.legend.dedupeConfirmButton,
      destructive: true,
    });
    if (!ok) return;
    setDedupeConflicts(null);
    startDedupeLogs(async () => {
      const r = await safeAction(dedupeSessionLogs());
      if (!r.ok) {
        toast.error(m.fflogsSync.toastDedupeFailed(r.reason));
        return;
      }
      const removed = r.duplicateRowsRemoved + r.videoConflictRowsRemoved;
      toast.success(
        removed > 0
          ? m.fflogsSync.toastDeduped(
              removed,
              r.duplicateRowsRemoved,
              r.videoConflictRowsRemoved,
            )
          : m.fflogsSync.toastNoDupes,
      );
      setDedupeConflicts(
        r.remainingConflicts.length > 0 ? r.remainingConflicts : null,
      );
      router.refresh();
    });
  };

  return (
    <CollapsibleSection
      id="fflogs-sync"
      icon={<BarChart3 className="h-3.5 w-3.5 text-amber-300" aria-hidden />}
      title={m.fflogsSync.title}
    >
      {canEdit && (
        <>
          {/* v1 表示名 (基本) — Public レポートを取得する最も簡単な
              方法。FFLOGS_API_KEY env var (v1 Public Key) のみ必要、
              ブラウザでの操作不要。 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2">
              <Label
                htmlFor="fflogs-username"
                className="text-xs text-foreground/80"
              >
                {m.fflogsSync.usernameLabel}
              </Label>
              <a
                href="https://www.fflogs.com/profile"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[12px] text-amber-300/85 underline decoration-dotted underline-offset-2 transition-colors hover:text-amber-300"
                title={m.fflogsSync.profileTitle}
              >
                <BarChart3 className="h-2.5 w-2.5" aria-hidden />
                fflogs.com/profile
              </a>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Input
                id="fflogs-username"
                value={fflogsUsername}
                onChange={(e) => setFflogsUsernameState(e.target.value)}
                placeholder={m.fflogsSync.usernamePlaceholder}
                // min-w only on sm+ so narrow phones (<640px) don't get
                // a 12rem-wide input forced into a tighter row layout.
                className="h-7 font-mono text-[12px] flex-1 sm:min-w-[12rem]"
                spellCheck={false}
                autoComplete="off"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  startSaveUsername(async () => {
                    const r = await safeAction(setFflogsUsernameAction(fflogsUsername));
                    if (!r.ok) {
                      toast.error(m.fflogsSync.toastUsernameFailed(r.reason));
                      return;
                    }
                    toast.success(m.fflogsSync.toastUsernameSaved);
                  });
                }}
                disabled={savingUsername}
                className="gap-1.5 text-[11px] tracking-normal"
              >
                <Save className="h-3 w-3" aria-hidden />
                {m.common.save}
              </Button>
            </div>
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              <strong>{m.fflogsSync.basicStrong}</strong>
              {m.fflogsSync.basicPart1}{" "}
              <code className="font-mono">FFLOGS_API_KEY</code>
              {" "}{m.fflogsSync.basicPart2}
              <strong>{m.fflogsSync.basicStrong2}</strong>
              {m.fflogsSync.basicPart3}{" "}
              <strong>{m.fflogsSync.basicStrong3}</strong>
              {m.fflogsSync.basicPart4}
            </p>
          </div>

          {/* v2 OAuth — オプション。Public 取得を v1 より厳密にする
              (owner filter を API 側で適用)。Private/Unlisted の追加
              取得には貢献しないが、html scrape との連携で userId 取得に
              使われる。 */}
          <details className="group/oauth flex flex-col gap-2">
            <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
              <div className="flex items-center justify-between gap-2 rounded-md border border-border/40 bg-secondary/15 px-3 py-2 hover:bg-secondary/25 transition-colors">
                <span className="flex items-center gap-1.5 text-[11px] tracking-normal text-muted-foreground">
                  <span className="text-[var(--neon-cyan)]/70 transition-transform group-open/oauth:rotate-90">
                    ▸
                  </span>
                  <Link2 className="h-3 w-3" aria-hidden />
                  {m.fflogsSync.oauthSummary}
                </span>
                {oauthStatus?.connected && (
                  <span className="inline-flex items-center gap-1 rounded-sm border border-emerald-400/45 bg-emerald-400/10 px-1.5 py-px text-[11px] tracking-normal text-emerald-200">
                    <span className="inline-block h-1 w-1 rounded-full bg-emerald-400 shadow-[0_0_6px_rgb(52_211_153)]" />
                    {m.fflogsSync.connected}
                  </span>
                )}
              </div>
            </summary>
            <div className="ml-2 flex flex-col gap-2 rounded-md border border-amber-400/35 bg-amber-400/5 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11px] tracking-normal text-amber-200/95">
                  <Link2 className="h-3 w-3" aria-hidden />
                  {m.fflogsSync.oauthTitle}
                </span>
                {oauthStatus?.connected && (
                  <span className="inline-flex items-center gap-1 rounded-sm border border-emerald-400/45 bg-emerald-400/10 px-1.5 py-px text-[11px] tracking-normal text-emerald-200">
                    <span className="inline-block h-1 w-1 rounded-full bg-emerald-400 shadow-[0_0_6px_rgb(52_211_153)]" />
                    {m.fflogsSync.connected}
                  </span>
                )}
              </div>
              {oauthStatus?.connected ? (
                <div className="flex flex-col gap-1.5">
                  <p className="text-[11px] text-foreground/85">
                    {oauthStatus.userName ? (
                      <>
                        <strong>{oauthStatus.userName}</strong>{" "}
                        {m.fflogsSync.connectedAsSuffix}
                      </>
                    ) : (
                      m.fflogsSync.connectedGeneric
                    )}
                  </p>
                  {oauthStatus.expiresAt && (
                    <p className="text-[12px] text-muted-foreground/70">
                      {m.fflogsSync.tokenExpiry(
                        // 2026-10-01 監査 U-13: 閲覧端末の TZ ではなくアプリの TZ で。
                        jstDateTimeString(new Date(oauthStatus.expiresAt)),
                      )}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      startDisconnect(async () => {
                        const r = await safeAction(disconnectFflogsOAuthAction());
                        if (!r.ok) {
                          toast.error(m.fflogsSync.toastDisconnectFailed(r.reason));
                          return;
                        }
                        setOauthStatus({
                          connected: false,
                          userName: null,
                          expiresAt: null,
                        });
                        toast.success(m.fflogsSync.toastDisconnected);
                      });
                    }}
                    disabled={disconnecting}
                    className="self-start inline-flex items-center gap-1.5 rounded-md border border-border/50 px-2.5 py-1.5 text-[11px] tracking-normal text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-rose-200 disabled:opacity-50"
                  >
                    <X className="h-3 w-3" aria-hidden />
                    {disconnecting
                      ? m.fflogsSync.disconnecting
                      : m.fflogsSync.disconnect}
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <p className="text-[11px] leading-relaxed text-foreground/85">
                    {m.fflogsSync.oauthDescription}
                  </p>
                  <a
                    href="/api/auth/fflogs/start"
                    className="self-start inline-flex items-center gap-1.5 rounded-md border border-amber-400/55 bg-amber-400/15 px-2.5 py-1.5 text-[11px] tracking-normal text-amber-100 transition-colors hover:border-amber-400/80 hover:bg-amber-400/25"
                  >
                    <Link2 className="h-3 w-3" aria-hidden />
                    {m.fflogsSync.oauthConnect}
                  </a>
                  <p className="text-[12px] leading-relaxed text-muted-foreground/80">
                    {m.fflogsSync.oauthEnvBefore}{" "}
                    <code className="font-mono">FFLOGS_OAUTH_CLIENT_ID</code>{" "}
                    {m.fflogsSync.oauthEnvAnd}{" "}
                    <code className="font-mono">FFLOGS_OAUTH_CLIENT_SECRET</code>{" "}
                    {m.fflogsSync.oauthEnvRequired}{" "}
                    <a
                      href="https://www.fflogs.com/api/clients/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[var(--neon-cyan)] underline decoration-dotted underline-offset-2 hover:text-[var(--neon-cyan)]/85"
                    >
                      fflogs.com/api/clients/
                    </a>
                    {" "}{m.fflogsSync.oauthEnvCreate}{" "}
                    <code className="font-mono">/api/auth/fflogs/callback</code>{" "}
                    {m.fflogsSync.oauthEnvRegister}
                  </p>
                </div>
              )}
            </div>
          </details>

          {/* レポートの自動発見 (L-4、2026-09-08 実機要望で通知節から移設)。
              OAuth / 表示名の直下に置く — どちらも
              `reports(userID: me.id)` という**同じクエリ**を叩く設定で、
              離して置くと「機能が被っている」に見える (実機の指摘)。
              差分は `./report-discovery.tsx` の docstring に書いてある。 */}
          <ReportDiscovery open={open} canEdit={canEdit} />

          {/* Session Cookie — オプション。Private/Unlisted を取得したい
              場合のみ使う。auto-delete でセキュリティリスクを最小化。 */}
          <details className="group/cookie flex flex-col gap-2">
            <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
              <div className="flex items-center justify-between gap-2 rounded-md border border-rose-400/40 bg-rose-500/5 px-3 py-2 hover:bg-rose-500/10 transition-colors">
                <span className="flex items-center gap-1.5 font-mono text-[11px] tracking-[0.22em] text-rose-200/95 uppercase">
                  <span className="text-rose-300/80 transition-transform group-open/cookie:rotate-90">
                    ▸
                  </span>
                  <BarChart3 className="h-3 w-3" aria-hidden />
                  {m.fflogsSync.cookieSummary}
                </span>
                {cookieStatus?.set && (
                  <span className="inline-flex items-center gap-1 rounded-sm border border-amber-400/45 bg-amber-400/10 px-1.5 py-px text-[11px] tracking-normal text-amber-200">
                    <span className="inline-block h-1 w-1 rounded-full bg-amber-400 shadow-[0_0_6px_rgb(251_191_36)]" />
                    {m.fflogsSync.cookieSet}
                  </span>
                )}
              </div>
            </summary>
            <div className="ml-2 flex flex-col gap-2 rounded-md border border-rose-400/30 bg-rose-500/5 px-3 py-2.5">
              <p className="text-[11px] leading-relaxed text-foreground/85">
                <strong>{m.fflogsSync.cookieDescStrong}</strong>
                {m.fflogsSync.cookieDescAfter}
              </p>
              <p className="text-[12px] leading-relaxed text-rose-200/85">
                <strong>{m.fflogsSync.cookieWarnStrong}</strong>
                {m.fflogsSync.cookieWarnPart1}
                <strong>{m.fflogsSync.cookieWarnStrong2}</strong>
                {m.fflogsSync.cookieWarnPart2}
              </p>
              <details className="text-[12px]">
                <summary className="cursor-pointer text-muted-foreground/85 hover:text-foreground/90">
                  {m.fflogsSync.cookieHowSummary}
                </summary>
                <ol className="mt-1 ml-3.5 flex list-decimal flex-col gap-0.5 text-muted-foreground leading-relaxed">
                  <li>
                    {m.fflogsSync.cookieStep1Before}
                    <strong>{m.fflogsSync.cookieStep1Strong}</strong>
                  </li>
                  <li>
                    {m.fflogsSync.cookieStep2Before}{" "}
                    <code className="font-mono">/user/reports-list/...</code>{" "}
                    {m.fflogsSync.cookieStep2After}
                  </li>
                  <li>
                    {m.fflogsSync.cookieStep3Before}{" "}
                    <strong>Network</strong>{" "}
                    {m.fflogsSync.cookieStep3After}
                  </li>
                  <li>
                    {m.fflogsSync.cookieStep4Before}{" "}
                    <strong>{m.fflogsSync.cookieStep4Strong}</strong>{" "}
                    {m.fflogsSync.cookieStep4After}
                  </li>
                  <li>
                    {m.fflogsSync.cookieStep5Before}{" "}
                    <strong>Headers</strong>{" "}
                    {m.fflogsSync.cookieStep5Mid1}{" "}
                    <strong>Request Headers</strong>{" "}
                    {m.fflogsSync.cookieStep5Mid2}{" "}
                    <code className="font-mono">Cookie:</code>{" "}
                    {m.fflogsSync.cookieStep5After}
                  </li>
                  <li>{m.fflogsSync.cookieStep6}</li>
                </ol>
                <p className="mt-1 ml-3.5 text-muted-foreground/75 leading-relaxed">
                  {m.fflogsSync.cookieNote1Before}{" "}
                  <strong>{m.fflogsSync.cookieNote1Strong}</strong>{" "}
                  {m.fflogsSync.cookieNote1After}
                  <br />
                  {m.fflogsSync.cookieNote2Before}{" "}
                  <code className="font-mono">name1=value1; name2=value2; ...</code>
                  {m.fflogsSync.cookieNote2After}
                </p>
              </details>
              <Input
                value={sessionCookieInput}
                onChange={(e) => setSessionCookieInput(e.target.value)}
                aria-label={m.fflogsSync.cookieSummary}
                placeholder={m.fflogsSync.cookiePlaceholder}
                type="password"
                className="font-mono text-[11px]"
                spellCheck={false}
                autoComplete="off"
              />
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    startSaveCookie(async () => {
                      const r = await safeAction(setFflogsSessionCookie(sessionCookieInput));
                      if (!r.ok) {
                        toast.error(m.fflogsSync.toastCookieSaveFailed(r.reason));
                        return;
                      }
                      toast.success(m.fflogsSync.toastCookieSaved);
                      setCookieStatus({ set: true });
                      setSessionCookieInput("");
                    });
                  }}
                  disabled={savingCookie || !sessionCookieInput.trim()}
                  className="gap-1.5 text-[11px] tracking-normal"
                >
                  <Save className="h-3 w-3" aria-hidden />
                  {m.fflogsSync.cookieSave}
                </Button>
                {cookieStatus?.set && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      startSaveCookie(async () => {
                        const r = await safeAction(setFflogsSessionCookie(""));
                        if (!r.ok) {
                          toast.error(
                            m.fflogsSync.toastCookieDeleteFailed(r.reason),
                          );
                          return;
                        }
                        toast.success(m.fflogsSync.toastCookieDeleted);
                        setCookieStatus({ set: false });
                      });
                    }}
                    disabled={savingCookie}
                    className="gap-1.5 text-[11px] tracking-normal text-muted-foreground"
                  >
                    <X className="h-3 w-3" aria-hidden />
                    {m.fflogsSync.cookieDeleteNow}
                  </Button>
                )}
              </div>
            </div>
          </details>

          {/* 日次自動連動 cron の ON/OFF — `app_settings.fflogs_cron_enabled`。
              native-discord-notify-section の toggle パターン踏襲。OFF でも
              下の手動「FFLogs と動画を連動」button は常時動作する。 */}
          <div className="flex items-center justify-between gap-2 rounded-md border border-border/30 bg-secondary/20 px-3 py-2">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs">{m.fflogsSync.cronLabel}</span>
              <span className="text-[12px] text-muted-foreground/80">
                {cronEnabled === null
                  ? m.common.loading
                  : cronEnabled
                    ? m.fflogsSync.cronOn
                    : m.fflogsSync.cronOff}
              </span>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={cronEnabled ?? true}
                disabled={!canEdit || cronEnabled === null || togglingCron}
                onChange={(e) => onToggleCron(e.target.checked)}
                className="h-4 w-4 cursor-pointer accent-[var(--neon-cyan)]"
              />
              <span className="font-mono text-[11px] tracking-[0.18em] text-muted-foreground uppercase">
                {(cronEnabled ?? true) ? "ON" : "OFF"}
              </span>
            </label>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onLinkLogs}
                disabled={
                  linkingLogs ||
                  (!oauthStatus?.connected && !fflogsUsername.trim())
                }
                className="gap-1.5 text-[11px] tracking-normal"
                title={
                  !oauthStatus?.connected && !fflogsUsername.trim()
                    ? m.fflogsSync.linkTitleNeedSource
                    : m.fflogsSync.linkTitle
                }
              >
                {linkingLogs ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Link2 className="h-3.5 w-3.5" aria-hidden />
                )}
                {linkingLogs ? m.fflogsSync.linking : m.fflogsSync.linkButton}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onDedupeLogs}
                disabled={dedupingLogs}
                className="gap-1.5 text-[11px] tracking-normal"
                title={m.fflogsSync.dedupeTitle}
              >
                {dedupingLogs ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <CopyMinus className="h-3.5 w-3.5" aria-hidden />
                )}
                {dedupingLogs ? m.fflogsSync.deduping : m.fflogsSync.dedupeButton}
              </Button>
            </div>
            {dedupeConflicts && dedupeConflicts.length > 0 && (
              <div className="flex flex-col gap-1 rounded-sm border border-amber-400/30 bg-amber-400/5 px-2.5 py-1.5 text-[11px] leading-relaxed">
                <p className="text-amber-200/90">
                  {m.fflogsSync.conflictsRemaining(dedupeConflicts.length)}
                </p>
                <ul className="ml-2 flex flex-col gap-0.5 text-[12px] text-muted-foreground">
                  {dedupeConflicts.slice(0, 5).map((c) => (
                    <li key={c.label} className="truncate" title={c.urls.join("\n")}>
                      {m.fflogsSync.conflictItem(c.label, c.urls.length)}
                    </li>
                  ))}
                  {dedupeConflicts.length > 5 && (
                    <li>{m.fflogsSync.conflictsMore(dedupeConflicts.length - 5)}</li>
                  )}
                </ul>
              </div>
            )}
            {logsResult && (
              <div className="relative flex flex-col gap-0.5 rounded-sm border border-border/40 bg-secondary/20 px-2.5 py-1.5 pr-7 text-[11px] leading-relaxed">
                <button
                  type="button"
                  onClick={() => setLogsResult(null)}
                  aria-label={m.fflogsSync.closeResultAria}
                  className="tap-target absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
                {logsResult.ok ? (
                  <>
                    <p>
                      {m.fflogsSync.resultVideos}{" "}
                      <strong>{logsResult.matched}</strong> /{" "}
                      {m.fflogsSync.resultSessions}{" "}
                      <strong>{logsResult.sessionsMatched}</strong>
                      {" "}
                      {m.fflogsSync.resultLinkedSuffix(logsResult.reportsScanned)}
                      {logsResult.reportsScanned >= 625 && (
                        <span
                          className="ml-1 inline-flex items-center gap-1 rounded-sm border border-amber-400/40 bg-amber-400/10 px-1 py-px text-[11px] tracking-[0.16em] text-amber-200/85 uppercase"
                          title={m.fflogsSync.limitReachedTitle}
                        >
                          {m.fflogsSync.limitReached}
                        </span>
                      )}
                    </p>
                    {(logsResult.manualLogsBridged ?? 0) > 0 && (
                      <p>
                        {m.fflogsSync.bridgedBefore}{" "}
                        <strong>{logsResult.manualLogsBridged}</strong>{" "}
                        {m.fflogsSync.bridgedAfter}
                      </p>
                    )}
                    <p className="text-[12px] text-muted-foreground/70">
                      {m.fflogsSync.candidates(
                        logsResult.videosScanned,
                        logsResult.sessionsScanned,
                      )}
                    </p>
                    {/* Diagnostics: when nothing matched, show the
                        date ranges so the user can spot a "different
                        time period" mismatch (e.g. their FFLogs
                        uploads are from 2024 but videos start 2025).
                        Also explains the 12-reports situation when
                        the API returns only one user's owned reports. */}
                    {logsResult.matched === 0 &&
                      logsResult.sessionsMatched === 0 &&
                      logsResult.reportsScanned > 0 && (
                        <div className="mt-2 flex flex-col gap-1 rounded-sm border border-amber-400/30 bg-amber-400/5 px-2 py-1.5">
                          <p className="text-[12px] text-amber-200/90">
                            {m.fflogsSync.noMatchTitle}
                          </p>
                          <ul className="ml-2 flex flex-col gap-0.5 text-[12px] text-muted-foreground">
                            {logsResult.queriedUsername && (
                              <li>
                                {m.fflogsSync.queriedUsername}{" "}
                                <strong className="text-foreground/90">
                                  {/* 「(取得ソース: v2-owned)」はサーバーの日本語 (2026-12-10 監査 RI-8) */}
                                  {sr(logsResult.queriedUsername)}
                                </strong>
                              </li>
                            )}
                            {logsResult.reportsDateRange && (
                              <li>
                                {m.fflogsSync.reportsRange}{" "}
                                {/* nowrap: 行頭「〜 2025-12-31」への分断防止。 */}
                                <strong className="whitespace-nowrap text-amber-200/80">
                                  {logsResult.reportsDateRange.earliest}
                                  {" 〜 "}
                                  {logsResult.reportsDateRange.latest}
                                </strong>
                              </li>
                            )}
                            {logsResult.videosDateRange && (
                              <li>
                                {m.fflogsSync.videosRange}{" "}
                                <span className="whitespace-nowrap text-foreground/85">
                                  {logsResult.videosDateRange.earliest}
                                  {" 〜 "}
                                  {logsResult.videosDateRange.latest}
                                </span>
                              </li>
                            )}
                            {logsResult.sessionsDateRange && (
                              <li>
                                {m.fflogsSync.sessionsRange}{" "}
                                <span className="whitespace-nowrap text-foreground/85">
                                  {logsResult.sessionsDateRange.earliest}
                                  {" 〜 "}
                                  {logsResult.sessionsDateRange.latest}
                                </span>
                              </li>
                            )}
                          </ul>
                          <div className="mt-1.5 flex flex-col gap-1 rounded-sm bg-secondary/30 px-2 py-1.5 text-[12px] leading-relaxed">
                            <p className="text-[12px] text-amber-200/90">
                              {m.fflogsSync.causeTitle}
                            </p>
                            <p className="text-muted-foreground leading-relaxed">
                              {m.fflogsSync.causePart1}{" "}
                              <strong>{m.fflogsSync.causeStrongPublic}</strong>{" "}
                              {m.fflogsSync.causePart2}{" "}
                              <strong>{m.fflogsSync.causeStrongPrivate}</strong> /{" "}
                              <strong>{m.fflogsSync.causeStrongUnlisted}</strong>{" "}
                              {m.fflogsSync.causePart3}
                              <strong>{m.fflogsSync.causeStrongOld}</strong>
                              {m.fflogsSync.causePart4}{" "}
                              <strong>{m.fflogsSync.causeStrongFix}</strong>
                              {m.fflogsSync.causePart5}
                            </p>
                            <p className="text-muted-foreground leading-relaxed mt-1">
                              {m.fflogsSync.remedyTitle}
                            </p>
                            <ol className="ml-3.5 flex list-decimal flex-col gap-1 text-muted-foreground">
                              <li>
                                <strong>{m.fflogsSync.remedy1Strong}</strong>
                                {" "}{m.fflogsSync.remedy1After}
                              </li>
                              <li>
                                <strong>{m.fflogsSync.remedy2Strong}</strong>
                                {" "}{m.fflogsSync.remedy2Mid}{" "}
                                <strong>{m.fflogsSync.remedy2Strong2}</strong>
                                {m.fflogsSync.remedy2After}
                              </li>
                              <li>
                                <strong>{m.fflogsSync.remedy3Strong}</strong>
                                {" "}{m.fflogsSync.remedy3After}
                              </li>
                            </ol>
                          </div>
                        </div>
                      )}
                    {/* Fetched report list — lets the user verify
                        which reports the API actually returned. If
                        they're old / unfamiliar / wrong group, the
                        username probably points to a stale account. */}
                    {logsResult.reportSamples &&
                      logsResult.reportSamples.length > 0 && (
                        <details className="mt-2 group/reports">
                          <summary className="cursor-pointer list-none text-[12px] text-muted-foreground/80 hover:text-foreground/90 [&::-webkit-details-marker]:hidden">
                            <span className="inline-flex items-center gap-1">
                              <span className="text-[var(--neon-cyan)]/70 transition-transform group-open/reports:rotate-90">
                                ▸
                              </span>
                              {m.fflogsSync.reportSamplesSummary(
                                logsResult.reportSamples.length,
                              )}
                            </span>
                          </summary>
                          <ul className="mt-1.5 ml-3.5 flex flex-col gap-0.5 font-mono text-[12px] text-muted-foreground">
                            {logsResult.reportSamples.map((r, i) => (
                              <li
                                key={i}
                                className="flex items-baseline gap-2 break-words"
                              >
                                <span className="shrink-0 tabular-nums text-amber-200/70">
                                  {r.date}
                                </span>
                                <a
                                  href={r.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="min-w-0 flex-1 truncate text-foreground/85 underline decoration-dotted underline-offset-2 hover:text-[var(--neon-cyan)]"
                                  title={r.title || m.fflogsSync.untitledReport}
                                >
                                  {r.title || m.fflogsSync.untitledReport}
                                </a>
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    {/* 詳細診断パネル — 各フェッチレイヤーの結果を
                        全部見せる。なぜ 0 件なのか切り分けに使う。
                        TODO #68: `next/dynamic({ ssr: false })` で別 chunk
                        化、開いた瞬間に fetch される true lazy load。
                        part10 (2026-05-02): root details を親側に持ち、
                        body のみ panel から render する controlled 構造。
                        diagOpen=true の時だけ mount = chunk fetch される。 */}
                    {logsResult.diag && (
                      <details
                        className="mt-2 group/diag"
                        onToggle={(e) =>
                          setDiagOpen(e.currentTarget.open)
                        }
                      >
                        <summary className="cursor-pointer list-none text-[12px] text-muted-foreground/80 hover:text-foreground/90 [&::-webkit-details-marker]:hidden">
                          <span className="inline-flex items-center gap-1">
                            <span className="text-amber-300/70 transition-transform group-open/diag:rotate-90">
                              ▸
                            </span>
                            {m.fflogsSync.diagSummary}
                          </span>
                        </summary>
                        {diagOpen && (
                          <FflogsDiagnosticsPanel
                            diag={logsResult.diag}
                            userTypeFields={logsResult.userTypeFields}
                          />
                        )}
                      </details>
                    )}
                    {logsResult.details.length > 0 && (
                      <ul className="mt-1 flex flex-col gap-0.5 font-mono text-[12px] text-muted-foreground">
                        {logsResult.details.slice(0, 8).map((d, i) => {
                          const dateMismatch =
                            d.videoDate &&
                            d.reportDate &&
                            !d.videoDate.startsWith(d.reportDate) &&
                            !d.reportDate.startsWith(d.videoDate.slice(0, 10));
                          return (
                            <li key={i} className="break-words">
                              <span
                                className={
                                  d.kind === "video"
                                    ? "text-amber-200/80"
                                    : "text-[var(--neon-cyan)]/80"
                                }
                              >
                                {d.kind === "video" ? "▶" : "📅"}
                              </span>{" "}
                              {d.videoDate && (
                                <span
                                  className={
                                    dateMismatch
                                      ? "text-rose-300"
                                      : "text-emerald-300/80"
                                  }
                                  title={
                                    dateMismatch
                                      ? m.fflogsSync.dateMismatchTitle
                                      : m.fflogsSync.dateMatchTitle
                                  }
                                >
                                  [{d.videoDate}
                                  {d.reportDate &&
                                    d.videoDate !== d.reportDate &&
                                    `→${d.reportDate}`}
                                  ]
                                </span>
                              )}{" "}
                              {d.label.slice(0, 40)}
                              {d.label.length > 40 ? "…" : ""}
                              {d.reportStartJst && (
                                <span className="ml-1 text-[12px] text-muted-foreground/80">
                                  {` · report=${d.reportStartJst} JST`}
                                </span>
                              )}
                            </li>
                          );
                        })}
                        {logsResult.details.length > 8 && (
                          <li className="text-muted-foreground/60">
                            {m.fflogsSync.detailsMore(logsResult.details.length - 8)}
                          </li>
                        )}
                      </ul>
                    )}
                  </>
                ) : (
                  <p className="text-rose-300">
                    {m.fflogsSync.errorPrefix(
                      sr(logsResult.reason ?? m.fflogsSync.unknownReason),
                    )}
                  </p>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </CollapsibleSection>
  );
}
