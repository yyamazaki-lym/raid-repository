/**
 * 軽減表の予習モード (2026-12-16、調査 第 5 回)。
 *
 * 動画タブの YouTube を軽減表のタブで再生し、シートの時刻 (戦闘開始からの秒)
 * に当たる軽減を目立たせる。国内の総合サイト (FFXIV Party Matching) の軽減表の
 * 「予習モード」にならった。純粋なロジックは `@/lib/mitigation-prep`。
 *
 * ## 何をするか
 *
 * - 折りたたみの枠 (既定は閉じる)。開くと動画を選び、埋め込みで再生する
 * - 戦闘開始の秒は「いまを戦闘開始に」と ±1 秒で合わせ、この端末にだけ覚える
 *   (DB は変えない。動画ごと)
 * - 枠の中に「いま / 次」と、時刻のある軽減の短い一覧を出す。一覧は**枠の中だけ**
 *   で送る (ページ全体は動かさない — 動画が画面の外へ逃げないように)。押すと
 *   動画がその時刻へ移る
 * - カードの一覧は、いまの時刻のカードを目立たせる (`useMitigationPrepSeconds`)
 *
 * ## プレーヤーとの通信
 *
 * `video-sync-panel.tsx` と同じ。IFrame Player API の script は CSP で止まるので
 * 読まず、`enablejsapi=1` の埋め込みへ postMessage を送る。handshake は応答が
 * 来るまで送り直し、来なければ「読めない」と出す。送信先は埋め込みの host 固定、
 * 受信は origin を完全一致で確かめる。
 */
"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown, Clapperboard, Crosshair, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/lib/i18n/client";
import {
  activeCardIndex,
  formatPrepClock,
  nextCardIndex,
  nudgeStart,
  parsePrepSetting,
  PREP_STORAGE_PREFIX,
  prepStartOf,
  serializePrepSetting,
  withPrepStart,
  withPrepVideo,
  type PrepSetting,
} from "@/lib/mitigation-prep";
import {
  isYoutubePlayerOrigin,
  parseYoutubePlayerTime,
  youtubeCommandMessage,
  youtubeListeningMessage,
  youtubeSyncEmbedUrl,
} from "@/lib/video-sync";

/** postMessage の送信先 (埋め込みの host)。`"*"` は使わない。 */
const PLAYER_TARGET_ORIGIN = "https://www.youtube-nocookie.com";
const HANDSHAKE_INTERVAL_MS = 700;
const HANDSHAKE_TRIES = 12;

/** 予習モードのいまの戦闘の秒 (枠が閉じている・未設定なら null)。 */
const MitigationPrepContext = createContext<number | null>(null);

/** カードの一覧から読む。予習モードの外では常に null。 */
export function useMitigationPrepSeconds(): number | null {
  return useContext(MitigationPrepContext);
}

export type PrepVideo = { id: string; title: string; videoId: string };
export type PrepTimelineItem = { rowIndex: number; seconds: number; heading: string };

function readStored(categoryId: string): PrepSetting | null {
  try {
    return parsePrepSetting(window.localStorage.getItem(PREP_STORAGE_PREFIX + categoryId));
  } catch {
    return null;
  }
}

function writeStored(categoryId: string, s: PrepSetting): void {
  try {
    window.localStorage.setItem(PREP_STORAGE_PREFIX + categoryId, serializePrepSetting(s));
  } catch {
    // 保存できない (プライベートモード等) ときは、開いている間だけ効く。
  }
}

