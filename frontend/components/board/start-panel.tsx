"use client"

/**
 * The start of a running call, at the right of the board: the name of the Ereignis, who is here, who
 * drives, the posters. It stands where the Material-Leiste stands until «Später»; the footer's
 * «Start» brings it back (`useStartPanel` decides when it is there).
 *
 * Nothing in it is a must and nothing waits for it: the board beside it works as always.
 */

import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { Check, UserPlus } from "lucide-react"
import { toast } from "sonner"
import { PrintPosters, printerReady } from "@/components/board/print-posters"
import { attendanceState } from "@/components/kanban/attendance-modal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { RetryNotice } from "@/components/ui/retry-notice"
import { apiClient, type ApiPersonnelListItem, type ApiPrinterStatus } from "@/lib/api-client"
import { useEvent } from "@/lib/contexts/event-context"
import { useOperations } from "@/lib/contexts/operations-context"
import { formatTime } from "@/lib/format-time"
import { usePersonMatcher } from "@/lib/hooks/use-person-matcher"
import { useVehicleDriverState } from "@/lib/hooks/use-vehicle-drivers"
import { queryKeys } from "@/lib/query/keys"
import { useReader } from "@/lib/query/reader"
import { sortByName } from "@/lib/roster-order"
import type { Event } from "@/lib/types/incidents"

/** How many names stand under the field. */
const SUGGESTIONS = 5

interface StartPanelProps {
  event: Event
  onLater: () => void
  onOpenAttendance: () => void
  /** The posters were printed: the checklist has ticks it must read again. */
  onPrinted: () => void
  /** The printer's last answer: null = none, undefined = not asked yet. */
  printer: Pick<ApiPrinterStatus, "enabled" | "agent_online"> | null | undefined
}

export function StartPanel({ event, onLater, onOpenAttendance, onPrinted, printer }: StartPanelProps) {
  const t = useTranslations("kanban.startPanel")
  const { vehicles } = useOperations()
  return (
    <aside
      aria-label={t("title")}
      data-start-panel
      className="flex w-full min-w-0 flex-col overflow-y-auto border-l border-border bg-card"
    >
      <header className="flex items-start justify-between gap-3 border-b border-border p-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{t("title")}</h2>
          <p className="text-sm text-muted-foreground">
            {t(event.opened_by_alarm ? "openedByAlarm" : "opened", { time: formatTime(event.created_at) })}
          </p>
        </div>
        <Button variant="outline" onClick={onLater}>{t("later")}</Button>
      </header>
      <EventName key={event.id} event={event} />
      <WhoIsHere key={`here-${event.id}`} eventId={event.id} onOpenAttendance={onOpenAttendance} />
      <WhoDrives />
      <Step
        title={t("postersTitle")}
        state={printer === undefined ? undefined : t(printerReady(printer) ? "printerReady" : "printerOff")}
      >
        <p className="text-sm text-muted-foreground">{t("postersNote", { count: Math.max(1, vehicles.length) })}</p>
        <PrintPosters eventId={event.id} vehicleCount={vehicles.length} onPrinted={onPrinted} />
      </Step>
      <p className="p-4 text-sm text-muted-foreground">{t("boardWorks")}</p>
    </aside>
  )
}

function Step({ title, state, children }: { title: string; state?: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-b border-border p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[15px] font-semibold">{title}</h3>
        {state && <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{state}</span>}
      </div>
      {children}
    </section>
  )
}

/** The name the alarm gave: a tap and a new one. Saved on Enter and on leaving the field. */
function EventName({ event }: { event: Event }) {
  const t = useTranslations("kanban.startPanel")
  const { updateEvent } = useEvent()
  /** What is typed; null while the field just shows the name. */
  const [draft, setDraft] = useState<string | null>(null)
  /** One rename after the other: a second name typed during the first is the one that stays. */
  const saves = useRef(Promise.resolve())

  const save = async () => {
    const name = draft?.trim()
    if (!name || name === event.name) {
      setDraft(null)
      return
    }
    const saved = saves.current.then(() => updateEvent(event.id, { name }))
    saves.current = saved.catch(() => {})
    try {
      await saved
      setDraft((typed) => (typed?.trim() === name ? null : typed))
    } catch (error) {
      // The text stays in the field for the next try.
      toast.error(t("renameFailed"), { description: error instanceof Error ? error.message : undefined })
    }
  }

  return (
    <div className="space-y-1.5 border-b border-border p-4">
      <label htmlFor="start-panel-name" className="text-sm text-muted-foreground">{t("name")}</label>
      <Input
        id="start-panel-name"
        value={draft ?? event.name}
        maxLength={255}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur()
          if (e.key === "Escape") setDraft(null)
        }}
      />
    </div>
  )
}

