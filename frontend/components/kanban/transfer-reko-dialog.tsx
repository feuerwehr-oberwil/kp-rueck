"use client"

import { useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import { ArrowLeft } from "lucide-react"
import { PickerDialog } from "@/components/ui/picker-dialog"
import { Button } from "@/components/ui/button"
import { EmptyState, SearchEmptyState } from "@/components/ui/empty-state"
import { SearchInput } from "@/components/ui/search-input"
import { usePersonMatcher } from "@/lib/hooks/use-person-matcher"
import { FormMessage } from "@/components/ui/form-message"
import { ShellLoader } from "@/components/ui/shell-loader"
import { PersonPickTile } from "@/components/kanban/assignment-list-section"
import { einsatzWhere, usePersonTileFacts } from "@/components/kanban/person-tile-facts"
import { type Person } from "@/lib/contexts/personnel-context"
import { apiClient } from "@/lib/api-client"
import { useEvent } from "@/lib/contexts/event-context"
import { useOperations } from "@/lib/contexts/operations-context"
import { useGroups } from "@/lib/contexts/groups-context"
import { sayCheckedIn, MarkRekoRow, NotCheckedInTiles, REKO_PICK_MESSAGE_ID, useRekoCandidatePicker } from "@/components/incidents/assign-reko-dialog"
import { refusalReason } from "@/lib/assignment-refusal"
import { toast } from "sonner"

interface TransferRekoDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  fromPerson: Person | null
  rekoPersonnel: Person[]
  onTransferred: () => void
}

/**
 * «Rekos übertragen»: hand all open Reko-Aufträge of `fromPerson` to another person – the
 * other Reko people as person tiles (ENT-10 A) with their «where · roles» line, one to
 * choose (radio dot), «Übernehmen» transfers.
 * «Person als Reko markieren» lists the checked-in people who are not Reko yet; the ticked
 * one is marked and gets the Rekos in one request. A bottom sheet on the phone (`PickerDialog`).
 */
