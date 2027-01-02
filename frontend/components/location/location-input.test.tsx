import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithIntl } from "@/test-utils/render-with-intl"

const geocodeAddress = vi.hoisted(() => vi.fn().mockResolvedValue(null))
const searchAddress = vi.hoisted(() => vi.fn().mockResolvedValue([]))
const reverseGeocode = vi.hoisted(() => vi.fn().mockResolvedValue(null))

// The board's settings. Empty: no station point, so no geocoder bias and no distance to measure.
const board = vi.hoisted((): { settings: Record<string, string> } => ({ settings: {} }))

vi.mock("@/lib/geocoding", () => ({ geocodeAddress, searchAddress, reverseGeocode }))
vi.mock("@/lib/contexts/operations-context", () => ({ useOperations: () => ({ settings: board.settings }) }))
vi.mock("next/dynamic", () => ({ default: () => () => null }))

import { LocationInput } from "@/components/location/location-input"

describe("LocationInput", () => {
  // The review step of /alarm and /feld unmounts the field; back on the form it arrives with the
  // text the operator committed. A lookup there would pin an address taken «ohne Koordinaten».
  it("never asks for the pin of an address the form arrives with, or of one the host changes", () => {
    const props = { latitude: null, longitude: null, onAddressChange: vi.fn(), onCoordinatesChange: vi.fn() }
    const { rerender } = renderWithIntl(<LocationInput {...props} address="Hauptstrasse 40" />)
    rerender(<LocationInput {...props} address="Nebenstrasse 2" />)

    expect(geocodeAddress).not.toHaveBeenCalled()
  })

  // The field the operator aims at is the field they type into, and it shows
  // what is committed. Enter takes the typed text when the geocoder has nothing
  // — that is the Flurname / Baustellenzufahrt case, and it must not need a
  // mouse trip to a fallback row.
  it("is a single field: it shows the committed address and commits what is typed", async () => {
    const onAddressChange = vi.fn()
    const user = userEvent.setup()

    renderWithIntl(
      <LocationInput
        address="Hauptstrasse 1"
        latitude={null}
        longitude={null}
        onAddressChange={onAddressChange}
        onCoordinatesChange={vi.fn()}
      />,
    )

    const field = screen.getByRole("combobox")
    expect(field).toHaveValue("Hauptstrasse 1")

    await user.clear(field)
    await user.type(field, "Hinter dem Schulhaus{Enter}")

    expect(onAddressChange).toHaveBeenCalledWith("Hinter dem Schulhaus")
  })

  // Enter that confirms an IME candidate ends the composition. It is not «take this address».
  it("leaves an Enter that confirms an IME candidate to the text entry", async () => {
    const onAddressChange = vi.fn()
    const user = userEvent.setup()

    renderWithIntl(
      <LocationInput
        address=""
        latitude={null}
        longitude={null}
        onAddressChange={onAddressChange}
        onCoordinatesChange={vi.fn()}
      />,
    )

    const field = screen.getByRole("combobox")
    await user.type(field, "Hinter dem Schulhaus")
    fireEvent.keyDown(field, { key: "Enter", isComposing: true })
    expect(onAddressChange).not.toHaveBeenCalled()

    fireEvent.keyDown(field, { key: "Enter" })
    expect(onAddressChange).toHaveBeenCalledWith("Hinter dem Schulhaus")
  })

  // A CHANGED freetext is a new answer to "where": the pin that belonged to
  // the previous address must not ride along — downstream consumers (the map,
  // the /alarm correction PUT) trust the pin over the text.
  it("clears the pin when a different freetext address is committed", async () => {
    const onCoordinatesChange = vi.fn()
    const user = userEvent.setup()
    searchAddress.mockResolvedValue([])

    renderWithIntl(
      <LocationInput
        address="Hauptstrasse 1"
        latitude={47.5}
        longitude={7.55}
        onAddressChange={vi.fn()}
        onCoordinatesChange={onCoordinatesChange}
      />,
    )

    const field = screen.getByRole("combobox")
    await user.clear(field)
    await user.type(field, "Hinter dem Schulhaus{Enter}")

    expect(onCoordinatesChange).toHaveBeenCalledWith(null, null)
  })

  it("keeps the pin when the unchanged address is re-committed (a stray Enter)", async () => {
    const onCoordinatesChange = vi.fn()
    const user = userEvent.setup()
    searchAddress.mockResolvedValue([])

    renderWithIntl(
      <LocationInput
        address="Hauptstrasse 1"
        latitude={47.5}
        longitude={7.55}
        onAddressChange={vi.fn()}
        onCoordinatesChange={onCoordinatesChange}
      />,
    )

    await user.click(screen.getByRole("combobox"))
    await user.keyboard("{Enter}")

    // Same text, same pin — a map-picked pin must survive a re-commit.
    expect(onCoordinatesChange).not.toHaveBeenCalled()
  })

  /**
   * The regression: clicking a suggestion did nothing at all.
   *
   * mousedown blurred the input → `editing` went false → the committed address
   * (empty) went back into the query → the search effect saw fewer than three
   * characters and cleared the results → the row unmounted before mouseup, so
   * its onClick never ran. The operator watched the list vanish and the field
   * keep their half-typed text.
   */
  it("applies the suggestion that was clicked", async () => {
    const onAddressChange = vi.fn()
    const onCoordinatesChange = vi.fn()
    const user = userEvent.setup()
    searchAddress.mockResolvedValue([
      { id: "1", formattedAddress: "Löchlimattstrasse, 4104 Oberwil", lat: 47.516659, lon: 7.56234 },
    ])

    renderWithIntl(
      <LocationInput
        address={null}
        latitude={null}
        longitude={null}
        onAddressChange={onAddressChange}
        onCoordinatesChange={onCoordinatesChange}
      />,
    )

    await user.type(screen.getByRole("combobox"), "löchlimatt")
    const option = await screen.findByText("Löchlimattstrasse, 4104 Oberwil")
    await user.click(option)

    expect(onAddressChange).toHaveBeenCalledWith("Löchlimattstrasse, 4104 Oberwil")
    expect(onCoordinatesChange).toHaveBeenCalledWith(47.516659, 7.56234)
  })
})


