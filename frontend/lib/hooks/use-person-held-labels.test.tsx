import { describe, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { renderHook } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"

import de from "@/messages/de.json"
import { crewMember, makeOperation } from "@/test-utils/operation-fixtures"

const board = vi.hoisted(() => ({ operations: [] as unknown[], personnel: [] as unknown[] }))
vi.mock("@/lib/contexts/operations-context", () => ({ useOperations: () => board }))
vi.mock("@/lib/contexts/groups-context", () => ({
  useGroups: () => ({
    groups: [{ id: "g-1", name: "Pumpen Süd" }],
    getGroupResources: () => ({ personnel: [{ resourceId: "p-auftrag" }] }),
  }),
}))

import { usePersonHeldLabels } from "./use-person-held-labels"

const wrapper = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="de" messages={de}>{children}</NextIntlClientProvider>
)

describe("usePersonHeldLabels", () => {
  it("names everything that binds a person – the Appell only knew the crew", () => {
    board.operations = [
      makeOperation({
        id: "op-14", number: 14, location: "Poststrasse 6", status: "active",
        crew: [crewMember("Meier Tim", "p-crew")], assignedReko: { id: "p-reko", name: "Keller Marco" },
      }),
      makeOperation({ id: "op-9", number: 9, location: "Alte Gasse 1", status: "complete", crew: [crewMember("Frei Lea", "p-free")] }),
    ]
    board.personnel = [
      { id: "p-reko", name: "Keller Marco", isReko: true },
      { id: "p-driver", name: "Hofer Silvia", isDriver: true, driverVehicleName: "Mowa" },
      { id: "p-magazin", name: "Bürgin Anton", isMagazin: true },
      { id: "p-free", name: "Frei Lea" },
    ]
    const { result } = renderHook(() => usePersonHeldLabels(), { wrapper })
    const label = (id: string) => result.current.get(id)

    expect(label("p-crew")).toBe("14 · Poststrasse 6")
    expect(label("p-reko")).toContain("14 · Poststrasse 6")
    expect(label("p-auftrag")).toBe("Pumpen Süd")
    expect(label("p-driver")).toBe("Fahrer Mowa")
    expect(label("p-magazin")).toBe("Magazin")
    // Closed work binds nobody.
    expect(label("p-free")).toBeUndefined()
  })
})