export function TransferRekoDialog({
  open,
  onOpenChange,
  fromPerson,
  rekoPersonnel,
  onTransferred,
}: TransferRekoDialogProps) {
  const t = useTranslations('kanban')
  const tAssign = useTranslations('incidents.assignReko')
  const tPick = useTranslations('common.personPick')
  const { selectedEvent } = useEvent()
  const { personnel, notCheckedIn, operations } = useOperations()
  const matchesPerson = usePersonMatcher()
  const [search, setSearch] = useState("")
  const { groups } = useGroups()
  const factsOf = usePersonTileFacts()
  const [isTransferring, setIsTransferring] = useState(false)
  const [markMode, setMarkMode] = useState(false)
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [pickMessage, setPickMessage] = useState<string | null>(null)
  const mark = useRekoCandidatePicker({ personnel, operations, disabled: isTransferring })
  const resetMark = mark.reset

  useEffect(() => {
    if (!open) return
    setMarkMode(false)
    setChosenId(null)
    setPickMessage(null)
    setSearch("")
    resetMark()
  }, [open, resetMark])

  if (!fromPerson) return null

  // The other Reko people of the Ereignis: the ones checked in, then the ones who are not
  // (the handover checks them in). One search over both.
  const targetOptions = [...rekoPersonnel, ...notCheckedIn.filter((person) => person.isReko)].filter(
    (person) => person.id !== fromPerson.id,
  )
  const targetHits = search.trim() ? targetOptions.filter((person) => matchesPerson(person, search)) : targetOptions

  const handleTransfer = async (toPerson: Person) => {
    if (!selectedEvent) return
    try {
      await apiClient.transferRekoAssignments(fromPerson.id, toPerson.id, selectedEvent.id, {
        checkIn: !!toPerson.notCheckedIn,
      })
      if (toPerson.notCheckedIn) sayCheckedIn(toPerson.name)
      onTransferred()
      onOpenChange(false)
    } catch (error) {
      toast.error(t('transferReko.failed'), { description: refusalReason(error) ?? undefined })
    }
  }

  /** Mark + hand over, with the check-in of somebody from «Nicht eingecheckt»: one request. */
  const handleMarkAndTransfer = async (toPerson: Person) => {
    if (!selectedEvent) return
    try {
      await apiClient.transferRekoAssignments(fromPerson.id, toPerson.id, selectedEvent.id, {
        markAsReko: true,
        checkIn: !!toPerson.notCheckedIn,
      })
      if (toPerson.notCheckedIn) sayCheckedIn(toPerson.name)
      onTransferred()
      onOpenChange(false)
    } catch (error) {
      toast.error(t('transferReko.markAndTransferFailed'), { description: refusalReason(error) ?? undefined })
    }
  }

  /** «Übernehmen»: transfer to the ticked person (marking them Reko first in the mark
   *  list). Nothing ticked is said above the list, never a greyed-out button. */
  const applyChoice = async () => {
    const target = markMode ? mark.chosen : targetOptions.find((person) => person.id === chosenId) ?? null
    if (!target) {
      setPickMessage(tPick('noneChosen'))
      return
    }
    setIsTransferring(true)
    try {
      await (markMode ? handleMarkAndTransfer(target) : handleTransfer(target))
    } finally {
      setIsTransferring(false)
    }
  }

  const switchMode = (next: boolean) => {
    setMarkMode(next)
    setPickMessage(null)
  }

  const targetTile = (person: Person) => {
    // Every target is Reko – «Reko» on each tile would say nothing.
    const { where, roles, plan } = factsOf(person, { elsewhere: einsatzWhere(person.id, operations, groups), omitReko: true })
    return (
      <PersonPickTile
        key={person.id}
        name={person.name}
        personnelId={person.id}
        kennung={person.kennung ?? null}
        rank={person.role}
        where={where}
        roles={roles}
        plan={plan}
        single
        checked={chosenId === person.id}
        disabled={isTransferring}
        onClick={() => {
          setChosenId((current) => (current === person.id ? null : person.id))
          setPickMessage(null)
        }}
      />
    )
  }

  return (
    <PickerDialog
      open={open}
      onOpenChange={onOpenChange}
      title={markMode ? tAssign('markExisting') : t('transferReko.title')}
      description={t('transferReko.description', { name: fromPerson.name })}
      radioGroupLabel={markMode ? tAssign('markExisting') : t('transferReko.title')}
      toolbar={
        <>
          {markMode ? (
            <>
              <Button variant="ghost" size="sm" className="-ml-2 self-start" onClick={() => switchMode(false)}>
                <ArrowLeft className="size-3.5" />
                {tAssign('back')}
              </Button>
              {mark.searchField}
            </>
          ) : (
            <>
              {targetOptions.length > 0 && (
                <SearchInput value={search} onValueChange={setSearch} placeholder={tAssign('markSearchPlaceholder')} />
              )}
              <MarkRekoRow onClick={() => switchMode(true)} />
            </>
          )}
          <FormMessage id={REKO_PICK_MESSAGE_ID}>{pickMessage}</FormMessage>
        </>
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isTransferring}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void applyChoice()} disabled={isTransferring}>
            {isTransferring && <ShellLoader className="size-4" />}
            {tPick('apply')}
          </Button>
        </>
      }
    >
      {markMode ? (
        mark.list
      ) : targetOptions.length === 0 ? (
        <EmptyState compact title={t('transferReko.noOthers')} />
      ) : targetHits.length === 0 ? (
        <SearchEmptyState query={search} onClear={() => setSearch("")} />
      ) : (
        <>
          {targetHits.filter((person) => !person.notCheckedIn).map(targetTile)}
          <NotCheckedInTiles>{targetHits.filter((person) => person.notCheckedIn).map(targetTile)}</NotCheckedInTiles>
        </>
      )}
    </PickerDialog>
  )
}
