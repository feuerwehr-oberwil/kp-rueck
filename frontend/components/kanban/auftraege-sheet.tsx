"use client"

import { DanachBand } from "@/components/kanban/danach-band"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter"
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine"
import {
  attachClosestEdge,
  extractClosestEdge,
  type Edge,
} from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge"
import { DropIndicator } from "@atlaskit/pragmatic-drag-and-drop-react-drop-indicator/box"
import {
  Plus,
  ChevronRight,
  ChevronDown,
  GripVertical,
  MoreHorizontal,
  Map as MapIcon,
  Trash2,
  Route,
  Waypoints,
  Palette,
  Pencil,
  Wand2,
  Check,
  Info,
  Unlink,
  Radio,
} from "lucide-react"
import { apiClient, type ApiAuftragTemplate } from "@/lib/api-client"
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Button } from "@/components/ui/button"
import { ShortcutTooltip } from "@/components/ui/shortcut-tooltip"
import { Input } from "@/components/ui/input"
import {
  DropdownMenu,
  DropdownMenuSeparator,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog"
import { ShellLoader } from "@/components/ui/shell-loader"
import { FormMessage, formMessageId, useRequiredField } from "@/components/ui/form-message"
import { cn } from "@/lib/utils"
import { auftragTakesAssignments, takesAssignments } from "@/lib/assignable"
import { isResourceDrag, type BoardDropTarget } from "@/lib/board-drag"
import { useDialogDragGuard } from "@/lib/hooks/use-dialog-drag-guard"
import { useIsMobile } from "@/components/ui/use-mobile"
import { useFooterOffset } from "@/components/ui/footer-sheet"
import { useGroups, type IncidentGroup } from "@/lib/contexts/groups-context"
import { useVehicleDriverState, type VehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import { useOperations, type Operation, type OperationStatus } from "@/lib/contexts/operations-context"
import { useEvent } from "@/lib/contexts/event-context"
import { getIncidentTypeLabel } from "@/lib/incident-types"
import { useRoutePlanning } from "@/lib/hooks/use-route-planning"
import { useReleaseUndo } from "@/lib/hooks/use-release-undo"
import { RouteOptimizeButton, RouteOptimizeNote, useRouteOptimizeAction } from "@/components/map/route-optimize"
import { moveInList, type MoveTo } from "@/lib/move-in-list"
import { MoveMenuItems } from "@/components/ui/reorder-menu"
import { StopStatusControl, toMirrorStatus, MIRROR_ORDER, MIRROR_CONFIG, type MirrorStatus } from "@/components/map/route-stop-list"
import { RouteResourceSections, ResourceSectionHeader } from "@/components/kanban/route-resource-sections"
import { AuftragRadioDialog } from "@/components/kanban/auftrag-radio-dialog"
import { ACCENT_BAR, stopStatusBorderClass } from "@/lib/kanban-utils"
import { isToastLayer } from "@/lib/toast-layer"
import { usePromoteRouteLeader } from "@/lib/hooks/use-promote-to-leader"
import type { GroupResources } from "@/lib/types/groups"
import { Reveal } from "@/components/ui/reveal"
import { AUFTRAG_SWATCHES, darkenForWhiteText } from "@/lib/map-colors"

// True when an event originates inside ANY dialog layered over this sheet.
//
// Both roles, deliberately. The sheet is non-modal on desktop, so every click inside a dialog
// stacked on top of it arrives here as an "outside interaction". The guard used to look for
// `[role="dialog"]` only — but a Radix AlertDialog renders `role="alertdialog"`, and the
// confirm prompts that appear mid-assignment («Fahrzeug bereits im Einsatz» → «Mehrfach
// zuweisen», the Sonderfunktion confirm for Mannschaft) are exactly those. Answering one of
// them therefore dismissed the whole Aufträge-Slide-up, and only Material — which has no
// conflict prompt — appeared to behave.
/** A board card – the one thing the backdrop lets through while this sheet is open (owner pick A,
 *  26.11.2026): pointed at, it shows undimmed and can be dragged onto an Auftrag's header, which
 *  takes `operation` drags (GroupRow's drop target). Pressing it must not close the sheet. */
const BOARD_CARD = "[data-board-card]"

function isDialogTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return !!target.closest('[role="dialog"], [role="alertdialog"]')
}

// Derived checklist state of a single stop, straight from its incident status.
type StopState = "erledigt" | "laeuft" | "offen"

function deriveStopState(op: Operation | undefined): StopState {
  if (!op) return "offen"
  if (op.status === "returning" || op.status === "complete") return "erledigt"
  if (op.status === "active") return "laeuft"
  return "offen"
}

interface AuftraegeSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** When the sheet is opened from a board chip, expand + scroll to this group. */
  focusGroupId?: string | null
  /** Opens the incident picker to add EXISTING incidents as stops to the route. */
  onAddStop: (groupId: string) => void
  /** Opens the ResourceAssignmentDialog scoped to the ROUTE (works with 0 stops). */
  onAssignRouteResource: (resourceType: "crew" | "vehicles" | "materials", groupId: string) => void
  /** Opens the existing OperationDetailModal for a stop. */
  onOpenDetail: (operationId: string) => void
  /** Opens the Auftrags-Editor modal for a route; optional stop to centre/focus on. */
  onOpenRoutenEditor?: (groupId: string, focusIncidentId?: string) => void
  canEdit: boolean
  onSetStopStatus?: (incidentId: string, status: OperationStatus) => void
  /** Radio call sign of the station, for «Durchsage wiederholen». */
  funkrufname?: string
}

