"use client"

/**
 * The address search of the Lagekarte: the field over the map and its hits (the phone lists them
 * under the Einsätze of its own search). A pick makes no Einsatz, only a mark (`place-mark.tsx`).
 * No map library in here: the page itself loads this file.
 */

import { useState } from "react"
import { MapPin } from "lucide-react"
import { useTranslations } from "next-intl"
import { SearchInput } from "@/components/ui/search-input"
import type { SearchResult } from "@/lib/geocoding"
import { useAddressHits, type AddressHits } from "@/lib/hooks/use-address-hits"

export type MapPlace = Pick<SearchResult, "lat" | "lon" | "formattedAddress">

/** Search field + hits for the desk's map. */
export function PlaceSearch({ onPick }: { onPick: (place: MapPlace) => void }) {
  const t = useTranslations("map.place")
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const found = useAddressHits(query)
  const pick = (place: MapPlace) => {
    setQuery("")
    setOpen(false)
    onPick(place)
  }
  return (
    <div
      className="relative mr-auto w-72 max-w-full"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
    >
      <SearchInput
        size="sm"
        containerClassName="rounded-md bg-card/95 shadow-md backdrop-blur-sm"
        className="h-9 border-border text-sm"
        placeholder={t("placeholder")}
        aria-label={t("placeholder")}
        value={query}
        onValueChange={(value) => {
          setQuery(value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false)
          else if (event.key === "Enter" && found.hits[0]) pick({ ...found.hits[0] })
        }}
      />
      {open && found.status !== "idle" && (
        <ul
          data-map-chrome
          aria-label={t("hits")}
          className="absolute inset-x-0 top-full mt-1.5 max-h-72 overflow-y-auto overscroll-contain rounded-md border border-border bg-card p-1 shadow-lg"
        >
          <PlaceHits found={found} onPick={pick} />
        </ul>
      )}
    </div>
  )
}

/** The hits as `<li>`s, with «searching», «nothing found» and «not reachable». */
export function PlaceHits({ found, onPick }: { found: AddressHits; onPick: (place: MapPlace) => void }) {
  const t = useTranslations("map.place")
  const tSearch = useTranslations("map.locationInput")
  if (found.hits.length === 0) {
    const note = { idle: null, searching: tSearch("searching"), done: tSearch("noResults"), failed: tSearch("searchUnavailable") }[found.status]
    return note && <li role="status" className="px-2 py-2 text-sm text-muted-foreground">{note}</li>
  }
  return found.hits.map((hit) => (
    <li key={hit.id}>
      <button
        type="button"
        // A new object each time: picking the same address again shows it again.
        onClick={() => onPick({ ...hit })}
        title={t("showOnMap")}
        className="flex min-h-9 w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-muted focus-visible:bg-muted max-md:min-h-11 pointer-coarse:min-h-11"
      >
        <MapPin className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1">
          {hit.formattedAddress}
          {hit.outside_area && <span className="block text-xs text-muted-foreground">{tSearch("outsideArea")}</span>}
        </span>
      </button>
    </li>
  ))
}
