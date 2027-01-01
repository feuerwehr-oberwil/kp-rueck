"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { translateOutsideReact } from "@/lib/i18n-messages"
import { apiClient, NetworkError, type ApiMaterialGroup, type ApiMaterialResource, type ApiPersonnel } from "@/lib/api-client"
import { showFailedRead } from "@/lib/api/http"
import { isValidUUID } from "@/lib/utils/validation"
import type { Person, PersonRole } from "../personnel-context"
import type { Material, MaterialGroup } from "../materials-context"

/**
 * The roster and the depot, as state of the ONE board provider. They used to be
 * two providers of their own (PersonnelProvider, MaterialsProvider) that loaded on
 * an Ereignis switch – and then the board load fetched both again and replaced
 * their state: two requests, one flicker guard. Now only the board load fills
 * them (`useBoardSync`, with `skipStateUpdate`), and `usePersonnel()` /
 * `useMaterials()` are selectors over `useOperations()`.
 *
 * `refreshX()` without options still writes the raw list into state – the
 * attendance dialog does that after a check-in, until the next board load
 * reconciles it.
 */

const apiPersonToPerson = (apiPerson: ApiPersonnel): Person => ({
  id: String(apiPerson.id),
  name: apiPerson.name,
  kennung: apiPerson.kennung ?? null,
  role: apiPerson.role as PersonRole,
  status: apiPerson.status === "unavailable" ? "unavailable" : "available",
  tags: apiPerson.tags || [],
  roleSortOrder: apiPerson.role_sort_order,
  diveraLinked: apiPerson.divera_linked ?? false,
  checkedInAt: apiPerson.checked_in_at ?? null,
  plannedFrom: apiPerson.planned_from ?? null,
  plannedUntil: apiPerson.planned_until ?? null,
})

// `status` is seeded from the legacy mirror and then OVERWRITTEN per Ereignis by
// the board (deployment). Readiness is carried separately in `outOfService`,
// which nothing recomputes — that is the whole point: the board used to derive
// one field from the assignments and thereby erase the defect.
const apiMaterialToMaterial = (apiMat: ApiMaterialResource): Material => ({
  id: String(apiMat.id),
  name: apiMat.name,
  category: apiMat.location || "General",
  type: apiMat.type || "Sonstiges",
  status: apiMat.status === "available" ? "available" : "assigned",
  outOfService: apiMat.out_of_service ?? false,
  outOfServiceSince: apiMat.out_of_service_since ?? null,
  categorySortOrder: apiMat.location_sort_order,
  consumable: apiMat.consumable ?? false,
  groupId: apiMat.group_id ? String(apiMat.group_id) : null,
})

const apiGroupToGroup = (apiGroup: ApiMaterialGroup): MaterialGroup => ({
  id: String(apiGroup.id),
  name: apiGroup.name,
  description: apiGroup.description,
  location: apiGroup.location,
  materialIds: apiGroup.materials.map((m) => String(m.id)),
})

type RefreshOptions = {
  /**
   * Return the list without writing it to state — the board load owns the state
   * and writes the reconciled, event-scoped list in one go (no flicker where
   * every person briefly reads as available). With it, a failed fetch REJECTS
   * instead of resolving to [].
   */
  skipStateUpdate?: boolean
}

/** One read of an Ereignis's roster: the people checked in, and everybody else a picker may take. */
export type RosterRead = { checkedIn: Person[]; notCheckedIn: Person[] }

/**
 * The roster of the selected Ereignis from ONE read: `personnel` are the people checked in (the
 * person bar, the board's reconciliation), `notCheckedIn` everybody else a picker may still
 * take – the station's roster and the Ereignis's own guests, without the people marked «nicht
 * verfügbar» (the server refuses their check-in). Picking one of them checks them in with the
 * assignment (`check_in` on the assign routes). With `skipStateUpdate` neither list is written:
 * the board load writes both when it accepts the snapshot they belong to.
 */
