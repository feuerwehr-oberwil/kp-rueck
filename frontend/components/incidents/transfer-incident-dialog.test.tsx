// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { fireEvent, screen } from "@testing-library/react"

import { renderWithIntl } from "@/test-utils/render-with-intl"
import type { Incident } from "@/lib/types/incidents"
import { TransferIncidentDialog } from "./transfer-incident-dialog"

const at = new Date("2026-12-11T20:00:00Z")
const incident = (id: string, number: number, address: string): Incident => ({
  id,
  event_id: "e1",
  number,
  title: address,
  type: "elementarereignis",
  priority: "medium",
  location_address: address,
  location_display: address,
  location_lat: null,
  location_lng: null,
  status: "active",
  description: null,
  nachbarhilfe: false,
  am_warten: false,
  zu_fuss: false,
  created_at: at,
  updated_at: at,
  created_by: null,
  completed_at: null,
  status_changed_at: null,
  assigned_vehicles: [],
})

// Fable hunt 11.12.2026 (kp-rueck-9): «Bielstrasse 55» and «Bielstrasse 52» in one list – the
// number the radio says tells them apart, and finds its Einsatz in the search.
describe("TransferIncidentDialog", () => {
  it("names each target by its number and finds it by the number", () => {
    renderWithIntl(
      <TransferIncidentDialog
        open
        onOpenChange={vi.fn()}
        sourceIncident={{ id: "src" }}
        availableIncidents={[incident("a", 7, "Bielstrasse 55"), incident("b", 12, "Bielstrasse 52")]}
        availableAuftraege={[]}
        onTransfer={vi.fn()}
      />,
    )
    const targets = () => screen.getAllByRole("heading", { level: 4 }).map((heading) => heading.textContent)
    expect(targets()).toEqual(["7 Bielstrasse 55", "12 Bielstrasse 52"])

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "12" } })
    expect(targets()).toEqual(["12 Bielstrasse 52"])
  })
})
