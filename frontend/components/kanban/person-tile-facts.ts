"use client"

import { useCallback } from "react"
import { useTranslations } from "next-intl"
import { Binoculars, LogIn, MonitorCog, Phone, Truck, UserX, Warehouse } from "lucide-react"
import { useMinuteTick } from "@/components/ui/incident-time"
import type { PersonWhere, TileRole } from "@/components/kanban/assignment-list-section"
import type { Operation } from "@/lib/contexts/operations-context"
import type { Person } from "@/lib/contexts/personnel-context"
import type { IncidentGroup } from "@/lib/types/groups"
import { getIncidentRefLabel } from "@/lib/incident-types"
import { formatDuration } from "@/lib/duration"
import { formatTime } from "@/lib/format-time"
import { minutesUntil, planFact } from "@/lib/planned-times"

/**
 * The person's plan on the tile: «bis 22:00» (amber when `soon`) or «ab 20:00», and – for a
 * person leaving within `PLAN_SOON_MINUTES` – the advice the tile shows once ticked. Advice
 * only: a picker never refuses anybody for it.
 */
export type TilePlan = { label: string; soon: boolean; advice: string | null }

/** What `PersonTileLine` shows after the rank: where the person is, what else they hold, until when. */
export type PersonTileFacts = { where: PersonWhere | null; roles: TileRole[]; plan: TilePlan | null }

type FactsOptions = {
  /** Where the person is bound besides here (an Einsatz or Auftrag) – the picker works it out,
   *  because only it knows what «here» is. Beats every place-like role. */
  elsewhere: PersonWhere | null
  /** Reko although the person row does not say so yet (the board's own Reko ids). */
  isReko?: boolean
  /** The picker only lists Reko people («Rekos übertragen»): «Reko» on every tile is noise. */
  omitReko?: boolean
  /** The picker chooses the driver of THIS vehicle: driving it says nothing new («aktuell»
   *  does), and driving ANOTHER vehicle is a place – taking the person moves them off it. */
  driverFor?: string
  /** The person holds the job this picker gives already: picking them sends nothing, so a
   *  person who is not checked in says only that, with no promise of a check-in. */
  holdsIt?: boolean
}

/**
 * The one «where · roles · bis» rule of every person tile (crew grid, Fahrer, Reko pickers): the
 * Ereignis roles a person holds – Reko, Magazin, Telefondienst, KP, the driven vehicle last –
 * where they are, and their plan («bis 22:00», `planned_until` from the Appell / check-in).
 * A person who is not checked in says «wird eingecheckt» first – «nicht eingecheckt» when they
 * hold the job already (`holdsIt`).
 * `elsewhere` (an Einsatz/Auftrag) wins the where slot; otherwise the first role that IS a
 * place takes it. The driven vehicle is not a place, except in the Fahrer picker
 * (`driverFor`). Facts only – a picker never refuses a person because of them.
 *
 * Returns a function so a list renders every tile through the same translations.
 */
export function usePersonTileFacts(): (person: Person, options: FactsOptions) => PersonTileFacts {
  const t = useTranslations("kanban")
  const tDriver = useTranslations("incidents.driver")
  const tPick = useTranslations("common.personPick")
  // «geht in 20'» counts down while the picker is open.
  useMinuteTick()
  return useCallback((person, { elsewhere, isReko, omitReko, driverFor, holdsIt }) => {
    const held: (TileRole & { place: boolean })[] = []
    if (!omitReko && (person.isReko || isReko)) held.push({ label: t("common.reko"), Icon: Binoculars, place: true })
    if (person.isMagazin) held.push({ label: t("common.magazin"), Icon: Warehouse, place: true })
    if (person.isTelefondienst) held.push({ label: t("common.telefondienst"), Icon: Phone, place: true })
    if (person.isKommandoposten) held.push({ label: t("common.kommandoposten"), Icon: MonitorCog, place: true })
    if (person.isDriver && !(driverFor && person.driverVehicleId === driverFor)) {
      const vehicle = person.driverVehicleName || t("assignmentDialog.driverBadge")
      held.push(driverFor
        ? { label: tDriver("drivesVehicle", { vehicle }), Icon: Truck, place: true }
        : { label: vehicle, Icon: Truck, place: false })
    }
    const placeRole = elsewhere ? undefined : held.find((role) => role.place)
    // Said before the pick: taking this person checks them in (`Person.notCheckedIn`).
    const checksIn: TileRole[] = !person.notCheckedIn
      ? []
      : holdsIt ? [{ label: tPick("notCheckedIn"), Icon: UserX }] : [{ label: tPick("checksIn"), Icon: LogIn }]
    return {
      where: elsewhere ?? (placeRole ? { head: placeRole.label, full: placeRole.label, Icon: placeRole.Icon } : null),
      roles: [...checksIn, ...held.filter((role) => role !== placeRole).map(({ label, Icon }) => ({ label, Icon }))],
      plan: tilePlan(person, Date.now(), tPick),
    }
  }, [t, tDriver, tPick])
}

/** `TilePlan` at `now`, in the `common.personPick` copy. */
export function tilePlan(
  person: Pick<Person, "plannedFrom" | "plannedUntil">,
  now: number,
  t: (key: string, values?: Record<string, string>) => string,
): TilePlan | null {
  const fact = planFact(person, now)
  if (!fact) return null
  const time = formatTime(fact.at)
  if (fact.kind === "from") return { label: t("planFrom", { time }), soon: false, advice: null }
  const left = minutesUntil(fact.at, now) ?? 0
  return {
    label: t("planUntil", { time }),
    soon: fact.soon,
    advice: !fact.soon
      ? null
      : left > 0
        ? t("leavesSoon", { time, duration: formatDuration(left * 60_000) })
        : t("leftAlready", { time }),
  }
}

/**
 * The Einsätze a person is on the crew of and the Aufträge whose crew they are, as a where-note
 * («Hauptstrasse 5 +1», «Sturmholz»), or null. An Auftrag's crew holds no row on its stops, so
 * without `groups` a person out on an Auftrag read as free in the Fahrer and Reko pickers.
 */
export function einsatzWhere(
  personId: string,
  operations: readonly Operation[],
  groups: readonly Pick<IncidentGroup, "name" | "assignments">[] = [],
): PersonWhere | null {
  const labels = [
    ...operations
      .filter((op) => op.crew.some((member) => member.personnelId === personId))
      .map((op) => getIncidentRefLabel(op, 40)),
    ...groups
      .filter((group) => group.assignments.some((a) => a.resourceType === "personnel" && a.resourceId === personId))
      .map((group) => group.name),
  ]
  if (labels.length === 0) return null
  return { head: labels.length > 1 ? `${labels[0]} +${labels.length - 1}` : labels[0], full: labels.join(", ") }
}