export function usePersonnelList(eventId: string | null) {
  const [personnel, setPersonnel] = useState<Person[]>([])
  const [notCheckedIn, setNotCheckedIn] = useState<Person[]>([])
  // Deduplicate the "failed to load" toast across one outage — the board load
  // runs on every poll and broadcast, so an outage would fire it dozens of
  // times a minute.
  const hasShownLoadErrorRef = useRef(false)
  /** The Ereignis on screen: a check-in that ends after a switch must not bring its own roster. */
  const shownEventId = useRef(eventId)
  useEffect(() => {
    shownEventId.current = eventId
  }, [eventId])

  const refreshPersonnel = useCallback(
    async (options?: RefreshOptions): Promise<RosterRead> => {
      const write = (read: RosterRead) => {
        if (!options?.skipStateUpdate) {
          setPersonnel(read.checkedIn)
          setNotCheckedIn(read.notCheckedIn)
        }
        return read
      }
      if (!eventId || !isValidUUID(eventId)) return write({ checkedIn: [], notCheckedIn: [] })
      try {
        const roster = await apiClient.getAllPersonnel({ event_id: eventId })
        const read: RosterRead = {
          checkedIn: roster.filter((person) => person.checked_in).map(apiPersonToPerson),
          notCheckedIn: roster
            .filter((person) => !person.checked_in && person.status !== "unavailable")
            .map((person) => ({ ...apiPersonToPerson(person), notCheckedIn: true })),
        }
        hasShownLoadErrorRef.current = false
        return shownEventId.current === eventId ? write(read) : read
      } catch (error) {
        console.error("Failed to load personnel:", error)
        // The board's own load is the page head's or the error panel's to say, and no answer at
        // all is the outage's (one voice: lib/api/http.ts).
        if (!options?.skipStateUpdate && !hasShownLoadErrorRef.current && !NetworkError.isNetworkError(error)) {
          hasShownLoadErrorRef.current = true
          toast.error(translateOutsideReact("notifications.personnel.loadFailedTitle"), {
            description: translateOutsideReact("notifications.personnel.loadFailedDescription"),
          })
        }
        // The board (skipStateUpdate) owns the state and must see the failure:
        // an empty list here would read as «nobody checked in» and strip every
        // crew off every card on the next reload.
        if (options?.skipStateUpdate) throw error
        return { checkedIn: [], notCheckedIn: [] }
      }
    },
    [eventId],
  )

  return { personnel, setPersonnel, notCheckedIn, setNotCheckedIn, refreshPersonnel }
}

/**
 * id → name for everybody who could be on an Auftrag: the WHOLE roster with the Ereignis's own
 * guests, not checked-in-only. A route assignment outlives a check-out on purpose (the board
 * warns and proceeds, /feld lets somebody go home while still assigned), and a route chip, the
 * Funkspruch and the printout must still name them. Fetched once per sign-in and Ereignis: it
 * answers «what is this id called», not who is on duty.
 */
export function useRosterNames(eventId: string | null, authReady: boolean): ReadonlyMap<string, string> {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map())
  useEffect(() => {
    if (!authReady) return
    const scope = eventId && isValidUUID(eventId) ? eventId : null
    apiClient
      .getAllPersonnel(scope ? { event_id: scope } : undefined)
      .then((list) => setNames(new Map(list.map((person) => [String(person.id), person.name]))))
      .catch(() => {
        // Silent: names fall back to the live roster, then «Unbekannt».
      })
  }, [authReady, eventId])
  return names
}

