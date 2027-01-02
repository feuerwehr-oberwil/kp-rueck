"use client"

import type { useEvent } from "../event-context"
import type { useMaterialList, usePersonnelList } from "./use-resource-lists"
import { useState, useEffect, useRef, useCallback, type Dispatch, type SetStateAction, type MutableRefObject } from "react"
import { apiClient, type ApiAssignment, type ApiEventRekoSummariesResponse, type ApiEventSpecialFunctionResponse, type ApiVehicle } from "@/lib/api-client"
import { setGlobalHomeCity } from "@/lib/utils"
import { RANK_ABBREVIATIONS_KEY, setGlobalRankAbbreviations } from "@/lib/roster-order"
import { rememberStationName } from "@/lib/station-name"
import { isValidUUID } from "@/lib/utils/validation"
import type { Person } from "../personnel-context"
import type { Material } from "../materials-context"
import { wsClient, type WebSocketStatus } from "@/lib/websocket-client"
import { isTabReleased, reloadWhenSeen } from "@/lib/tab-release"
import { topLoading } from "@/components/ui/top-loading-bar"
import { decideCooldownClearAction, decidePollTickAction, decideRemoteUpdateAction, shouldStartPollingOnMount } from "@/lib/sync-cooldown"
import { partsOfPush, type BoardPart, type BoardPush, type BoardScope } from "@/lib/board-parts"
import { ReloadScheduler } from "@/lib/reload-scheduler"
import { isOwnPush } from "@/lib/own-push"
import { toMaterialOnSite } from "./mapping"
import { buildEventState, withDeployment, withRekoSummaries } from "./reconcile"
import type { IncidentGroup } from "@/lib/types/groups"
import type { Operation, OperationsContextType } from "./types"

/**
 * `next`, unless it says exactly what `prev` says – then `prev`. The fleet and
 * the settings come back with every board load (every poll and broadcast) and
 * rarely change; keeping the identity lets their readers (`useVehicleShortcuts`,
 * the map, the driver map) memoise on them.
 */
function keepIfSame<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}

/** What the board's loader needs from the provider: who is signed in, which
 *  Ereignis, the roster/depot loaders, and the provider's own state
 *  setters plus the mutation-cooldown refs it must respect. */
export interface BoardSyncInput {
  authLoading: boolean
  isAuthenticated: boolean
  selectedEvent: ReturnType<typeof useEvent>["selectedEvent"]
  isEventLoaded: boolean
  /** Every load reads the open Ereignis again – an archive or restore moves the version, and
   *  a load that records the version must not leave the strip behind. False fails the load,
   *  so the next poll tick tries again. Stable. */
  rereadSelectedEvent: () => Promise<boolean>
  refreshPersonnel: ReturnType<typeof usePersonnelList>["refreshPersonnel"]
  refreshMaterials: ReturnType<typeof useMaterialList>["refreshMaterials"]
  loadMaterialGroups: ReturnType<typeof useMaterialList>["loadMaterialGroups"]
  setMaterialGroups: ReturnType<typeof useMaterialList>["setMaterialGroups"]
  setPersonnel: Dispatch<SetStateAction<Person[]>>
  /** The roster's other half: written with the snapshot the board accepts, never before. */
  setNotCheckedIn: Dispatch<SetStateAction<Person[]>>
  setMaterials: Dispatch<SetStateAction<Material[]>>
  setOperations: Dispatch<SetStateAction<Operation[]>>
  setGroups: Dispatch<SetStateAction<IncidentGroup[]>>
  setIsLoaded: Dispatch<SetStateAction<boolean>>
  setIsLoading: Dispatch<SetStateAction<boolean>>
  isLoadingRef: MutableRefObject<boolean>
  /** The board's operations as of the newest write; the load sets it with the state, so a
   *  caller awaiting `refreshOperations` reads the reloaded board before the next render. */
  operationsRef: MutableRefObject<Operation[]>
  replayPendingUpdatesRef: MutableRefObject<(() => void) | null>
  criticalUpdateInProgress: MutableRefObject<boolean>
  boardDraggingRef: MutableRefObject<boolean>
  assignmentHoldsRef: MutableRefObject<number>
  mutationEpochRef: MutableRefObject<number>
  /** Rings for a new high-priority incident (`use-alert-audio`). */
  ringAlert: () => void
}

/**
 * The board's ONE loader and its live wiring: the load – the whole snapshot, or the
 * parts a push touched (`lib/board-parts`) – behind a single-flight scheduler, WebSocket subscriptions, the polling fallback and the
 * sync freshness (`BoardSyncStatus`). Owns the station-wide state that only a
 * load writes (settings, home city, fleet, special functions, Restliste); the
 * cards, roster, depot and Aufträge it writes into the provider's state.
 */