export function AuftraegeSheet({
  open,
  onOpenChange,
  focusGroupId,
  onAddStop,
  onAssignRouteResource,
  onOpenDetail,
  onOpenRoutenEditor,
  canEdit,
  onSetStopStatus,
  funkrufname = "Omega",
}: AuftraegeSheetProps) {
  const t = useTranslations("kanban.auftraege")
  const isMobile = useIsMobile()
  const footerOffset = useFooterOffset(open && !isMobile)
  const { dragGuardProps } = useDialogDragGuard(open)
  const {
    groups,
    isLoaded,
    createGroup,
    updateGroup,
    deleteGroup,
    reorderGroupStops,
    assignResource,
    getGroupResources,
  } = useGroups()
  // Releasing a stop or a route resource offers «Rückgängig» (lib/release-undo.ts).
  const release = useReleaseUndo()
  const { operations } = useOperations()
  // Who drives which Fahrzeug — one roster call for the whole sheet, only while
  // it is open, kept live by the hook's WebSocket + same-tab listeners.
  // `loaded` gates the «Kein Fahrer» notes: an unloaded map is not «nobody».
  const { drivers: vehicleDrivers, loaded: vehicleDriversLoaded } = useVehicleDriverState()

  // The route owns the people, so this is where a route's Einsatzleiter is set.
  // The backend demotes the previous holder in the same transaction — one call,
  // whether the role is being given out for the first time or handed over.
  const promoteLeader = usePromoteRouteLeader()

  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [creating, setCreating] = useState(false)
  /** The new Auftrag is out: the form stays until the server took it, so a failure keeps the name. */
  const [saving, setSaving] = useState(false)
  const [newName, setNewName] = useState("")
  const tForm = useTranslations("common.formMessage")
  const newNameField = useRequiredField("auftraege-new-name", newName, tForm("nameRequired"))
  const [newColor, setNewColor] = useState<string>(AUFTRAG_SWATCHES[0])
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState("")
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [radioGroupId, setRadioGroupId] = useState<string | null>(null)

  // Standard-Aufträge the station configured in Einstellungen. Loaded when the
  // sheet opens rather than held in a context: it is station config that changes
  // about never, and nothing else on the board needs it.
  const [templates, setTemplates] = useState<ApiAuftragTemplate[]>([])
  const [templateBusy, setTemplateBusy] = useState<string | null>(null)
  // An archived Ereignis takes no new Auftrag (the server answers 409): the create controls are
  // off, the routes already on it stay editable (mock pick 14).
  const archived = !!useEvent().selectedEvent?.archived_at

  useEffect(() => {
    if (!open || !canEdit) return
    apiClient
      .getAuftragTemplates()
      .then(setTemplates)
      .catch(() => setTemplates([])) // a missing Vorlagen row is not worth a toast
  }, [open, canEdit])

  // Offered only while this event has no Auftrag of that name — the auto-created
  // ones are already down there, and a second «Sturmholz» helps nobody.
  const availableTemplates = useMemo(() => {
    const taken = new Set(groups.map((group) => group.name.trim().toLowerCase()))
    return templates.filter((template) => !taken.has(template.name.trim().toLowerCase()))
  }, [templates, groups])

  /** Create an Auftrag from a Vorlage, carrying its colour, notes and equipment.
   *  Resources that clash with another Einsatz are assigned anyway — the board's
   *  conflict warning is the point, not something to route around. */
  const createFromTemplate = useCallback(
    async (template: ApiAuftragTemplate) => {
      setTemplateBusy(template.id)
      try {
        const created = await createGroup({
          name: template.name,
          color: template.color,
          notes: template.notes,
        })
        if (!created) return
        for (const resource of template.resources) {
          await assignResource(created.id, resource.resource_type, resource.resource_id)
        }
        setExpanded(new Set([created.id]))
      } finally {
        setTemplateBusy(null)
      }
    },
    [createGroup, assignResource],
  )

  const rowRefs = useRef<Map<string, HTMLDivElement | null>>(new Map())

  // Expand + scroll to a group when the sheet is opened from a board chip.
  useEffect(() => {
    if (!open || !focusGroupId) return
    setExpanded((prev) => new Set(prev).add(focusGroupId))
    // Defer to let the row mount before scrolling.
    const id = window.setTimeout(() => {
      rowRefs.current.get(focusGroupId)?.scrollIntoView({ behavior: "smooth", block: "start" })
    }, 60)
    return () => window.clearTimeout(id)
  }, [open, focusGroupId])

  // Sheet-local monitor: reorders stops within a route (source `group-stop-drag`).
  // Resource / card drops onto these same targets are handled by the shared
  // board drag hook, keyed off the *source* type, so the two never collide.
  useEffect(() => {
    if (!open || !canEdit) return
    return monitorForElements({
      onDrop({ source, location }) {
        const dest = location.current.dropTargets[0]
        if (!dest) return
        const s = source.data
        const d = dest.data
        if (s.type !== "group-stop-drag" || d.type !== "group-stop") return
        if (s.groupId !== d.groupId) return

        const group = groups.find((g) => g.id === s.groupId)
        if (!group) return

        const fromId = s.incidentId as string
        const toId = d.incidentId as string
        if (fromId === toId) return

        const edge = extractClosestEdge(dest.data)
        const current = group.stopIds
        const without = current.filter((id) => id !== fromId)
        let targetIndex = without.indexOf(toId)
        if (targetIndex === -1) return
        if (edge === "bottom") targetIndex += 1
        const reordered = [...without.slice(0, targetIndex), fromId, ...without.slice(targetIndex)]
        void reorderGroupStops(group.id, reordered)
      },
    })
  }, [open, canEdit, groups, reorderGroupStops])

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const startCreate = () => {
    setNewName(t("defaultName", { n: groups.length + 1 }))
    setNewColor(AUFTRAG_SWATCHES[groups.length % AUFTRAG_SWATCHES.length])
    newNameField.reset()
    setCreating(true)
  }

  // An archive that arrives while the form is open: the draft stays, nothing is sent.
  const confirmCreate = async () => {
    if (archived || saving || !newNameField.check()) return
    setSaving(true)
    const created = await createGroup({ name: newName.trim(), color: newColor })
    setSaving(false)
    if (!created) return
    setCreating(false)
    // Collapse every existing Auftrag and expand only the new one, so the
    // operator focuses on the route they just created.
    setExpanded(new Set([created.id]))
  }

  return (
    <>
      <Sheet modal={isMobile} open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          hideCloseButton={!isMobile}
          overlayOffset={isMobile ? undefined : footerOffset}
          // Same sidebar handshake as FooterSheet: stop at the notification
          // sidebar's edge instead of centering against the covered viewport.
          rightInset={isMobile ? undefined : "var(--notification-sidebar-width, 0px)"}
          nonModal={!isMobile}
          backdropPassThrough={isMobile ? undefined : BOARD_CARD}
          // «+ Stopp» opens the incident picker inside the sheet as a step (owner pick 5A).
          surface={isMobile ? undefined : t("title")}
          // phone: a modal sheet over the nav — only the safe area at its foot
          className={cn("flex flex-col max-w-4xl mx-auto px-6 py-4 modal-h-tall [--close-edge:1.5rem]", isMobile && "pb-sheet-safe")}
          onPointerDownOutside={(e) => {
            // A sonner toast is portalled outside this non-modal sheet, so clicking
            // its "Rückgängig" action counts as an outside interaction and would
            // dismiss the sheet. Ignore interactions that target a toast.
            if (isToastLayer(e.target)) {
              e.preventDefault()
              return
            }
            dragGuardProps.onPointerDownOutside(e)
          }}
          onFocusOutside={dragGuardProps.onFocusOutside}
          onEscapeKeyDown={dragGuardProps.onEscapeKeyDown}
          // The toast case never arrives here — SheetContent filters it out for
          // every sheet in the app. What is left is this sheet's own business.
          onInteractOutside={(e) => {
            // Defensive: a stop reorder drag inside the sheet must not dismiss it.
            dragGuardProps.onInteractOutside(e)
            if (e.defaultPrevented) return
            if (isMobile) return
            const target = e.target as HTMLElement
            if (target.closest("footer") || target.closest(BOARD_CARD) || isDialogTarget(target)) {
              e.preventDefault()
            }
          }}
        >
          <SheetHeader className="p-0">
            <div className="flex items-center justify-between gap-4">
              <div>
                <SheetTitle>{t("title")}</SheetTitle>
                <SheetDescription>{t("description")}</SheetDescription>
              </div>
              {canEdit && <Button size="sm" variant="outline" onClick={startCreate} disabled={archived} className="flex-shrink-0">
                <Plus className="size-3.5" />
                {t("newAuftrag")}
              </Button>}
            </div>
          </SheetHeader>

          {/* Standard-Aufträge that are not on this board yet — one click each.
              Above the scroll area so it stays put while the routes scroll. */}
          {canEdit && availableTemplates.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5 border-b border-border pb-3">
              <span className="text-xs font-medium text-muted-foreground">{t("templatesLabel")}</span>
              {availableTemplates.map((template) => (
                <Button
                  key={template.id}
                  size="xs"
                  variant="outline"
                  disabled={templateBusy !== null || archived}
                  onClick={() => void createFromTemplate(template)}
                >
                  <span
                    className="size-2 rounded-full"
                    // Drawn like the route it creates (groups-context darkens stored colours).
                    style={{ backgroundColor: template.color ? darkenForWhiteText(template.color) : "var(--muted-foreground)" }}
                  />
                  {template.name}
                </Button>
              ))}
            </div>
          )}

          <div className="flex-1 overflow-y-auto mt-3 pb-10 space-y-3">
            {/* Inline create row */}
            {creating && (
              <div className="rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <Waypoints className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                  <Input
                    {...newNameField.controlProps}
                    autoFocus
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void confirmCreate()
                      if (e.key === "Escape" && !saving) setCreating(false)
                    }}
                    readOnly={saving}
                    className="h-8 flex-1"
                    placeholder={t("namePlaceholder")}
                  />
                  <div className="flex items-center gap-1">
                    {AUFTRAG_SWATCHES.map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-label={c}
                        onClick={() => setNewColor(c)}
                        className={cn(
                          "h-5 w-5 rounded-full border transition-transform",
                          newColor === c ? "ring-2 ring-offset-1 ring-offset-background ring-foreground/40 scale-110" : "",
                        )}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                  <Button size="sm" className="h-8" disabled={archived || saving} onClick={() => void confirmCreate()}>
                    {saving && <ShellLoader className="size-4" />}
                    {t("create")}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-8" disabled={saving} onClick={() => setCreating(false)}>
                    {t("cancel")}
                  </Button>
                </div>
                <FormMessage id={formMessageId("auftraege-new-name")} className="mt-1.5 pl-6">
                  {newNameField.error}
                </FormMessage>
              </div>
            )}

            {isLoaded && groups.length === 0 && !creating && (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <Waypoints className="h-10 w-10 text-muted-foreground/40 mb-2" />
                <p className="text-sm text-muted-foreground">{t("empty")}</p>
              </div>
            )}

            {groups.map((group) => (
              <AuftragCard
                key={group.id}
                group={group}
                operations={operations}
                resources={getGroupResources(group.id)}
                vehicleDrivers={vehicleDrivers}
                vehicleDriversLoaded={vehicleDriversLoaded}
                expanded={expanded.has(group.id)}
                onToggle={() => toggleExpanded(group.id)}
                isRenaming={renamingId === group.id}
                renameValue={renameValue}
                setRenameValue={setRenameValue}
                onStartRename={() => {
                  setRenamingId(group.id)
                  setRenameValue(group.name)
                }}
                onCommitRename={() => {
                  const v = renameValue.trim()
                  if (v && v !== group.name) void updateGroup(group.id, { name: v })
                  setRenamingId(null)
                }}
                onCancelRename={() => setRenamingId(null)}
                onChangeColor={(color) => void updateGroup(group.id, { color })}
                onRequestDelete={() => setDeleteId(group.id)}
                onRepeatRadio={() => setRadioGroupId(group.id)}
                onAddStop={() => onAddStop(group.id)}
                onOpenRoutenEditor={(focusIncidentId) => onOpenRoutenEditor?.(group.id, focusIncidentId)}
                onAssignRouteResource={(resourceType) => onAssignRouteResource(resourceType, group.id)}
                onUnassignResource={(assignmentId) => void release.releaseRouteResource(group.id, assignmentId)}
                onPromoteLeader={(assignmentId) => void promoteLeader(group.id, assignmentId)}
                onOpenDetail={onOpenDetail}
                onRemoveStop={(incidentId) => void release.releaseStop(group.id, incidentId)}
                onReorderStops={(orderedIds) => void reorderGroupStops(group.id, orderedIds)}
                registerRowRef={(el) => rowRefs.current.set(group.id, el)}
                canEdit={canEdit}
                onSetStopStatus={onSetStopStatus}
              />
            ))}
          </div>
        </SheetContent>
      </Sheet>

      <AuftragRadioDialog
        open={!!radioGroupId}
        onOpenChange={(o) => !o && setRadioGroupId(null)}
        group={groups.find((g) => g.id === radioGroupId) ?? null}
        funkrufname={funkrufname}
      />

      <DeleteConfirmDialog
        open={canEdit && !!deleteId}
        onOpenChange={(o) => !o && setDeleteId(null)}
        title={t("deleteTitle", { name: groups.find((group) => group.id === deleteId)?.name ?? "" })}
        description={t("deleteDescription")}
        confirmText={t("deleteConfirm")}
        cancelText={t("cancel")}
        onConfirm={async () => {
          // deleteGroup toasts its own failure; throwing keeps the question open for a retry.
          if (deleteId && !(await deleteGroup(deleteId))) throw new Error("Auftrag not deleted")
        }}
      />
    </>
  )
}