/** The depot (station-wide, deployment per Ereignis) and its material groups. */
export function useMaterialList(eventId: string | null) {
  const [materials, setMaterials] = useState<Material[]>([])
  const [materialGroups, setMaterialGroups] = useState<MaterialGroup[]>([])
  // Toast deduplication across an outage, as for the roster.
  const hasShownMaterialsErrorRef = useRef(false)
  const hasShownGroupsErrorRef = useRef(false)
  const hasEvent = !!eventId && isValidUUID(eventId)

  /** The Module, or null when they could not be read (it toasts once per outage). Read
   *  beside every board load (`readMaterialGroups` in use-board-sync): a Modul renamed in
   *  Einstellungen moves the sync version (hunt follow-up 25.11.), and the load it starts
   *  must show the new name. A lost answer marks no outage: the board's own reads speak for
   *  the connection, and this one may end after they succeeded. */
  const loadMaterialGroups = useCallback(async (): Promise<MaterialGroup[] | null> => {
    try {
      const apiGroups = await apiClient.getMaterialGroups({ reportsOutage: false })
      hasShownGroupsErrorRef.current = false
      return apiGroups.map(apiGroupToGroup)
    } catch (error) {
      console.error("Failed to load material groups:", error)
      if (!hasShownGroupsErrorRef.current && !NetworkError.isNetworkError(error)) {
        hasShownGroupsErrorRef.current = showFailedRead(translateOutsideReact("notifications.materials.groupsLoadFailed"))
      }
      return null
    }
  }, [])

  const refreshMaterials = useCallback(
    async (options?: RefreshOptions): Promise<Material[]> => {
      if (!hasEvent) {
        if (!options?.skipStateUpdate) setMaterials([])
        return []
      }
      try {
        const materialsList = (await apiClient.getAllMaterials()).map(apiMaterialToMaterial)
        if (!options?.skipStateUpdate) setMaterials(materialsList)
        hasShownMaterialsErrorRef.current = false
        return materialsList
      } catch (error) {
        console.error("Failed to load materials:", error)
        if (!options?.skipStateUpdate && !hasShownMaterialsErrorRef.current && !NetworkError.isNetworkError(error)) {
          hasShownMaterialsErrorRef.current = true
          toast.error(translateOutsideReact("notifications.materials.loadFailedTitle"), {
            description: translateOutsideReact("notifications.materials.loadFailedDescription"),
          })
        }
        // Same contract as the roster: the board must see the failure.
        if (options?.skipStateUpdate) throw error
        return []
      }
    },
    [hasEvent],
  )

  /** Set or clear «Nicht einsatzbereit». The ONE write path for the flag on the
   *  board side — the sidebar's right-click menu calls it, and the
   *  Materialverwaltung sends the same `{ out_of_service }` PUT. Optimistic,
   *  and rolls back on failure. */
  const setMaterialOutOfService = useCallback(
    async (materialId: string, outOfService: boolean) => {
      const previous = materials.find((m) => m.id === materialId)
      // Optimistic: the sidebar row has to change shape under the cursor, not
      // after a round trip. `out_of_service_since` is server-stamped, so the
      // local guess is only good until the response replaces it.
      setMaterials((list) =>
        list.map((m) =>
          m.id === materialId
            ? { ...m, outOfService, outOfServiceSince: outOfService ? new Date().toISOString() : null }
            : m,
        ),
      )
      try {
        const updated = await apiClient.updateMaterialResource(materialId, { out_of_service: outOfService })
        setMaterials((list) =>
          list.map((m) =>
            m.id === materialId
              ? { ...m, outOfService: updated.out_of_service, outOfServiceSince: updated.out_of_service_since }
              : m,
          ),
        )
      } catch (error) {
        console.error("Failed to change material readiness:", error)
        if (previous) {
          setMaterials((list) =>
            list.map((m) =>
              // A newer change of the same row stays.
              m.id === materialId && m.outOfService === outOfService
                ? { ...m, outOfService: previous.outOfService, outOfServiceSince: previous.outOfServiceSince }
                : m,
            ),
          )
        }
        toast.error(translateOutsideReact("notifications.materials.readinessFailedTitle"), {
          description: translateOutsideReact("notifications.materials.readinessFailedDescription"),
        })
      }
    },
    [materials],
  )

  return { materials, setMaterials, materialGroups, setMaterialGroups, refreshMaterials, loadMaterialGroups, setMaterialOutOfService }
}
