import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import de from "@/messages/de.json"

import type { ApiIncidentTimelineEvent } from "@/lib/api-client"
import { IncidentTimeline } from "./incident-timeline"

// The Verlauf keeps both writes of a race; the one confirmed after «Gerade geändert» is marked.

// A Chronik row as served: every field present, the ones its `event_type` does not use null.
const NO_FIELDS = {
  from_status: null, to_status: null, notes: null, seen_status: null, stale_seconds: null,
  assignment_action: null, resource_type: null, resource_name: null, message: null, source: null,
  merged_incident_id: null, merge_active: null, journal_kind: null, journal_data: null,
  reko_field: null, old_value: null, new_value: null,
} satisfies Omit<ApiIncidentTimelineEvent, "event_type" | "timestamp" | "actor_name">

const move = (overrides: Partial<ApiIncidentTimelineEvent>): ApiIncidentTimelineEvent => ({
  ...NO_FIELDS,
  event_type: "status_change",
  timestamp: "2026-10-24T16:38:02Z",
  actor_name: null,
  from_status: "reko_done",
  to_status: "complete",
  ...overrides,
})

function renderTimeline(events: ApiIncidentTimelineEvent[], failed = false) {
  render(
    <NextIntlClientProvider locale="de" messages={de}>
      <IncidentTimeline events={events} isLoading={false} failed={failed} onRetry={() => {}} />
    </NextIntlClientProvider>,
  )
  return screen.getAllByRole("listitem")
}

it("keeps the rows it has when a refresh failed, and says so", () => {
  expect(renderTimeline([move({})], true)).toHaveLength(1)
  expect(screen.getByRole("button", { name: "Erneut versuchen" })).toBeInTheDocument()
})

describe("IncidentTimeline – a stale move", () => {
  it("reads from what the operator's board showed, says who, and marks where the card really stood", () => {
    const [stale, race] = renderTimeline([
      move({
        timestamp: "2026-10-24T16:38:06Z",
        actor_name: "editor",
        from_status: "complete",
        to_status: "enroute",
        seen_status: "reko_done",
        stale_seconds: 190,
      }),
      move({ actor_name: "Fischer Thomas" }),
    ])

    expect(stale).toHaveTextContent("Reko abgeschlossen→Disponiert / Anfahrt · editor")
    expect(stale).toHaveTextContent("war schon abgeschlossen (vor 3')")
    expect(race).toHaveTextContent("Reko abgeschlossen→Abgeschlossen · Fischer Thomas")
    expect(race).not.toHaveTextContent("war schon")
  })
})

describe("IncidentTimeline – a Reko change (#6, 23.11.2026)", () => {
  const change = (overrides: Partial<ApiIncidentTimelineEvent>): ApiIncidentTimelineEvent => ({
    ...NO_FIELDS,
    event_type: "reko_change",
    timestamp: "2026-11-23T19:21:00Z",
    actor_name: "Keller Marco",
    source: "feld",
    ...overrides,
  })

  it("says who, through which door, which field, and old → new in the field's own words", () => {
    const [relevant, dangers, photos, text, kp] = renderTimeline([
      change({ reko_field: "is_relevant", old_value: null, new_value: true }),
      change({ reko_field: "dangers", old_value: ["fire"], new_value: ["collapse"] }),
      change({ reko_field: "photos", old_value: [], new_value: ["a.jpg", "b.jpg"] }),
      change({
        reko_field: "summary_text",
        old_value: "Unterführung ca. 80 cm unter Wasser, 1 PW steckt fest.",
        new_value: "Unterführung ca. 80 cm unter Wasser, 1 PW steckt fest, Lenker ausgestiegen.",
      }),
      change({ reko_field: "power_supply", old_value: null, new_value: "emergency_needed", source: "kp", actor_name: "B. Eichenberger" }),
    ])
    expect(relevant).toHaveTextContent("Keller Marco (Feld) · Einsatz relevant?: leer→Ja")
    expect(dangers).toHaveTextContent("Gefahren: +Einsturz · −Feuer")
    expect(photos).toHaveTextContent("Fotos: +2 Fotos")
    // A long text is cut to what changed.
    expect(text).toHaveTextContent("Zusammenfassung: «… steckt fest.»→«… steckt fest, Lenker ausgestiegen.»")
    expect(kp).toHaveTextContent("B. Eichenberger (KP) · Stromversorgung: leer→Notstrom nötig")
  })
})

describe("IncidentTimeline – facts a notification announced (23.11.2026)", () => {
  it("says the journal fact, its vehicle, its source and who reported it", () => {
    const fact = (type: string, overrides: Partial<ApiIncidentTimelineEvent> = {}): ApiIncidentTimelineEvent => ({
      ...NO_FIELDS,
      event_type: "journal",
      timestamp: "2026-11-23T20:00:00Z",
      actor_name: null,
      journal_kind: "field",
      journal_data: { type, source: "feld" },
      ...overrides,
    })
    const [selfDrive, gps] = renderTimeline([
      fact("field_pickup_self", { actor_name: "Meier Anna" }),
      fact("vehicle_on_site", { message: "TLF 1", journal_data: { type: "vehicle_on_site", source: "gps" } }),
    ])

    expect(selfDrive).toHaveTextContent("Fährt selbst zurück · Meier Anna")
    expect(gps).toHaveTextContent("Fahrzeug am Einsatzort: TLF 1 (GPS)")
  })
})