// UX-PHONE-01: on a phone the list is open the whole time one types, so «a blur with the
// list open is a pick» threw away every address that was followed by a tap on «Einsatz
// erstellen» / «Weiter». A blur to anything but the list commits what was typed.
it("keeps the typed address when the field is left while suggestions are open", async () => {
  searchAddress.mockReset()
  searchAddress.mockResolvedValue([{ id: "1", formattedAddress: "Hauptstrasse 10, 4104 Oberwil", lat: 47.5, lon: 7.55 }])
  const onAddressChange = vi.fn()
  const user = userEvent.setup()
  // A host that keeps what the field commits, like every form around it.
  function Host() {
    const [address, setAddress] = useState<string | null>(null)
    return (
      <>
        <LocationInput address={address} latitude={null} longitude={null}
          onAddressChange={(value) => { onAddressChange(value); setAddress(value) }}
          onCoordinatesChange={vi.fn()} />
        <button type="button">Einsatz erstellen</button>
      </>
    )
  }
  renderWithIntl(<Host />)
  await user.type(screen.getByRole("combobox"), "Hauptstrasse 10 Oberwil")
  await screen.findByText("Hauptstrasse 10, 4104 Oberwil")

  await user.click(screen.getByRole("button", { name: "Einsatz erstellen" }))

  expect(onAddressChange).toHaveBeenCalledWith("Hauptstrasse 10 Oberwil")
  expect(screen.getByRole("combobox")).toHaveValue("Hauptstrasse 10 Oberwil")
})