function WhoIsHere({ eventId, onOpenAttendance }: { eventId: string; onOpenAttendance: () => void }) {
  const t = useTranslations("kanban.startPanel")
  const { refreshOperations } = useOperations()
  const matches = usePersonMatcher()
  const queryKey = queryKeys.eventRoster.of(useReader(), eventId)
  const queryClient = useQueryClient()
  const roster = useQuery({
    queryKey,
    queryFn: async () => (await apiClient.getEventCheckInList(eventId)).personnel,
  })
  const people = roster.data
  const [query, setQuery] = useState("")
  const field = useRef<HTMLInputElement>(null)

  const offered = useMemo(
    () =>
      sortByName(people ?? [])
        .filter((person) => attendanceState(person) !== "present" && person.status !== "unavailable")
        .filter((person) => !query.trim() || matches(person, query))
        .slice(0, SUGGESTIONS),
    [people, query, matches],
  )

  const checkIn = async (person: ApiPersonnelListItem) => {
    const mark = (checked_in: boolean) =>
      queryClient.setQueryData<ApiPersonnelListItem[]>(queryKey, (list) =>
        list?.map((row) => (row.id === person.id ? { ...row, checked_in } : row)),
      )
    setQuery("")
    field.current?.focus()
    // A read that is out knows nothing of this check-in and would put the name back.
    await queryClient.cancelQueries({ queryKey, exact: true })
    mark(true)
    try {
      await apiClient.checkInPersonnelForEvent(person.id, eventId)
      void refreshOperations()
    } catch (error) {
      mark(false)
      toast.error(t("checkInFailed", { name: person.name }), {
        description: error instanceof Error ? error.message : undefined,
      })
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !query.trim() || !offered[0]) return
    e.preventDefault()
    void checkIn(offered[0])
  }

  const present = people?.filter((person) => attendanceState(person) === "present").length
  return (
    <Step title={t("who")} state={present === undefined ? undefined : t("present", { count: present })}>
      {roster.isError && !people ? (
        <RetryNotice title={t("rosterFailed")} onRetry={() => roster.refetch()} />
      ) : (
        <>
          <Input
            ref={field}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t("typeName")}
            aria-label={t("typeName")}
          />
          <ul className="min-h-[200px]">
            {offered.map((person, index) => (
              <li key={person.id}>
                <button
                  type="button"
                  onClick={() => void checkIn(person)}
                  aria-label={t("checkIn", { name: person.name })}
                  data-first={query.trim() && index === 0 ? "" : undefined}
                  className="flex h-10 w-full min-w-0 items-center gap-3 rounded-md px-2 text-left text-sm font-medium transition-colors hover:bg-muted data-first:bg-muted"
                >
                  <UserPlus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate" title={person.name}>{person.name}</span>
                </button>
              </li>
            ))}
            {people && offered.length === 0 && (
              <li className="px-2 py-2 text-sm text-muted-foreground">{t(query.trim() ? "nobodyFound" : "allHere")}</li>
            )}
          </ul>
          <Button variant="link" size="sm" className="h-auto p-0" onClick={onOpenAttendance}>{t("openAttendance")}</Button>
        </>
      )}
    </Step>
  )
}

function WhoDrives() {
  const t = useTranslations("kanban.startPanel")
  const { vehicles, requestVehicleDriver } = useOperations()
  const { drivers, loaded } = useVehicleDriverState()
  const driven = vehicles.filter((vehicle) => drivers.has(vehicle.id)).length
  return (
    <Step title={t("drivers")} state={loaded ? t("driven", { count: driven, total: vehicles.length }) : undefined}>
      <div className="flex flex-wrap gap-2">
        {vehicles.map((vehicle) => {
          const driver = drivers.get(vehicle.id)
          return (
            <Button
              key={vehicle.id}
              variant="outline"
              className="max-w-full"
              onClick={() => requestVehicleDriver({ vehicleId: vehicle.id, vehicleName: vehicle.name })}
              aria-label={driver ? t("driverOf", { vehicle: vehicle.name, name: driver.name }) : t("chooseDriver", { vehicle: vehicle.name })}
            >
              {driver && <Check aria-hidden className="size-4 text-success" />}
              {vehicle.name}
              {driver && <span className="truncate font-normal text-muted-foreground" title={driver.name}>{driver.name}</span>}
            </Button>
          )
        })}
      </div>
    </Step>
  )
}
