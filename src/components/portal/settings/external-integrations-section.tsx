"use client";

import { useEffect, useState, useTransition } from "react";
import { Copy, KeyRound, Plug, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { APP_UTC_OFFSET_ISO } from "@/lib/app-timezone";
import { jstDateTimeString } from "@/lib/jst-date";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useConfirm } from "@/components/portal/confirm-dialog";
import { useMessages } from "@/lib/i18n/client";
import { AnalysisMemoApprovalSetting } from "./analysis-memo-approval";
import { CollapsibleSection, SectionBadge } from "./collapsible-section";

/**
 * 外部連携 (API キーの管理)。admin のみ。
 *
 * Muse 専用ではなく、外部サービス全般が同じキー方式
 * (`Authorization: Bearer <key>`) で REST (`/api/v1/*`) / MCP
 * (`/api/mcp`) へ接続するための入口。発行・一覧・失効は既存の
 * admin 専用 API (`/api/admin/api-keys`) をそのまま使う。
 *
 * - 平文キーは発行直後の応答でのみ受け取り、この節の state にだけ
 *   置く。閉じたら捨てる。一覧 API は平文・ハッシュを含まない。
 * - 非 admin には節ごと出さない (`canEdit` は admin 判定)。サーバー側も
 *   `assertAdminResult()` で弾くので、表示制御は二重防御の片側。
 */

const SCOPES = [
  "read:practice",
  "read:schedule",
  "read:mitigation",
  "read:loot",
  "read:videos",
  "read:docs",
  "write:memo",
  "write:videos",
  "write:analysis",
] as const;
type Scope = (typeof SCOPES)[number];

type ApiKeyRow = {
  id: string;
  owner_discord_id: string;
  /** 作った人のサーバーでの表示名 (キーがまだ使われていなければ null)。 */
  owner_name: string | null;
  /** 作った人が管理者でなくなり、今は断っているキー。 */
  owner_stopped: boolean;
  is_mine: boolean;
  label: string;
  key_prefix: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
};

async function adminApi<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as
    | { data?: T; error?: { message?: string } }
    | null;
  if (!res.ok || json?.data === undefined) {
    throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
  }
  return json.data;
}

