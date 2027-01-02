'use client'

import { useMemo } from 'react'
import { useTranslations } from 'next-intl'

import { stationFunctionLabel } from '@/components/kanban/person-function-labels'
import { useGroups } from '@/lib/contexts/groups-context'
import { useOperations } from '@/lib/contexts/operations-context'
import { getIncidentRefParts } from '@/lib/incident-types'
import { personFunctionItems } from '@/lib/person-functions'

/**
 * What still binds each person, named short: every Einsatz (crew or Reko), every Auftrag and every
 * function – «14 · Talstrasse 25, Fahrer Mowa». Nobody free is in the map.
 *
 * The Appell's rows and its check-out question. Built in one pass over the board, so a list of
 * a hundred rows does not search it a hundred times. The same set as the server's `only_if_free`
 * (backend `check_out_personnel`), so the question names what a refusal means.
 */
export function usePersonHeldLabels(): ReadonlyMap<string, string> {
  const { operations, personnel } = useOperations()
  const { groups, getGroupResources } = useGroups()
  const t = useTranslations('kanban')

  return useMemo(() => {
    const held = new Map<string, string[]>()
    const add = (id: string, what: string) => {
      const list = held.get(id)
      if (list) list.push(what)
      else held.set(id, [what])
    }
    for (const op of operations) {
      if (op.status === 'complete') continue
      const head = getIncidentRefParts(op).head
      const bound = new Set(op.crew.map((member) => member.personnelId))
      if (op.assignedReko) bound.add(op.assignedReko.id)
      for (const id of bound) if (id) add(id, head)
    }
    for (const group of groups) {
      for (const member of getGroupResources(group.id).personnel) add(member.resourceId, group.name)
    }
    for (const person of personnel) {
      if (person.isDriver) {
        add(person.id, person.driverVehicleName ? t('person.driverFunction', { vehicle: person.driverVehicleName }) : t('personMenu.driver'))
      }
      for (const item of personFunctionItems(person, [], new Map())) {
        if (item.kind === 'station' && item.held) add(person.id, stationFunctionLabel(t, item.functionType))
      }
    }
    return new Map([...held].map(([id, list]) => [id, list.join(', ')]))
  }, [operations, personnel, groups, getGroupResources, t])
}