export function useBoardSync(input: BoardSyncInput) {
  const {
    authLoading,
    isAuthenticated,
    selectedEvent,
    isEventLoaded,
    rereadSelectedEvent,
    refreshPersonnel,
    refreshMaterials,
    loadMaterialGroups,
    setPersonnel,
    setNotCheckedIn,
    setMaterialGroups,
    setMaterials,
    setOperations,
    setGroups,
    setIsLoaded,
    setIsLoading,
    isLoadingRef,
    operationsRef,
    replayPendingUpdatesRef,
    criticalUpdateInProgress,
    boardDraggingRef,
    assignmentHoldsRef,
    mutationEpochRef,
    ringAlert,
  } = input

  // Ref, not state: only the sync closures care, and as a dependency it
  // caused the same effect churn as isLoading.
  const isInitialLoadRef = useRef(true)
  const [homeCity, setHomeCity] = useState<string>("")
  // Mirror into the module-level store so non-React helpers
  // (getIncidentRefLabel) can strip the home city from addresses too.
  useEffect(() => {
    setGlobalHomeCity(homeCity)
  }, [homeCity])
  const [lastSyncAt, setLastSyncAt] = useState<Date | null>(null)
  const [loadError, setLoadError] = useState<Error | null>(null)
  // The Ereignis whose snapshot is on screen – a partial one too, which does not move
  // `lastSyncAt`. Without it, a failed load after a partial first one read as «never loaded».
  // An id, not a flag: right after a switch the previous Ereignis's board is still in state.
  const [paintedEventId, setPaintedEventId] = useState<string | null>(null)
  const [liveSince, setLiveSince] = useState<Date | null>(null)
  // Mirrors for the socket status handler, which lives in the long-lived sync
  // effect and must not take these as dependencies.
  const liveSinceRef = useRef<Date | null>(null)
  const lastSyncAtRef = useRef<Date | null>(null)
  lastSyncAtRef.current = lastSyncAt
  const [materialOnSite, setMaterialOnSite] = useState<OperationsContextType["materialOnSite"]>(new Map())
  const [outOfServiceVehicleIds, setOutOfServiceVehicleIds] = useState<Set<string>>(new Set())
  const [specialFunctions, setSpecialFunctions] = useState<ApiEventSpecialFunctionResponse[]>([])
  const [vehicles, setVehicles] = useState<ApiVehicle[]>([])
  const [settings, setSettings] = useState<Record<string, string>>({})

  // UI #2: queue-and-replay for WS/poll updates that arrive during a cooldown.
  // When set, the next cooldown clear triggers a single reload. Prevents
  // silent loss of remote updates during rapid local dispatch.
  const pendingReplayRef = useRef<boolean>(false)

  // The incidents of the last list, for the sound of a new «Hoch». Null = no list of this
  // Ereignis yet: its first one is silent. An empty list is known – the next «Hoch» rings.
  const knownIncidentIdsRef = useRef<Set<string> | null>(null)
  // The Reko summaries of the last load that read them, for one that reads only the cards.
  const rekoSummariesRef = useRef<ApiEventRekoSummariesResponse>({ summaries: {}, total: 0 })

  // Sync version for lightweight polling optimization
  const lastSyncVersionRef = useRef<string | null>(null)
  // Id of the newest board load; see `loadData`.
  const loadIdRef = useRef<number>(0)
  // Id of the newest Module read; see `readMaterialGroups` in the sync effect.
  const groupsReadIdRef = useRef<number>(0)
  // The Ereignis whose board is in state — see the switch reset in the sync effect.
  const boardEventIdRef = useRef<string | null>(null)

  // Polling configuration
  const pollingBackoffRef = useRef<number>(1)
  const POLLING_BASE_INTERVAL = 5000
  const POLLING_MAX_BACKOFF = 6
  const POLLING_JITTER_RANGE = 0.2

  const getNextPollInterval = (success: boolean): number => {
    if (success) {
      pollingBackoffRef.current = 1
    } else {
      pollingBackoffRef.current = Math.min(pollingBackoffRef.current * 2, POLLING_MAX_BACKOFF)
    }
    const jitter = 1 + (Math.random() * 2 - 1) * POLLING_JITTER_RANGE
    return Math.round(POLLING_BASE_INTERVAL * pollingBackoffRef.current * jitter)
  }

  // The board has ONE loader: `loadData` in the sync effect below, behind a
  // single-flight scheduler (`lib/reload-scheduler`). Explicit refreshes queue
  // behind a running load instead of racing it. Until 2026-09-23 this was a
  // second, sequential copy of the whole load that could land in either order
  // with the effect's — and the two copies had already drifted once (see
  // `rekoDangerTypes`).
  const reloadSchedulerRef = useRef<ReloadScheduler | null>(null)
  // How the newest load that finished ended. «discarded»: a mutation landed while it
  // fetched, so its snapshot was dropped and a replay is due.
  const lastLoadOutcomeRef = useRef<"applied" | "failed" | "discarded">("applied")
  // Resolves true when the board on screen is now the server's, false when the load failed
  // (the banner then says since when it is old). R / F5 say «Aktualisiert» only on true. A
  // load dropped for a newer mutation is asked again – a few times, then it counts as failed.
  // Everything here keys on the Ereignis ID, not the object: each whole load re-reads the
  // Ereignis and hands out a fresh object. Keyed on that, the sync effect would drop and re-dial
  // the socket, and an effect that runs `refreshOperations` would load the board without end.
  const selectedEventId = selectedEvent && isValidUUID(selectedEvent.id) ? selectedEvent.id : null
  const refreshOperations = useCallback(async (): Promise<boolean> => {
    const scheduler = reloadSchedulerRef.current
    if (scheduler) {
      for (let attempt = 0; attempt < 3; attempt++) {
        await scheduler.request()
        // Another Ereignis (or a sign-out) replaced this scheduler: nothing was refreshed.
        if (reloadSchedulerRef.current !== scheduler) return false
        if (lastLoadOutcomeRef.current !== "discarded") return lastLoadOutcomeRef.current === "applied"
      }
      return false
    }
    // No sync effect running: signed out, or no Ereignis selected – nothing to be stale about.
    if (!selectedEventId) {
      setOperations([])
      setGroups([])
      setIsLoading(false)
    }
    return true
  }, [selectedEventId, setOperations, setGroups, setIsLoading])

  // The board page's open (Fable hunt 11.12.2026, kp-rueck-8): the page mounts while the
  // provider's own first load is out, and a refresh then queued a second full load right behind
  // it – every snapshot endpoint twice. The tab's FIRST open joins that load. Every later open
  // refreshes, during an Ereignis switch's first load too: a change made elsewhere (a checklist
  // step hidden in Einstellungen) sends no board event.
  const boardPageOpenedRef = useRef(false)
  const refreshOperationsOnOpen = useCallback(async (): Promise<void> => {
    const scheduler = reloadSchedulerRef.current
    const firstOpen = !boardPageOpenedRef.current
    boardPageOpenedRef.current = true
    if (firstOpen && scheduler && isInitialLoadRef.current && scheduler.loading) return scheduler.settled()
    await refreshOperations()
  }, [refreshOperations])

  // A reload that waits its turn like a socket event: held while a mutation's cooldown holds,
  // then run once. For an action that learnt the server differs from what it showed (a 409),
  // where an explicit refresh could read the board before another pending write commits.
  const reloadWhenSettled = useCallback(() => {
    pendingReplayRef.current = true
    reloadSchedulerRef.current?.want("all")
    replayPendingUpdatesRef.current?.()
  }, [replayPendingUpdatesRef])

  // Load initial data and set up WebSocket/polling
  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      setIsLoading(false)
      return
    }

    if (!selectedEventId) {
      setOperations([])
      setGroups([])
      setPersonnel([])
      setNotCheckedIn([])
      setMaterials([])
      setSpecialFunctions([])
      // No Ereignis, no board to be fresh or stale about.
      boardEventIdRef.current = null
      setLastSyncAt(null)
      setPaintedEventId(null)
      setLoadError(null)
      setIsLoading(false)
      // Only declare "loaded" once events have actually resolved. While the
      // EventProvider is still figuring out which event is selected, stay
      // unloaded so the board shows the progress bar — not a premature empty
      // state (empty columns + "Keine Personen" + QR) that flashes before data.
      if (isEventLoaded) setIsLoaded(true)
      return
    }

    const eventId = selectedEventId
    // A counter, not a DOM ref — the cleanup below bumps the live value on purpose.
    const loadIds = loadIdRef
    const groupsReadIds = groupsReadIdRef

    // The Module (material groups) beside every load of the depot, never part of it (hunt follow-up
    // 25.11.: a Modul renamed in Einstellungen moves the sync version, and the load it starts
    // must show the new name). Station-wide and only labels: a failed or slow read neither
    // holds up nor fails the board – the last good ones stay, and the poll reads them again
    // until one gets through (`stopPollingIfSocketCarries`). The newest read wins; the poll
    // asks again only when none is on its way. None starts once this effect is cleaned up
    // (`active`): a load or poll that resumes after an Ereignis switch must not supersede the
    // new board's read, nor restart this effect's polling.
    let active = true
    // Drops of the socket so far: what a load or a version read began before one confirms nothing after it.
    let connectionsLost = 0
    let materialGroupsStale = false
    let materialGroupsReading = false
    const readMaterialGroups = () => {
      if (!active) return
      const readId = ++groupsReadIds.current
      materialGroupsReading = true
      void loadMaterialGroups().then((read) => {
        if (readId !== groupsReadIds.current) return
        materialGroupsReading = false
        materialGroupsStale = read === null
        if (read) setMaterialGroups(read)
        else startPolling()
      })
    }

    // Another Ereignis: the board in state is the PREVIOUS one's, and it must go
    // before B's first load, not after it. «Keep the last good board» (a0f05021)
    // is about one Ereignis over time; across a switch, A's board kept its
    // `lastSyncAt`, so a failed first load of B showed A's incidents as «B, a
    // little stale» — the wrong Ereignis, presented as fact. B starts where a
    // fresh page starts: nothing loaded, progress bar, and on failure «never
    // loaded». The known ids go too, or B's high-priority incidents would all
    // ring as «new» the moment they land. Station-wide state (vehicles,
    // settings, home city) stays: it is the same across Ereignisse.
    // Same id (the event object was refetched) is not a switch; coming from no Ereignis is one
    // (A → none → B), and on the first mount the reset finds the state empty already.
    if (boardEventIdRef.current !== eventId) {
      setOperations([])
      setGroups([])
      setPersonnel([])
      setNotCheckedIn([])
      setMaterials([])
      setMaterialOnSite(new Map())
      setSpecialFunctions([])
      setLastSyncAt(null)
      setPaintedEventId(null)
      setLoadError(null)
      setIsLoaded(false)
      isInitialLoadRef.current = true
      knownIncidentIdsRef.current = null
      lastSyncVersionRef.current = null
    }
    boardEventIdRef.current = eventId

    // Only ever called through `reloadScheduler` (below) — one load at a time.
    // A load of some parts trusts the rest of what is on screen: it needs a whole one before
    // it, and none failed since.
    const loadData = async (scope: BoardScope) => {
      const whole = scope === "all" || isInitialLoadRef.current || lastLoadOutcomeRef.current === "failed"
      const reads = (part: BoardPart) => whole || scope.has(part)
      // Monotonic across effect instances: a load still in flight when the
      // Ereignis changes (or the user signs out) must not paint the previous
      // Ereignis over the new one. The cleanup bumps the counter too.
      const loadId = ++loadIdRef.current
      const isCurrentLoad = () => loadId === loadIdRef.current
      // Drive the top progress bar only for the meaningful initial load — not
      // the silent ~5s background polls — so the board's first paint feels fast
      // without the bar flickering on every sync.
      const driveBar = isInitialLoadRef.current
      if (driveBar) topLoading.start()
      try {
        if (driveBar) {
          setIsLoading(true)
        }

        const epochAtStart = mutationEpochRef.current
        const connectionAtStart = connectionsLost

        // Snapshot the sync version BEFORE fetching data. Pairing the stored
        // version with data fetched after it can only err toward one extra
        // reload — the old trailing fetch could store a version NEWER than the
        // data it was paired with, blinding the polling fallback to a change.
        // A load of some parts stands for no version: null makes the next check load in full.
        const versionSnapshot = whole ? await apiClient.getSyncVersion(eventId).catch(() => null) : null
        // Another Ereignis, or signed out, while the version was read: nothing more to read.
        if (!isCurrentLoad()) return
        // Released while the version was read (lib/tab-release.ts): the reads below would go
        // out after the tab let go.
        if (isTabReleased()) return
        if (reads("material")) readMaterialGroups()
        // The Ereignis itself (archived or not) is part of the snapshot the version stands for.
        const eventRead = whole ? rereadSelectedEvent() : true

        // Fetch all data in parallel. skipStateUpdate keeps the raw personnel/material
        // list off the UI — we write reconciled, event-scoped state below in one go,
        // avoiding a flicker where every person briefly reads as "available".
        //
        // A failed fetch never becomes an empty list: every read rejects (an
        // offline one with `NetworkError`), the reload fails as a whole and the
        // board keeps its last good state. Settings and the Restliste are the
        // exceptions — a failure there keeps the previous value instead of
        // failing the board. The Module are not part of it (`readMaterialGroups`).
        //
        // ⚠️ Special functions, assignments, reko summaries and Aufträge are part of the snapshot,
        // not decoration: they used to be allSettled and «non-fatal», so a failed assignments
        // fetch painted every card without its crew and every person as available — a board
        // that invites a double dispatch. A route's crew is held on its Auftrag alone. Any of
        // them failing fails the reload, and the board keeps its last good state. They depend
        // on nothing but the Ereignis, so they go out with the rest instead of a round trip later.
        const readCards = async () => {
          const [
            apiIncidents,
            { checkedIn: personnelList, notCheckedIn },
            vehiclesList,
            specialFunctions,
            assignmentsByIncident,
            apiGroups,
          ] = await Promise.all([
            // Every Einsatz of the Ereignis in one answer – the board has no second page.
            apiClient.getBoardIncidents(eventId),
            refreshPersonnel({ skipStateUpdate: true }),
            apiClient.getVehicles(),
            apiClient.getEventSpecialFunctions(eventId),
            apiClient.getAssignmentsByEvent(eventId),
            apiClient.getIncidentGroups(eventId),
          ])
          return { apiIncidents, personnelList, notCheckedIn, vehiclesList, specialFunctions, assignmentsByIncident, apiGroups }
        }
        const [cards, materialsList, restliste, readSummaries, settings] = await Promise.all([
          reads("cards") ? readCards() : null,
          reads("material") ? refreshMaterials({ skipStateUpdate: true }) : null,
          // Never fatal: a board that cannot say which pump is still in a cellar is still a
          // board. With either part: a unit that became Verbrauchsmaterial leaves the list.
          reads("cards") || reads("material") ? apiClient.getEventRestliste(eventId).catch(() => undefined) : null,
          reads("reko") ? apiClient.getEventRekoSummaries(eventId) : null,
          whole ? apiClient.getAllSettings().catch(() => undefined) : undefined,
        ])
        // Never rejects: false only when the read failed and should be tried again.
        const known = knownIncidentIdsRef.current
        let eventFresh = await eventRead
        let rekoSummaries = readSummaries
        if (!whole && cards) {
          // A card new to the board (created, restored, unmerged) may bring a filed Reko along.
          if (!rekoSummaries && cards.apiIncidents.some((incident) => !known?.has(incident.id))) {
            rekoSummaries = await apiClient.getEventRekoSummaries(eventId)
          }
          // The Ereignis carries the number of its Einsätze (the phone's Ereignis pill).
          eventFresh = known?.size === cards.apiIncidents.length || (await rereadSelectedEvent())
        }

        // Cards, roster and Aufträge for THIS Ereignis — see ./operations/reconcile.
        const board = cards && buildEventState({ ...cards, rekoSummaries: rekoSummaries ?? rekoSummariesRef.current })

        // Fetched for an Ereignis that is no longer on screen: drop it whole —
        // no state, no alert sound, no known-incident bookkeeping.
        if (!isCurrentLoad()) return

        // Detect new high-priority incidents and play alert sound
        if (board) {
          if (known && board.ops.some(op => op.priority === 'high' && !known.has(op.id))) ringAlert()
          // Update known incident IDs
          knownIncidentIdsRef.current = new Set(board.ops.map(op => op.id))
        }

        // A local mutation landed while this reload was fetching — its
        // optimistic state is newer than this snapshot. Discard the stale
        // result and replay once the mutation's cooldown clears.
        if (mutationEpochRef.current !== epochAtStart) {
          lastLoadOutcomeRef.current = "discarded"
          reloadScheduler.want(whole || !eventFresh ? "all" : scope)
          // A new card counts as known from here on, so its Reko must be asked for by name.
          if (rekoSummaries) reloadScheduler.want(new Set(["reko"]))
          pendingReplayRef.current = true
          replayPendingUpdatesRef.current?.()
          return
        }

        if (rekoSummaries) rekoSummariesRef.current = rekoSummaries
        if (cards && board) {
          const { vehiclesList } = cards
          setOperations(board.ops)
          operationsRef.current = board.ops
          setGroups(board.groups)
          setPersonnel(board.eventScopedPersonnel)
          setNotCheckedIn(cards.notCheckedIn)
          setOutOfServiceVehicleIds(new Set(vehiclesList.filter(v => v.out_of_service).map(v => v.id)))
          setSpecialFunctions(cards.specialFunctions)
          setVehicles((prev) => keepIfSame(prev, vehiclesList))
        } else if (rekoSummaries) {
          setOperations((prev) => withRekoSummaries(prev, rekoSummaries))
        }
        if (restliste) setMaterialOnSite(toMaterialOnSite(restliste))
        // The depot's deployment is read off the cards, so either side brings it up to date.
        if (cards || materialsList) {
          const shown = operationsRef.current
          setMaterials((prev) => withDeployment(materialsList ?? prev, shown))
        }
        if (settings) {
          setSettings((prev) => keepIfSame(prev, settings))
          // Sync the module-level mirror BEFORE the state batch renders: the
          // mirror-effect runs only after render, so helpers reading it
          // (getIncidentRefLabel & co.) would format the first paint without the
          // home city and visibly re-render to the short label later.
          setGlobalHomeCity(settings.home_city || "")
          setGlobalRankAbbreviations(settings[RANK_ABBREVIATIONS_KEY] || "")
          // For the boot and login screens, which come before any session (lib/station-name.ts).
          rememberStationName(settings.firestation_name || "")
          setHomeCity(settings.home_city || "")
        }
        // Settings, the Restliste or the Ereignis read failed (the first two keep their
        // previous value): the board is not the server's as a whole. Then the sync time stays
        // (the banner ages as for a failed load), R / F5 do not say «Aktualisiert», and no version is stored –
        // the poll goes on even with the socket up, as a quiet Ereignis sends no event
        // to retry on. The version snapshot was taken before the data fetch (null forces
        // the next poll tick to reload – fails toward freshness).
        // A load of some parts that a drop of the socket overtook missed pushes for the others.
        const complete = whole
          ? settings !== undefined && restliste !== undefined && eventFresh
          : restliste !== undefined && eventFresh && connectionsLost === connectionAtStart
        setIsLoaded(true)
        setPaintedEventId(eventId)
        if (complete) setLastSyncAt(new Date())
        setLoadError(null)
        isInitialLoadRef.current = false
        lastLoadOutcomeRef.current = complete ? "applied" : "failed"
        lastSyncVersionRef.current = complete ? versionSnapshot?.version ?? null : null
        if (complete) stopPollingIfSocketCarries()
        else onLoadFailed()
      } catch (error) {
        if (!isCurrentLoad()) return
        console.error("Failed to load data:", error)
        lastLoadOutcomeRef.current = "failed"
        // What is on screen is older than any version: the next poll tick must load,
        // never certify it with «same version» (a refused drag stays wrong otherwise).
        lastSyncVersionRef.current = null
        // Last good state stays on screen; `lastSyncAt` does NOT move, so the
        // stale-data banner starts counting. `isLoaded` still flips on a failed
        // FIRST load — mutations key off it — which is why `loadError` exists:
        // an empty board and a board that never arrived are told apart there.
        // The board page reads it as `boardNeverLoaded` (error panel instead of
        // empty columns); the banner reads it for the stale case.
        setLoadError(error instanceof Error ? error : new Error(String(error)))
        setIsLoaded(true)
        isInitialLoadRef.current = false
        // With the socket up nothing polls, and a quiet Ereignis sends no
        // event to retry on: poll until a load gets through again.
        onLoadFailed()
      } finally {
        if (isCurrentLoad()) setIsLoading(false)
        if (driveBar) topLoading.done()
      }
    }

    const inCooldown = () =>
      criticalUpdateInProgress.current || assignmentHoldsRef.current > 0 || boardDraggingRef.current

    // Socket events, poll ticks and cooldown replays are automatic loads: the
    // scheduler holds them back during a mutation cooldown and we queue a
    // replay instead — the same queue-don't-drop rule as before, now also
    // applied when a queued follow-up load finally gets its turn.
    // None of them in a released tab (lib/tab-release.ts): a version check or a debounce that
    // was under way at the release would bring one more board load.
    const reloadScheduler = new ReloadScheduler({
      load: loadData,
      mayAutoLoad: () =>
        !isTabReleased() && decideRemoteUpdateAction({ inCooldown: inCooldown() }) === "fetch",
      onAutoLoadHeld: () => {
        pendingReplayRef.current = true
      },
    })
    reloadSchedulerRef.current = reloadScheduler

    void reloadScheduler.request()

    // WebSocket setup
    wsClient.connect()

    // Waking from a background/suspended tab: the socket may have been reaped
    // server-side while timers were throttled. A re-dial, not a second claim: this
    // effect holds one claim, and its cleanup releases one.
    const handleWake = () => {
      if (document.visibilityState === 'visible') wsClient.ensureConnected()
    }
    document.addEventListener('visibilitychange', handleWake)

    // A burst of events (a Reko submit is incident + assignment + personnel
    // within milliseconds) becomes one reload; the cooldown gate is checked
    // when the debounce fires, not when the first event arrived.
    const reloadParts = (push: BoardPush, payload?: { action?: string; data?: unknown }) =>
      reloadScheduler.requestDebounced(partsOfPush(push, payload))

    // Expose replay so cooldown-clear timers (defined outside this useEffect)
    // can trigger a coalesced reload when they fire.
    replayPendingUpdatesRef.current = () => {
      const action = decideCooldownClearAction({
        pendingReplay: pendingReplayRef.current,
        stillInCooldown: inCooldown(),
      })
      if (action === "skip") return
      pendingReplayRef.current = false
      void reloadScheduler.replay()
    }

    // Surgically apply a driver_stay ("bleibt vor Ort") toggle from another
    // client — flip just that vehicle's flag instead of reloading the board.
    // Matches the assignment by id within the incident; idempotent for the
    // sender (it already applied the value optimistically).
    // A board load already in flight read the assignments BEFORE this toggle: the epoch
    // bump drops its snapshot and replays a fresh load, or it would turn the flag back.
    const applyDriverStayUpdate = (data: ApiAssignment) => {
      mutationEpochRef.current++
      setOperations((ops) =>
        ops.map((op) => {
          if (op.id !== data.incident_id) return op
          if (!op.vehicles.some((v) => v.assignmentId === data.id)) return op
          const driverStay = data.driver_stay
          return { ...op, vehicles: op.vehicles.map((v) => (v.assignmentId === data.id ? { ...v, driverStay } : v)) }
        })
      )
    }

    const unsubscribeReloads = (
      [
        'incident_update',
        'personnel_update',
        'vehicle_update',
        'material_update',
        // Drivers, Reko, Magazin: the sidebar flags and the Bereitschaft checklist
        // both read them off this load, and nothing else would bring another
        // client's change in.
        'special_function_update',
        // A filed or amended Reko: here and not on one page, so the Lagekarte and the
        // signed-in display get it too. An auto-saving Reko form sends one per save, and the
        // debounce turns a burst into one load.
        'reko_update',
        // An Auftrag changed (stops, route crew, name, Funkdurchsage).
        'group_update',
        'settings_update',
      ] as const
    ).map((push) =>
      wsClient.on(push, (payload) => {
        // The echo of this tab's own Appell write: the Appell shows it, and reads the board once
        // when it closes (`lib/own-push.ts`).
        if (isOwnPush(payload)) return
        reloadParts(push, payload)
      }),
    )
    const unsubscribeAssignmentUpdate = wsClient.on('assignment_update', (update) => {
      if (update.action === 'driver_stay') {
        applyDriverStayUpdate(update.data)
        return
      }
      reloadParts('assignment_update', update)
    })
    // A Verlauf line that names an Einsatz is a Notiz on its card; any other line is not the board's.
    const unsubscribeNotes = wsClient.on('journal_update', (update) => {
      if (update.data.incident_id) reloadParts('journal_update', update)
    })
    const unsubscribeAssignmentsTransferred = wsClient.on('assignments_transferred', () => {
      reloadParts('assignments_transferred')
    })
    // The demo was wiped and seeded again (nightly, or «Demo zurücksetzen»): every id on screen,
    // the selected Ereignis's too, is gone. Only a fresh page picks the new ones up – where
    // somebody sees it: a hidden tab lets go and loads it when it is in front.
    const unsubscribeDemoReset = wsClient.on('demo_reset', reloadWhenSeen)

    // Fallback polling
    let pollTimeout: NodeJS.Timeout | undefined
    let isPollingActive = false

    // One poll tick, then the next one armed. Never rejects: a failed check is caught.
    // Hidden alone never stops it: a station's board in a background tab rings for a new
    // high-priority Einsatz, and a wall may report «hidden» for good. A released tab does
    // (lib/tab-release.ts) – its socket's «disconnected» is what starts this poll.
    const pollTick = async () => {
      if (!isPollingActive) return
      if (isTabReleased()) {
        stopPolling()
        return
      }
      const tickAction = decidePollTickAction({
        isLoading: isLoadingRef.current || reloadScheduler.busy,
        inCooldown: inCooldown(),
      })
      if (tickAction === "skip") {
        if (isPollingActive) schedulePoll()
        return
      }
      if (tickAction === "queue") {
        // Queue a replay rather than skipping silently — the cooldown clear
        // will pick this up. We still keep the polling cadence going.
        pendingReplayRef.current = true
        reloadScheduler.want("all")
        if (isPollingActive) schedulePoll()
        return
      }
      try {
        await syncByVersion()
        // This effect was cleaned up while the version was read (another Ereignis).
        if (!active) return
      } catch {
        pollingBackoffRef.current = Math.min(pollingBackoffRef.current * 2, POLLING_MAX_BACKOFF)
      }
      if (isPollingActive) schedulePoll()
    }

    // Lightweight version check before a full reload: a poll tick, and the resync after the
    // board's first room join, which passes `stillCurrent` (its connection is still the one).
    // Rejects when the version read fails.
    const syncByVersion = async (stillCurrent: () => boolean = () => true) => {
      const { version } = await apiClient.getSyncVersion(eventId)
      if (!active || !stillCurrent()) return
      // The load records the version once its snapshot is on screen – recorded here,
      // a failed load left «same version» on the next tick, which certified the old board.
      if (version !== lastSyncVersionRef.current) {
        await reloadScheduler.requestAuto()
        return
      }
      // Confirmed fresh — keep the stale-data banner honest. Without
      // this, a healthy polling session with no changes let lastSyncAt
      // age past the threshold and showed "Verbindung verloren".
      // Same version as the last GOOD load: the board on screen is
      // current, whatever a failed reload in between said.
      setLastSyncAt(new Date())
      setLoadError(null)
      if (materialGroupsStale && !materialGroupsReading) readMaterialGroups()
      stopPollingIfSocketCarries()
    }

    const schedulePoll = () => {
      if (!isPollingActive) return
      const interval = getNextPollInterval(true)
      pollTimeout = setTimeout(() => void pollTick(), interval)
    }

    const startPolling = () => {
      if (!isPollingActive) {
        isPollingActive = true
        pollingBackoffRef.current = 1
        schedulePoll()
      }
    }

    const stopPolling = () => {
      isPollingActive = false
      if (pollTimeout) {
        clearTimeout(pollTimeout)
        pollTimeout = undefined
      }
    }

    // A failed load polls even with the socket up (see loadData's catch); the
    // first sync that gets through hands back to the socket.
    const onLoadFailed = () => startPolling()
    // The socket carries the board, and no Module read waits for a retry.
    const stopPollingIfSocketCarries = () => {
      if (wsClient.getStatus() === 'connected' && !materialGroupsStale) stopPolling()
    }

    // Resync on every room join: events broadcast while we weren't in the room are gone for
    // good – without this the board stays stale until the next unrelated mutation triggers an
    // event. On the server's «joined», not on «connected»: a change between the two is in no
    // event. The board's FIRST join comes during or just after its first load: it checks the
    // version instead (Fable hunt 11.12.2026, kp-rueck-8) – one cheap read, not a second board
    // load – after any load that is out, which may have read before the join. A failed read
    // loads. Every later join follows an outage and reloads in full: over minutes, what the
    // version does not see (`get_sync_version`, backend/app/api/incidents.py) would matter.
    // A socket already up when this effect runs needs neither: the effect's own first load
    // reads after that join. Respects the cooldown queue like any other remote update.
    // A socket that drops before that first join ends the shortcut: what follows is a rejoin
    // after an outage. `connectionsLost` ties a version read to the connection it was made on –
    // an answer that lands after the drop confirms nothing for the next one.
    let firstJoinPending = wsClient.getStatus() !== 'connected'
    const resyncFirstJoin = async () => {
      const atJoin = connectionsLost
      const stillCurrent = () => connectionsLost === atJoin
      await reloadScheduler.settled()
      if (!active || !stillCurrent() || isTabReleased()) return
      await syncByVersion(stillCurrent).catch(() => {
        if (active && stillCurrent()) void reloadScheduler.requestAuto()
      })
    }
    const unsubscribeJoined = wsClient.on('joined', ({ room }) => {
      if (room !== 'operations') return
      if (!firstJoinPending) return reloadScheduler.requestDebounced("all")
      firstJoinPending = false
      void resyncFirstJoin()
    })

    const statusUnsubscribe = wsClient.onStatusChange((status: WebSocketStatus) => {
      // When the socket came up (see `BoardSyncStatus.liveSince`). And when a
      // socket that vouched for the board goes away, the board WAS current up
      // to this instant — every change until now would have arrived — so that
      // is its confirmed time. Without it a quiet hour on a healthy socket left
      // `lastSyncAt` an hour old, and the first blip raised the banner at once.
      if (status === 'connected') {
        if (liveSinceRef.current === null) {
          liveSinceRef.current = new Date()
          setLiveSince(liveSinceRef.current)
        }
      } else if (liveSinceRef.current !== null) {
        // Only after an applied load: a failed, partial or dropped one was not the whole board.
        const confirmed = lastSyncAtRef.current
        if (confirmed && confirmed.getTime() >= liveSinceRef.current.getTime() && lastLoadOutcomeRef.current === "applied") {
          setLastSyncAt(new Date())
        }
        liveSinceRef.current = null
        setLiveSince(null)
      }
      if (status === 'disconnected' || status === 'error') {
        firstJoinPending = false
        connectionsLost++
        // Pushes are missed from here on: whatever asks next reads the whole board.
        reloadScheduler.want("all")
        startPolling()
      } else if (status === 'connected') {
        stopPolling()
      }
    })

    // If the socket is already down when this effect runs, start polling NOW —
    // see `shouldStartPollingOnMount` for what this cost when it was missing.
    // Verified in a browser: two windows, clear a pickup in one, and before
    // this the badge stayed in the other while `sync-version` visibly changed
    // underneath it.
    if (shouldStartPollingOnMount(wsClient.getStatus())) startPolling()

    return () => {
      document.removeEventListener('visibilitychange', handleWake)
      unsubscribeJoined()
      unsubscribeReloads.forEach((unsubscribe) => unsubscribe())
      unsubscribeAssignmentUpdate()
      unsubscribeAssignmentsTransferred()
      unsubscribeNotes()
      unsubscribeDemoReset()
      statusUnsubscribe()
      stopPolling()
      reloadScheduler.dispose()
      if (reloadSchedulerRef.current === reloadScheduler) reloadSchedulerRef.current = null
      // Invalidate the load and the Module read still in flight, if any (see `loadData`).
      active = false
      loadIds.current++
      groupsReadIds.current++
      wsClient.disconnect()
    }
  }, [
    authLoading,
    isAuthenticated,
    selectedEventId,
    isEventLoaded,
    rereadSelectedEvent,
    refreshPersonnel,
    refreshMaterials,
    loadMaterialGroups,
    setPersonnel,
    setNotCheckedIn,
    setMaterialGroups,
    setMaterials,
    // Stable (state setters and refs handed in by the provider): listed only
    // because they arrive as arguments now; they never re-run the effect.
    setOperations,
    setGroups,
    setIsLoaded,
    setIsLoading,
    isLoadingRef,
    operationsRef,
    replayPendingUpdatesRef,
    criticalUpdateInProgress,
    boardDraggingRef,
    assignmentHoldsRef,
    mutationEpochRef,
    ringAlert,
  ])

  return {
    homeCity,
    /** A load failed and no snapshot of this Ereignis was ever on screen (`OperationsContextType`). */
    boardNeverLoaded: loadError !== null && paintedEventId === null,
    paintedEventId,
    lastSyncAt,
    loadError,
    liveSince,
    materialOnSite,
    outOfServiceVehicleIds,
    specialFunctions,
    vehicles,
    settings,
    refreshOperations,
    refreshOperationsOnOpen,
    reloadWhenSettled,
  }
}
