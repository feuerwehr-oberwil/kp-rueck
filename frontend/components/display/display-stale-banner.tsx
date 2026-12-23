"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/date-locale";
import { WifiOff } from "lucide-react";

import { displayStaleLevel } from "@/lib/display-staleness";
import { ConnectionNoticeView, type ConnectionState } from "@/components/connection-notice";

/**
 * The staleness strip of a wall on a share link: the big red line once the picture is not to be
 * trusted at a glance. Before that only the bar says it (`DisplayStaleNotice`).
 *
 * Owns its own 1s ticker so callers only have to hand over the timestamp of their last
 * successful poll. Before this existed, `token-board.tsx` reimplemented a flat 30s version
 * inline while the other two displays had no staleness signal at all.
 *
 * Renders nothing before that, so it costs a caller one line and no layout when healthy.
 */
export function DisplayStaleBanner({ lastRefresh }: { lastRefresh: Date | null }) {
  const t = useTranslations("display.common");
  const { level, time } = useStaleLevel(lastRefresh);
  if (level !== "alert") return null;

  return (
    <div
      role="status"
      aria-live="assertive"
      // Sized to be legible from across the room, because at this point the screen is
      // actively misleading anyone who glances at it.
      className="flex items-center justify-center gap-2 border-b border-destructive/50 bg-destructive/20 px-4 py-3 text-lg font-medium uppercase tracking-wide text-foreground md:text-2xl"
    >
      <WifiOff className="h-6 w-6 flex-shrink-0 md:h-7 md:w-7" aria-hidden="true" />
      <span>{t("staleAlert", { time })}</span>
    </div>
  );
}

/** The same fact in the wall's bar, from the first missed half minute on: the bar turns amber
 *  and names the time, like every page head of the app (`ConnectionNotice`). */
export function DisplayStaleNotice({ lastRefresh }: { lastRefresh: Date | null }) {
  return <ConnectionNoticeView compact icon={false} state={useDisplayStaleState(lastRefresh)} />;
}

/** What that notice says, or null while the picture is fresh – also for the bar's connection mark. */
export function useDisplayStaleState(lastRefresh: Date | null): ConnectionState | null {
  const t = useTranslations("display.common");
  const { level, time } = useStaleLevel(lastRefresh);
  return level === "fresh" ? null : { title: t("staleWarn"), confirmedAt: time, action: "" };
}

/** How old the picture is, on a ticker of its own. */
function useStaleLevel(lastRefresh: Date | null) {
  const intlLocale = useIntlLocale();
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const time = lastRefresh?.toLocaleTimeString(intlLocale, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) ?? "";
  return { level: displayStaleLevel({ lastRefresh, now }), time };
}
