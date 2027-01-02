"use client"

import { driversFromSpecialFunctions, type VehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import {
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet"
import { FooterSheet } from "@/components/ui/footer-sheet"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { LevelLink } from "@/components/ui/level-link"
import { ClipboardList, FileSpreadsheet, FileText, LifeBuoy, Printer, ReceiptText } from "lucide-react"
import { toast } from "sonner"
import { useTranslations } from "next-intl"
import { PrintView, type PrintAuftrag, type PrintOptions } from "./print-view"
import { downloadEventExport, type EventExportKind } from "./event-export"
import { useReportExport } from "./use-report-export"
import { useOperations } from "@/lib/contexts/operations-context"
import { useMaterials } from "@/lib/contexts/materials-context"
import { useEvent } from "@/lib/contexts/event-context"
import { useAuth } from "@/lib/contexts/auth-context"
import { useGroups } from "@/lib/contexts/groups-context"
import { findAuftragForStop } from "@/lib/kanban-utils"
import { apiClient, type ApiPersonnelListItem, type ApiVehicle } from "@/lib/api-client"
import { ShellLoader } from "@/components/ui/shell-loader"
import { cn } from "@/lib/utils"

/** What the thermal board snapshot contains. Sent to `POST /print/board`. */
export interface ThermoPrintOptions {
  includeIncidents: boolean
  includeCompleted: boolean
  includeVehicles: boolean
  includePersonnel: boolean
}

interface PrintHubSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Thermal board print. Owned by the board so the print-job toast keeps tracking it. */
  onThermoPrint: (options: ThermoPrintOptions) => void
  isThermoPrinting: boolean
  /** No configured thermal printer means no thermal column – same rule the footer pill used. */
  printerEnabled: boolean
}

/** One labelled checkbox row. The label wraps the box, so the whole row is the
 *  tap target (44px tall on the phone, globals.css). Ids are namespaced per
 *  column so the two option sets can carry the same label without colliding. */
function OptionRow({
  id,
  label,
  checked,
  onChange,
}: {
  id: string
  label: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <Label htmlFor={id} className="cursor-pointer text-sm font-normal">
      <Checkbox id={id} checked={checked} onCheckedChange={(value) => onChange(value === true)} />
      {label}
    </Label>
  )
}

/** One output of the hub: heading, one-line hint, its own options and its own
 *  action. `action` is pinned to the bottom of the column so the print buttons
 *  of the option-carrying columns line up; a column without options (Export)
 *  just puts its buttons in `children` and stays top-aligned. `className`
 *  places the column in the phone's stack. */
function OutputColumn({
  icon: Icon,
  heading,
  hint,
  children,
  action,
  className,
}: {
  icon: typeof Printer
  heading: string
  hint: string
  children?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <section
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-3 py-3 md:px-5 md:py-0 md:first:pl-0 md:last:pr-0",
        className,
      )}
    >
      <div className="min-w-0">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          {heading}
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      {children && <div className="flex flex-col gap-2">{children}</div>}
      {action && <div className="mt-auto pt-1">{action}</div>}
    </section>
  )
}

/**
 * The board's single print/export surface: thermal slip, A4 status print and
 * per-event file export side by side, because they are three ways of getting
 * the same board onto paper and used to cost three separate footer controls.
 *
 * Gating is unchanged from those controls: thermal needs a configured printer,
 * the file exports stay editor-only, and everything needs a selected event.
 */
