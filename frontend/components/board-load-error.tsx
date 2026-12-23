"use client"

import { useId, useState } from "react"
import { useTranslations } from "next-intl"
import { CloudOff, RefreshCw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { ShellLoader } from "@/components/ui/shell-loader"
import { useEvent } from "@/lib/contexts/event-context"
import { useOperations } from "@/lib/contexts/operations-context"
import { useOutageVoice } from "@/lib/hooks/use-connection-lost"

/**
 * What the board area shows when the board has NEVER loaded (`boardNeverLoaded`:
 * the first load failed and nothing has got through since).
 *
 * It replaces the columns rather than sitting on top of them, because empty
 * columns under a notice still read as «no Einsätze» at a glance — and a KP that
 * believes the Ereignis is quiet does not pick up the phone to find out. Once
 * there IS a last good board, this never shows: that board stays usable and the
 * page head says how old it is (decision 26 A, 2026-09-23).
 *
 * The body names both causes (no answer / an error) on purpose. The first cut
 * said «Der Server antwortet nicht», which a 500 disproves — the same wrong
 * claim the old banner's «Verbindung verloren» used to make.
 *
 * ⚠️ No «next automatic attempt in N s» line although the mockup had one: the
 * poll fallback retries, but it keeps no due time anyone could count down to.
 * A countdown that is not tied to the real timer would be a made-up number.
 */
export function BoardLoadErrorPanel() {
  const t = useTranslations("common.boardLoadError")
  const { refreshOperations } = useOperations()
  return (
    <div className="flex h-full items-start justify-center px-4 pt-[12vh]">
      <LoadErrorCard title={t("title")} body={t("body")} onRetry={refreshOperations} />
    </div>
  )
}

/** The same card for the list of Ereignisse (`useEvent().error`): start page and /events. The
 *  store reads it again by itself every few seconds, and the card says so. */
export function EventsNotLoaded() {
  const t = useTranslations("events.notLoaded")
  const { refreshEvents } = useEvent()
  return <LoadErrorCard title={t("title")} body={t("body")} onRetry={refreshEvents} />
}

function LoadErrorCard({ title, body, onRetry }: { title: string; body: string; onRetry: () => Promise<unknown> }) {
  const t = useTranslations("common.boardLoadError")
  const titleId = useId()
  const [retrying, setRetrying] = useState(false)
  useOutageVoice({ reads: true })

  const retry = async () => {
    setRetrying(true)
    try {
      await onRetry()
    } finally {
      setRetrying(false)
    }
  }

  return (
    <section
      role="alert"
      aria-labelledby={titleId}
      className="flex w-full max-w-md flex-col items-center gap-3 rounded-lg border border-destructive/40 bg-card px-8 py-8 text-center shadow-sm animate-in fade-in duration-300"
    >
      <span className="flex size-12 items-center justify-center rounded-full bg-destructive/10">
        <CloudOff className="size-6 text-destructive" aria-hidden="true" />
      </span>
      <h2 id={titleId} className="text-lg font-semibold text-foreground">
        {title}
      </h2>
      <p className="text-sm text-muted-foreground">{body}</p>
      <Button className="mt-2" onClick={() => void retry()} disabled={retrying}>
        {retrying ? <ShellLoader /> : <RefreshCw aria-hidden="true" />}
        {t("retry")}
      </Button>
    </section>
  )
}

/**
 * The resource sidebars' counterpart: «Nicht geladen», never «Niemand
 * anwesend» / «Noch kein Material erfasst». Those are statements about the
 * station; with no answer from the server there is nothing to state.
 */
export function ResourcesNotLoaded({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-6 text-center text-muted-foreground animate-in fade-in duration-300">
      <CloudOff className="size-5" aria-hidden="true" />
      <p className="text-sm">{label}</p>
    </div>
  )
}
