"use client";

import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { RefreshCw, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ShellLoader } from "@/components/ui/shell-loader";
import { useIsMobile } from "@/components/ui/use-mobile";
import { useBoardSyncStatus, useOperations } from "@/lib/contexts/operations-context";
import { wsClient } from "@/lib/websocket-client";
import { getRestReachable, onRestReachableChange } from "@/lib/api-client";
import { useClaimConnectionLost } from "@/lib/hooks/use-connection-lost";
import { isLiveConfirmed, shouldShowConnectionNotice } from "@/lib/stale-data";
import { getIntlLocale } from "@/lib/date-locale";
import { formatTime } from "@/lib/format-time";
import { cn } from "@/lib/utils";

/**
 * «Verbindung verloren», said in the page's own head (owner, 22.12.2026): the head turns amber
 * (`data-page-head`, globals.css) and names the time of the last confirmed board, with the action
 * beside it. It was a band above every page, which pushed the whole page down when it came and up
 * again when it went – the card under the finger with it. In the head nothing moves.
 *
 * It warns when realtime updates have been silent for long enough that the data on screen may be
 * out of date: the WebSocket is not connected AND the last successful operations load is older
 * than the threshold, or REST is unreachable, or a board load failed (`shouldShowConnectionNotice`).
 * Polling goes on in the background while it shows.
 *
 * The action is «Neu verbinden» because socket.io gives up permanently after its reconnect budget
 * and latches the status at 'error'. Without an action here the only route back to realtime was a
 * page reload, which nothing on screen suggested.
 *
 * One look, four facts – the text never claims a lost connection that is not one:
 *  - the socket is down, or REST does not answer: «Verbindung verloren»;
 *  - a board LOAD failed: «Aktualisierung fehlgeschlagen». It covers a dead network AND a server
 *    that answered 500;
 *  - the board never loaded at all: «Einsätze konnten nicht geladen werden». On the board itself
 *    the notice stands back, `BoardLoadErrorPanel` says it bigger and with its own retry;
 *  - the socket is back, but no load got through since: «Verbindung steht wieder».
 *
 * The board's confirmed time has SECONDS – «Stand 09:55:12» – rather than «vor 2 Minuten»: it is
 * compared with the wall clock and with what another screen shows, and read out on the radio. While
 * the device is offline a narrow bar says «Offline · Stand 09:55» instead; the seconds are one tap away.
 *
 * While it shows, it is the ONE voice of the outage (`useOutageVoice`): no «Server nicht
 * erreichbar» toast says it a second time (UX-DESKTOP-11). A read that fails for a reason of its
 * own still says so – unless the board never loaded, where every read fails for the same one.
 */
export interface ConnectionState {
  /** «Verbindung verloren» */
  title: string;
  /** What follows from it, where the head has the room; always behind a tap on the notice. */
  detail?: string;
  /** hh:mm:ss of the last confirmed board; null when there never was one. */
  confirmedAt: string | null;
  /** «Offline · Stand 09:55» for a bar without room for the title; only while there is no connection. */
  short?: string;
  /** Nothing of this Ereignis is on screen: every read fails for the same reason. */
  neverLoaded?: boolean;
  action: string;
}

const getWsStatus = () => wsClient.getStatus();
const onWsStatusChange = (listener: () => void) => wsClient.onStatusChange(listener);

/** What the notice says right now, or null while the board is confirmed. */
export function useConnectionState(): (ConnectionState & { reconnect: () => Promise<void> }) | null {
  const t = useTranslations("common.connectionNotice");
  const tLoad = useTranslations("common.boardLoadError");
  const pathname = usePathname();
  const { refreshOperations, boardNeverLoaded } = useOperations();
  const { lastSyncAt, loadError, liveSince } = useBoardSyncStatus();
  const wsStatus = useSyncExternalStore(onWsStatusChange, getWsStatus, getWsStatus);
  const restReachable = useSyncExternalStore(onRestReachableChange, getRestReachable, getRestReachable);
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const intervalId = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(intervalId);
  }, []);

  if (!shouldShowConnectionNotice({ wsStatus, lastSyncAt, now, restReachable, loadFailed: loadError !== null, liveSince })) return null;

  const reconnect = async () => {
    wsClient.reconnect();
    // Pull fresh data straight away rather than making the operator wait on the socket
    // handshake – the board being stale is the actual complaint.
    await refreshOperations();
  };
  const confirmedAt = lastSyncAt ? formatConfirmedTime(lastSyncAt) : null;
  // The non-breaking spaces keep «Stand 09:55» together where the line wraps after «Offline ·».
  const offlineShort = [t("offline"), lastSyncAt && t("confirmedAt", { time: formatTime(lastSyncAt, getIntlLocale()) }).replaceAll(" ", "\u00a0")]
    .filter(Boolean)
    .join("\u00a0· ");
  if (boardNeverLoaded) {
    return pathname === "/" ? null : { title: tLoad("title"), confirmedAt, neverLoaded: true, action: t("reload"), reconnect };
  }
  if (loadError !== null) {
    // A server that answers with a fault is not «offline».
    const short = restReachable ? undefined : offlineShort;
    return { title: t("loadFailed"), detail: t("showsLastLoaded"), confirmedAt, short, action: t("reload"), reconnect };
  }
  // The socket is up again but no load has got through since: the connection is not what is
  // missing, the confirmation is.
  if (wsStatus === "connected" && restReachable && !isLiveConfirmed({ wsStatus, lastSyncAt, liveSince })) {
    return { title: t("connectionBack"), detail: t("notConfirmed"), confirmedAt, action: t("reconnect"), reconnect };
  }
  return { title: t("connectionLost"), detail: t("maybeOutdated"), confirmedAt, short: offlineShort, action: t("reconnect"), reconnect };
}