export function PrintHubSheet({
  open,
  onOpenChange,
  onThermoPrint,
  isThermoPrinting,
  printerEnabled,
}: PrintHubSheetProps) {
  const t = useTranslations("print")
  // The role labels the field surface already uses — one wording for «Fahrer
  // TLF 1», whether it is read on a phone or off a printout.
  const tRoles = useTranslations("feld.roles")
  const { operations, personnel, materialOnSite } = useOperations()
  // With the Aufträge' material folded in: the Materialliste says «im Einsatz» for it too.
  const { materials } = useMaterials()
  const { groups } = useGroups()
  const { selectedEvent } = useEvent()
  const { isEditor } = useAuth()

  const [thermoOptions, setThermoOptions] = useState<ThermoPrintOptions>({
    includeIncidents: true,
    includeCompleted: true,
    includeVehicles: true,
    includePersonnel: true,
  })

  const [printOptions, setPrintOptions] = useState<PrintOptions>({
    includeIncidents: true,
    includeCompleted: true,
    includePersonnel: true,
    includeVehicles: true,
    includeMaterials: true,
    // Map is a heavy, deliberately-chosen artifact — left off by default.
    includeMap: false,
  })

  const [vehicles, setVehicles] = useState<ApiVehicle[]>([])
  /** Undefined = not known: the print then says nothing about drivers instead of «ohne Fahrer». */
  const [vehicleDrivers, setVehicleDrivers] = useState<VehicleDrivers>()
  /** personnel id → «Fahrer TLF 1 · Reko», for the Personal list on the printout. */
  const [eventFunctions, setEventFunctions] = useState<Map<string, string>>(new Map())
  const [attendance, setAttendance] = useState<ApiPersonnelListItem[]>([])
  const [isLoading, setIsLoading] = useState(false)
  /** What the last load did not get. The print still goes out, so a line above its button names it. */
  const [notLoaded, setNotLoaded] = useState({ vehicles: false, attendance: false })
  const [exporting, setExporting] = useState<EventExportKind | null>(null)
  /** The A4 sheet is ready for the printer — see `PrintView.onMapReady`. */
  const [printReady, setPrintReady] = useState(false)
  const [mapFailed, setMapFailed] = useState(false)
  const handlePrintReady = useCallback(() => {
    setMapFailed(false)
    setPrintReady(true)
  }, [])
  const handleMapLoading = useCallback(() => {
    setMapFailed(false)
    setPrintReady(false)
  }, [])
  const handleMapError = useCallback(() => {
    setMapFailed(true)
    setPrintReady(false)
  }, [])

  // Closing unmounts the print view, so the next opening builds its map from
  // scratch and has to be waited for again.
  useEffect(() => {
    if (!open) {
      setPrintReady(false)
      setMapFailed(false)
    }
  }, [open])

  // Fetch vehicles, drivers and the roll-call when the sheet opens — the A4
  // view prints them. The roll-call is the only list that knows who has already
  // gone home, which the board's personnel list cannot say.
  useEffect(() => {
    if (!open) return
    // Nothing of an earlier opening or another Ereignis may stand in for this one, also when
    // this load fails or an older answer comes late.
    let current = true
    setVehicles([])
    setVehicleDrivers(undefined)
    setEventFunctions(new Map())
    setAttendance([])
    setNotLoaded({ vehicles: false, attendance: false })
    setIsLoading(true)
    const loadData = async () => {
      // Vehicles and functions count as one: a driver needs the vehicle's name. The roll-call
      // stands on its own.
      let attendanceLoaded = false
      const checkInLoad = (async () => {
        if (selectedEvent) {
          const { personnel: rollCall } = await apiClient.getEventCheckInList(selectedEvent.id)
          if (!current) return
          setAttendance(rollCall)
        }
        attendanceLoaded = true
        setNotLoaded((previous) => ({ ...previous, attendance: false }))
      })()
      const boardLoad = Promise.all([
        apiClient.getVehicles(),
        selectedEvent ? apiClient.getEventSpecialFunctions(selectedEvent.id) : [],
      ])
      // Without the vehicles the print waits for nothing more: a roll-call that hangs counts as
      // missing until it arrives.
      boardLoad.catch(() => {
        if (!current) return
        setNotLoaded({ vehicles: true, attendance: !attendanceLoaded })
        setIsLoading(false)
      })
      const [board, checkIn] = await Promise.allSettled([boardLoad, checkInLoad])
      for (const result of [board, checkIn]) {
        if (result.status === "rejected") console.error("Failed to load print data:", result.reason)
      }
      if (!current) return
      setIsLoading(false)
      setNotLoaded({ vehicles: board.status === "rejected", attendance: checkIn.status === "rejected" })
      if (board.status === "rejected") return

      const [vehiclesList, specialFunctions] = board.value
      setVehicles(vehiclesList)
      setVehicleDrivers(driversFromSpecialFunctions(specialFunctions))

      const vehicleIdToName = new Map<string, string>()
      vehiclesList.forEach((v) => vehicleIdToName.set(v.id, v.name))

      // The same rows, read the other way round: what each PERSON holds here.
      // A driver's vehicle is named, because «Fahrer» without it is the one
      // label on the sheet that raises a question instead of answering one.
      const functionMap = new Map<string, string>()
      specialFunctions.forEach((f) => {
        const label =
          f.function_type === "driver"
            ? tRoles("driver", { vehicle: f.vehicle_name ?? vehicleIdToName.get(f.vehicle_id ?? "") ?? "" }).trim()
            : tRoles(f.function_type)
        const previous = functionMap.get(f.personnel_id)
        functionMap.set(f.personnel_id, previous ? `${previous} · ${label}` : label)
      })
      setEventFunctions(functionMap)
    }
    void loadData()
    return () => {
      current = false
    }
  }, [open, selectedEvent, tRoles])

  // Auftrag context per stop. Resolved here rather than in the print view so
  // that stays presentational — and via `findAuftragForStop`, which trusts the
  // route's `stopIds` over the incident's own `groupId` (see its doc comment).
  const auftraege = useMemo(() => {
    const map = new Map<string, PrintAuftrag>()
    for (const operation of operations) {
      const group = findAuftragForStop(groups, operation)
      if (!group || !operation.auftragResources) continue
      const index = group.stopIds.indexOf(operation.id)
      map.set(operation.id, {
        name: group.name,
        stopPos: index >= 0 ? index + 1 : operation.groupPosition + 1,
        stopTotal: group.stopIds.length,
        resources: operation.auftragResources,
      })
    }
    return map
  }, [operations, groups])

  const updateThermoOption = (key: keyof ThermoPrintOptions, value: boolean) =>
    setThermoOptions((prev) => ({ ...prev, [key]: value }))
  const updatePrintOption = (key: keyof PrintOptions, value: boolean) => {
    // Switching the map on puts a fresh, empty map into the sheet — the print
    // button has to wait for it again, not inherit the readiness of the
    // map-less sheet it just replaced.
    if (key === "includeMap") {
      setMapFailed(false)
      if (value) setPrintReady(false)
    }
    setPrintOptions((prev) => ({ ...prev, [key]: value }))
  }

  // «Einsatztagebuch (PDF)»: the form for its values, then the PDF.
  const { requestReport, reportForm } = useReportExport()
  const handleExport = async (kind: EventExportKind) => {
    if (!selectedEvent || exporting) return
    if (kind === "report") return requestReport(selectedEvent)
    setExporting(kind)
    try {
      await downloadEventExport(selectedEvent.id, selectedEvent.name, kind)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("hub.exportFailed"))
    } finally {
      setExporting(null)
    }
  }

  // Count operations that will be printed on A4
  const operationCount = printOptions.includeCompleted
    ? operations.length
    : operations.filter((op) => op.status !== "complete").length

  const exportButtons: { kind: EventExportKind; icon: typeof FileText; label: string }[] = [
    { kind: "report", icon: FileText, label: t("hub.exportReport") },
    { kind: "lageblatt", icon: ClipboardList, label: t("hub.exportLageblatt") },
    { kind: "audit", icon: FileSpreadsheet, label: t("hub.exportAudit") },
  ]

  return (
    <>
      {/* `max-h`/scroll is for the phone, where the three columns stack into one
          tall list; on desktop the row is far shorter than the cap. */}
      <FooterSheet
        open={open}
        onOpenChange={onOpenChange}
        className="max-w-5xl mx-auto px-6 py-4 max-h-[85dvh] overflow-y-auto"
      >
        <div className="pr-8">
          <SheetHeader className="p-0 mb-4">
            {/* No icon in the title – no other footer sheet has one (owner, 10.10.2026). */}
            <SheetTitle>{t("hub.title")}</SheetTitle>
            <SheetDescription>{t("hub.description")}</SheetDescription>
          </SheetHeader>

          {/* Three outputs, one row. `divide-*` draws the separators so a hidden
              column (no printer, no editor rights) leaves no stray rule behind. */}
          <div className="flex flex-col divide-y md:flex-row md:divide-x md:divide-y-0">
            {printerEnabled && (
              <OutputColumn
                icon={ReceiptText}
                heading={t("thermoSheet.title")}
                hint={t("thermoSheet.description")}
                action={
                  <Button
                    size="sm"
                    className="w-full max-w-[260px]"
                    onClick={() => onThermoPrint(thermoOptions)}
                    disabled={isThermoPrinting}
                  >
                    {isThermoPrinting ? (
                      <ShellLoader className="size-3.5" />
                    ) : (
                      <Printer className="size-3.5" />
                    )}
                    {isThermoPrinting ? t("thermoSheet.printing") : t("common.print")}
                  </Button>
                }
              >
                <OptionRow
                  id="thermoIncludeIncidents"
                  label={t("common.incidentList")}
                  checked={thermoOptions.includeIncidents}
                  onChange={(value) => updateThermoOption("includeIncidents", value)}
                />
                <OptionRow
                  id="thermoIncludeCompleted"
                  label={t("common.completedIncidents")}
                  checked={thermoOptions.includeCompleted}
                  onChange={(value) => updateThermoOption("includeCompleted", value)}
                />
                <OptionRow
                  id="thermoIncludeVehicles"
                  label={t("common.vehicleStatus")}
                  checked={thermoOptions.includeVehicles}
                  onChange={(value) => updateThermoOption("includeVehicles", value)}
                />
                <OptionRow
                  id="thermoIncludePersonnel"
                  label={t("thermoSheet.personnelOverview")}
                  checked={thermoOptions.includePersonnel}
                  onChange={(value) => updateThermoOption("includePersonnel", value)}
                />
              </OutputColumn>
            )}

            {/* The last part of the phone's stack: no rule under it. */}
            <OutputColumn
              className="max-md:border-b-0"
              icon={Printer}
              heading={t("optionsModal.title")}
              hint={t("optionsModal.description")}
              action={
                <div className="flex flex-col gap-2">
                  <p className="text-xs text-muted-foreground">
                    {t("optionsModal.summaryIncidents", { count: operationCount })}
                    {printOptions.includePersonnel &&
                      `, ${t("optionsModal.summaryPersonnel", { count: personnel.length })}`}
                    {printOptions.includeVehicles &&
                      `, ${t("optionsModal.summaryVehicles", { count: vehicles.length })}`}
                    {printOptions.includeMaterials &&
                      `, ${t("optionsModal.summaryMaterials", { count: materials.length })}`}
                  </p>
                  {(notLoaded.vehicles || notLoaded.attendance) && (
                    <p role="alert" className="text-xs text-destructive">
                      {notLoaded.vehicles && notLoaded.attendance
                        ? t("hub.vehiclesAndAttendanceNotLoaded")
                        : notLoaded.vehicles
                          ? t("hub.vehiclesNotLoaded")
                          : t("hub.attendanceNotLoaded")}
                    </p>
                  )}
                  {/* Held until the sheet is drawn: the map is a WebGL canvas and
                      goes onto paper exactly as it stands at the moment of the
                      print call, so an early click prints an empty frame. */}
                  <Button
                    size="sm"
                    className="w-full max-w-[260px]"
                    onClick={() => window.print()}
                    disabled={isLoading || !printReady}
                  >
                    {printReady || mapFailed ? (
                      <Printer className="size-3.5" />
                    ) : (
                      <ShellLoader className="size-3.5" />
                    )}
                    {printReady || mapFailed ? t("common.print") : t("map.loading")}
                  </Button>
                  {mapFailed && (
                    <p role="alert" className="text-xs text-destructive">{t("map.loadFailed")}</p>
                  )}
                </div>
              }
            >
              <OptionRow
                id="includeIncidents"
                label={t("common.incidentList")}
                checked={printOptions.includeIncidents}
                onChange={(value) => updatePrintOption("includeIncidents", value)}
              />
              <OptionRow
                id="includeCompleted"
                label={t("common.completedIncidents")}
                checked={printOptions.includeCompleted}
                onChange={(value) => updatePrintOption("includeCompleted", value)}
              />
              <OptionRow
                id="includePersonnel"
                label={t("optionsModal.personnelList")}
                checked={printOptions.includePersonnel}
                onChange={(value) => updatePrintOption("includePersonnel", value)}
              />
              <OptionRow
                id="includeVehicles"
                label={t("common.vehicleStatus")}
                checked={printOptions.includeVehicles}
                onChange={(value) => updatePrintOption("includeVehicles", value)}
              />
              <OptionRow
                id="includeMaterials"
                label={t("optionsModal.materialInventory")}
                checked={printOptions.includeMaterials}
                onChange={(value) => updatePrintOption("includeMaterials", value)}
              />
              <OptionRow
                id="includeMap"
                label={t("optionsModal.mapOverview")}
                checked={printOptions.includeMap}
                onChange={(value) => updatePrintOption("includeMap", value)}
              />
            </OutputColumn>

            {/* Editor-only, exactly as in the Verwaltung → Export menu these
                buttons mirror: a viewer never had a file export. On the phone
                the files come first in the stack: the Einsatztagebuch is in
                view when the sheet opens, above the option lists. */}
            {isEditor && (
              <OutputColumn
                className="max-md:order-first max-md:border-b"
                icon={FileText}
                heading={t("hub.exportHeading")}
                hint={t("hub.exportHint")}
              >
                {exportButtons.map(({ kind, icon: Icon, label }) => (
                  <Button
                    key={kind}
                    size="sm"
                    variant="outline"
                    className="w-full max-w-[260px] justify-start"
                    onClick={() => void handleExport(kind)}
                    disabled={!selectedEvent || exporting !== null}
                  >
                    {exporting === kind ? (
                      <ShellLoader className="size-3.5" />
                    ) : (
                      <Icon className="size-3.5" />
                    )}
                    {exporting === kind ? t("hub.exporting") : label}
                  </Button>
                ))}

                {/* The Lageblatt above is a one-off download; the same document
                    can also be fetched on a timer per device, which is the
                    Ausfall-Variante — a current sheet of paper already lying
                    there when the screens go. That switch lives in the
                    Ausfallsicherheit settings, so this is a link to it rather
                    than a second copy of the control: one place owns the
                    interval, and a toggle shown in two places is a toggle that
                    disagrees with itself. */}
                <LevelLink
                  href="/settings?section=fallback"
                  onLeave={() => onOpenChange(false)}
                  className="mt-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                >
                  <LifeBuoy className="size-3.5 shrink-0" />
                  {t("hub.exportAutomatic")}
                </LevelLink>
              </OutputColumn>
            )}
          </div>
        </div>
      </FooterSheet>

      {/* Hidden print view - rendered in DOM but only visible when printing */}
      {open && (
        <PrintView
          eventName={selectedEvent?.name ?? "Unbekanntes Event"}
          operations={operations}
          personnel={personnel}
          vehicles={vehicles}
          materials={materials}
          options={printOptions}
          vehicleDrivers={vehicleDrivers}
          attendance={attendance}
          eventFunctions={eventFunctions}
          auftraege={auftraege}
          materialOnSite={materialOnSite}
          onMapReady={handlePrintReady}
          onMapError={handleMapError}
          onMapLoading={handleMapLoading}
        />
      )}
      {reportForm}
    </>
  )
}