export function ExternalIntegrationsSection({
  open,
  canEdit,
}: {
  open: boolean;
  canEdit: boolean;
}) {
  const m = useMessages();
  const t = m.externalIntegrations;
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<Record<Scope, boolean>>({
    "read:practice": true,
    "read:schedule": true,
    "read:mitigation": true,
    "read:loot": true,
    "read:videos": true,
    "read:docs": true,
    // 書き込みは既定 OFF。明示的に選んだキーだけが持つ。
    "write:memo": false,
    "write:videos": false,
    "write:analysis": false,
  });
  const [expiry, setExpiry] = useState("");
  // 発行直後の平文。ここにだけ置き、閉じたら捨てる (再表示不可)。
  const [issuedKey, setIssuedKey] = useState<string | null>(null);
  // 期限切れ判定の基準時刻。描画のたびに変わらないよう mount 時に固定する。
  const [now] = useState(() => Date.now());

  useEffect(() => {
    if (!open || !canEdit || loaded) return;
    let cancelled = false;
    void adminApi<ApiKeyRow[]>("GET", "/api/admin/api-keys")
      .then((rows) => {
        if (cancelled) return;
        setLoaded(true);
        setLoadFailed(false);
        setKeys(rows);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setLoaded(true);
        setLoadFailed(true);
        toast.error(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [open, canEdit, loaded]);

  if (!canEdit) return null;

  const fmt = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : jstDateTimeString(d);
  };
  const statusOf = (k: ApiKeyRow) =>
    k.revoked_at
      ? t.statusRevoked
      : k.expires_at && new Date(k.expires_at).getTime() <= now
        ? t.statusExpired
        : k.owner_stopped
          ? t.statusOwnerStopped
          : t.statusActive;
  const activeCount = keys.filter((k) => statusOf(k) === t.statusActive).length;
  // もう使えないキー (失効・期限切れ) は、使えるキーに混ぜずに下の別枠へ。「停止中」は、
  // 作った人が管理者に戻ればまた使えて、失効の操作も要るので、上の一覧に残す。
  const isEnded = (k: ApiKeyRow) => [t.statusRevoked, t.statusExpired].includes(statusOf(k));
  const currentKeys = keys.filter((k) => !isEnded(k));
  const endedKeys = keys.filter(isEnded);
  // 分析メモを書く AI は 1 つにする (どれが主か分からなくなる)。止めはせず、知らせる。
  const analysisKeyExists = keys.some(
    (k) => statusOf(k) === t.statusActive && k.scopes.includes("write:analysis"),
  );

  const scopeLabel = (scope: Scope) =>
    scope === "read:practice"
      ? t.scopePractice
      : scope === "read:schedule"
        ? t.scopeSchedule
        : scope === "read:mitigation"
          ? t.scopeMitigation
          : scope === "read:loot"
            ? t.scopeLoot
            : scope === "read:videos"
              ? t.scopeVideos
              : scope === "read:docs"
                ? t.scopeDocs
                : scope === "write:memo"
                  ? t.scopeWriteMemo
                  : scope === "write:videos"
                    ? t.scopeWriteVideos
                    : t.scopeWriteAnalysis;

  const reload = () => {
    setLoadFailed(false);
    setLoaded(false);
  };

  const onIssue = () => {
    const chosen = SCOPES.filter((s) => scopes[s]);
    if (chosen.length === 0) {
      toast.error(t.scopeRequired);
      return;
    }
    startTransition(async () => {
      try {
        const issued = await adminApi<{ apiKey: string }>(
          "POST",
          "/api/admin/api-keys",
          {
            label: label.trim(),
            scopes: chosen,
            // 指定日の終わり (アプリの TZ) まで有効にする。オフセットは
            // app-timezone.ts の定数から (check-app-timezone.mjs が直書きを止める)。
            expiresAt: expiry ? `${expiry}T23:59:59${APP_UTC_OFFSET_ISO}` : null,
          },
        );
        setIssuedKey(issued.apiKey);
        setLabel("");
        setExpiry("");
        toast.success(t.toastIssued);
        reload();
      } catch (e) {
        toast.error(t.toastIssueFailed(e instanceof Error ? e.message : String(e)));
      }
    });
  };

  const onCopyIssued = async () => {
    if (!issuedKey) return;
    try {
      await navigator.clipboard.writeText(issuedKey);
      toast.success(t.toastCopied);
    } catch {
      toast.error(t.toastCopyFailed);
    }
  };

  const onRevoke = async (k: ApiKeyRow) => {
    if (
      !(await confirm({
        title: t.revokeConfirmTitle,
        description: t.revokeConfirmDescription(
          k.label || t.labelFallback,
          k.key_prefix,
        ),
        confirmText: t.revokeConfirmButton,
        destructive: true,
      }))
    )
      return;
    startTransition(async () => {
      try {
        const { revoked } = await adminApi<{ revoked: boolean }>(
          "DELETE",
          `/api/admin/api-keys?id=${encodeURIComponent(k.id)}`,
        );
        // 漏れたキーを止める操作なので、止まったと確かめられたときだけ成功と出す。
        if (revoked !== true) throw new Error(t.revokeNotConfirmed);
        toast.success(t.toastRevoked);
        reload();
      } catch (e) {
        toast.error(t.toastRevokeFailed(e instanceof Error ? e.message : String(e)));
      }
    });
  };

  const renderKey = (k: ApiKeyRow) => {
    const status = statusOf(k);
    return (
      <li
        key={k.id}
        className="flex flex-col gap-1 rounded-md border border-border/40 bg-secondary/15 px-3 py-2"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="text-[12px] font-medium text-foreground/90">
            {k.label || t.labelFallback}
            <span className="ml-2 font-mono text-[11px] text-muted-foreground">
              {k.key_prefix}…
            </span>
          </span>
          <span
            className={
              status === t.statusActive
                ? "text-[11px] text-emerald-300"
                : status === t.statusOwnerStopped
                  ? "text-[11px] text-amber-200/90"
                  : "text-[11px] text-muted-foreground"
            }
          >
            {status}
          </span>
        </div>
        <span className="font-mono text-[11px] break-all text-muted-foreground">
          {k.scopes.join(" · ")}
        </span>
        <span className="text-[11px] leading-relaxed text-muted-foreground/85">
          {t.owner(
            k.is_mine ? t.ownerSelf : (k.owner_name ?? t.ownerIdOnly(k.owner_discord_id)),
          )}{" "}
          / {t.createdAt(fmt(k.created_at))} /{" "}
          {k.last_used_at ? t.lastUsedAt(fmt(k.last_used_at)) : t.lastUsedNever} /{" "}
          {k.expires_at ? t.expiresAt(fmt(k.expires_at)) : t.expiresNever}
        </span>
        {status === t.statusActive || status === t.statusOwnerStopped ? (
          <div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => void onRevoke(k)}
              className="gap-1.5 text-[11px] tracking-normal"
            >
              <Trash2 className="h-3 w-3" aria-hidden />
              {t.revoke}
            </Button>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <CollapsibleSection
      id="external-integrations"
      icon={<Plug className="h-3.5 w-3.5 text-[var(--neon-cyan)]" aria-hidden />}
      title={t.title}
      badge={
        <SectionBadge state={!loaded ? "loading" : activeCount > 0 ? "on" : "off"}>
          {!loaded ? "…" : activeCount > 0 ? t.badgeCount(activeCount) : t.badgeEmpty}
        </SectionBadge>
      }
    >
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t.description}</p>

      {loadFailed ? (
        <div className="flex flex-col gap-2 rounded-md border border-rose-400/40 bg-rose-400/5 px-3 py-2">
          <p className="text-[12px] leading-relaxed text-rose-100/90">{t.loadFailed}</p>
          <div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={reload}
              className="gap-1.5 text-[11px] tracking-normal"
            >
              <RefreshCw className="h-3 w-3" aria-hidden />
              {t.reload}
            </Button>
          </div>
        </div>
      ) : null}

      {issuedKey ? (
        <div className="flex flex-col gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <p className="flex items-center gap-1.5 text-[12px] font-medium text-amber-100">
            <KeyRound className="h-3.5 w-3.5" aria-hidden />
            {t.issuedTitle}
          </p>
          <code className="rounded-sm bg-background/60 px-2 py-1.5 font-mono text-[12px] break-all text-foreground select-all">
            {issuedKey}
          </code>
          <p className="text-[11px] leading-relaxed text-amber-200/90">{t.issuedWarning}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void onCopyIssued()}
              className="gap-1.5 text-[11px] tracking-normal"
            >
              <Copy className="h-3 w-3" aria-hidden />
              {t.copy}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setIssuedKey(null)}
              className="text-[11px] tracking-normal"
            >
              {t.dismissIssued}
            </Button>
          </div>
        </div>
      ) : null}

      {loaded && !loadFailed && currentKeys.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">{t.empty}</p>
      ) : null}

      {currentKeys.length > 0 ? (
        <ul className="flex flex-col gap-1.5">{currentKeys.map(renderKey)}</ul>
      ) : null}

      {endedKeys.length > 0 ? (
        <details className="group/endedkeys my-1.5">
          <summary className="cursor-pointer list-none text-[12px] text-muted-foreground/80 hover:text-foreground/90 [&::-webkit-details-marker]:hidden">
            <span className="inline-flex items-center gap-1">
              <span
                aria-hidden
                className="text-[var(--neon-cyan)]/70 transition-transform group-open/endedkeys:rotate-90"
              >
                ▸
              </span>
              {t.endedTitle(endedKeys.length)}
            </span>
          </summary>
          <div className="mt-1.5 flex flex-col gap-1.5">
            <p className="text-[11px] leading-relaxed text-muted-foreground">{t.endedHint}</p>
            <ul className="flex flex-col gap-1.5">{endedKeys.map(renderKey)}</ul>
          </div>
        </details>
      ) : null}

      <AnalysisMemoApprovalSetting open={open} />

      <div className="flex flex-col gap-2 rounded-md border border-border/40 bg-secondary/10 px-3 py-2">
        <p className="text-[12px] font-medium text-foreground/90">{t.issueTitle}</p>
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          {t.labelField}
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t.labelPlaceholder}
            maxLength={100}
            disabled={pending}
            className="text-[12px]"
          />
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-[11px] text-muted-foreground">{t.scopesField}</legend>
          {SCOPES.map((scope) => (
            <label
              key={scope}
              className="flex cursor-pointer items-center gap-2 text-[12px] text-foreground/85"
            >
              <input
                type="checkbox"
                className="h-4 w-4 shrink-0 accent-[var(--neon-cyan)]"
                checked={scopes[scope]}
                disabled={pending}
                onChange={(e) =>
                  setScopes((prev) => ({ ...prev, [scope]: e.target.checked }))
                }
                aria-label={scopeLabel(scope)}
              />
              {scopeLabel(scope)}
            </label>
          ))}
          {scopes["write:memo"] ? (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-200/90">
              {t.scopeWriteMemoWarning}
            </p>
          ) : null}
          {scopes["write:videos"] ? (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-200/90">
              {t.scopeWriteVideosWarning}
            </p>
          ) : null}
          {scopes["write:analysis"] ? (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-200/90">
              {t.scopeWriteAnalysisWarning}
              {analysisKeyExists ? (
                <span className="mt-1 block font-medium text-amber-100">
                  {t.scopeWriteAnalysisTaken}
                </span>
              ) : null}
            </p>
          ) : null}
        </fieldset>
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          {t.expiryField}
          <Input
            type="date"
            value={expiry}
            onChange={(e) => setExpiry(e.target.value)}
            disabled={pending}
            className="text-[12px]"
          />
          <span className="text-[11px] text-muted-foreground/85">{t.expiryHint}</span>
        </label>
        <div>
          <Button
            type="button"
            size="sm"
            disabled={pending || !loaded}
            onClick={onIssue}
            className="gap-1.5 text-[11px] tracking-normal"
          >
            <KeyRound className="h-3 w-3" aria-hidden />
            {t.issue}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-[12px] font-medium text-foreground/90">{t.howToTitle}</p>
        <p className="text-[11px] leading-relaxed text-muted-foreground">{t.howToRest}</p>
        <p className="text-[11px] leading-relaxed text-muted-foreground">{t.howToMcp}</p>
        <p className="text-[11px] leading-relaxed text-muted-foreground">{t.howToDocs}</p>
      </div>
    </CollapsibleSection>
  );
}