interface AuftragCardProps {
  group: IncidentGroup
  operations: Operation[]
  resources: GroupResources
  /** vehicle id → driver name, for the Fahrzeuge chips. */
  vehicleDrivers: VehicleDrivers
  /** False until the driver map has answered — no «Kein Fahrer» before that. */
  vehicleDriversLoaded?: boolean
  expanded: boolean
  onToggle: () => void
  isRenaming: boolean
  renameValue: string
  setRenameValue: (v: string) => void
  onStartRename: () => void
  onCommitRename: () => void
  onCancelRename: () => void
  onChangeColor: (color: string) => void
  onRequestDelete: () => void
  onRepeatRadio: () => void
  onAddStop: () => void
  onOpenRoutenEditor: (focusIncidentId?: string) => void
  onAssignRouteResource: (resourceType: "crew" | "vehicles" | "materials") => void
  onUnassignResource: (assignmentId: string) => void
  onPromoteLeader: (assignmentId: string) => void
  onOpenDetail: (operationId: string) => void
  onRemoveStop: (incidentId: string) => void
  onReorderStops: (orderedIds: string[]) => void
  registerRowRef: (el: HTMLDivElement | null) => void
  canEdit: boolean
  onSetStopStatus?: (incidentId: string, status: OperationStatus) => void
}

