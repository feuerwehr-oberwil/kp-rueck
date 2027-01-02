"use client"

/**
 * LocationInput – the one address field: «Neuer Einsatz», the Einsatz detail, /alarm, the /feld
 * «Neue Meldung» sheet and the station setup (`forStation`).
 *
 * Where the coordinates come from: a hit picked in the list, the map, typed coordinates, «Hier» –
 * or, for text taken by Enter or by leaving the field, the server's one `exact` hit
 * (lib/geocoding.ts `geocodeAddress`). Any other typed text stays free text without coordinates;
 * the list always ends with the row that takes it that way, and a line under the field says why
 * it has no pin. No lookup pins an address the form
 * arrives with: it is what an operator committed, pinned or deliberately not. The field still
 * lists the hits for it when it takes the focus.
 *
 * «Hier» (`locateHere`): one GPS fix → reverse geocode → address + coordinates, said under the
 * field as «aus GPS · ±8 m». Phone or touch only, where the operator is standing at the place
 * (owner pick 5A, 14.11.2026 – KP Front's pattern).
 */

import { useState, useEffect, useId, useMemo, useRef, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import dynamic from "next/dynamic"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { SHEET_LAYER_ATTR } from "@/components/ui/footer-sheet"
import { MapPin, Check, AlertCircle, ArrowUpDown, X, Map, Navigation, LocateFixed } from "lucide-react"
import { cn } from "@/lib/utils"
import { DENSE_CONTROL, DETAIL_CONTROL_INDENT } from "@/components/kanban/detail-field"
import { useStackedFields } from "@/components/ui/use-stacked-fields"
import { searchAddress, geocodeAddress, reverseGeocode } from "@/lib/geocoding"
import { getDevicePosition, type PositionFailure } from "@/lib/device-position"
import { useMediaQuery } from "@/lib/hooks/use-media-query"
import { FormMessage } from "@/components/ui/form-message"
import { ShellLoader } from "@/components/ui/shell-loader"
import { parseCoordinates, checkRegion } from "@/lib/coordinate-parser"
import type { SearchResult } from "@/lib/geocoding"
import { useOperations } from "@/lib/contexts/operations-context"
import { stationPoint } from "@/lib/station-point"

// Dynamically import MapPickerModal to avoid SSR issues – MapLibre GL needs a browser
const MapPickerModal = dynamic(
  () => import("./map-picker-modal").then((mod) => mod.MapPickerModal),
  { ssr: false }
)

interface LocationInputProps {
  address: string | null
  latitude: number | null
  longitude: number | null
  onAddressChange: (address: string | null) => void
  onCoordinatesChange: (lat: number | null, lon: number | null) => void
  /** What stands in the field while somebody types, before it is taken as the address – for a host
   *  that keeps a draft. Escape reports the address it goes back to. */
  onTyping?: (text: string) => void
  disabled?: boolean
  autoFocus?: boolean
  /** Show error styling for validation feedback */
  error?: boolean
  /** Id of the `FormMessage` that explains `error` — wired as
   *  `aria-describedby`, so the reason is read with the field, not only once
   *  when it appears. */
  describedBy?: string
  /** An extra icon button in the same row as the map and coordinate buttons.
   *  `/feld` puts "Standort übernehmen" there — a GPS action belongs with the
   *  other two ways of setting the location, not on a line of its own
   *  underneath, which is where it read as a leftover. */
  extraAction?: ReactNode
  /** Row layout for the 420px side panel: the label sits left of the field
   *  instead of above it, and the map/coordinate buttons shrink to match. Same
   *  control either way — see components/kanban/detail-field.tsx. */
  dense?: boolean
  /** With `dense`: keep the row grammar but draw the input as a normal boxed
   *  field. For creation dialogs, where every field is empty at open — a
   *  borderless empty input has no affordance, and the pin icon alone reads
   *  as a row of buttons, not a field. */
  boxed?: boolean
  /** Draw the required asterisk. Only a form that can be SUBMITTED empty has
   *  anything to require — an existing incident already has an Einsatzort, and
   *  marking it on the detail asked the operator to satisfy a rule they had
   *  satisfied when the card was created. */
  required?: boolean
  /** What the address field is called where it is not an Einsatzort (the Magazin's location). */
  label?: string
  /** Offer «Hier» (a GPS fix) at the field's right end – shown only on a phone or touch device
   *  whose browser has geolocation. «Neuer Einsatz» opts in; /feld has its own button. */
  locateHere?: boolean
  /** The field sets the Magazin itself (station setup). There is no station yet to be outside
   *  of: no «ausserhalb» mark on the hits, no distance warning for typed coordinates. */
  forStation?: boolean
}

/** Phone width or a finger: where the operator may be standing at the Einsatzort. */
const PHONE_OR_TOUCH_QUERY = "(max-width: 767px), (pointer: coarse)"

/** What «Hier» last did, and for which value of the field: it is said only while the field
 *  still holds exactly that – any other edit makes it history. */
type LocateNote =
  | { kind: "fix"; accuracy: number; address: string | null; lat: number; lon: number }
  | { kind: "problem"; problem: PositionFailure | "noAddress"; address: string | null; lat: number | null; lon: number | null }

export function LocationInput({
  address,
  latitude,
  longitude,
  onAddressChange,
  onCoordinatesChange,
  onTyping,
  disabled = false,
  autoFocus = false,
  error = false,
  describedBy,
  extraAction,
  dense = false,
  boxed = false,
  required = false,
  label,
  locateHere = false,
  forStation = false,
}: LocationInputProps) {
  const t = useTranslations('map')
  const stackedOnPhone = useStackedFields()
  const [addressSearchOpen, setAddressSearchOpen] = useState(false)
  const [addressSearchQuery, setAddressSearchQuery] = useState("")
  const [addressResults, setAddressResults] = useState<SearchResult[]>([])
  // The text `addressResults` answers, null while unknown (searching, failed): until the search
  // effect runs, a keystroke's render still holds the hits of the text before it.
  const [resultsQuery, setResultsQuery] = useState<string | null>(null)
  const [isSearching, setIsSearching] = useState(false)
  // The last lookup failed (refused, unavailable): say so – «Keine Adressen gefunden.» there
  // hid a 401 on /alarm for weeks (owner, 24.11.2026).
  const [searchFailed, setSearchFailed] = useState(false)
  const [mapPickerOpen, setMapPickerOpen] = useState(false)
  const [isMounted, setIsMounted] = useState(false)
  const [showCoordinates, setShowCoordinates] = useState(false)

  const [coordinateInput, setCoordinateInput] = useState("")
  const [coordinateError, setCoordinateError] = useState<string | null>(null)
  const [parseSuccess, setParseSuccess] = useState<string | null>(null)
  const phoneOrTouch = useMediaQuery(PHONE_OR_TOUCH_QUERY, false)
  // The media query answers false on the server and while hydrating, so this never mismatches.
  const canLocate = locateHere && phoneOrTouch && typeof navigator !== "undefined" && !!navigator.geolocation
  const [locating, setLocating] = useState(false)
  const [locateNote, setLocateNote] = useState<LocateNote | null>(null)
  // Text the operator took as free text once it is known to have no exact hit: said under the
  // field while the field still holds it without coordinates (`freetextHint`).
  const [unpinnedText, setUnpinnedText] = useState<string | null>(null)
  const freetextHintId = useId()

  // Which row the keyboard is on: a hit, or – one past the hits – the freetext row. -1 = none,
  // and Enter then commits the typed text as freetext – the board is operated at speed, and
  // reaching for the mouse to confirm an address the geocoder does not know is the slow path.
  // The mouse never sets it: the list opens under a pointer that lies still over the next field, and
  // Enter would take the street it happens to cover. Hover has its own wash, a click picks.
  const [activeIndex, setActiveIndex] = useState(-1)

  const searchTimeoutRef = useRef<NodeJS.Timeout | undefined>(undefined)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const anchorRef = useRef<HTMLDivElement>(null)
  // The suggestion list — a blur INTO it is a pick in progress, not leaving the field.
  const optionsRef = useRef<HTMLDivElement>(null)
  // A mouse press that focuses the field: its mouse-up must not undo the select-all.
  const focusingClickRef = useRef(false)
  // What the host holds now, for an answer that comes later (the exact-hit lookup, «Hier»).
  const geocodeInputsRef = useRef({ address, latitude, longitude, disabled, onCoordinatesChange })
  geocodeInputsRef.current = { address, latitude, longitude, disabled, onCoordinatesChange }
  // The exact-hit lookup of the last commit by Enter or blur. The next commit answers «where»
  // anew and cancels it; so does the field going away (/alarm and /feld unmount it for the
  // review step, and a late pin would land on a form that has moved on).
  const lookupRef = useRef<AbortController | null>(null)
  useEffect(() => () => lookupRef.current?.abort(), [])

  // The station's point off the board's settings: the search asks around it ([lon, lat] for the
  // geocoder), and typed coordinates are measured from it. /alarm and /feld cannot read the
  // settings – there the server puts the search around the station.
  const { settings } = useOperations()
  const station = useMemo(() => stationPoint(settings), [settings])
  const stationCenter = useMemo<[number, number] | null>(() => (station ? [station[1], station[0]] : null), [station])

  // Only render map picker on client side
  useEffect(() => {
    setIsMounted(true)
  }, [])

  // Is the operator typing in the field right now? While they are, the input
  // holds their query; the rest of the time it holds the committed address —
  // there is only one field, so it has to be both.
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    if (!editing) setAddressSearchQuery(address ?? "")
  }, [address, editing])

  /** What stands in the field, as the freetext row would take it. */
  const typedText = addressSearchQuery.trim()

  // The host EMPTIED the address (a form reset): the field empties too, even while it has
  // the focus. «Erstellen und nächsten erfassen» by Ctrl ↵ focuses the Ort in the same batch
  // as its reset, so `editing` was already true and the previous call's address stayed in the
  // field — and went onto the next card with a Tab and a create.
  const previousAddressRef = useRef(address)
  useEffect(() => {
    const before = previousAddressRef.current
    previousAddressRef.current = address
    if ((before ?? "").trim() && !(address ?? "").trim()) {
      setAddressSearchQuery("")
      setAddressSearchOpen(false)
    }
  }, [address])

  const denseRow = dense && !stackedOnPhone

  // Auto-focus: focus the address field when autoFocus is true. The focus
  // handler opens the suggestion list; a short delay lets the modal render.
  useEffect(() => {
    if (autoFocus && isMounted && !disabled) {
      const timer = setTimeout(() => {
        searchInputRef.current?.focus()
      }, 150)
      return () => clearTimeout(timer)
    }
  }, [autoFocus, isMounted, disabled])

  // Sync coordinate input with props
  useEffect(() => {
    if (latitude !== null && longitude !== null) {
      setCoordinateInput(`${latitude.toFixed(8)}, ${longitude.toFixed(8)}`)
      setCoordinateError(null)
      setParseSuccess(null)
    } else {
      setCoordinateInput("")
      setCoordinateError(null)
      setParseSuccess(null)
    }
  }, [latitude, longitude])

  // Search for addresses as user types
  useEffect(() => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current)
    }

    if (!editing || disabled || addressSearchQuery.trim().length < 3) {
      setIsSearching(false)
      setAddressResults([])
      setResultsQuery(null)
      setActiveIndex(-1)
      return
    }

    const controller = new AbortController()
    setIsSearching(true)
    setAddressResults([])
    setResultsQuery(null)
    setActiveIndex(-1)
    searchTimeoutRef.current = setTimeout(() => {
      // Never rejects: a failed search is `null`.
      void searchAddress(addressSearchQuery, {
        stationCenter: stationCenter || undefined,
        signal: controller.signal,
      }).then((results) => {
        if (controller.signal.aborted) return
        setAddressResults(results ?? [])
        setResultsQuery(results === null ? null : addressSearchQuery)
        // While the search ran the freetext row was the only row: a highlight is on it, and
        // stays on it – its index is now one past the hits.
        setActiveIndex((current) => (current < 0 ? -1 : (results ?? []).length))
        setSearchFailed(results === null)
        setIsSearching(false)
      })
    }, 300) // Debounce 300ms

    return () => {
      controller.abort()
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current)
      }
    }
  }, [addressSearchQuery, stationCenter, editing, disabled])

  const handleAddressSelect = (result: SearchResult) => {
    onAddressChange(result.formattedAddress)
    onCoordinatesChange(result.lat, result.lon)
    setEditing(false)
    setAddressSearchOpen(false)
    setAddressSearchQuery(result.formattedAddress)
    setActiveIndex(-1)
  }

  /** Whether the pin outlives taking `text` as the address. It does while the text is the
   *  address the pin belongs to (a blur, a stray Enter), and when the pin has no address yet:
   *  «Hier» or the map found none, and the street typed now names it. A CHANGED address is a new
   *  answer to «where» – the map, and everything that trusts the pin over the text, like the
   *  /alarm correction, would keep pointing at the old spot. */
  const pinOutlives = (text: string) => {
    const committed = (address ?? "").trim()
    return latitude !== null && longitude !== null && (!committed || text === committed)
  }

  /** Ask whether `text` is the one exact address of the station's area. Its pin is set only if
   *  the field still holds that text, unpinned, when the answer comes. */
  const pinIfExact = (text: string) => {
    const controller = new AbortController()
    lookupRef.current = controller
    void geocodeAddress(text, { stationCenter: stationCenter || undefined, signal: controller.signal }).then((coords) => {
      const latest = geocodeInputsRef.current
      if (controller.signal.aborted) return
      if (coords && !latest.disabled && latest.address === text && latest.latitude === null && latest.longitude === null) {
        latest.onCoordinatesChange(coords.lat, coords.lon)
      } else if (!coords) {
        setUnpinnedText(text)
      }
    })
  }

  /** Take the typed text as the address. The geocoder does not know every Flurname, every
   *  Baustellenzufahrt or every "hinter dem Schulhaus", and an operator must never be blocked by
   *  that. `pinExact`: Enter and leaving the field pin the exact hit – the one in the list, or
   *  the one a lookup answers (`pinIfExact`); the freetext row does not. */
  const commitFreetext = (value: string, pinExact: boolean) => {
    const text = value.trim()
    if (!text) return
    lookupRef.current?.abort()
    // The same text again (a second Enter) stays what it was while its lookup runs.
    if (text !== unpinnedText) setUnpinnedText(null)
    const keepsPin = pinOutlives(text)
    if (!keepsPin && latitude !== null && longitude !== null) onCoordinatesChange(null, null)
    onAddressChange(text)
    setEditing(false)
    setAddressSearchOpen(false)
    setAddressSearchQuery(text)
    setActiveIndex(-1)
    if (!pinExact || keepsPin) {
      setUnpinnedText(text)
      return
    }
    // Hits that answer this very text – none is an answer too: their exact hit pins now, and
    // without one there is none. Only text taken before the search answered (or after it failed)
    // has to ask – and that answer is lost when «Weiter» unmounts the field first.
    const answered = resultsQuery === value ? addressResults : null
    const exact = answered?.find((hit) => hit.exact)
    if (exact) onCoordinatesChange(exact.lat, exact.lon)
    else if (answered) setUnpinnedText(text)
    else pinIfExact(text)
  }

  const handleAddressKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Tab") {
      // Close and let the natural tab order take over.
      setAddressSearchOpen(false)
      return
    }
    if (event.key === "Escape") {
      // Back to whatever is committed — Escape discards a half-typed address,
      // it does not commit one.
      setAddressSearchOpen(false)
      setEditing(false)
      setAddressSearchQuery(address ?? "")
      onTyping?.(address ?? "")
      return
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      // The hits, then the freetext row.
      const rows = addressResults.length + (typedText ? 1 : 0)
      if (rows === 0) return
      event.preventDefault()
      setAddressSearchOpen(true)
      setActiveIndex((current) => {
        const next = event.key === "ArrowDown" ? current + 1 : current - 1
        if (next < 0) return rows - 1
        if (next >= rows) return 0
        return next
      })
      return
    }
    if (event.key === "Enter") {
      // An Enter that confirms an IME candidate belongs to the text entry, not to the address.
      if (event.nativeEvent.isComposing) return
      // Inside a form, Enter must pick the address rather than submit it. With no row
      // highlighted it commits the typed text — never «the first hit», which for a street
      // the geocoder ranks nationwide was the same name 130 km away.
      event.preventDefault()
      const picked = activeIndex >= 0 ? addressResults[activeIndex] : undefined
      if (picked) handleAddressSelect(picked)
      else commitFreetext(addressSearchQuery, activeIndex !== addressResults.length)
    }
  }

  const handleCoordinatePaste = (value: string) => {
    setCoordinateInput(value)

    // Try to parse immediately
    const parsed = parseCoordinates(value)

    if (parsed.success) {
      onCoordinatesChange(parsed.lat, parsed.lon)
      setCoordinateError(null)
      setParseSuccess(parsed.error || t('locationInput.formatDetected', { format: parsed.format }))
    } else {
      setCoordinateError(parsed.error || t('locationInput.invalidFormat'))
      setParseSuccess(null)
    }
  }

  const handleSwapCoordinates = () => {
    if (latitude !== null && longitude !== null) {
      onCoordinatesChange(longitude, latitude)
      setParseSuccess(t('locationInput.coordinatesSwapped'))
      setTimeout(() => setParseSuccess(null), 3000)
    }
  }

  const handleClearLocation = () => {
    onAddressChange(null)
    onCoordinatesChange(null, null)
    setCoordinateInput("")
    setCoordinateError(null)
    setParseSuccess(null)
  }

  const handleMapSelect = (lat: number, lon: number, geocodedAddress: string | null) => {
    onCoordinatesChange(lat, lon)
    if (geocodedAddress) {
      onAddressChange(geocodedAddress)
    }
  }

  /** «Hier»: the device's position becomes the Einsatzort, in words and as a pin. */
  const handleLocate = async () => {
    if (locating) return
    const addressAtTap = address
    setLocating(true)
    setLocateNote(null)
    const fix = await getDevicePosition()
    const label = fix.ok ? await reverseGeocode(fix.lat, fix.lon) : null
    setLocating(false)
    // Somebody typed or picked an address while the fix was on its way: theirs stands.
    if (geocodeInputsRef.current.address !== addressAtTap) return
    if (!fix.ok) {
      const now = geocodeInputsRef.current
      setLocateNote({ kind: "problem", problem: fix.reason, address: now.address, lat: now.latitude, lon: now.longitude })
      return
    }
    onCoordinatesChange(fix.lat, fix.lon)
    if (!label) {
      // The pin is right; the street is for the operator to say.
      setLocateNote({ kind: "problem", problem: "noAddress", address: addressAtTap, lat: fix.lat, lon: fix.lon })
      return
    }
    onAddressChange(label)
    setEditing(false)
    setAddressSearchOpen(false)
    setAddressSearchQuery(label)
    setLocateNote({ kind: "fix", accuracy: fix.accuracy, address: label, lat: fix.lat, lon: fix.lon })
  }

  const showFreetextHint =
    unpinnedText !== null && unpinnedText === address && unpinnedText === addressSearchQuery.trim() &&
    latitude === null && longitude === null

  const currentNote =
    locateNote && locateNote.address === address && locateNote.lat === latitude && locateNote.lon === longitude
      ? locateNote
      : null

  const locateProblemText = (problem: PositionFailure | "noAddress") => {
    switch (problem) {
      case "denied": return t('locationInput.locateDenied')
      case "timeout": return t('locationInput.locateTimeout')
      case "noAddress": return t('locationInput.locateNoAddress')
      case "unavailable":
      case "unsupported": return t('locationInput.locateUnavailable')
    }
  }

  const hasValidCoordinates =
    latitude !== null &&
    longitude !== null &&
    !isNaN(latitude) &&
    !isNaN(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180

  // Coordinates far from the Magazin are a slip of the keyboard far more often than an Einsatz.
  const coordinateWarning = hasValidCoordinates ? checkRegion(latitude, longitude, forStation ? null : station) : null

  // The map picker and the coordinate toggle. Beside the field normally; INSIDE
  // its right edge when `boxed`, so the input ends where every other control of
  // the form ends instead of stopping two buttons short of the shared edge.
  const locationActions = (
    <>
      <Button
        type="button"
        variant={dense || boxed ? "ghost" : "outline"}
        size={dense || boxed ? "icon-xs" : "icon"}
        className={cn((dense || boxed) && "size-7")}
        onClick={() => setMapPickerOpen(true)}
        disabled={disabled}
        aria-label={t('locationInput.pickOnMap')}
        title={t('locationInput.pickOnMap')}
        tabIndex={-1}
      >
        <Map className={dense || boxed ? "size-3.5" : "size-4"} />
      </Button>
      <Button
        type="button"
        variant={showCoordinates ? "selected" : dense || boxed ? "ghost" : "outline"}
        aria-pressed={showCoordinates}
        size={dense || boxed ? "icon-xs" : "icon"}
        className={cn((dense || boxed) && "size-7")}
        onClick={() => setShowCoordinates(!showCoordinates)}
        disabled={disabled}
        aria-label={t('locationInput.enterCoordinates')}
        title={t('locationInput.enterCoordinates')}
        tabIndex={-1}
      >
        <Navigation className={dense || boxed ? "size-3.5" : "size-4"} />
      </Button>
      {/* «Hier» at the right end, as in KP Front. In the tab order, unlike the two above: on a
          phone it is the fastest way to fill the field. */}
      {canLocate && (
        <Button
          type="button"
          variant={dense || boxed ? "ghost" : "outline"}
          size={dense || boxed ? "icon-xs" : "icon"}
          className={cn((dense || boxed) && "size-7")}
          onClick={() => void handleLocate()}
          disabled={disabled}
          aria-busy={locating}
          aria-label={locating ? t('locationInput.locating') : t('locationInput.locateHere')}
          title={t('locationInput.locateHere')}
        >
          {locating ? <ShellLoader /> : <LocateFixed className={dense || boxed ? "size-3.5" : "size-4"} />}
        </Button>
      )}
    </>
  )

  return (
    // No blanket vertical spacing here: the coordinate drawer below is collapsed
    // to zero height most of the time, and a `space-y-*` on this wrapper still
    // gave the collapsed drawer its margin — phantom air between the address row
    // and whatever field the host form puts next. The drawer brings its own
    // margin only while it is open.
    <div>
      {/* Address Input with Autocomplete */}
      {/* No hairline under the dense row — like every DetailField row since the
          «Nur Abstand» pick: whitespace separates, headings group. */}
      {/* `denseRow`: the label-left row only off the phone — on a phone even the dense mount
          stacks (label above, field full width), like every DetailField (useStackedFields). */}
      <div className={cn(denseRow ? "flex items-center gap-2 py-1" : "min-h-[40px]")}>
        <div className={cn("flex items-center gap-1", denseRow && "w-[120px] shrink-0")}>
          <Label
            htmlFor="location_address"
            className={cn(
              denseRow
                ? "text-xs font-normal text-muted-foreground"
                // = STACKED_LABEL (detail-field.tsx): the phone's field label
                : "text-[13px] leading-tight font-medium text-muted-foreground",
            )}
          >
            {label ?? t('locationInput.addressLabel')}
          </Label>
          {/* The required mark is muted ink, not red: red is priority and danger only.
              What is wrong is said in red UNDER the field, after a failed submit. */}
          {required && (
            <span className="text-muted-foreground" title={t('locationInput.requiredField')}>*</span>
          )}
        </div>
        {/* items-CENTER, not items-start: the two icon buttons belong on the
            field's own line. Nothing in this row ever grows taller than the
            input — the suggestion list is portalled and the coordinate drawer
            is a SIBLING of this row further down, not a child — so centring
            here cannot push either of them out of place. */}
        <div className={cn("flex items-center gap-2", denseRow ? "min-w-0 flex-1" : "mt-2")}>
          {/* One field, not two. The input IS the search box: what you type is
              what the geocoder gets, and what is committed is what the field
              shows afterwards. The old shape put a read-only combobox button in
              the form and a *second* «Adresse suchen…» input inside its popover,
              which meant the field the operator aimed at was never the field
              they typed into. */}
          <Popover open={addressSearchOpen} onOpenChange={setAddressSearchOpen}>
            <PopoverAnchor asChild>
              <div ref={anchorRef} className="relative flex-1">
                {/* No pin inside the dense field any more: its pl-7 shifted the
                    address right of every sibling row's value — the one visibly
                    unaligned line in the detail. The row's own label plus the
                    map buttons beside it say what the field is. */}
                <Input
                  id="location_address"
                  ref={searchInputRef}
                  role="combobox"
                  aria-expanded={addressSearchOpen}
                  aria-autocomplete="list"
                  aria-controls="location-options"
                  aria-invalid={error}
                  aria-describedby={[describedBy, showFreetextHint && freetextHintId].filter(Boolean).join(" ") || undefined}
                  // `off`: an Einsatzort is never the operator's own address — iOS offers
                  // «AutoFill Contact» on anything that looks like one otherwise.
                  autoComplete="off"
                  // Enter picks the suggestion / commits what is typed (handleAddressKeyDown)
                  enterKeyHint="done"
                  disabled={disabled}
                  placeholder={t('locationInput.addressPlaceholder')}
                  value={addressSearchQuery}
                  onChange={(e) => {
                    setEditing(true)
                    setAddressSearchQuery(e.target.value)
                    setAddressSearchOpen(true)
                    onTyping?.(e.target.value)
                  }}
                  onMouseDown={(e) => {
                    focusingClickRef.current = document.activeElement !== e.currentTarget
                  }}
                  onMouseUp={(e) => {
                    // The click that focuses keeps the select-all from onFocus — without this
                    // its mouse-up drops the caret mid-text, and the next address is typed INTO
                    // the old one («Bahnhofstrasse 22 3904 NSWEEP…aters»). Later clicks place
                    // the caret as usual.
                    if (focusingClickRef.current) e.preventDefault()
                    focusingClickRef.current = false
                  }}
                  onFocus={(e) => {
                    setEditing(true)
                    // Only reopen the list when there is something to search for.
                    // With an empty field — the autofocused creation dialog — the
                    // popover has nothing but its «Mindestens 3 Zeichen»-hint and
                    // would open OVER the next row before the operator typed a key.
                    if (addressSearchQuery.trim()) setAddressSearchOpen(true)
                    e.target.select()
                  }}
                  onBlur={(e) => {
                    // Focus moving into the suggestion list is a pick in progress: that
                    // pick commits, not the half-typed query behind it. (The rows keep
                    // the focus in the field on mousedown, so this is the rare path.)
                    if (optionsRef.current?.contains(e.relatedTarget)) return
                    setEditing(false)
                    // Leaving the field with text nobody committed — a tap on «Einsatz
                    // erstellen», «Weiter», the next field, anywhere — takes it as freetext
                    // rather than silently throwing it away. With the list open too: on a
                    // phone it is open the whole time one types.
                    if (addressSearchQuery.trim() !== (address ?? "").trim()) {
                      commitFreetext(addressSearchQuery, true)
                    }
                  }}
                  onKeyDown={handleAddressKeyDown}
                  className={cn(
                    // A long address ends in «…» instead of being cut mid-letter at the
                    // edge (owner, 21.12.2026, pick 1C); the whole text shows while typing.
                    "text-ellipsis",
                    // `DENSE_CONTROL`, not a copy of it. This row used to
                    // hand-roll the same classes, which is why it was the ONE
                    // field of the detail left without a box when the skin grew
                    // its resting border: every value around it read as
                    // editable and the Einsatzort read as printed text.
                    dense && !boxed && DENSE_CONTROL,
                    // Room for the buttons inside the field: 32px each, 44px under the phone's
                    // touch rule (`phone`, globals.css) – the text must end before them.
                    boxed && (canLocate ? "pr-28 phone:pr-36" : "pr-16 phone:pr-24"),
                    // The hover/focus variants have to be beaten in kind:
                    // `DENSE_CONTROL` sets `hover:border-border` and
                    // `focus-visible:border-border`, and an unprefixed
                    // `border-destructive` loses to both — the error outline
                    // disappeared the moment the field was hovered or focused.
                    error &&
                      "border-destructive hover:border-destructive focus-visible:border-destructive focus-visible:ring-destructive"
                  )}
                />
                {boxed && (
                  <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5">
                    {locationActions}
                  </div>
                )}
              </div>
            </PopoverAnchor>
            <PopoverContent
              // The list is portalled to the end of <body>, so to anything that
              // asks "did that click land outside?" it is outside — which is how
              // picking an address inside the /feld «Neue Meldung» slide-up used
              // to dismiss the whole sheet and throw the form away. This says the
              // list belongs to whatever panel the field sits in.
              {...{ [SHEET_LAYER_ATTR]: '' }}
              // Trigger width as the FLOOR, not the size: in the side panel the
              // field is ~250px wide, and an address list that narrow truncates
              // exactly the part that distinguishes two streets of the same name.
              className="w-(--radix-popover-trigger-width) min-w-[340px] p-0"
              align="start"
              // The field keeps the keyboard the whole time — this is one input
              // with a list under it, not a panel you tab into.
              onOpenAutoFocus={(e) => e.preventDefault()}
              onCloseAutoFocus={(e) => e.preventDefault()}
              // Clicking back into the input is not "outside": without this the
              // list closes on pointer-down and reopens on focus, which flickers.
              onInteractOutside={(e) => {
                if (anchorRef.current?.contains(e.target as Node)) e.preventDefault()
              }}
            >
              {/* data-testid is the contract for the E2E page object: an option is either a
                  geocoded result row or the «…» übernehmen freetext row, and clicking either
                  commits the address. */}
              <div id="location-options" ref={optionsRef} data-testid="location-options" className="flex flex-col">
                <div className="overflow-y-auto overscroll-contain max-h-[260px]">
                  {/* One type scale for the whole dropdown: an option title is
                      text-sm, everything secondary (coordinates, hints, status
                      lines) is text-xs. The popover itself sets no font size,
                      so anything unsized in here inherits the 16px body text
                      and renders LARGER than the result rows it sits next to —
                      which is what made the list look oversized. */}
                  {isSearching && (
                    <div className="px-3 py-2.5 text-xs text-muted-foreground text-center">
                      {t('locationInput.searching')}
                    </div>
                  )}
                  {!isSearching && addressResults.length === 0 && (
                    <div className="px-3 py-2.5 text-xs text-muted-foreground text-center">
                      {typedText.length < 3
                        ? t('locationInput.minChars')
                        : searchFailed ? t('locationInput.searchUnavailable') : t('locationInput.noResults')}
                    </div>
                  )}
                  {!isSearching && addressResults.length > 0 && (
                    <div className="py-1">
                      {addressResults.map((result, index) => (
                        <button
                          key={result.id}
                          type="button"
                          /**
                           * Keep the focus in the input while the row is clicked.
                           *
                           * Without this the address was never applied: mousedown
                           * blurred the field → `editing` went false → the sync
                           * effect put the committed address (empty) back into the
                           * query → the search effect saw fewer than 3 characters
                           * and cleared `addressResults` → this very button
                           * unmounted before mouseup, so `onClick` never fired.
                           * The operator watched the list vanish and the field
                           * keep their half-typed text.
                           */
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => handleAddressSelect(result)}
                          aria-selected={index === activeIndex}
                          className={cn(
                            "w-full flex items-start gap-2 px-3 py-2 text-left transition-colors cursor-pointer hover:bg-muted",
                            index === activeIndex && "bg-muted",
                          )}
                        >
                          <MapPin className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" />
                          <div className="flex-1 min-w-0">
                            <div className="truncate text-sm font-medium">{result.formattedAddress}</div>
                            <div className="text-xs text-muted-foreground truncate">
                              {/* In words and in ink, in front of the coordinates: a hit in another
                                  town must not read as the station's own («4410 Liestal»). */}
                              {result.outside_area && !forStation && (
                                <><span className="font-medium text-foreground">{t('locationInput.outsideArea')}</span> · </>
                              )}
                              {result.lat.toFixed(6)}, {result.lon.toFixed(6)}
                            </div>
                          </div>
                        </button>
                      ))}
                      {addressResults[0]?.attribution && (
                        <div className="px-3 py-1 text-xs text-muted-foreground">
                          {addressResults[0].attribution}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {/* Always the last row, under the scrolling hits and never scrolled away: the
                    typed text as it stands, without a lookup. With loose hits on screen it is
                    the visible way past an address nobody meant. */}
                {typedText && (
                  <button
                    type="button"
                    // Picking must not blur the input first – see the note on the result rows.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => commitFreetext(addressSearchQuery, false)}
                    aria-selected={activeIndex === addressResults.length}
                    className={cn(
                      "w-full flex items-start gap-2 px-3 py-2 text-left hover:bg-muted transition-colors cursor-pointer border-t",
                      activeIndex === addressResults.length && "bg-muted",
                    )}
                  >
                    <MapPin className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" />
                    <div className="flex-1 min-w-0">
                      <div
                        className="truncate text-sm font-medium"
                        title={t('locationInput.useFreetext', { query: typedText })}
                      >
                        {t('locationInput.useFreetext', { query: typedText })}
                      </div>
                      {/* «ohne Koordinaten» only where it is true: a pin that outlives this
                          text (`pinOutlives`) stays, and the row says so. */}
                      <div className="text-xs text-muted-foreground">
                        {pinOutlives(typedText) ? t('locationInput.freetextKeepsPin') : t('locationInput.freetextNote')}
                      </div>
                    </div>
                  </button>
                )}
              </div>
            </PopoverContent>
          </Popover>

          {/* Excluded from tab order for cleaner form navigation; boxed mounts
              carry these inside the field instead (see `locationActions`). */}
          {!boxed && locationActions}

          {extraAction}
        </div>
      </div>

      {/* What «Hier» did – under the field, never a toast. */}
      {currentNote?.kind === "fix" && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('locationInput.fromGps', { meters: Math.max(1, Math.round(currentNote.accuracy)) })}
        </p>
      )}
      {/* Why typed text has no pin: no exact hit. Gone once a hit, the map or «Hier» sets one, or
          the operator types something else. A live region: it appears after Enter. */}
      <div id={freetextHintId} aria-live="polite">
        {showFreetextHint && (
          <p className={cn("mt-1 text-xs text-muted-foreground", denseRow && DETAIL_CONTROL_INDENT)}>
            {t('locationInput.freetextHint')}
          </p>
        )}
      </div>
      {currentNote?.kind === "problem" && (
        <FormMessage tone="advice" className="mt-1">
          {locateProblemText(currentNote.problem)}
        </FormMessage>
      )}

      {/* Coordinates Input - Hidden by default, shown when button clicked.
          The margin exists only while open — see the wrapper note above. */}
      <div
        className={cn(
          "grid transition-all duration-200 ease-in-out",
          showCoordinates
            ? cn("grid-rows-[1fr] opacity-100", dense ? "mt-1" : "mt-3")
            : "grid-rows-[0fr] opacity-0"
        )}
      >
        <div className="overflow-hidden">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className={cn(
                "text-muted-foreground",
                dense ? "text-xs font-normal" : "text-sm font-semibold",
              )}>
                {t('locationInput.coordinatesLabel')}
              </Label>
              {hasValidCoordinates && !coordinateError && (
                <div className="flex items-center gap-1.5 text-xs text-success">
                  <MapPin className="h-3.5 w-3.5" />
                  <Check className="h-3.5 w-3.5" />
                  <span className="font-medium">{t('locationInput.valid')}</span>
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <Input
                value={coordinateInput}
                onChange={(e) => handleCoordinatePaste(e.target.value)}
                placeholder={t('locationInput.coordinatesPlaceholder')}
                disabled={disabled || !showCoordinates}
                aria-invalid={!!coordinateError}
                className={cn(
                  // The same height as the address field above it: dense rows
                  // (detail) and boxed/regular forms (Neuer Einsatz) differ.
                  dense && !boxed && "h-(--field-h-dense)",
                  coordinateWarning && !coordinateError && "border-warning"
                )}
              />

              {/* Swap Lat/Lng Button */}
              {hasValidCoordinates && (
                <Button
                  type="button"
                  variant="outline"
                  size={dense ? "icon-xs" : "icon"}
                  className={cn(dense && "size-7")}
                  onClick={handleSwapCoordinates}
                  disabled={disabled || !showCoordinates}
                  aria-label={t('locationInput.swapLatLng')}
                  title={t('locationInput.swapLatLng')}
                  tabIndex={-1}
                >
                  <ArrowUpDown className="size-4" />
                </Button>
              )}

              {/* Clear Button */}
              {(address || hasValidCoordinates) && (
                <Button
                  type="button"
                  variant="outline"
                  size={dense ? "icon-xs" : "icon"}
                  className={cn(dense && "size-7")}
                  onClick={handleClearLocation}
                  disabled={disabled || !showCoordinates}
                  aria-label={t('locationInput.clearLocation')}
                  title={t('locationInput.clearLocation')}
                  tabIndex={-1}
                >
                  <X className="size-4" />
                </Button>
              )}
            </div>

            {/* Feedback Messages */}
            {coordinateError && (
              <div className="flex items-start gap-2 text-xs text-destructive">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>{coordinateError}</span>
              </div>
            )}

            {coordinateWarning && !coordinateError && (
              <div className="flex items-start gap-2 text-sm text-warning-foreground">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>
                  {coordinateWarning.kind === 'farFromStation'
                    ? t('locationInput.farFromStation', { km: coordinateWarning.km })
                    : t('locationInput.outsideSwitzerland')}
                </span>
              </div>
            )}

            {parseSuccess && !coordinateError && (
              <div className="flex items-start gap-2 text-sm text-success">
                <Check className="h-4 w-4 mt-0.5 shrink-0" />
                <span>{parseSuccess}</span>
              </div>
            )}

            {/* Format Help */}
            <div className="text-xs text-muted-foreground">
              {t('locationInput.supportedFormats')}
            </div>
          </div>
        </div>
      </div>

      {/* Map Picker Modal - Only render on client side */}
      {isMounted && (
        <MapPickerModal
          open={mapPickerOpen}
          onOpenChange={setMapPickerOpen}
          initialLat={latitude}
          initialLon={longitude}
          // The address this field already holds, so the picker does not report
          // «Keine Adresse gefunden» about a place whose name is in the input
          // right behind it — and does not overwrite it with coordinates.
          initialAddress={address}
          onLocationSelect={handleMapSelect}
        />
      )}
    </div>
  )
}
