'use client'

import { AlarmInboxSheet } from '@/components/alarm-inbox/alarm-inbox-sheet'
import { AuftragStopPrompt } from '@/components/auftrag-stop-prompt'
import { StatusConflictDialog } from '@/components/kanban/status-conflict-dialog'
import { ResourceConflictPrompt } from '@/components/resource-conflict-prompt'
import { VehicleDriverPrompt } from '@/components/vehicle-driver-prompt'

/**
 * The questions any page can raise, and the Alarmeingang: mounted once by the root layout
 * (`AppPromptsHost`), as one lazy chunk (`components/lazy-surfaces.ts`). Each reads what is open from
 * a context or a store, so a question asked before the chunk is in shows as soon as it is. A new one
 * goes into the host's list too.
 */
export function AppPrompts() {
  return (
    <>
      <VehicleDriverPrompt />
      <ResourceConflictPrompt />
      <AuftragStopPrompt />
      <StatusConflictDialog />
      {/* The Alarmeingang: one sheet over whichever page opened it. */}
      <AlarmInboxSheet />
    </>
  )
}