// UX-DESKTOP-02: Enter with no row highlighted is the typed text, as the field promises —
// not the geocoder's first hit, which for a nationwide street name was 130 km away.
it("commits the typed text on Enter when no suggestion is highlighted", async () => {
  searchAddress.mockReset()
  searchAddress.mockResolvedValue([{ id: "1", formattedAddress: "Bahnhofstrasse 22, 3904 Naters", lat: 46.32, lon: 7.99 }])
  const onAddressChange = vi.fn()
  const onCoordinatesChange = vi.fn()
  const user = userEvent.setup()
  renderWithIntl(<LocationInput address={null} latitude={null} longitude={null}
    onAddressChange={onAddressChange} onCoordinatesChange={onCoordinatesChange} />)
  await user.type(screen.getByRole("combobox"), "Bahnhofstrasse 22")
  await screen.findByText("Bahnhofstrasse 22, 3904 Naters")

  await user.keyboard("{Enter}")
  expect(onAddressChange).toHaveBeenLastCalledWith("Bahnhofstrasse 22")
  expect(onCoordinatesChange).not.toHaveBeenCalledWith(46.32, 7.99)

  // ↓ then Enter still picks the highlighted row.
  await user.clear(screen.getByRole("combobox"))
  await user.type(screen.getByRole("combobox"), "Bahnhofstrasse 2")
  await screen.findByText("Bahnhofstrasse 22, 3904 Naters")
  await user.keyboard("{ArrowDown}{Enter}")
  expect(onAddressChange).toHaveBeenLastCalledWith("Bahnhofstrasse 22, 3904 Naters")
})

// The list opens under a mouse that lies still over the next field. The row it happens to cover is
// not a choice: Enter took another street for the one typed.
it("keeps the typed text on Enter while the mouse rests on a suggestion, and a click still picks it", async () => {
  searchAddress.mockReset()
  searchAddress.mockResolvedValue([{ id: "1", formattedAddress: "Kerngartenstrasse 12, 4104 Oberwil", lat: 47.51, lon: 7.56 }])
  const onAddressChange = vi.fn()
  const user = userEvent.setup()
  renderWithIntl(<LocationInput address={null} latitude={null} longitude={null}
    onAddressChange={onAddressChange} onCoordinatesChange={vi.fn()} />)
  const field = screen.getByRole("combobox")
  await user.type(field, "Musterweg 12")
  await user.hover(await screen.findByText("Kerngartenstrasse 12, 4104 Oberwil"))
  await user.keyboard("{Enter}")
  expect(onAddressChange).toHaveBeenLastCalledWith("Musterweg 12")

  await user.clear(field)
  await user.type(field, "Musterweg 1")
  await user.click(await screen.findByText("Kerngartenstrasse 12, 4104 Oberwil"))
  expect(onAddressChange).toHaveBeenLastCalledWith("Kerngartenstrasse 12, 4104 Oberwil")
})

// /alarm answered 401 to every search and the field said «Keine Adressen gefunden.» – the
// operator took the street for unknown (owner, 24.11.2026). A failed lookup says so.
it("says the search is unreachable when the lookup failed, not that no address exists", async () => {
  searchAddress.mockReset()
  searchAddress.mockResolvedValue(null)
  const user = userEvent.setup()
  renderWithIntl(
    <LocationInput address="" latitude={null} longitude={null} onAddressChange={vi.fn()} onCoordinatesChange={vi.fn()} />,
  )
  await user.type(screen.getByRole("combobox"), "Binningerstr")
  expect(await screen.findByText("Adresssuche nicht erreichbar.")).toBeInTheDocument()
  expect(screen.queryByText("Keine Adressen gefunden.")).not.toBeInTheDocument()
  // Freetext stays the way forward.
  expect(screen.getByText("«Binningerstr» übernehmen")).toBeInTheDocument()
})