/** The notice of a page head. It takes the room the head leaves free and shows as much as fits:
 *  «Stand» and the button on a phone, the whole sentence on a wide desk. */
export function ConnectionNotice(props: { compact?: boolean; icon?: boolean; className?: string }) {
  const state = useConnectionState();
  return <ConnectionNoticeView state={state} onAction={state?.reconnect} {...props} />;
}

/** A clock whose place the notice takes while it shows (`compact`), for a bar that has one: board,
 *  Lagekarte, wall. The clock keeps its room, so nothing beside it moves; the notice fits in it because
 *  its time stands on two lines. Where the bar hides its clock (the wall on a phone), the notice stands
 *  beside the rest. */
export function ClockSlot({ clock, children }: { clock: ReactNode; children: ReactNode }) {
  return (
    <div className="group/clock relative flex items-center">
      <div className="group-has-data-notice/clock:invisible">{clock}</div>
      <div className="flex items-center sm:absolute sm:inset-y-0 sm:right-0">{children}</div>
    </div>
  );
}

/**
 * The notice itself, or nothing while `state` is null – only the line a screen reader watches stays,
 * or it would never hear the first sentence. `compact`: at the width of a clock (`ClockSlot`).
 * Without `onAction` it only reports – a share link has no session to reconnect.
 */
export function ConnectionNoticeView({
  state,
  className,
  ...props
}: {
  state: ConnectionState | null;
  onAction?: () => Promise<void>;
  compact?: boolean;
  /** Off where the head has a connection mark of its own (the wall's bar). */
  icon?: boolean;
  className?: string;
}) {
  const t = useTranslations("common.connectionNotice");
  const stand = state?.confirmedAt ? t("confirmedAt", { time: state.confirmedAt }) : null;
  return (
    <>
      <span role="status" className={cn("sr-only", className)}>
        {state && [state.title, state.detail, stand].filter(Boolean).join(" – ")}
      </span>
      {state && <Notice state={state} stand={stand} className={className} {...props} />}
    </>
  );
}

function Notice({
  state: { title, detail, neverLoaded = false, short, action },
  stand,
  onAction,
  compact = false,
  icon = true,
  className,
}: {
  state: ConnectionState;
  stand: string | null;
  onAction?: () => Promise<void>;
  compact?: boolean;
  icon?: boolean;
  className?: string;
}) {
  const t = useTranslations("common.connectionNotice");
  const [busy, setBusy] = useState(false);
  useClaimConnectionLost({ neverLoaded });
  const isMobile = useIsMobile();

  const act = async () => {
    setBusy(true);
    try {
      await onAction?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-notice
      className={cn("text-foreground", compact ? "flex shrink-0 items-center gap-1" : "@container flex min-w-34 flex-1 items-center", className)}
    >
      <div className={cn("flex items-center", compact ? "gap-1" : "w-full min-w-0 justify-end gap-2 @lg:justify-center")}>
        {/* A narrow head has room for the time only: a tap says the rest. Turned past the breakpoint,
            the phone's head is hidden, not gone: a new key closes what was open from it. */}
        <Popover key={String(isMobile)}>
          <PopoverTrigger className="relative hit-area -my-2 flex min-w-0 items-center gap-2 rounded-sm text-left">
            {icon && <WifiOff className="size-4 shrink-0" aria-hidden="true" />}
            {!compact && (
              <span className="hidden min-w-0 truncate text-sm font-semibold @lg:block">
                {title}
                {detail && <span className="hidden @[50rem]:inline"> – {detail}</span>}
              </span>
            )}
            {/* A phone's head: «Stand» over the time, as narrow as the time itself. */}
            <span
              className={cn("w-min shrink-0 text-xs font-semibold leading-tight tabular-nums", !compact && "@lg:w-auto @lg:text-sm @lg:font-normal", !stand && "@lg:hidden")}
            >
              {short && <span className={cn(!compact && "@lg:hidden")}>{short}</span>}
              {!(short && compact) && (
                <span className={cn(short && "hidden @lg:inline")}>{stand ?? t(neverLoaded ? "notLoaded" : "unconfirmed")}</span>
              )}
            </span>
          </PopoverTrigger>
          <PopoverContent align="end" collisionPadding={8} className="w-[min(20rem,calc(100vw-1rem))] space-y-1 text-sm">
            <p className="font-semibold">{title}</p>
            {detail && <p className="first-letter:uppercase">{detail}.</p>}
            {stand && <p className="tabular-nums text-muted-foreground">{stand}</p>}
          </PopoverContent>
        </Popover>
        {onAction && (
          <Button
            variant="outline"
            size="icon"
            aria-label={action}
            className={cn(
              // 44px to the finger; the row it stands in keeps its height
              "-my-2 border-warning/50 bg-background/70 hover:bg-background md:pointer-fine:min-h-8 md:pointer-fine:min-w-8",
              !compact && "@lg:px-3",
            )}
            onClick={() => void act()}
            disabled={busy}
          >
            {busy ? <ShellLoader className="size-3.5" /> : <RefreshCw className="size-3.5" aria-hidden="true" />}
            {!compact && <span className="hidden text-xs @lg:inline">{action}</span>}
          </Button>
        )}
      </div>
    </div>
  );
}

/** hh:mm:ss in the interface language — the board's confirmed time. */
function formatConfirmedTime(date: Date): string {
  return date.toLocaleTimeString(getIntlLocale(), { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
