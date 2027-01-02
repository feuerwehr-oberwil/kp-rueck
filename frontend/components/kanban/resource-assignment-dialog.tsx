"use client"

import { useState, useMemo, useEffect, useRef } from "react"
import { useEffectEvent } from "@/lib/hooks/use-effect-event"
import { useTranslations } from "next-intl"
import { ResponsiveDialog, ResponsiveDialogBody, ResponsiveDialogFooter, ResponsiveDialogToolbar } from "@/components/ui/responsive-dialog"
import { useIsMobile } from "@/components/ui/use-mobile"
import { SurfaceStep, SurfaceStepEscHint, useOpeningSurface } from "@/components/ui/surface-step"
import { Button } from "@/components/ui/button"
import { ShellLoader } from "@/components/ui/shell-loader"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useOperations, type Person, type Material } from "@/lib/contexts/operations-context"
import { useVehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import { getIncidentLocationLabel } from "@/lib/incident-types"
import { usePersonTileFacts } from "@/components/kanban/person-tile-facts"
import { type PersonWhere } from "@/components/kanban/assignment-list-section"
import { MaterialAssignmentList } from "@/components/kanban/material-assignment-list"
import { useAssignmentOccupancy } from "@/components/kanban/assignment-occupancy"
import { useStagedMoves } from "@/components/kanban/assignment-staged-moves"
import { useTickChanges } from "@/components/kanban/use-tick-changes"
import { useAssignmentSections } from "@/components/kanban/assignment-sections"
import { type AssignmentResource, useAssignmentFilters } from "@/components/kanban/assignment-filters"
import { AssignmentFilterControls } from "@/components/kanban/assignment-filter-controls"
import { AssignmentEmptyState } from "@/components/kanban/assignment-empty-state"
import { AssignmentConfirmDialogs } from "@/components/kanban/assignment-confirm-dialogs"
import { CrewAssignmentList } from "@/components/kanban/crew-assignment-list"
import { type AssignableVehicle, VehicleAssignmentList } from "@/components/kanban/vehicle-assignment-list"
import { usePersonNaming } from "@/components/person-name"
import { drawnPickTiles, onPickerKeyDown, PICKER_FOOTER } from "@/components/ui/picker-keys"
import { withNotCheckedIn } from "@/lib/not-checked-in"

interface ResourceAssignmentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  resourceType: AssignmentResource | null
  operationId: string | null
  /** The search the dialog opens with — a field request's item (R13), so
   *  «Material zuweisen» on «Tauchpumpe Gr. ×2» lands on the pumps. */
  initialSearch?: string
  /** Whether the dialog is assigning to a single incident or to an Auftrag (route).
   *  Drives the title/label wording; defaults to 'incident'. */
  assignTarget?: 'incident' | 'route'
  /** Auftrag name shown in the title when assignTarget === 'route'. */
  routeName?: string
  /** The people checked in. The dialog adds the ones who are not (`useOperations().notCheckedIn`)
   *  as a block of their own; ticking one checks them in with the assignment. */
  personnel: Person[]
  /** «Nicht einsatzbereit» (readiness, which beats deployment) is resolved
   *  INSIDE the dialog from the operations context — every caller gets it
   *  without threading a flag through, and the context refreshes with every
   *  poll. `outOfService` remains as an optional caller-side override and is
   *  OR-ed with the context. A flagged vehicle stays visible and is not
   *  selectable; hiding it would leave the operator wondering where it went. */
  vehicles: AssignableVehicle[]
  materials: Material[]
  assignedPersonnelIds: string[]
  assignedVehicleIds: string[]
  assignedMaterials: string[] // Array of material IDs
  /** Personnel ids assigned as Reko for this incident (should be excluded from crew assignment) */
  rekoPersonnelIds?: string[]
  /** `checkIn`: the person was picked from «Nicht eingecheckt». */
  onAssignPerson: (personId: string, personName: string, operationId: string, checkIn: boolean) => void
  onAssignVehicle: (vehicleId: string, vehicleName: string, operationId: string) => void
  onAssignMaterial: (materialId: string, operationId: string) => void
  onRemovePerson: (operationId: string, personnelId: string) => void
  onRemoveVehicle: (operationId: string, vehicleId: string) => void
  onRemoveMaterial: (operationId: string, materialId: string) => void
  zuFuss?: boolean
  onToggleZuFuss?: () => void
  occupiedPersonnelIds?: Set<string>
  occupiedVehicleIds?: Set<string>
  occupiedMaterialIds?: Set<string>
  /** Vehicle id → «bleibt vor Ort». Shown per assigned vehicle so the choice
   *  can be made where the vehicle is assigned, not only on the incident card. */
  vehicleDriverStay?: ReadonlyMap<string, boolean>
  onToggleDriverStay?: (vehicleId: string) => void
  /** Opens the check-in link (the board's «Links & QR» sheet). Offered when
   *  nobody is checked in — the one way an empty crew list fills up. The
   *  dialog closes itself first. Omitted where there is no such sheet; the
   *  sentence still says where it is. */
  onShowCheckIn?: () => void
}

