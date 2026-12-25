import { describe, expect, it } from "vitest"
import { screen } from "@testing-library/react"

import { FeldDangerBadges } from "@/components/feld/feld-briefing"
import { EMPTY_REKO_FORM } from "@/components/reko/reko-report-form"
import type { ApiRekoReportResponse } from "@/lib/api-client"
import { rekoDangerTypes, rekoDangerWords } from "@/lib/contexts/operations/mapping"
import { formatWhatsAppMessage } from "@/lib/whatsapp-formatter"
import de from "@/messages/de.json"
import { makeOperation } from "@/test-utils/operation-fixtures"
import { renderWithIntl } from "@/test-utils/render-with-intl"

// Every danger the form can store has a name wherever the app shows or sends dangers. The
// cases come from the form's own shape, which the API type holds complete: a danger added
// there fails here until each list below names it. The server's half (Einsatzzettel,
// Lageblatt, /feld) is `backend/tests/test_services/test_danger_labels.py`.
const NONE = EMPTY_REKO_FORM.dangers_json
const FLAGS = (Object.keys(NONE) as (keyof typeof NONE)[]).filter((key) => key !== "other_notes")

const message = (dangers_json: typeof NONE) =>
  formatWhatsAppMessage({
    operation: makeOperation({ id: "e1", location: "Hauptstrasse 5" }),
    materials: [],
    rekoReport: { is_draft: false, is_relevant: true, dangers_json } as ApiRekoReportResponse,
    template: "{reko}",
  })

describe("a danger of the Reko", () => {
  it.each(FLAGS)("«%s» has a name on the card, in the WhatsApp text and on /feld", (key) => {
    const name = (de.reko.reportSection.dangerBadges as Record<string, string>)[key]
    expect(name).toBeTruthy()

    const dangers = { ...NONE, [key]: true }
    expect(rekoDangerTypes(dangers)).toEqual([name])
    expect(message(dangers)).toContain(name)
    renderWithIntl(<FeldDangerBadges dangers={[key]} />)
    expect(screen.getByText(name)).toBeInTheDocument()
  })

  it("keeps the free text where dangers are read aloud, printed or sent, after the named ones", () => {
    const reko = {
      isRelevant: true, hasDangers: true, dangerTypes: ["Einsturz"], otherDangers: "Gasflaschen im Keller",
      personnelCount: null, estimatedDuration: null, summaryText: null, photos: [],
    }
    expect(rekoDangerWords(reko)).toEqual(["Einsturz", "Gasflaschen im Keller"])
    expect(message({ ...NONE, other_notes: "Gasflaschen im Keller" })).toContain("Gasflaschen im Keller")
    renderWithIntl(<FeldDangerBadges dangers={[]} other="Gasflaschen im Keller" />)
    expect(screen.getByText("Gasflaschen im Keller")).toBeInTheDocument()
  })
})