// UX-DESKTOP-01: Ctrl ↵ focuses the Ort in the same batch as the form reset; the field
// must still come up empty, not with the previous call's address in it.
it("empties when the host clears the address, even while the field has the focus", async () => {
  searchAddress.mockReset()
  searchAddress.mockResolvedValue([])
  const props = { latitude: null, longitude: null, onAddressChange: vi.fn(), onCoordinatesChange: vi.fn() }
  const { rerender } = renderWithIntl(<LocationInput {...props} address="Erster Anruf 1" />)
  act(() => screen.getByRole("combobox").focus())
  expect(screen.getByRole("combobox")).toHaveValue("Erster Anruf 1")

  rerender(<LocationInput {...props} address="" />)
  expect(screen.getByRole("combobox")).toHaveValue("")
  expect(screen.getByRole("combobox")).toHaveFocus()
})


it("ignores suggestions from a superseded request", async () => {
  let completeOld: ((value: { id: string; formattedAddress: string; lat: number; lon: number }[]) => void) | undefined
  searchAddress.mockReset()
  searchAddress.mockImplementationOnce(() => new Promise(resolve => { completeOld = resolve }))
  searchAddress.mockResolvedValue([{ id: "new", formattedAddress: "New result", lat: 47, lon: 8 }])
  const user = userEvent.setup()
  renderWithIntl(<LocationInput address={null} latitude={null} longitude={null}
    onAddressChange={vi.fn()} onCoordinatesChange={vi.fn()} />)
  await user.type(screen.getByRole("combobox"), "Old")
  await waitFor(() => expect(searchAddress).toHaveBeenCalledTimes(1))
  const oldOptions = searchAddress.mock.calls[0][1]
  await user.clear(screen.getByRole("combobox"))
  await user.type(screen.getByRole("combobox"), "New")
  expect(oldOptions.signal.aborted).toBe(true)
  await screen.findByText("New result")
  await act(async () => { completeOld?.([{ id: "old", formattedAddress: "Old result", lat: 46, lon: 7 }]) })
  expect(screen.queryByText("Old result")).not.toBeInTheDocument()
  expect(screen.getByText("New result")).toBeInTheDocument()
})


it("preserves a manually selected pin while an earlier address lookup completes", async () => {
  let complete: ((value: { lat: number; lon: number }) => void) | undefined
  geocodeAddress.mockReset()
  geocodeAddress.mockImplementation(() => new Promise(resolve => { complete = resolve }))
  const onCoordinatesChange = vi.fn()
  const props = { address: "Testweg", onAddressChange: vi.fn(), onCoordinatesChange }
  const user = userEvent.setup()
  const { rerender } = renderWithIntl(<LocationInput {...props} latitude={null} longitude={null} />)
  await user.click(screen.getByRole("combobox"))
  await user.keyboard("{Enter}")
  await waitFor(() => expect(geocodeAddress).toHaveBeenCalled())
  rerender(<LocationInput {...props} latitude={47} longitude={8} />)
  await act(async () => { complete?.({ lat: 46, lon: 7 }) })
  expect(onCoordinatesChange).not.toHaveBeenCalled()
  geocodeAddress.mockResolvedValue(null)
})