export function ResourceAssignmentDialog({
  open,
  onOpenChange,
  resourceType,
  operationId,
  initialSearch,
  assignTarget = 'incident',
  routeName,
  personnel,
  vehicles,
  materials,
  assignedPersonnelIds,
  assignedVehicleIds,
  assignedMaterials,
  rekoPersonnelIds = [],
  onAssignPerson,
  onAssignVehicle,
  onAssignMaterial,
  onRemovePerson,
  onRemoveVehicle,
  onRemoveMaterial,
  zuFuss = false,
  onToggleZuFuss,
  occupiedPersonnelIds = new Set(),
  occupiedVehicleIds = new Set(),
  occupiedMaterialIds = new Set(),
  vehicleDriverStay,
  onToggleDriverStay,
  onShowCheckIn,
}: ResourceAssignmentDialogProps) {
  const t = useTranslations('kanban')
  // Below 768px the dialog is a bottom sheet (see PHONE below).
  const isMobile = useIsMobile()
  // The Einsatz-Detail (an L window) this dialog was opened from, if any – then it is a step there.
  const stepHost = useOpeningSurface(open, { wideOnly: true })
  const { outOfServiceVehicleIds, operations, notCheckedIn } = useOperations()
  // Who drives what, live. Assigning a vehicle without knowing whether anybody
  // is driving it is how a Fahrzeug reaches a Schadenplatz on the board and
  // nowhere else — the driver is the half of "TLF 1 is available" that the
  // fleet list does not carry. Loaded only while the dialog is open.
  const vehicleDrivers = useVehicleDrivers()
  const naming = usePersonNaming()
  const [justAssigned, setJustAssigned] = useState<string | null>(null)
  // The 600 ms «just assigned» flash on a tile. One timer at a time, cleared on
  // unmount so it never sets state on a dialog that is gone.
  const justAssignedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const flashJustAssigned = (id: string) => {
    setJustAssigned(id)
    clearTimeout(justAssignedTimerRef.current)
    justAssignedTimerRef.current = setTimeout(() => setJustAssigned(null), 600)
  }
  useEffect(() => () => clearTimeout(justAssignedTimerRef.current), [])
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())

  // Crew and material ticks (deferred until «übernehmen»): the operator's changes over the latest
  // assigned list, so another desk's add or release while the picker is open stays.
  const crewTicks = useTickChanges(assignedPersonnelIds)
  const materialTicks = useTickChanges(assignedMaterials)
  const selectedPersonnel = crewTicks.selected
  const selectedMaterials = materialTicks.selected
  // A special-function person pending a double-booking confirmation before they
  // get ticked into the crew selection.
  const [confirmPerson, setConfirmPerson] = useState<Person | null>(null)
  // A material bound to another incident/Auftrag pending a "trotzdem zuweisen?"
  // confirmation before it gets ticked into the selection.
  const [confirmMaterial, setConfirmMaterial] = useState<Material | null>(null)
  // A person bound to another incident/Auftrag pending the same confirmation
  // (takes precedence over the special-function confirm — one confirm is enough).
  const [confirmOccupiedPerson, setConfirmOccupiedPerson] = useState<Person | null>(null)

  // Everyone of the Ereignis is selectable. People bound to another incident/Auftrag
  // or holding a special function sink into the «Gebunden» block below
  // (amber-flagged, confirm-guarded) instead of being hidden; the people who are not
  // checked in come last, in «Nicht eingecheckt» – but not somebody who went home while on THIS
  // Einsatz: they hold their row on it still (`checkedOutCrew`), so they are no addition.
  const selectablePersonnel = useMemo(() => {
    const retained = assignTarget === 'route' ? undefined : operations.find((op) => op.id === operationId)?.checkedOutCrew
    const onItStill = new Set(retained?.map((member) => member.personnelId))
    return withNotCheckedIn(personnel, notCheckedIn.filter((person) => !onItStill.has(person.id)))
  }, [personnel, notCheckedIn, operations, operationId, assignTarget])

  /**
   * Every role this person holds in the Ereignis — not just the first one.
   *
   * It used to return one, and the row then hid even that behind «Im Einsatz»
   * when the person was busy elsewhere. Both cost the operator the answer they
   * opened the dialog for: a Magaziner who also drives the TLF 1 read as
   * «Reko», and somebody on a Schadenplatz read as «Im Einsatz» with no hint
   * that taking them also takes the fleet's only driver. The driver's label
   * names the VEHICLE, because «Fahrer» alone raises the question it answers.
   * The rule itself is shared with the single pickers (`usePersonTileFacts`).
   */
  const factsOf = usePersonTileFacts()
  const tileFactsOf = (p: Person, elsewhere: PersonWhere | null) =>
    factsOf(p, { elsewhere, isReko: rekoPersonnelIds.includes(p.id) })
  const specialFunctionLabels = (p: Person): string[] => {
    // «wird eingecheckt» is no function: it must not ask the double-booking question.
    const { where, roles } = tileFactsOf({ ...p, notCheckedIn: undefined }, null)
    return [...(where ? [where.full] : []), ...roles.map((role) => role.label)]
  }

  const availableVehicles = useMemo(() => {
    // Show all vehicles — assigned ones appear checked and can be toggled off.
    // Keep occupied vehicles visible: selecting one invokes the standard
    // move/keep conflict prompt instead of silently hiding it.
    // «Nicht einsatzbereit» joins here from the operations context rather than
    // from the caller: the map and the Auftrag path used to pass bare fleet
    // lists, so a defective vehicle read as free on exactly those surfaces.
    return vehicles.map((v) => ({
      ...v,
      outOfService: (v.outOfService ?? false) || outOfServiceVehicleIds.has(v.id),
    }))
  }, [vehicles, outOfServiceVehicleIds])

  // For materials: show EVERYTHING — items bound to another incident/Auftrag stay
  // visible (amber-flagged) and need an explicit confirm instead of vanishing.
  const selectableMaterials = materials

  const {
    materialOccupancy,
    personOccupancy,
    occupiedElsewhereMaterialIds,
    vehicleElsewhereLabel,
    materialElsewhereLabel,
    personElsewhereLabel,
  } = useAssignmentOccupancy({
    assignTarget,
    operationId,
    materials,
    assignedPersonnelIds,
    assignedVehicleIds,
    assignedMaterials,
    occupiedPersonnelIds,
    occupiedVehicleIds,
    occupiedMaterialIds,
  })
  const { askConflict, releaseStaged, clearStagedMoves, movePending } = useStagedMoves({ assignTarget, operationId, routeName })
  const filters = useAssignmentFilters({
    open,
    resourceType,
    personnel: selectablePersonnel,
    vehicles: availableVehicles,
    materials: selectableMaterials,
    assignedVehicleIds,
  })
  const { setSearchQuery, groupedFilteredMaterials, emptyReason } = filters

  // Every open starts without changes: the tiles show the board. Only on the false→true edge,
  // so a background poll or WS push while the picker is open keeps the operator's ticks.
  const wasOpenRef = useRef(false)
  // Counts the openings, so an «übernehmen» that finishes after a close and reopen leaves the new
  // picker open (`handleConfirm`).
  const openSession = useRef(0)
  const resetCrewTicks = crewTicks.reset
  const resetMaterialTicks = materialTicks.reset
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openSession.current++
      resetCrewTicks()
      resetMaterialTicks()
      clearStagedMoves()
      if (initialSearch) setSearchQuery(initialSearch)
    }
    wasOpenRef.current = open
  }, [open, initialSearch, resetCrewTicks, resetMaterialTicks, clearStagedMoves, setSearchQuery])

  /** The Einsatz the title's «zu Einsatz» means, named under it (number + address), so the
   *  operator sees WHICH one before ticking. An Auftrag already names itself in the title. */
  const destination = useMemo(() => {
    if (assignTarget === 'route') return null
    const op = operations.find((o) => o.id === operationId)
    return op ? { number: op.number ?? null, place: getIncidentLocationLabel(op) } : null
  }, [assignTarget, operations, operationId])

  // One «übernehmen» at a time: a second click while releases run would free and assign twice.
  // The ref answers synchronously (a double click); `saving` freezes the picker meanwhile – no
  // tick, no close – so what «übernehmen» commits is what the operator sees.
  const committing = useRef(false)
  const [saving, setSaving] = useState(false)
  const close = () => {
    if (!committing.current) onOpenChange(false)
  }
  const onOpenChangeUnlessSaving = (next: boolean) => {
    if (next) onOpenChange(true)
    else close()
  }

  // Check if a resource is selected (for crew/materials) or assigned (for vehicles)
  const isPersonSelected = (personId: string) => selectedPersonnel.has(personId)
  const isVehicleAssigned = (vehicleId: string) => assignedVehicleIds.includes(vehicleId)
  const isMaterialSelected = (materialId: string) => selectedMaterials.has(materialId)

  // Toggle selection for crew (local state only, doesn't call API). `confirmed`: the tick came
  // through a confirm dialog and stays the operator's (`useTickChanges`).
  const addPersonToSelection = (person: Person, { confirmed = false } = {}) => {
    crewTicks.set([person.id], true, { confirmed })
    flashJustAssigned(person.id)
  }

  const handleTogglePersonSelection = (person: Person) => {
    if (committing.current) return
    // Deselecting is always immediate.
    if (selectedPersonnel.has(person.id)) {
      crewTicks.set([person.id], false)
      return
    }
    // Selecting someone bound to another incident/Auftrag → the shared
    // Doppelbelegung dialog (verschieben / auf beiden führen / abbrechen).
    // Takes precedence over the special-function confirm — one question is enough.
    const bindings = personOccupancy.get(person.id)
    if (bindings?.length) {
      askConflict('personnel', person.id, naming.inline(person), bindings, () => addPersonToSelection(person, { confirmed: true }))
      return
    }
    // Bound elsewhere but not resolvable to a concrete incident/route: nothing
    // to move it off, so it stays a plain confirm.
    if (personElsewhereLabel(person)) {
      setConfirmOccupiedPerson(person)
      return
    }
    // Selecting someone already busy in a special function → confirm first, so a
    // driver/reko/magazin isn't double-booked by a stray tap.
    if (specialFunctionLabels(person).length > 0) {
      setConfirmPerson(person)
      return
    }
    addPersonToSelection(person)
  }

  // Vehicles still use instant assignment
  const handleToggleVehicle = (vehicle: { id: string; name: string }) => {
    if (!operationId) return

    const isAssigned = isVehicleAssigned(vehicle.id)
    if (isAssigned) {
      onRemoveVehicle(operationId, vehicle.id)
    } else {
      onAssignVehicle(vehicle.id, vehicle.name, operationId)
      flashJustAssigned(vehicle.id)
    }
  }

  // Add a material to the local selection (free path or, `confirmed`, after the confirm).
  const addMaterialToSelection = (materialId: string, { confirmed = false } = {}) => {
    materialTicks.set([materialId], true, { confirmed })
    flashJustAssigned(materialId)
  }

  // Toggle selection for materials (local state only, doesn't call API)
  const handleToggleMaterialSelection = (material: Material) => {
    if (committing.current) return
    // Deselecting is always immediate.
    if (selectedMaterials.has(material.id)) {
      materialTicks.set([material.id], false)
      return
    }
    // Selecting a material bound to another incident/Auftrag → the same shared
    // Doppelbelegung dialog the crew list and drag & drop use.
    if (occupiedElsewhereMaterialIds.has(material.id)) {
      const bindings = materialOccupancy.get(material.id)
      if (bindings?.length) {
        askConflict('material', material.id, material.name, bindings, () => addMaterialToSelection(material.id, { confirmed: true }))
        return
      }
      setConfirmMaterial(material)
      return
    }
    addMaterialToSelection(material.id)
  }

  // Toggle all materials in a group at once (group headers pass FREE ids only —
  // occupied-elsewhere items are excluded and stay individual-confirm-only)
  const handleToggleGroupSelection = (groupMaterialIds: string[]) => {
    if (groupMaterialIds.length === 0 || committing.current) return
    // Only the members whose tick flips: an untouched tick stays the operator's own change.
    const allSelected = groupMaterialIds.every(id => selectedMaterials.has(id))
    if (allSelected) {
      materialTicks.set(groupMaterialIds, false)
    } else {
      materialTicks.set(groupMaterialIds.filter(id => !selectedMaterials.has(id)), true)
      flashJustAssigned(`group-${groupMaterialIds[0]}`)
    }
  }

  const { crewSections, vehicleSections, ungroupedMaterialSections, allBusyText } = useAssignmentSections({
    resourceType,
    filters,
    assignedPersonnelIds,
    isVehicleAssigned,
    vehicleElsewhereLabel,
    occupiedElsewhereMaterialIds,
    isMaterialSelected,
  })

  // A material depot named like an assigned vehicle («MoWa») is stock already on
  // scene. Depots are free text, so this one match is by name on purpose.
  const assignedVehicleNames = vehicles.filter((v) => assignedVehicleIds.includes(v.id)).map((v) => v.name)

  // Quick number-key assignment (1..9): press the Nth tile of the list – «Zu Fuss», a module's
  // header and the tiles of an open module count, a disabled tile too (its key does nothing),
  // the tiles of a closed one do not – the same action as clicking it. The onAssign*/onRemove* callbacks are wired by the parent, so in
  // route-assign mode this assigns to the Auftrag (via assignResource) exactly like clicking.
  // An effect event, so a key always sees the list of the latest render.
  const listRef = useRef<HTMLDivElement>(null)
  const onNumberKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const target = e.target as HTMLElement | null
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return
    // The compact «Filtern» menu has type-ahead of its own.
    if (target?.closest?.('[role="menu"]')) return
    // A question over the picker (the driver prompt, a confirm) owns its keys – also when its
    // focused button went disabled while it works and the key lands on the page body.
    const list = listRef.current
    const layers = document.querySelectorAll('[role="dialog"], [role="alertdialog"]')
    if (list && [...layers].some((layer) => !layer.contains(list))) return
    if (e.key.length !== 1 || e.key < "1" || e.key > "9") return
    const tile = drawnPickTiles(list)[Number(e.key) - 1]
    if (tile && !tile.matches(":disabled")) {
      e.preventDefault()
      tile.click()
    }
  })
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => onNumberKey(e)
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])

  // Commit changes on «N Änderungen übernehmen» (crew and materials). A failed staged release
  // keeps the dialog open with its ticks, so the operator sees what did not go through.
  const handleConfirm = async () => {
    if (!operationId) {
      onOpenChange(false)
      return
    }
    if (committing.current) return
    committing.current = true
    setSaving(true)
    const session = openSession.current
    let released = true
    try {
      // Process crew changes
      // Only the operator's own changes the board does not already show (`useTickChanges`).
      if (resourceType === 'crew') {
        const { add: toAdd, remove: toRemove } = crewTicks.pending()
        const currentAssigned = new Set(assignedPersonnelIds)

        // Ticked and already here (another desk assigned it since), but a staged move still has
        // to free it from where it was: «Jetzt verschieben» must not end as a double booking.
        for (const id of selectedPersonnel) {
          if (currentAssigned.has(id) && movePending('personnel', id) && !(await releaseStaged('personnel', id))) released = false
        }

        // Add new assignments
        for (const id of toAdd) {
          const person = selectablePersonnel.find(p => p.id === id)
          if (!person) continue
          if (await releaseStaged('personnel', person.id)) onAssignPerson(person.id, person.name, operationId, !!person.notCheckedIn)
          else released = false
        }

        // Remove unselected
        for (const id of toRemove) {
          onRemovePerson(operationId, id)
        }
      }

      // Process material changes
      if (resourceType === 'materials') {
        const { add: toAdd, remove: toRemove } = materialTicks.pending()
        const currentAssigned = new Set(assignedMaterials)

        for (const id of selectedMaterials) {
          if (currentAssigned.has(id) && movePending('material', id) && !(await releaseStaged('material', id))) released = false
        }

        // Add new assignments
        for (const id of toAdd) {
          if (await releaseStaged('material', id)) onAssignMaterial(id, operationId)
          else released = false
        }

        // Remove unselected
        for (const id of toRemove) {
          onRemoveMaterial(operationId, id)
        }
      }
    } finally {
      committing.current = false
      setSaving(false)
    }
    if (released && session === openSession.current) onOpenChange(false)
  }

  const getDialogTitle = () => {
    // An Auftrag (route) names the route in «…»; a plain incident reads «Mannschaft
    // zuweisen» – the Einsatz is named on the line under the title, and «… zu Einsatz
    // zuweisen» wrapped to two lines on a phone (hill climb r21).
    const route = assignTarget === 'route'
    const name = routeName ?? ''
    switch (resourceType) {
      case 'crew':
        return route
          ? name
            ? t('assignmentDialog.titleCrewRoute', { name })
            : t('assignmentDialog.titleCrewRouteGeneric')
          : t('assignmentDialog.titleCrewIncident')
      case 'vehicles':
        return route
          ? name
            ? t('assignmentDialog.titleVehiclesRoute', { name })
            : t('assignmentDialog.titleVehiclesRouteGeneric')
          : t('assignmentDialog.titleVehiclesIncident')
      case 'materials':
        return route
          ? name
            ? t('assignmentDialog.titleMaterialsRoute', { name })
            : t('assignmentDialog.titleMaterialsRouteGeneric')
          : t('assignmentDialog.titleMaterialsIncident')
      default:
        return t('assignmentDialog.titleDefault')
    }
  }

  const getDialogDescription = () => {
    switch (resourceType) {
      case 'crew':
        return t('assignmentDialog.selectedCountCrew', { selected: selectedPersonnel.size, total: selectablePersonnel.length })
      case 'vehicles':
        // Says what the footer cannot: a tap here is already the assignment (Astra kp-rueck-18).
        return (
          t('assignmentDialog.vehiclesAssigned', { count: assignedVehicleIds.length }) +
          (zuFuss ? t('assignmentDialog.zuFussSuffix') : '') +
          t('assignmentDialog.vehiclesApplyAtOnce')
        )
      case 'materials':
        return t('assignmentDialog.selectedCountMaterials', { selected: selectedMaterials.size, total: selectableMaterials.length })
      default:
        return ''
    }
  }

  // What «übernehmen» commits (`handleConfirm`), for the footer: the operator's own ticks the
  // board does not already show (`useTickChanges`), plus each ticked one a live update already
  // brought here whose staged move still has to free it. A ticked person gone from the roster
  // since (checked out on another desk) is skipped by the commit, so not counted. Vehicles
  // apply on the tap and never wait.
  const ticks = resourceType === 'crew' ? crewTicks : resourceType === 'materials' ? materialTicks : null
  const pendingTicks = ticks?.pending()
  let pendingChangeCount = 0
  if (pendingTicks) {
    const kind = resourceType === 'crew' ? 'personnel' : 'material'
    const onRoster = new Set(selectablePersonnel.map((p) => p.id))
    const added = kind === 'personnel' ? pendingTicks.add.filter((id) => onRoster.has(id)) : pendingTicks.add
    const assigned = new Set(kind === 'personnel' ? assignedPersonnelIds : assignedMaterials)
    const selected = kind === 'personnel' ? selectedPersonnel : selectedMaterials
    const staged = [...selected].filter((id) => assigned.has(id) && movePending(kind, id)).length
    pendingChangeCount = added.length + pendingTicks.remove.length + staged
  }

  const resourceList = (
    <div ref={listRef} className="space-y-2">
      {resourceType === 'crew' && (
        <CrewAssignmentList
          free={crewSections.free}
          busy={crewSections.busy}
          notCheckedIn={crewSections.notCheckedIn}
          allBusyText={allBusyText}
          isPersonSelected={isPersonSelected}
          justAssigned={justAssigned}
          tileFacts={(person) => tileFactsOf(person, personElsewhereLabel(person))}
          onTogglePerson={handleTogglePersonSelection}
        />
      )}

      {resourceType === 'vehicles' && (
        <VehicleAssignmentList
          free={vehicleSections.free}
          busy={vehicleSections.busy}
          allBusyText={allBusyText}
          emptyReason={emptyReason}
          zuFuss={zuFuss}
          onToggleZuFuss={onToggleZuFuss}
          isVehicleAssigned={isVehicleAssigned}
          justAssigned={justAssigned}
          vehicleElsewhereLabel={vehicleElsewhereLabel}
          vehicleDrivers={vehicleDrivers}
          vehicleDriverStay={vehicleDriverStay}
          onToggleDriverStay={onToggleDriverStay}
          onToggleVehicle={handleToggleVehicle}
        />
      )}

      {resourceType === 'materials' && (
        <MaterialAssignmentList
          groups={groupedFilteredMaterials.groups}
          ungroupedFree={ungroupedMaterialSections.free}
          ungroupedBusy={ungroupedMaterialSections.busy}
          allBusyText={allBusyText}
          selectedMaterials={selectedMaterials}
          occupiedElsewhereMaterialIds={occupiedElsewhereMaterialIds}
          materialElsewhereLabel={materialElsewhereLabel}
          assignedVehicles={assignedVehicleNames}
          justAssigned={justAssigned}
          expandedGroups={expandedGroups}
          onToggleExpanded={(groupId) => setExpandedGroups(prev => {
            const next = new Set(prev)
            if (next.has(groupId)) next.delete(groupId)
            else next.add(groupId)
            return next
          })}
          onToggleMaterial={handleToggleMaterialSelection}
          onToggleGroup={handleToggleGroupSelection}
        />
      )}

      <AssignmentEmptyState
        filters={filters}
        resourceType={resourceType}
        assignTarget={assignTarget}
        assignedVehicleIds={assignedVehicleIds}
        onClose={close}
        onShowCheckIn={onShowCheckIn}
      />
    </div>
  )

  // The search and the filters above the list — the same on the dialog and the phone sheet.
  const filterControls = (
    <AssignmentFilterControls
      filters={filters}
      resourceType={resourceType}
      assignedVehicleNames={assignedVehicleNames}
      focusSearch={stepHost !== null}
    />
  )

  // «Abbrechen» and «3 Änderungen übernehmen» while ticks wait (crew, material); with no change
  // the one button is «Schliessen» – two buttons that both just close would be one too many. A
  // vehicle is assigned on the tap, so its one button is «Schliessen» too.
  const commits = resourceType !== 'vehicles' && pendingChangeCount > 0
  const footerButtons = (
    <>
      {commits && (
        <Button variant="outline" disabled={saving} onClick={close}>
          {t('common.cancel')}
        </Button>
      )}
      <Button
        onClick={commits ? handleConfirm : close}
        disabled={saving}
        className="hover-delight"
      >
        {saving && <ShellLoader className="size-4" />}
        {commits ? (
          // «10 Änderungen …», unseen in the same grid cell, holds the width: with «1 Änderung» or
          // «9 …» on the button, each tick moved «Abbrechen» beside it.
          <span className="grid tabular-nums">
            <span className="col-start-1 row-start-1">
              {t('assignmentDialog.applyChanges', { count: pendingChangeCount })}
            </span>
            <span aria-hidden="true" className="invisible col-start-1 row-start-1">
              {t('assignmentDialog.applyChanges', { count: Math.max(10, pendingChangeCount) })}
            </span>
          </span>
        ) : (
          t('common.close')
        )}
      </Button>
    </>
  )

  // The list on a desk: it scrolls between the filters and the footer, and while tiles run on
  // below, its bottom edge fades instead of cutting a tile off flush against the footer.
  const scrollingList = (
    <ScrollArea className="flex-1 min-h-0 pr-2" fadeEnd>
      {resourceList}
    </ScrollArea>
  )

  // PHONE (U3 B, 08.11.2026): the one bottom sheet – grip and swipe-to-close (through
  // `onOpenChange`, like the ✕), the head, the search and filters fixed, the list scrolling,
  // «Abbrechen» / «übernehmen» in a footer that stays on the keys. Full height (`fill`): the sheet
  // does not jump while a search or a filter shortens the list. Opening focuses the sheet, not
  // the search (ui/sheet.tsx) – no keyboard until a tap.
  // DESK: L, a work surface – fixed height and place (dialog-frame.ts), so the list scrolls
  // inside it and the top does not jump as quick filters change. A Fahrer picker for a vehicle
  // assigned here opens inside it as a step (`surface`, owner pick 5A). ONE header: title
  // (18/600, 22px line) · the destination («1 Langegasse 28», up to two lines) · the counts
  // (12, muted), left-aligned with the search field, no icon before the title. `ps-0!` cancels
  // the start padding globals.css gives centred narrow headers.
  const dialog = (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChangeUnlessSaving}
      title={getDialogTitle()}
      subject={destination ?? undefined}
      description={getDialogDescription()}
      size="lg"
      fill
      surface={isMobile ? undefined : getDialogTitle()}
      onKeyDown={onPickerKeyDown}
      className="overflow-hidden flex flex-col"
      headerClassName="gap-1 text-left ps-0!"
      titleClassName="text-lg leading-[1.375rem] font-semibold"
      descriptionClassName="text-xs"
    >
      {/* Desk: `contents` – the filters, the list and the footer are the window's rows, 16px apart. */}
      <ResponsiveDialogToolbar className="contents">{filterControls}</ResponsiveDialogToolbar>
      <ResponsiveDialogBody className="contents">{isMobile ? resourceList : scrollingList}</ResponsiveDialogBody>
      {/* A rule and 16px above the buttons, so the last tiles end at an edge. */}
      <ResponsiveDialogFooter {...PICKER_FOOTER} className="border-t border-border pt-4">
        {footerButtons}
      </ResponsiveDialogFooter>
    </ResponsiveDialog>
  )

  // Opened from the Einsatz-Detail (an L window): a step of that window – the place first in
  // the breadcrumb, «← Zurück», Esc back – not a second L window on top (owner pick «Schritt
  // im Detail», 19.11.2026). It is a surface itself, so the Fahrer picker of a vehicle assigned
  // here becomes the next step. From the board it is its own L window (`dialog`).
  const step = stepHost && open && (
    <SurfaceStep
      host={stepHost}
      title={getDialogTitle()}
      description={getDialogDescription()}
      onBack={close}
      surface={getDialogTitle()}
      testId="assignment-step"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 px-5 pb-4" onKeyDown={onPickerKeyDown}>
        {filterControls}
        {scrollingList}
        <div {...PICKER_FOOTER} className="flex items-center justify-end gap-2 border-t border-border pt-4">
          <SurfaceStepEscHint host={stepHost} />
          {footerButtons}
        </div>
      </div>
    </SurfaceStep>
  )

  return (
    <>
    {stepHost && !isMobile ? step : dialog}

    <AssignmentConfirmDialogs
      confirmPerson={confirmPerson}
      setConfirmPerson={setConfirmPerson}
      specialFunctionLabels={specialFunctionLabels}
      confirmMaterial={confirmMaterial}
      setConfirmMaterial={setConfirmMaterial}
      materialElsewhereLabel={materialElsewhereLabel}
      confirmOccupiedPerson={confirmOccupiedPerson}
      setConfirmOccupiedPerson={setConfirmOccupiedPerson}
      personElsewhereLabel={personElsewhereLabel}
      addPersonToSelection={(person) => addPersonToSelection(person, { confirmed: true })}
      addMaterialToSelection={(materialId) => addMaterialToSelection(materialId, { confirmed: true })}
    />
    </>
  )
}
