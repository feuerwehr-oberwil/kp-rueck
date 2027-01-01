// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderWithIntl } from "@/test-utils/render-with-intl"

const api = vi.hoisted(() => ({
  getPrinterStatus: vi.fn(),
  generateCheckInLink: vi.fn(async () => ({ link: "/check-in?t=1" })),
  generateAlarmLink: vi.fn(async () => ({ link: "/alarm?t=1" })),
  generateFeldLink: vi.fn(async () => ({ link: "/feld?t=1", valid_until: null })),
  getFeldAccess: vi.fn(async () => ({ code: "482913" })),
  queueQRCodePrint: vi.fn(async () => ({ id: "job" })),
}))
vi.mock("@/lib/api-client", () => ({ apiClient: api }))
vi.mock("@/lib/hooks/use-print-job-toast", () => ({ usePrintJobToast: () => vi.fn() }))

import { PrintPosters } from "./print-posters"

const tap = () => fireEvent.click(screen.getByRole("button", { name: "Alle QR drucken" }))

describe("PrintPosters", () => {
  beforeEach(() => {
    localStorage.clear()
    api.queueQRCodePrint.mockClear()
    api.getPrinterStatus.mockResolvedValue({ enabled: true, agent_online: true })
  })
  afterEach(cleanup)

  it("prints check-in and alarm once and Feld once per vehicle; a second tap asks first", async () => {
    const onPrinted = vi.fn()
    renderWithIntl(<PrintPosters eventId="ev-1" vehicleCount={3} onPrinted={onPrinted} />)
    tap()
    await waitFor(() => expect(onPrinted).toHaveBeenCalled())
    const titles = api.queueQRCodePrint.mock.calls.map(([slip]: unknown[]) => (slip as { title: string }).title)
    expect(titles).toEqual(["Personal-Check-in", "Alarm-Link", "Feld-Ansicht", "Feld-Ansicht", "Feld-Ansicht"])

    tap()
    fireEvent.click(await screen.findByRole("button", { name: "Nochmals drucken" }))
    await waitFor(() => expect(api.queueQRCodePrint).toHaveBeenCalledTimes(10))
  })

  it("shows the codes at once when the printer does not answer", async () => {
    api.getPrinterStatus.mockResolvedValue({ enabled: true, agent_online: false })
    renderWithIntl(<PrintPosters eventId="ev-2" vehicleCount={3} onPrinted={vi.fn()} />)
    tap()
    expect(await screen.findByText("Drucker aus – Codes am Bildschirm")).toBeTruthy()
    expect(screen.getByText("482913")).toBeTruthy()
    expect(api.queueQRCodePrint).not.toHaveBeenCalled()
  })

  it("shows the codes when a print job fails", async () => {
    api.queueQRCodePrint.mockRejectedValueOnce(new Error("no paper"))
    renderWithIntl(<PrintPosters eventId="ev-3" vehicleCount={3} onPrinted={vi.fn()} />)
    tap()
    expect(await screen.findByText("Drucken fehlgeschlagen – Codes am Bildschirm")).toBeTruthy()
    expect(screen.getByText("482913")).toBeTruthy()
  })
})