// Sweep UX.1 (04.12.2026): «Hauptstrase 4» and «Hinter dem Schulhaus» got a pin in a street
// nobody named, and with loose hits on screen the freetext row was gone.
describe("LocationInput: typed text nobody picked", () => {
  /** What the field told its form, in order. */
  type Told = { address: (string | null)[]; coords: [number | null, number | null][] }

  /** A form that keeps what the field reports, and notes it in `said`. */
  function Form({ said }: { said: Told }) {
    const [address, setAddress] = useState<string | null>(null)
    const [coords, setCoords] = useState<[number | null, number | null]>([null, null])
    return (
      <LocationInput
        address={address}
        latitude={coords[0]}
        longitude={coords[1]}
        onAddressChange={(value) => { said.address.push(value); setAddress(value) }}
        onCoordinatesChange={(lat, lon) => { said.coords.push([lat, lon]); setCoords([lat, lon]) }}
      />
    )
  }
  const allschwil = { id: "1", formattedAddress: "Hinter dem Pfandgraben 1, 4123 Allschwil", lat: 47.5417, lon: 7.5381, exact: false, outside_area: true }
  const oberwil = { id: "2", formattedAddress: "Hauptstrasse 40, 4104 Oberwil BL", lat: 47.5139, lon: 7.555, exact: true, outside_area: false }

  afterEach(() => {
    searchAddress.mockReset().mockResolvedValue([])
    geocodeAddress.mockReset().mockResolvedValue(null)
  })

  it("ends the list with the freetext row while hits are on screen, and that row pins nothing", async () => {
    searchAddress.mockResolvedValue([allschwil])
    // Even an address the lookup would call exact: the row says «ohne Koordinaten».
    geocodeAddress.mockResolvedValue({ lat: 47.5, lon: 7.5 })
    const said: Told = { address: [], coords: [] }
    const user = userEvent.setup()
    renderWithIntl(<Form said={said} />)

    await user.type(screen.getByRole("combobox"), "Hinter dem Schulhaus")
    await screen.findByText(allschwil.formattedAddress)
    const rows = screen.getByTestId("location-options").querySelectorAll("button")
    expect(rows[rows.length - 1]).toHaveTextContent("«Hinter dem Schulhaus» übernehmenAls Freitext ohne Koordinaten")
    await user.click(rows[rows.length - 1])

    expect(said.address).toEqual(["Hinter dem Schulhaus"])
    expect(screen.getByRole("combobox")).toHaveValue("Hinter dem Schulhaus")
    expect(geocodeAddress).not.toHaveBeenCalled()
    expect(said.coords).toEqual([])
  })

  it("reaches the freetext row with the arrow keys, past the last hit", async () => {
    searchAddress.mockResolvedValue([allschwil])
    const said: Told = { address: [], coords: [] }
    const user = userEvent.setup()
    renderWithIntl(<Form said={said} />)

    await user.type(screen.getByRole("combobox"), "Hinter dem Schulhaus")
    await screen.findByText(allschwil.formattedAddress)
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}")

    expect(said.address).toEqual(["Hinter dem Schulhaus"])
    expect(geocodeAddress).not.toHaveBeenCalled()
  })

  it("keeps the highlight on the freetext row when the hits arrive under the operator's hands", async () => {
    let answer: ((hits: (typeof allschwil)[]) => void) | undefined
    searchAddress.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    const said: Told = { address: [], coords: [] }
    const user = userEvent.setup()
    renderWithIntl(<Form said={said} />)

    // ↓ while «Wird gesucht …»: the freetext row is the only row.
    await user.type(screen.getByRole("combobox"), "Hauptstrasse 40")
    await waitFor(() => expect(answer).toBeDefined())
    await user.keyboard("{ArrowDown}")
    await act(async () => { answer?.([oberwil]) })
    await screen.findByText(oberwil.formattedAddress)
    await user.keyboard("{Enter}")

    expect(said.address).toEqual(["Hauptstrasse 40"])
    expect(geocodeAddress).not.toHaveBeenCalled()
  })

  // Sign-off 04.12.2026, pick A: the row keeps such a pin, and says so.
  it("says on the freetext row whether the pin stays", async () => {
    // A pin without an address («Hier» or the map found none): the typed street names it.
    const onCoordinatesChange = vi.fn()
    const user = userEvent.setup()
    renderWithIntl(
      <LocationInput address={null} latitude={47.51} longitude={7.56} onAddressChange={vi.fn()} onCoordinatesChange={onCoordinatesChange} />,
    )

    await user.type(screen.getByRole("combobox"), "Waldweg beim Reservoir")
    const row = await screen.findByRole("button", { name: /Waldweg beim Reservoir.*übernehmen/ })
    expect(row).toHaveTextContent("Als Freitext, Position bleibt")
    expect(row).not.toHaveTextContent("ohne Koordinaten")
    await user.click(row)

    expect(onCoordinatesChange).not.toHaveBeenCalled()
  })

  it("pins Enter's text only where the lookup answers the exact hit", async () => {
    searchAddress.mockResolvedValue([allschwil])
    const said: Told = { address: [], coords: [] }
    const user = userEvent.setup()
    renderWithIntl(<Form said={said} />)

    // No exact hit for this text: free text, no coordinates.
    await user.type(screen.getByRole("combobox"), "Hauptstrase 4{Enter}")
    await waitFor(() => expect(geocodeAddress).toHaveBeenCalledWith("Hauptstrase 4", expect.anything()))
    expect(said.coords).toEqual([])

    // The one address in the station's area that the text names.
    searchAddress.mockResolvedValue([oberwil])
    geocodeAddress.mockResolvedValue({ lat: oberwil.lat, lon: oberwil.lon })
    await user.clear(screen.getByRole("combobox"))
    await user.type(screen.getByRole("combobox"), "Hauptstrasse 40{Enter}")
    await waitFor(() => expect(said.coords.at(-1)).toEqual([oberwil.lat, oberwil.lon]))
    expect(said.address.at(-1)).toBe("Hauptstrasse 40")
  })

  // Sign-off 04.12.2026: Enter on «Hinter dem Schulhaus» kept the text with no pin and no word why.
  it("says under the field why typed text has no pin, until a pin is set", async () => {
    let answer: ((coords: null) => void) | undefined
    geocodeAddress.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    const said: Told = { address: [], coords: [] }
    const user = userEvent.setup()
    renderWithIntl(<Form said={said} />)
    const hint = "Freitext – keine Koordinaten, Pin auf der Karte setzen"

    await user.type(screen.getByRole("combobox"), "Hinter dem Schulhaus{Enter}")
    // Not while the lookup may still find the exact hit.
    await waitFor(() => expect(answer).toBeDefined())
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
    await act(async () => { answer?.(null) })
    expect(screen.getByText(hint)).toBeInTheDocument()

    // A pin for the same text – here typed coordinates – takes it away.
    await user.click(screen.getByTitle("Koordinaten eingeben"))
    await user.click(screen.getByPlaceholderText("47.5164, 7.5618"))
    await user.paste("47.5139, 7.555")
    await waitFor(() => expect(said.coords.at(-1)).toEqual([47.5139, 7.555]))
    expect(said.address).toEqual(["Hinter dem Schulhaus"])
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
  })

  it("says it at once when the list on screen has no exact hit, and with the field", async () => {
    searchAddress.mockResolvedValue([allschwil])
    const user = userEvent.setup()
    renderWithIntl(<Form said={{ address: [], coords: [] }} />)
    const hint = "Freitext – keine Koordinaten, Pin auf der Karte setzen"

    await user.type(screen.getByRole("combobox"), "Hinter dem Schulhaus")
    await screen.findByText(allschwil.formattedAddress)
    await user.keyboard("{Enter}")

    expect(geocodeAddress).not.toHaveBeenCalled()
    expect(screen.getByRole("combobox")).toHaveAccessibleDescription(hint)
    // Away and back in the field, nothing typed yet: still true, still said.
    await user.tab()
    expect(screen.getByRole("combobox")).not.toHaveFocus()
    await user.click(screen.getByRole("combobox"))
    expect(screen.getByRole("combobox")).toHaveAccessibleDescription(hint)
    await user.type(screen.getByRole("combobox"), "x")
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
  })

  it("says it at once after «keine Adressen gefunden», and keeps it through a second Enter", async () => {
    geocodeAddress.mockImplementation(() => new Promise(() => {}))
    const user = userEvent.setup()
    renderWithIntl(<Form said={{ address: [], coords: [] }} />)
    const hint = "Freitext – keine Koordinaten, Pin auf der Karte setzen"

    await user.type(screen.getByRole("combobox"), "Hinter dem Schulhaus")
    await waitFor(() => expect(searchAddress).toHaveBeenCalledWith("Hinter dem Schulhaus", expect.anything()))
    await screen.findByText(/keine Adresse/i)
    await user.keyboard("{Enter}")
    expect(geocodeAddress).not.toHaveBeenCalled()
    expect(screen.getByText(hint)).toBeInTheDocument()

    // Enter again on the same text: its lookup never answers here, and the hint stays.
    await user.keyboard("{Enter}")
    await waitFor(() => expect(geocodeAddress).toHaveBeenCalled())
    expect(screen.getByText(hint)).toBeInTheDocument()
  })

  // /alarm and /feld: «Weiter» unmounts the field, and a lookup still on its way is lost.
  it("pins the exact hit of the list at once – nothing to wait for before «Weiter»", async () => {
    searchAddress.mockResolvedValue([oberwil, allschwil])
    const said: Told = { address: [], coords: [] }
    const user = userEvent.setup()
    renderWithIntl(<Form said={said} />)

    await user.type(screen.getByRole("combobox"), "Hauptstrasse 40")
    await screen.findByText(oberwil.formattedAddress)
    await user.keyboard("{Enter}")

    expect(said).toEqual({ address: ["Hauptstrasse 40"], coords: [[oberwil.lat, oberwil.lon]] })
    expect(geocodeAddress).not.toHaveBeenCalled()
  })

  it("marks a hit outside the station's area – not where the field sets the station itself", async () => {
    searchAddress.mockResolvedValue([oberwil, allschwil])
    const user = userEvent.setup()
    const props = { address: null, latitude: null, longitude: null, onAddressChange: vi.fn(), onCoordinatesChange: vi.fn() }
    const { unmount } = renderWithIntl(<LocationInput {...props} />)
    await user.type(screen.getByRole("combobox"), "Haupt")
    const outside = (await screen.findByText(allschwil.formattedAddress)).closest("button")
    expect(outside).toHaveTextContent("ausserhalb Einsatzgebiet · 47.541700, 7.538100")
    expect(screen.getByText(oberwil.formattedAddress).closest("button")).not.toHaveTextContent("ausserhalb")
    unmount()

    renderWithIntl(<LocationInput {...props} forStation />)
    await user.type(screen.getByRole("combobox"), "Haupt")
    await screen.findByText(allschwil.formattedAddress)
    expect(screen.queryByText("ausserhalb Einsatzgebiet")).not.toBeInTheDocument()
  })
})

