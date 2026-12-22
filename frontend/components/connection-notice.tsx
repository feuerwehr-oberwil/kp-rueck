"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { RefreshCw, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ShellLoader } from "@/components/ui/shell-loader";
import { useBoardSyncStatus, useOperations } from "@/lib/contexts/operations-context";
import { wsClient } from "@/lib/websocket-client";
import { getRestReachable, onRestReachableChange } from "@/lib/api-client";
import { useClaimConnectionLost } from "@/lib/hooks/use-connection-lost";
import { isLiveConfirmed, shouldShowConnectionNotice } from "@/lib/stale-data";
import { getIntlLocale } from "@/lib/date-locale";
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
 * compared with the wall clock and with what another screen shows, and read out on the radio.
 *
 * While it shows, it is the ONE voice of the outage (`useOutageVoice`): no «Server nicht
 * erreichbar» and no failed-read toast says it a second time (UX-DESKTOP-11).
 */
interface ConnectionState {
  /** «Verbindung verloren» */
  title: string;
  /** What follows from it, where the head has the room; always in the tooltip. */
  detail?: string;
  /** hh:mm:ss of the last confirmed board; null when there never was one. */
  confirmedAt: string | null;
  action: string;
}

const getWsStatus = () => wsClient.getStatus();
const onWsStatusChange = (listener: () => void) => wsClient.onStatusChange(listener);

/** What the notice says right now, or null while the board is confirmed. */
export function useConnectionState(): (ConnectionState & { reconnect: () => Promise<void> }) | null {
  const t = useTranslations("common.connectionNotice");
  const tLoad = useTranslations("common.boardLoadError");
  const pathname = usePathname();
  const { refreshOperations } = useOperations();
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
  if (loadError !== null) {
    if (!confirmedAt) return pathname === "/" ? null : { title: tLoad("title"), confirmedAt, action: t("reload"), reconnect };
    return { title: t("loadFailed"), detail: t("showsLastLoaded"), confirmedAt, action: t("reload"), reconnect };
  }
  // The socket is up again but no load has got through since: the connection is not what is
  // missing, the confirmation is.
  if (wsStatus === "connected" && restReachable && !isLiveConfirmed({ wsStatus, lastSyncAt, liveSince })) {
    return { title: t("connectionBack"), detail: t("notConfirmed"), confirmedAt, action: t("reconnect"), reconnect };
  }
  return { title: t("connectionLost"), detail: t("maybeOutdated"), confirmedAt, action: t("reconnect"), reconnect };
}

/** The notice of a page head. It takes the room the head leaves free and shows as much as fits:
 *  «Stand» and the button on a phone, the whole sentence on a wide desk. */
export function ConnectionNotice(props: { className?: string; compact?: boolean; icon?: boolean }) {
  const state = useConnectionState();
  if (!state) return null;
  return <ConnectionNoticeView state={state} onAction={state.reconnect} {...props} />;
}

/**
 * The notice itself. `compact`: one line at the width of the clock it stands in for (board,
 * wall). Without `onAction` it only reports – a share link has no session to reconnect.
 */
export function ConnectionNoticeView({
  state: { title, detail, confirmedAt, action },
  onAction,
  compact = false,
  icon = true,
  className,
}: {
  state: ConnectionState;
  onAction?: () => Promise<void>;
  compact?: boolean;
  /** Off where the head has a connection mark of its own (the wall's bar). */
  icon?: boolean;
  className?: string;
}) {
  const t = useTranslations("common.connectionNotice");
  const [busy, setBusy] = useState(false);
  useClaimConnectionLost();

  const act = async () => {
    setBusy(true);
    try {
      await onAction?.();
    } finally {
      setBusy(false);
    }
  };

  const stand = confirmedAt && t("confirmedAt", { time: confirmedAt });
  const sentence = [title, detail, stand].filter(Boolean).join(" – ");
  return (
    <div
      role="status"
      title={sentence}
      className={cn("text-foreground", compact ? "flex shrink-0 items-center gap-1" : "@container flex min-w-34 flex-1 items-center", className)}
    >
      <span className="sr-only">{sentence}</span>
      <div className={cn("flex items-center", compact ? "gap-1" : "w-full min-w-0 justify-end gap-2 @lg:justify-center")}>
        {icon && <WifiOff className="size-4 shrink-0" aria-hidden="true" />}
        {!compact && (
          <span aria-hidden="true" className="hidden min-w-0 truncate text-sm font-semibold @lg:block">
            {title}
            {detail && <span className="hidden @[50rem]:inline"> – {detail}</span>}
          </span>
        )}
        {/* A phone's head: «Stand» over the time, as narrow as the time itself. */}
        <span
          aria-hidden="true"
          className={cn("shrink-0 text-xs font-semibold tabular-nums", compact ? "leading-tight max-sm:w-min sm:whitespace-nowrap" : "w-min leading-tight @lg:w-auto @lg:text-sm @lg:font-normal", !confirmedAt && "@lg:hidden")}
        >
          {stand ?? t("notLoaded")}
        </span>
        {onAction && (
          <Button
            variant="outline"
            size="icon"
            aria-label={action}
            className={cn(
              // 44px to the finger; the row it stands in keeps its height
              "-my-0.5 border-warning/50 bg-background/70 hover:bg-background md:pointer-fine:min-h-8 md:pointer-fine:min-w-8",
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