export function MitigationPrep({
  categoryId,
  videos,
  timeline,
  children,
}: {
  categoryId: string;
  /** 動画タブの YouTube 動画 (YouTube でないものは呼び出し側で外す)。 */
  videos: PrepVideo[];
  /** 時刻のあるカード (秒の昇順)。 */
  timeline: PrepTimelineItem[];
  children: ReactNode;
}) {
  const m = useMessages();
  const t = m.mitigationPrep;
  const [open, setOpen] = useState(false);
  const [setting, setSetting] = useState<PrepSetting | null>(null);
  /** プレーヤーから受け取った最新の再生位置。null = まだ一度も来ていない。 */
  const [playerSeconds, setPlayerSeconds] = useState<number | null>(null);
  const [giveUp, setGiveUp] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const listRef = useRef<HTMLOListElement | null>(null);
  const gotTimeRef = useRef(false);

  // 覚えた動画が動画タブから消えていたら先頭の動画に倒す。
  const videoId =
    setting && videos.some((v) => v.videoId === setting.videoId)
      ? setting.videoId
      : (videos[0]?.videoId ?? null);
  const startSeconds = prepStartOf(setting, videoId);

  // プレーヤーが作り直されるとき (開閉・動画の差し替え) に読み取り状態を戻す
  // (`video-sync-panel.tsx` と同じ、レンダー中に前回値と比べる形)。
  const playerKey = open ? videoId : null;
  const [syncedFor, setSyncedFor] = useState(playerKey);
  if (syncedFor !== playerKey) {
    setSyncedFor(playerKey);
    setPlayerSeconds(null);
    setGiveUp(false);
  }

  useEffect(() => {
    if (!open || !videoId) return;
    const onMessage = (e: MessageEvent) => {
      if (!isYoutubePlayerOrigin(e.origin)) return;
      const sec = parseYoutubePlayerTime(e.data);
      if (sec === null) return;
      gotTimeRef.current = true;
      setPlayerSeconds(sec);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [open, videoId]);

  useEffect(() => {
    if (!open || !videoId) return;
    gotTimeRef.current = false;
    let tries = 0;
    const send = () => {
      frameRef.current?.contentWindow?.postMessage(
        youtubeListeningMessage(),
        PLAYER_TARGET_ORIGIN,
      );
    };
    send();
    const timer = window.setInterval(() => {
      if (gotTimeRef.current) {
        window.clearInterval(timer);
        return;
      }
      tries += 1;
      if (tries > HANDSHAKE_TRIES) {
        window.clearInterval(timer);
        setGiveUp(true);
        return;
      }
      send();
    }, HANDSHAKE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [open, videoId]);

  const fightSeconds =
    open && startSeconds !== null && playerSeconds !== null
      ? playerSeconds - startSeconds
      : null;
  const activeIdx = useMemo(
    () => (fightSeconds === null ? null : activeCardIndex(timeline, fightSeconds)),
    [timeline, fightSeconds],
  );
  const nextIdx = useMemo(
    () => (fightSeconds === null ? null : nextCardIndex(timeline, fightSeconds)),
    [timeline, fightSeconds],
  );

  // 枠の中の一覧だけを送る (scrollTop を動かす。scrollIntoView はページ全体も
  // 動かすので使わない)。
  useEffect(() => {
    const list = listRef.current;
    if (!list || activeIdx === null) return;
    const item = list.children[activeIdx] as HTMLElement | undefined;
    if (!item) return;
    // 一覧は `relative` なので、`offsetTop` は一覧の頭からの位置 (一覧自身の
    // `offsetTop` を引くと、その分だけ手前と読んで送られなかった。2026-12-23)。
    const top = item.offsetTop;
    if (top < list.scrollTop || top + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = Math.max(0, top - 4);
    }
  }, [activeIdx]);

  // 動画も時刻のあるカードも無ければ、枠ごと出さない (今までの画面のまま)。
  if (videos.length === 0 || timeline.length === 0) return <>{children}</>;

  const origin = typeof window === "undefined" ? "" : window.location.origin;

  const update = (next: PrepSetting) => {
    setSetting(next);
    writeStored(categoryId, next);
  };

  const toggle = () => {
    if (!open && setting === null) {
      const stored = readStored(categoryId);
      if (stored) setSetting(stored);
    }
    setOpen((v) => !v);
  };

  // 別のタブで合わせた分を消さないよう、書く直前に読み直した設定へ足す。
  const latest = () => readStored(categoryId) ?? setting;

  const pickVideo = (id: string) => update(withPrepVideo(latest(), id));

  const setStartNow = () => {
    if (!videoId || playerSeconds === null) return;
    update(withPrepStart(latest(), videoId, nudgeStart(playerSeconds, 0)));
  };

  const nudge = (delta: number) => {
    if (!videoId || startSeconds === null) return;
    update(withPrepStart(latest(), videoId, nudgeStart(startSeconds, delta)));
  };

  const seekTo = (seconds: number) => {
    if (startSeconds === null) return;
    frameRef.current?.contentWindow?.postMessage(
      youtubeCommandMessage("seekTo", [Math.max(0, Math.floor(startSeconds + seconds)), true]),
      PLAYER_TARGET_ORIGIN,
    );
  };

  const now = activeIdx !== null ? timeline[activeIdx] : null;
  const next = nextIdx !== null ? timeline[nextIdx] : null;

  return (
    <MitigationPrepContext.Provider value={fightSeconds}>
      <section className="rounded-md border border-border/40 bg-secondary/15">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[12px] text-foreground/90 transition-colors hover:text-foreground"
        >
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "" : "-rotate-90"}`}
            aria-hidden
          />
          <Clapperboard className="h-3.5 w-3.5 shrink-0 text-[var(--neon-cyan)]" aria-hidden />
          <span className="min-w-0">{t.toggle}</span>
        </button>
        {open && videoId && (
          <div className="flex flex-col gap-2 border-t border-border/30 px-3 py-2">
            <p className="text-[11px] leading-relaxed text-muted-foreground">{t.intro}</p>
            {videos.length > 1 && (
              <label className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
                <span className="shrink-0">{t.videoLabel}</span>
                <select
                  value={videoId}
                  onChange={(e) => pickVideo(e.target.value)}
                  className="h-7 min-w-0 flex-1 truncate rounded-sm border border-border/50 bg-background/60 px-1 text-[12px] text-foreground"
                >
                  {videos.map((v) => (
                    <option key={v.id} value={v.videoId}>
                      {v.title || v.videoId}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="flex flex-col gap-2 lg:flex-row lg:items-start">
              {origin !== "" && (
                <div className="w-full max-w-xl shrink-0 lg:w-[26rem]">
                  <div className="relative aspect-video w-full overflow-hidden rounded-sm bg-black">
                    <iframe
                      ref={frameRef}
                      src={youtubeSyncEmbedUrl(videoId, origin)}
                      title={t.toggle}
                      allow="autoplay; encrypted-media; picture-in-picture"
                      referrerPolicy="strict-origin-when-cross-origin"
                      className="absolute inset-0 h-full w-full"
                    />
                  </div>
                </div>
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[12px] tabular-nums text-foreground/90">
                    {fightSeconds !== null
                      ? t.fight(formatPrepClock(fightSeconds))
                      : startSeconds === null
                        ? t.notSet
                        : playerSeconds === null
                          ? giveUp
                            ? t.noPlayer
                            : t.waiting
                          : t.notSet}
                  </span>
                  <div className="ml-auto flex items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      onClick={setStartNow}
                      disabled={playerSeconds === null}
                      title={t.setStartTitle}
                      className="text-[11px]"
                    >
                      <Crosshair className="h-3 w-3" aria-hidden />
                      {t.setStart}
                    </Button>
                    {([-1, 1] as const).map((d) => (
                      <Button
                        key={d}
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => nudge(d)}
                        disabled={startSeconds === null}
                        aria-label={t.nudgeAria(d)}
                        title={t.nudgeAria(d)}
                        className="px-2 text-[11px] tabular-nums"
                      >
                        {d < 0 ? (
                          <Minus className="h-3 w-3" aria-hidden />
                        ) : (
                          <Plus className="h-3 w-3" aria-hidden />
                        )}
                        {t.nudge(d).replace(/^[+-]/, "")}
                      </Button>
                    ))}
                  </div>
                </div>
                {playerSeconds === null && giveUp && startSeconds === null && (
                  <p className="text-[11px] text-muted-foreground">{t.noPlayer}</p>
                )}
                {fightSeconds !== null && (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[12px]">
                    <dt className="text-muted-foreground">{t.now}</dt>
                    <dd className="min-w-0 truncate text-foreground" title={now?.heading}>
                      {now ? now.heading : "—"}
                    </dd>
                    <dt className="text-muted-foreground">{t.next}</dt>
                    {/* 見出しだけを切り、秒読みは常に出す (幅の狭い画面で
                        長い見出しに押されて秒読みが消えていた)。 */}
                    <dd className="flex min-w-0 items-baseline gap-1.5 text-muted-foreground">
                      {next ? (
                        <>
                          <span className="min-w-0 truncate" title={next.heading}>
                            {next.heading}
                          </span>
                          <span className="shrink-0 font-mono tabular-nums text-[var(--neon-cyan)]">
                            {t.inSeconds(Math.max(0, Math.ceil(next.seconds - fightSeconds)))}
                          </span>
                        </>
                      ) : (
                        "—"
                      )}
                    </dd>
                  </dl>
                )}
                <ol
                  ref={listRef}
                  aria-label={t.listAria}
                  className="relative max-h-48 overflow-y-auto rounded-sm border border-border/30 bg-background/30"
                >
                  {timeline.map((item, i) => {
                    const active = i === activeIdx;
                    return (
                      <li key={item.rowIndex}>
                        <button
                          type="button"
                          onClick={() => seekTo(item.seconds)}
                          disabled={startSeconds === null}
                          aria-current={active ? "true" : undefined}
                          title={t.seekTitle(formatPrepClock(item.seconds))}
                          className={
                            "flex w-full items-baseline gap-2 px-2 py-0.5 text-left text-[12px] transition-colors disabled:cursor-default " +
                            (active
                              ? "bg-[var(--neon-cyan)]/15 text-[var(--neon-cyan)]"
                              : "text-foreground/85 hover:bg-secondary/40")
                          }
                        >
                          <span className="w-12 shrink-0 text-right font-mono tabular-nums text-muted-foreground">
                            {formatPrepClock(item.seconds)}
                          </span>
                          <span className="min-w-0 truncate">{item.heading}</span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </div>
            </div>
          </div>
        )}
      </section>
      {children}
    </MitigationPrepContext.Provider>
  );
}