// The warning measured against a fixed box around Basel-Landschaft, whoever ran the board.
describe("LocationInput: coordinates far from the station", () => {
  const props = { address: null, onAddressChange: vi.fn(), onCoordinatesChange: vi.fn() }
  afterEach(() => { board.settings = {} })

  it("measures from the station's own point", () => {
    board.settings = { firestation_latitude: "47.4245", firestation_longitude: "9.3767" }
    const { rerender } = renderWithIntl(<LocationInput {...props} latitude={47.43} longitude={9.38} />)
    expect(screen.queryByText(/vom Magazin entfernt/)).not.toBeInTheDocument()

    rerender(<LocationInput {...props} latitude={47.5143} longitude={7.5574} />)
    expect(screen.getByText("Diese Koordinaten liegen 137 km vom Magazin entfernt")).toBeInTheDocument()

    // The station setup has no Magazin yet to be far from.
    rerender(<LocationInput {...props} latitude={47.5143} longitude={7.5574} forStation />)
    expect(screen.queryByText(/vom Magazin entfernt/)).not.toBeInTheDocument()
  })

  it("only knows «not in Switzerland» where the page has no station point", () => {
    const { rerender } = renderWithIntl(<LocationInput {...props} latitude={47.5143} longitude={7.5574} />)
    expect(screen.queryByText(/Diese Koordinaten liegen/)).not.toBeInTheDocument()

    rerender(<LocationInput {...props} latitude={52.52} longitude={13.405} />)
    expect(screen.getByText("Diese Koordinaten liegen ausserhalb der Schweiz")).toBeInTheDocument()
  })
})