function AuftragCard({
  group,
  operations,
  resources,
  vehicleDrivers,
  vehicleDriversLoaded = true,
  expanded,
  onToggle,
  isRenaming,
  renameValue,
  setRenameValue,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onChangeColor,
  onRequestDelete,
  onRepeatRadio,
  onAddStop,
  onOpenRoutenEditor,
  onAssignRouteResource,
  onUnassignResource,
  onPromoteLeader,
  onOpenDetail,
  onRemoveStop,
  onReorderStops,
  onSetStopStatus,
  registerRowRef,
  canEdit,
}: AuftragCardProps) {
  const t = useTranslations("kanban.auftraege")
  // The Auftrags-Editor entry shares its label with the card context menu.
  const tCommon = useTranslations("kanban.common")
  const headerRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [isDropOver, setIsDropOver] = useState(false)
  const [colorPickerOpen, setColorPickerOpen] = useState(false)

  // Shared routing hook — powers the in-row "Reihenfolge optimieren" action so the
  // sheet can optimize without opening the Auftrags-Editor modal (applies at once).
  const planning = useRoutePlanning(group.id)
  // «Fahrer wählen» on a driverless route vehicle opens the board's driver prompt.
  const { requestVehicleDriver } = useOperations()
  // «Fahrzeug bleibt vor Ort» in a route vehicle's chip menu.
  const { setRouteDriverStay } = useGroups()

  // The shared optimise action: start anchors with provenance, the save, the
  // toast naming the start used, and the server-guarded undo.
  const optimizeAction = useRouteOptimizeAction(planning)
  const tOptimize = useTranslations("map.routeOptimize")

  const opById = useMemo(() => new Map(operations.map((o) => [o.id, o] as const)), [operations])

  const total = group.stopIds.length
  const done = group.stopIds.reduce((n, id) => (deriveStopState(opById.get(id)) === "erledigt" ? n + 1 : n), 0)
  // Every stop closed: the Auftrag takes nothing new (lib/assignable.ts) – no «Zuweisen»,
  // no resource drop. A card still drops on it (a new stop opens it again).
  const routeOpen = auftragTakesAssignments(group.stopIds.map((id) => opById.get(id)))

  const squadSummary = useMemo(() => {
    const parts: string[] = []
    if (resources.vehicles.length) parts.push(resources.vehicles.map((v) => v.name).join(", "))
    if (resources.personnel.length) parts.push(t("persLabel", { count: resources.personnel.length }))
    if (resources.materials.length) parts.push(t("matLabel", { count: resources.materials.length }))
    return parts.length ? parts.join(" · ") : t("noSquad")
  }, [resources, t])

  // Register the header as a drop target for resource / card drags (shared hook).
  useEffect(() => {
    const el = headerRef.current
    if (!el) return
    if (!canEdit) return
    return dropTargetForElements({
      element: el,
      getData: () => ({ type: "group-row", groupId: group.id }) satisfies BoardDropTarget,
      canDrop: ({ source: src }) => src.data.type === "operation" || (routeOpen && isResourceDrag(src.data)),
      onDragEnter: () => setIsDropOver(true),
      onDragLeave: () => setIsDropOver(false),
      onDrop: () => setIsDropOver(false),
    })
  }, [group.id, canEdit, routeOpen])

  /**
   * Opening an Auftrag shows the Auftrag, not just the header it was opened by.
   *
   * The card expands downwards inside a scroll container, so a route near the
   * bottom of the list unfolded almost entirely below the fold: the operator
   * clicked to see the Mannschaft and the stops, and got a chevron that had
   * turned. `block: "nearest"` scrolls the least amount that brings the card
   * into view — and for a card taller than the sheet it lines the top up, which
   * is the half you want when the rest cannot fit anyway.
   *
   * One frame late on purpose: the expanded content has to be laid out before
   * there is a height worth measuring.
   */
  useEffect(() => {
    if (!expanded) return
    const frame = requestAnimationFrame(() => {
      cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  }, [expanded])

  return (
    <div
      ref={(el) => {
        cardRef.current = el
        registerRowRef(el)
      }}
      // Takes the focus back when the ✕ of a Vormerkung goes with it (`useReturnFocus`).
      data-focus-home
      tabIndex={-1}
      // The Auftrag card is the ONE strong boundary: a raised card with a route-
      // coloured left accent. Its inner sub-sections are borderless peers, so the
      // primary visual split is always between Aufträge, not within one.
      className={cn(
        "rounded-lg border border-l-[3px] bg-card outline-none transition-colors",
        isDropOver && "ring-2 ring-sel-line bg-sel-wash",
      )}
      style={{ borderLeftColor: group.color ?? "var(--border)" }}
    >
      {/* Header row — the whole row toggles expand/collapse. Right-click opens the
          same actions as the ⋮ menu (Umbenennen / Farbe / Optimieren / Löschen). */}
      <ContextMenu>
        {/* Radix ContextMenuTrigger needs to own `onContextMenu` + a ref on its
            child. Give it a PLAIN wrapper div and keep the pragmatic-dnd drop-target
            ref + the expand click/keyboard handlers on an inner div — overloading a
            single node with both the Slot ref and the dnd ref left the contextmenu
            listener unbound, so right-click did nothing (mirrors the board card,
            where the trigger wraps a plain div and the dnd ref lives inside). */}
        <ContextMenuTrigger asChild>
          <div>
          <div
            ref={headerRef}
            role="button"
            tabIndex={0}
            aria-label={t("toggle")}
            aria-expanded={expanded}
            onClick={onToggle}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                onToggle()
              }
            }}
            className="flex cursor-pointer items-center gap-2 px-3 py-2.5"
          >
            <span className="flex-shrink-0 text-muted-foreground" aria-hidden>
              {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </span>
            {/* Colour swatch — click to recolour the route (same palette as create). */}
            {canEdit ? <Popover open={colorPickerOpen} onOpenChange={setColorPickerOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={t("changeColor")}
                  title={t("changeColor")}
                  onClick={(e) => e.stopPropagation()}
                  className="h-3.5 w-3.5 flex-shrink-0 rounded-full border border-black/10 transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  style={{ backgroundColor: group.color ?? "var(--muted-foreground)" }}
                />
              </PopoverTrigger>
              <ColorPickerContent
                selected={group.color}
                onPick={(c) => {
                  onChangeColor(c)
                  setColorPickerOpen(false)
                }}
              />
            </Popover> : <span className="h-3.5 w-3.5 flex-shrink-0 rounded-full border border-black/10" style={{ backgroundColor: group.color ?? "var(--muted-foreground)" }} />}
            <div className="min-w-0 flex-1">
              {isRenaming ? (
                <Input
                  autoFocus
                  value={renameValue}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={onCommitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onCommitRename()
                    if (e.key === "Escape") onCancelRename()
                  }}
                  className="h-7 max-w-xs"
                />
              ) : (
                <span className="font-semibold text-sm truncate block" title={group.name}>{group.name}</span>
              )}
            </div>
            <span className="text-xs text-muted-foreground hidden sm:inline truncate max-w-[200px]" title={squadSummary}>{squadSummary}</span>
            <span className="text-xs font-medium tabular-nums text-muted-foreground flex-shrink-0">
              {t("progress", { done, total })}
            </span>

            {canEdit && <div onClick={(e) => e.stopPropagation()} className="flex-shrink-0">
              <DropdownMenu>
                <ShortcutTooltip label={t("moreOptions")}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-xs" aria-label={t("moreOptions")}>
                      <MoreHorizontal className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                </ShortcutTooltip>
                <DropdownMenuContent
                  align="end"
                  // The menu's exit-animation focus-restore lands AFTER the popover
                  // opens and reads as a focus-outside, snapping the picker shut
                  // (opens-then-closes). Keep focus put so the picker stays open.
                  onCloseAutoFocus={(e) => e.preventDefault()}
                >
                  {/* First entry: the route itself is what this menu is about.
                      Same <2-stops rule as Optimieren and the in-body button —
                      a single pin has no route to edit. */}
                  <DropdownMenuItem disabled={total < 2} onClick={() => onOpenRoutenEditor()}>
                    <Route className="mr-2 h-4 w-4" />
                    {tCommon("openRoutenEditor")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onStartRename}>
                    <Pencil className="mr-2 h-4 w-4" />
                    {t("rename")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      // Defer so the closing dropdown doesn't steal focus from the popover.
                      window.setTimeout(() => setColorPickerOpen(true), 0)
                    }}
                  >
                    <Palette className="mr-2 h-4 w-4" />
                    {t("changeColor")}
                  </DropdownMenuItem>
                  {/* A submenu, not a one-click «ab Magazin»: the start point is
                      part of the decision, and each one shows where it is. */}
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger disabled={total < 2}>
                      <Wand2 className="mr-2 h-4 w-4" />
                      {t("optimizeOrder")}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="max-w-80">
                      <DropdownMenuLabel className="text-xs font-medium">{tOptimize("basis")}</DropdownMenuLabel>
                      <DropdownMenuLabel className="pt-0 text-xs font-normal text-muted-foreground">
                        {tOptimize("startHeading")}
                      </DropdownMenuLabel>
                      {optimizeAction.startOptions.map((o) => (
                        <DropdownMenuItem
                          key={o.value}
                          disabled={o.disabled}
                          className="flex-col items-start gap-0.5"
                          onClick={() => void optimizeAction.runOptimize(o.value)}
                        >
                          <span>{o.label}</span>
                          <span className={cn("text-xs", o.caution ? "text-warning-foreground" : "text-muted-foreground")}>
                            {o.detail}
                          </span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuItem onClick={onRepeatRadio}>
                    <Radio className="mr-2 h-4 w-4" />
                    {t("repeatRadio")}
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onClick={onRequestDelete}>
                    <Trash2 className="mr-2 h-4 w-4" />
                    {t("delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>}
          </div>
          </div>
        </ContextMenuTrigger>
        {canEdit && <ContextMenuContent className="w-max min-w-52 max-w-[min(22rem,var(--radix-context-menu-content-available-width))] [&_[data-slot=context-menu-item]]:whitespace-nowrap [&_[data-slot=context-menu-sub-trigger]]:whitespace-nowrap" onCloseAutoFocus={(e) => e.preventDefault()}>
          <ContextMenuItem onClick={onStartRename}>
            <Pencil className="mr-2 h-4 w-4" />
            {t("rename")}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => window.setTimeout(() => setColorPickerOpen(true), 0)}>
            <Palette className="mr-2 h-4 w-4" />
            {t("changeColor")}
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger disabled={total < 2}>
              <Wand2 className="mr-2 h-4 w-4" />
              {t("optimizeOrder")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="max-w-80">
              <ContextMenuLabel className="text-xs font-medium">{tOptimize("basis")}</ContextMenuLabel>
              <ContextMenuLabel className="pt-0 text-xs font-normal text-muted-foreground">
                {tOptimize("startHeading")}
              </ContextMenuLabel>
              {optimizeAction.startOptions.map((o) => (
                <ContextMenuItem
                  key={o.value}
                  disabled={o.disabled}
                  className="flex-col items-start gap-0.5 whitespace-normal"
                  onClick={() => void optimizeAction.runOptimize(o.value)}
                >
                  <span>{o.label}</span>
                  <span className={cn("text-xs", o.caution ? "text-warning-foreground" : "text-muted-foreground")}>
                    {o.detail}
                  </span>
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuItem onClick={onRepeatRadio}>
            <Radio className="mr-2 h-4 w-4" />
            {t("repeatRadio")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onClick={onRequestDelete}>
            <Trash2 className="mr-2 h-4 w-4" />
            {t("delete")}
          </ContextMenuItem>
        </ContextMenuContent>}
      </ContextMenu>

      {/* Expanded content — four PEER sub-sections of the Auftrag, all rendered
          with the same section-header template (icon + "Label (N)" + trailing
          action). Mannschaft / Fahrzeuge / Material come from the shared
          RouteResourceSections; Zugewiesene Einsätze is the fourth sibling. There
          is deliberately no "Ressourcen vs Einsätze" grouping — the Auftrag card
          itself is the only strong boundary. */}
      <Reveal open={expanded}>
        <div className="border-t px-3 pb-3 pt-1">
          {/* Mannschaft / Fahrzeuge / Material — shared per-type resource sections
              (icon + count heading + "+ Hinzufügen" + chips). All assign/remove
              actions target the ROUTE (works with 0 stops). */}
          <RouteResourceSections
            resources={resources}
            vehicleDrivers={vehicleDrivers}
            onAssign={routeOpen ? onAssignRouteResource : undefined}
            onUnassign={onUnassignResource}
            onPromoteLeader={onPromoteLeader}
            onPickDriver={(v) => requestVehicleDriver({ vehicleId: v.resourceId, vehicleName: v.name })}
            onSetDriverStay={(assignmentId, driverStay) => void setRouteDriverStay(group.id, assignmentId, driverStay)}
            driversKnown={vehicleDriversLoaded}
            readOnly={!canEdit}
          />

          {/* Danach: who and what comes onto this Auftrag after their current work. */}
          <DanachBand holderId={group.id} className="mt-3" />

          {/* Zugewiesene Einsätze — the fourth peer section, same header template.
              The ordered stops the route works through: reorder by drag, status
              mirrors the board columns. */}
          <div className="mt-4">
            <ResourceSectionHeader
              icon={Waypoints}
              label={t("stopsCount", { count: total })}
              action={
                <div className="flex items-center gap-1">
                  {/* Read-only repeat of the last Funkdurchsage — no canEdit gate,
                      a viewer reading it back over the radio changes nothing. */}
                  <Button size="xs" variant="ghost" className="gap-1" onClick={onRepeatRadio}>
                    <Radio className="size-3.5" />
                    {t("repeatRadio")}
                  </Button>
                  {/* A route only needs the editor once there's an actual route to
                      plan — hide it for 0/1 stop, where it's just a single pin. */}
                  {total >= 2 && (
                    <Button size="xs" variant="ghost" className="gap-1" onClick={() => onOpenRoutenEditor()}>
                      <MapIcon className="size-3.5" />
                      {t("routenEditor")}
                    </Button>
                  )}
                  {/* Optimize wand — the menu picks the start anchor and runs immediately. */}
                  {canEdit && <RouteOptimizeButton action={optimizeAction} disabled={total < 2} />}
                </div>
              }
            />
            <RouteOptimizeNote action={optimizeAction} className="mb-1" />

            <div className="space-y-0.5">
              {group.stopIds.length === 0 && <p className="py-2 text-xs text-muted-foreground">{t("noStops")}</p>}
              {group.stopIds.map((incidentId, index) => (
                <StopRow
                  key={incidentId}
                  groupId={group.id}
                  incidentId={incidentId}
                  index={index}
                  count={group.stopIds.length}
                  onMove={(to) => {
                    const next = moveInList(group.stopIds, index, to)
                    if (next) onReorderStops(next)
                  }}
                  op={opById.get(incidentId)}
                  onRemove={() => onRemoveStop(incidentId)}
                  onSetStatus={(status) => onSetStopStatus?.(incidentId, status)}
                  onOpenDetail={() => onOpenDetail(incidentId)}
                  onOpenMap={onOpenRoutenEditor}
                  readOnly={!canEdit || !onSetStopStatus}
                />
              ))}

              {/* Add-row: a full-width "+ Stop hinzufügen" row below the last stop
                  (table "add row") — opens the incident picker to attach a stop. */}
              {canEdit && <button
                type="button"
                onClick={onAddStop}
                className="flex min-h-10 w-full items-center gap-2 rounded-md border border-dashed border-border/60 px-1.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
              >
                <Plus className="h-3.5 w-3.5 flex-shrink-0" />
                {t("addStop")}
              </button>}
            </div>
          </div>
        </div>
      </Reveal>
    </div>
  )
}

// Shared 6-swatch colour picker body (used by the header swatch + ⋮ menu). Kept
// as its own component so both entry points open the exact same palette.
function ColorPickerContent({ selected, onPick }: { selected: string | null; onPick: (color: string) => void }) {
  return (
    <PopoverContent
      align="start"
      className="w-auto p-2"
      onClick={(e) => e.stopPropagation()}
      onOpenAutoFocus={(e) => e.preventDefault()}
    >
      <div className="flex items-center gap-1.5">
        {AUFTRAG_SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={c}
            onClick={() => onPick(c)}
            className={cn(
              "h-6 w-6 rounded-full border transition-transform hover:scale-110",
              selected === c ? "ring-2 ring-offset-1 ring-offset-background ring-foreground/40 scale-110" : "",
            )}
            style={{ backgroundColor: c }}
          />
        ))}
      </div>
    </PopoverContent>
  )
}

interface StopRowProps {
  groupId: string
  incidentId: string
  index: number
  /** Stops in this Auftrag, and the menu way to reorder them (same write as a drop). */
  count: number
  onMove: (to: MoveTo) => void
  op: Operation | undefined
  onRemove: () => void
  /** Set the stop's status directly (mirror of the board columns). */
  onSetStatus: (status: MirrorStatus) => void
  onOpenDetail: () => void
  onOpenMap: (focusIncidentId?: string) => void
  readOnly?: boolean
}

function StopRow({ groupId, incidentId, index, count, onMove, op, onRemove, onSetStatus, onOpenDetail, onOpenMap, readOnly = false }: StopRowProps) {
  const t = useTranslations("kanban.auftraege")
  const tStatus = useTranslations("kanban.stopStatus")
  const { formatLocation } = useOperations()
  const mirror = toMirrorStatus(op)
  const ref = useRef<HTMLDivElement>(null)
  const handleRef = useRef<HTMLButtonElement>(null)
  const [closestEdge, setClosestEdge] = useState<Edge | null>(null)
  const [isDropOver, setIsDropOver] = useState(false)
  // A closed stop is no resource target (lib/assignable.ts); it still reorders.
  const stopOpen = !op || takesAssignments(op)

  useEffect(() => {
    const el = ref.current
    const handle = handleRef.current
    if (!el || !handle || readOnly) return
    return combine(
      draggable({
        element: el,
        dragHandle: handle,
        getInitialData: () => ({ type: "group-stop-drag", groupId, incidentId, index }),
      }),
      dropTargetForElements({
        element: el,
        // Serves two source kinds: `group-stop-drag` (reorder, handled by the
        // sheet-local monitor) and resource drags (assign, handled by the shared
        // board hook). Both read `{ groupId, incidentId }`.
        canDrop: ({ source }) => stopOpen || !isResourceDrag(source.data),
        getData: ({ input }) =>
          attachClosestEdge({ type: "group-stop", groupId, incidentId, index } satisfies BoardDropTarget, { element: el, input, allowedEdges: ["top", "bottom"] }),
        onDragEnter: ({ self, source }) => {
          if (source.data.type === "group-stop-drag") setClosestEdge(extractClosestEdge(self.data))
          else setIsDropOver(true)
        },
        onDrag: ({ self, source }) => {
          if (source.data.type === "group-stop-drag") setClosestEdge(extractClosestEdge(self.data))
        },
        onDragLeave: () => {
          setClosestEdge(null)
          setIsDropOver(false)
        },
        onDrop: () => {
          setClosestEdge(null)
          setIsDropOver(false)
        },
      }),
    )
  }, [groupId, incidentId, index, readOnly, stopOpen])

  return (
    <div className="relative">
      {closestEdge === "top" && <DropIndicator edge="top" gap="2px" />}
      {/* Right-click exposes the same per-stop actions as the ⋮ menu + row controls
          (status jump, Karte, Details, Stop entfernen). The trigger wraps a PLAIN
          div so the draggable ref + drag handle don't clobber the contextmenu
          listener — the forwarding-div pattern used for the Auftrag header and the
          canonical route-stop-list row. */}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div>
      <div
        ref={ref}
        className={cn(
          // Column layout: [handle] [number] [status — fixed width] [address — flex].
          "flex items-center gap-2 rounded-md px-1.5 py-1.5 text-sm transition-colors hover:bg-muted/40",
          ACCENT_BAR,
          stopStatusBorderClass(mirror),
          isDropOver && "ring-2 ring-sel-line bg-sel-wash",
        )}
      >
        {!readOnly && <button ref={handleRef} className="cursor-grab text-muted-foreground/50 hover:text-muted-foreground flex-shrink-0" aria-label={t("dragStop")}>
          <GripVertical className="h-3.5 w-3.5" />
        </button>}
        <span className="tabular-nums text-xs text-muted-foreground w-6 text-right flex-shrink-0">{index + 1}.</span>
        {/* Status control — mirrors the board columns: a menu of all of them. */}
        {readOnly ? (() => { const c = MIRROR_CONFIG[mirror]; const Icon = c.Icon; return <Icon className={cn("h-4 w-4 flex-shrink-0", c.cls)} /> })() : <StopStatusControl op={op} onSetStatus={onSetStatus} />}
        {/* Primary line = the address (home city stripped); the incident type is
            the muted secondary line; the Meldung shows in a tooltip on hover. */}
        {op?.notes ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="min-w-0 flex-1 cursor-default">
                <div className="truncate">{op.location ? formatLocation(op.location) : incidentId}</div>
                <div className="truncate text-xs text-muted-foreground">{getIncidentTypeLabel(op.incidentType)}</div>
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs whitespace-pre-wrap">{op.notes}</TooltipContent>
          </Tooltip>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="truncate" title={op?.location ? formatLocation(op.location) : undefined}>{op?.location ? formatLocation(op.location) : incidentId}</div>
            {op && <div className="truncate text-xs text-muted-foreground">{getIncidentTypeLabel(op.incidentType)}</div>}
          </div>
        )}
        {/* Karte — opens the Auftrags-Editor centred on this stop. */}
        <ShortcutTooltip label={t("map")}>
          <Button
            size="icon-xs"
            variant="ghost"
            className="flex-shrink-0"
            onClick={() => onOpenMap(incidentId)}
            aria-label={t("map")}
          >
            <MapIcon className="size-3.5" />
          </Button>
        </ShortcutTooltip>
        <DropdownMenu>
          <ShortcutTooltip label={t("moreOptions")}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="flex-shrink-0"
                aria-label={t("stopActions", { name: op?.location ? formatLocation(op.location) : String(index + 1) })}
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
          </ShortcutTooltip>
          <DropdownMenuContent align="end" collisionPadding={{ top: 8, bottom: 80, left: 8, right: 8 }}>
            {!readOnly && <MoveMenuItems Item={DropdownMenuItem} index={index} count={count} onMove={onMove} />}
            {!readOnly && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={onOpenDetail}>
              <Info className="mr-2 h-4 w-4" />
              {t("openDetail")}
            </DropdownMenuItem>
            {!readOnly && <DropdownMenuItem onClick={onRemove}>
              <Unlink className="mr-2 h-4 w-4" />
              {t("removeStop")}
            </DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          className="w-48 max-h-[var(--radix-context-menu-content-available-height)] overflow-y-auto"
          collisionPadding={{ top: 8, bottom: 80, left: 8, right: 8 }}
        >
          {/* Status jump — same four mirror columns the StopStatusControl caret offers. */}
          {!readOnly && (mirror === "complete" ? (["complete"] as MirrorStatus[]) : MIRROR_ORDER).map((s) => {
            const c = MIRROR_CONFIG[s]
            const SIcon = c.Icon
            return (
              <ContextMenuItem key={s} onClick={() => onSetStatus(s)}>
                <SIcon className={cn("mr-2 h-4 w-4", c.cls)} />
                {tStatus(c.labelKey)}
                {s === mirror && <Check className="ml-auto h-3.5 w-3.5 text-muted-foreground" />}
              </ContextMenuItem>
            )
          })}
          {!readOnly && <ContextMenuSeparator />}
          {!readOnly && <MoveMenuItems Item={ContextMenuItem} index={index} count={count} onMove={onMove} />}
          {!readOnly && <ContextMenuSeparator />}
          <ContextMenuItem onClick={() => onOpenMap(incidentId)}>
            <MapIcon className="mr-2 h-4 w-4" />
            {t("map")}
          </ContextMenuItem>
          <ContextMenuItem onClick={onOpenDetail}>
            <Info className="mr-2 h-4 w-4" />
            {t("openDetail")}
          </ContextMenuItem>
          {!readOnly && <ContextMenuSeparator />}
          {!readOnly && <ContextMenuItem onClick={onRemove}>
            <Unlink className="mr-2 h-4 w-4" />
            {t("removeStop")}
          </ContextMenuItem>}
        </ContextMenuContent>
      </ContextMenu>
      {closestEdge === "bottom" && <DropIndicator edge="bottom" gap="2px" />}
    </div>
  )
}
