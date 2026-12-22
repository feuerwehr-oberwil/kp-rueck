'use client'

import { useCallback } from 'react'
import { useTranslations } from 'next-intl'

import { stationFunctionLabel } from '@/components/kanban/person-function-labels'
import { useGroups } from '@/lib/contexts/groups-context'
import { useOperations } from '@/lib/contexts/operations-context'
import { getIncidentRefParts } from '@/lib/incident-types'
import { personFunctionItems } from '@/lib/person-functions'

/**
 * What still binds a person, named short: every Einsatz (crew or Reko), every Auftrag and every
 * function – «14 · Talstrasse 25, Fahrer Mowa». `null` when nothing does.
 *
 * The Appell's row and its check-out question, on the board and on the phone. The same set as the
 * server's `only_if_free` (backend `check_out_personnel`), so the question names what a refusal means.
 */
export function usePersonHeldLabel(): (person: { id: string }) => string | null {
  const { operations, personnel } = useOperations()
  const { groups, getGroupResources } = useGroups()
  const t = useTranslations('kanban')

  return useCallback(
    ({ id }) => {
      const held = operations
        .filter((op) => op.status !== 'complete' && (op.assignedReko?.id === id || op.crew.some((m) => m.personnelId === id)))
        .map((op) => getIncidentRefParts(op).head)
      for (const group of groups) {
        if (getGroupResources(group.id).personnel.some((p) => p.resourceId === id)) held.push(group.name)
      }
      const person = personnel.find((p) => p.id === id)
      if (person?.isDriver) {
        held.push(person.driverVehicleName ? t('person.driverFunction', { vehicle: person.driverVehicleName }) : t('personMenu.driver'))
      }
      for (const item of person ? personFunctionItems(person, [], new Map()) : []) {
        if (item.kind === 'station' && item.held) held.push(stationFunctionLabel(t, item.functionType))
      }
      return held.length > 0 ? held.join(', ') : null
    },
    [operations, personnel, groups, getGroupResources, t],
  )
}