describe("LocationInput «Hier» (locateHere)", () => {
  /** A phone with geolocation answering `answer`; undone after each test. */
  function onPhoneWithGps(answer: (ok: PositionCallback, fail: PositionErrorCallback) => void) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }))
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: answer } })
  }
  afterEach(() => vi.unstubAllGlobals())

  /** The field as a form holds it: what it reports comes back as props. */
  function Form({ locateHere = true }: { locateHere?: boolean }) {
    const [address, setAddress] = useState<string | null>(null)
    const [coords, setCoords] = useState<[number | null, number | null]>([null, null])
    return (
      <LocationInput
        address={address}
        latitude={coords[0]}
        longitude={coords[1]}
        onAddressChange={setAddress}
        onCoordinatesChange={(lat, lon) => setCoords([lat, lon])}
        locateHere={locateHere}
      />
    )
  }

  it("fills address and pin from one fix and says where they came from", async () => {
    onPhoneWithGps((ok) => ok({ coords: { latitude: 47.51, longitude: 7.56, accuracy: 7.6 } } as GeolocationPosition))
    reverseGeocode.mockResolvedValueOnce("Hauptstrasse 21, Oberwil")
    const user = userEvent.setup()
    renderWithIntl(<Form />)

    await user.click(screen.getByRole("button", { name: "Hier – meinen Standort übernehmen" }))

    await waitFor(() => expect(screen.getByRole("combobox")).toHaveValue("Hauptstrasse 21, Oberwil"))
    expect(reverseGeocode).toHaveBeenCalledWith(47.51, 7.56)
    expect(screen.getByText("aus GPS · ±8 m")).toBeInTheDocument()
  })

  it("says a refused position under the field, as advice", async () => {
    onPhoneWithGps((_, fail) => fail({ code: 1, message: "" } as GeolocationPositionError))
    const user = userEvent.setup()
    renderWithIntl(<Form />)

    await user.click(screen.getByRole("button", { name: "Hier – meinen Standort übernehmen" }))

    const advice = await screen.findByRole("status")
    expect(advice).toHaveTextContent("Kein Zugriff auf den Standort")
    expect(screen.getByRole("combobox")).toHaveValue("")
  })

  it("keeps the GPS pin when no address was found and the operator types the street", async () => {
    onPhoneWithGps((ok) => ok({ coords: { latitude: 47.51, longitude: 7.56, accuracy: 12 } } as GeolocationPosition))
    reverseGeocode.mockResolvedValueOnce(null)
    const onCoordinatesChange = vi.fn()
    const user = userEvent.setup()
    function Spy() {
      const [address, setAddress] = useState<string | null>(null)
      const [coords, setCoords] = useState<[number | null, number | null]>([null, null])
      return (
        <LocationInput
          address={address}
          latitude={coords[0]}
          longitude={coords[1]}
          onAddressChange={setAddress}
          onCoordinatesChange={(lat, lon) => { onCoordinatesChange(lat, lon); setCoords([lat, lon]) }}
          locateHere
        />
      )
    }
    renderWithIntl(<Spy />)

    await user.click(screen.getByRole("button", { name: "Hier – meinen Standort übernehmen" }))
    expect(await screen.findByRole("status")).toHaveTextContent("keine Adresse dazu gefunden")
    await user.type(screen.getByRole("combobox"), "Hinter dem Schulhaus{Enter}")

    expect(onCoordinatesChange).toHaveBeenCalledWith(47.51, 7.56)
    expect(onCoordinatesChange).not.toHaveBeenCalledWith(null, null)
  })

  it("is not offered unless the form opts in", () => {
    onPhoneWithGps(() => {})
    renderWithIntl(<Form locateHere={false} />)
    expect(screen.queryByRole("button", { name: "Hier – meinen Standort übernehmen" })).not.toBeInTheDocument()
  })
})
