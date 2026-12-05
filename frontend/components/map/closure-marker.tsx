"use client"

/**
 * The «Sperrung / Gefahr» mark (block 31 C, owner pick 04.12.2026): an ink diamond with a white
 * cross – nothing else on the Lagekarte is a diamond. `ClosureGlyph` is the shape alone (map, the
 * Sperrungen panel's rows, legend); `ClosureMarker` puts it on the map with its label «text · hh:mm»;
 * `ClosureIcon` is its outline as a line icon (the rail's tool, the panel's header).
 */

import type { CSSProperties } from "react"
import { Marker } from "react-map-gl/maplibre"
import { X } from "lucide-react"
import type { ApiClosure } from "@/lib/api/types"
import { MAP_INK } from "@/lib/map-colors"
import { Z } from "@/lib/map-view"
import { formatTime } from "@/lib/format-time"
import { cn } from "@/lib/utils"

/** The diamond. `size` is its box (the rotated square fills it); `selected` = the selection
 *  ring (`--sel-line`, ENT-04 A); `draft` = the point still waiting for its text. */
export function ClosureGlyph({
  size = 20,
  selected = false,
  draft = false,
  className,
}: {
  size?: number
  selected?: boolean
  draft?: boolean
  className?: string
}) {
  const side = Math.round(size / Math.SQRT2)
  const style: CSSProperties = {
    width: side,
    height: side,
    background: draft ? "transparent" : MAP_INK,
    border: draft ? `2px dashed ${MAP_INK}` : "2px solid white",
    boxShadow: selected
      ? "0 0 0 3px var(--sel-line), 0 2px 6px rgba(0, 0, 0, 0.3)"
      : draft
        ? undefined
        : "0 1px 4px rgba(0, 0, 0, 0.3)",
    transform: "rotate(45deg)",
    borderRadius: 2,
  }
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center", className)} style={{ width: size, height: size }} aria-hidden>
      <span className="flex items-center justify-center" style={style}>
        {!draft && <X className="text-white" style={{ width: side * 0.7, height: side * 0.7, transform: "rotate(-45deg)" }} strokeWidth={3} />}
      </span>
    </span>
  )
}

/** The diamond with its cross as a 24-px line icon, drawn like the lucide icons beside it. */
export function ClosureIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M12 2.5 21.5 12 12 21.5 2.5 12Z" />
      <path d="m9.5 9.5 5 5M14.5 9.5l-5 5" />
    </svg>
  )
}

/** One Sperrung on the map. A click selects it (the panel's row follows); it never reaches
 *  the map below, so an empty-map click handler does not fire. */
export function ClosureMarker({
  closure,
  selected,
  showLabel,
  onClick,
}: {
  closure: ApiClosure
  selected: boolean
  showLabel: boolean
  onClick?: (closureId: string) => void
}) {
  return (
    <Marker
      longitude={closure.longitude}
      latitude={closure.latitude}
      style={{ zIndex: selected ? Z.closureSelected : Z.closure }}
      onClick={(event) => {
        event.originalEvent.stopPropagation()
        onClick?.(closure.id)
      }}
    >
      <div className={cn("relative", onClick && "cursor-pointer")} data-closure-id={closure.id}>
        <ClosureGlyph selected={selected} />
        {(showLabel || selected) && (
          <span className="absolute left-[26px] top-1/2 -translate-y-1/2 whitespace-nowrap rounded-sm border border-border bg-card px-1.5 py-0.5 font-sans text-xs font-medium leading-[18px] text-card-foreground shadow-[0_1px_2px_rgb(0_0_0/0.25)]">
            {closure.text}
            <span className="ml-1.5 font-mono font-normal tabular-nums text-muted-foreground">{formatTime(closure.created_at)}</span>
          </span>
        )}
      </div>
    </Marker>
  )
}

/** The point picked for a new Sperrung while its text is still being typed. */
export function DraftClosureMarker({ latitude, longitude }: { latitude: number; longitude: number }) {
  return (
    <Marker longitude={longitude} latitude={latitude} style={{ zIndex: Z.closureSelected }}>
      <ClosureGlyph draft />
    </Marker>
  )
}
