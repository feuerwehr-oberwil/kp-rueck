import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { ApiRapportUpdate, ApiSchadenplatzRapport } from '@/lib/api/types'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { EMPTY_RAPPORT_FORM, type RapportDraft } from '@/lib/rapport-draft'
import { FeldRapportForm, type RapportTransport } from '@/components/feld/feld-rapport-form'

function rapport(overrides: Partial<ApiSchadenplatzRapport> = {}): ApiSchadenplatzRapport {
  return {
    incident_id: 'inc-1',
    exists: false,
    is_draft: true,
    submitted_at: null,
    materials: [],
    vehicles: [],
    personnel: [],
    extra_personnel: [],
    photos: [],
    extra_materials: [],
    kurzbericht: null,
    handed_over_to: null,
    owner_name: null,
    owner_phone: null,
    personnel_count: 0,
    personnel_count_corrected: false,
    cost_snapshot_json: null,
    arrived_at: null,
    created_by_name: null,
    created_in_kp: false,
    updated_by_name: null,
    updated_in_kp: false,
    updated_at: null,
    concurrent_editor: null,
    prefill: {
      location_address: 'Hauptstrasse 1',
      incident_ref: 'Wasser im Keller',
      leader_personnel_id: null,
      leader_name: null,
      melder_name: null,
      melder_phone: null,
      board_personnel_count: 0,
      material_name_suggestions: [],
      personnel_candidates: [],
      vehicle_candidates: [],
      vehicle_drivers: {},
    },
    ...overrides,
  }
}

const storage = new Map<string, string>()

beforeEach(() => {
  vi.clearAllMocks()
  storage.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    clear: () => storage.clear(),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('an absent rapport (§18.16)', () => {
  it('says nothing at all — on EITHER mount. An empty form is its own explanation', async () => {
    // The line the KP mount used to render is gone: the section around it
    // already states «kein Rapport» in its header, and two lines saying it —
    // one of them a dashed box — made the normal state of most Schadenplätze
    // look like a failure. What §18.16 protects is the DIFFERENCE between
    // «nothing filed» and «not loaded», and that lives in the error below.
    const load = vi.fn().mockResolvedValue(rapport())
    renderWithIntl(
      <FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} mount="kp" />,
    )

    expect(await screen.findByPlaceholderText('Lage, Tätigkeit, Material')).toBeInTheDocument()
    expect(screen.queryByText('Noch kein Rapport')).not.toBeInTheDocument()
    expect(screen.queryByText('Rapport konnte nicht geladen werden.')).not.toBeInTheDocument()
  })

  it('opens as an empty form when localStorage holds a draft of an older shape', async () => {
    // The form has already lost a Schadensart, a vehicle count, five owner
    // inputs and the two Tätigkeit times. A draft from any of those versions
    // must not read as "Rapport konnte nicht geladen werden".
    storage.set('feld-rapport-inc-1', JSON.stringify({ data: { schadensart: 'wasser' }, timestamp: null }))
    const load = vi.fn().mockResolvedValue(rapport())
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    expect(await screen.findByPlaceholderText('Lage, Tätigkeit, Material')).toBeInTheDocument()
    expect(screen.queryByText('Rapport konnte nicht geladen werden.')).not.toBeInTheDocument()
  })

  it('keeps an error with a retry when the load genuinely fails — on BOTH mounts', async () => {
    const user = userEvent.setup()
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(rapport())
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    expect(await screen.findByText('Rapport konnte nicht geladen werden.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }))

    expect(await screen.findByPlaceholderText('Lage, Tätigkeit, Material')).toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(2)
  })
})

describe('the two coaching lines are gone (§18.22)', () => {
  it('prints neither the dictation tip nor the retention sentence', async () => {
    const load = vi.fn().mockResolvedValue(rapport())
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    await screen.findByPlaceholderText('Lage, Tätigkeit, Material')
    expect(screen.queryByText(/Diktiertaste/)).not.toBeInTheDocument()
    // The retention rule itself is unchanged — it lives in docs/DEPLOYMENT.md,
    // where the person who has to answer for it reads it.
    expect(screen.queryByText(/Wird mit dem Ereignis gelöscht/)).not.toBeInTheDocument()
  })
})

describe('the KP mount saves itself (§18.17)', () => {
  it('has no submit button — the board autosaves everything else too', async () => {
    const load = vi.fn().mockResolvedValue(rapport())
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} mount="kp" />)

    await screen.findByPlaceholderText('Lage, Tätigkeit, Material')
    expect(screen.queryByRole('button', { name: /Rapport abschliessen/ })).not.toBeInTheDocument()
    expect(screen.getByText('Wird laufend gespeichert – kein Abschliessen nötig.')).toBeInTheDocument()
  })

  it('files what it saves: is_draft false, so a KP rapport is never an eternal draft', async () => {
    vi.useFakeTimers()
    const save = vi.fn().mockResolvedValue(rapport({ exists: true, is_draft: false, submitted_at: '2026-08-09T21:00:00Z' }))
    const load = vi.fn().mockResolvedValue(rapport())
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save }} mount="kp" />)

    await vi.waitFor(() => expect(screen.getByPlaceholderText('Lage, Tätigkeit, Material')).toBeInTheDocument())
    fireEvent.change(screen.getByPlaceholderText('Lage, Tätigkeit, Material'), {
      target: { value: 'Baum auf Fahrbahn, per Funk gemeldet.' },
    })

    await vi.advanceTimersByTimeAsync(2500)
    expect(save).toHaveBeenCalledTimes(1)
    const payload = save.mock.calls[0][0] as ApiRapportUpdate
    expect(payload.is_draft).toBe(false)
    expect(payload.kurzbericht).toBe('Baum auf Fahrbahn, per Funk gemeldet.')
  })

  it('writes nothing at all while nobody types', async () => {
    // Otherwise opening a detail modal would create an empty rapport — and
    // stamp "zuletzt bearbeitet im KP" on a crew's — for merely being looked at.
    vi.useFakeTimers()
    const save = vi.fn()
    const load = vi.fn().mockResolvedValue(rapport({ exists: true, is_draft: false, kurzbericht: 'Vom Trupp erfasst.' }))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save }} mount="kp" />)

    await vi.waitFor(() => expect(screen.getByPlaceholderText('Lage, Tätigkeit, Material')).toBeInTheDocument())
    await vi.advanceTimersByTimeAsync(65000)

    expect(save).not.toHaveBeenCalled()
  })

  it('does not file an empty form somebody only clicked in', async () => {
    vi.useFakeTimers()
    const save = vi.fn()
    const load = vi.fn().mockResolvedValue(rapport())
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save }} mount="kp" />)

    await vi.waitFor(() => expect(screen.getByPlaceholderText('Lage, Tätigkeit, Material')).toBeInTheDocument())
    fireEvent.change(screen.getByPlaceholderText('Lage, Tätigkeit, Material'), { target: { value: '   ' } })
    await vi.advanceTimersByTimeAsync(65000)

    expect(save).not.toHaveBeenCalled()
  })
})

describe('the /feld mount keeps its "I am done" moment', () => {
  it('files explicitly, and its autosave stays a draft', async () => {
    vi.useFakeTimers()
    const save = vi.fn().mockResolvedValue(rapport({ exists: true, is_draft: true }))
    const load = vi.fn().mockResolvedValue(rapport())
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save }} />)

    await vi.waitFor(() => expect(screen.getByPlaceholderText('Lage, Tätigkeit, Material')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /Rapport abschliessen/ })).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Lage, Tätigkeit, Material'), { target: { value: 'Keller ausgepumpt.' } })
    // No KP debounce here — the phone's own 30 s interval is the draft-save.
    await vi.advanceTimersByTimeAsync(3000)
    expect(save).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(30000)
    expect(save).toHaveBeenCalledTimes(1)
    expect((save.mock.calls[0][0] as ApiRapportUpdate).is_draft).toBe(true)
  })
})

// The words somebody types reach the KP, or the user sees that they did not.
describe('the last words of a rapport', () => {
  type Save = RapportTransport['save']
  const FIELD = 'Lage, Tätigkeit, Material'
  const type = (value: string) => fireEvent.change(screen.getByPlaceholderText(FIELD), { target: { value } })
  const sent = (save: Mock<Save>) =>
    save.mock.calls.map(([update]) => update.kurzbericht)
  const open = async (save: Mock<Save>, mount: 'feld' | 'kp', loaded = rapport()) => {
    vi.useFakeTimers()
    const view = renderWithIntl(
      <FeldRapportForm incidentId="inc-1" transport={{ load: vi.fn().mockResolvedValue(loaded), save }} mount={mount} />,
    )
    await vi.waitFor(() => expect(screen.getByPlaceholderText(FIELD)).toBeInTheDocument())
    return view
  }

  it('are sent when the detail closes while a save is still running', async () => {
    let answer: (saved: ApiSchadenplatzRapport) => void = () => {}
    const save = vi.fn<Save>().mockReturnValueOnce(new Promise(resolve => (answer = resolve))).mockResolvedValue(rapport())
    const { unmount } = await open(save, 'kp')

    type('Keller ausgepumpt')
    await vi.advanceTimersByTimeAsync(2500)
    type('Keller ausgepumpt, Strom ist aus.')
    unmount()
    answer(rapport({ exists: true, is_draft: false }))
    await vi.advanceTimersByTimeAsync(0)

    expect(sent(save)).toEqual(['Keller ausgepumpt', 'Keller ausgepumpt, Strom ist aus.'])
  })

  // The form of a second ago can still have a save on its way. The next one opens after it.
  describe('when the form is closed and opened again meanwhile', () => {
    const personnel = [{ personnel_id: 'p-1', name: 'Meier Andrea', present: true, on_board: true }]
    const [FIRST, MORE, NEWEST] = ['Keller.', 'Keller. Strom', 'Keller. Strom aus.']
    /** The KP behind a slow line: a save arrives, and is answered, with `answerAll`. */
    const slowLine = (mount: 'feld' | 'kp') => {
      vi.useFakeTimers()
      let current = rapport({ personnel })
      const onTheLine: (() => void)[] = []
      const save = vi.fn<Save>().mockImplementation(update => new Promise(resolve => onTheLine.push(() => {
        current = rapport({ exists: true, personnel, kurzbericht: update.kurzbericht, is_draft: current.is_draft && update.is_draft })
        resolve(current)
      })))
      const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
      return {
        save,
        wait,
        atTheKp: () => current.kurzbericht,
        openForm: async () => {
          const view = renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load: async () => current, save }} mount={mount} />)
          await wait(0)
          return view
        },
        answerNext: () => onTheLine.shift()?.(),
        answerAll: async () => {
          while (onTheLine.length > 0) {
            onTheLine.shift()?.()
            await wait(0)
          }
        },
      }
    }

    it.each([
      ['the save on its way', FIRST, FIRST],
      ['a second one that waits', MORE, MORE],
      ['one that takes all of them out', '', null],
    ])('it opens with %s, and the newest words stay the newest', async (_, last, atTheKp) => {
      const line = slowLine('kp')
      const first = await line.openForm()
      type(FIRST)
      await line.wait(2500)
      type(last)
      first.unmount()

      await line.openForm()
      expect(screen.queryByPlaceholderText(FIELD)).not.toBeInTheDocument()
      await line.answerAll()
      expect(screen.getByPlaceholderText(FIELD)).toHaveValue(last)
      expect(line.atTheKp()).toBe(atTheKp)
      expect(storage.size).toBe(0)

      type(NEWEST)
      await line.wait(2500)
      await line.answerAll()
      expect(line.atTheKp()).toBe(NEWEST)
      expect(sent(line.save).filter(text => text === NEWEST)).toHaveLength(1)
    })

    // Whatever the moment: the answer of the first save must not open a gap before the second one.
    it('it never opens with a text from before them', async () => {
      const opened: (string | null)[] = []
      for (let steps = 0; steps < 12; steps++) {
        const line = slowLine('kp')
        const first = await line.openForm()
        type(FIRST)
        await line.wait(2500)
        type(MORE)
        first.unmount()

        let answerLoad = () => {}
        const load = () => {
          const snapshot = line.atTheKp()
          return new Promise<ApiSchadenplatzRapport>(resolve => {
            answerLoad = () => resolve(rapport({ exists: true, personnel, kurzbericht: snapshot }))
          })
        }
        line.answerNext()
        for (let step = 0; step < steps; step++) await Promise.resolve()
        const second = renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: line.save }} mount="kp" />)
        await line.wait(0)
        await line.answerAll()
        answerLoad()
        await line.wait(0)
        opened.push(screen.getByPlaceholderText<HTMLTextAreaElement>(FIELD).value)
        second.unmount()
        await line.answerAll()
      }
      expect(opened).toEqual(opened.map(() => MORE))
    })

    it('it opens after an «Abschliessen» that waits too', async () => {
      const line = slowLine('feld')
      const first = await line.openForm()
      type(FIRST)
      await line.wait(30000)
      type(MORE)
      fireEvent.click(screen.getByRole('button', { name: 'Rapport abschliessen' }))
      first.unmount()

      await line.openForm()
      await line.answerAll()
      expect(line.save.mock.calls.map(([update]) => [update.kurzbericht, update.is_draft])).toEqual([[FIRST, true], [MORE, false]])
      expect(screen.getByPlaceholderText(FIELD)).toHaveValue(MORE)
      expect(screen.queryByRole('button', { name: 'Rapport abschliessen' })).not.toBeInTheDocument()
    })

    it('they are sent once when that form is closed too before it opened', async () => {
      const line = slowLine('kp')
      const first = await line.openForm()
      type(FIRST)
      await line.wait(2500)
      type(MORE)
      first.unmount()
      const second = await line.openForm()
      second.unmount()
      await line.answerAll()

      expect(sent(line.save)).toEqual([FIRST, MORE])
      expect(storage.size).toBe(0)
    })

    it('it opens with the words on the device when that save fails, and its second try too', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const line = slowLine('kp')
      let fail: (error: Error) => void = () => {}
      line.save.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject))).mockRejectedValueOnce(new Error('offline'))
      const first = await line.openForm()
      type(FIRST)
      await line.wait(2500)
      first.unmount()

      await line.openForm()
      fail(new Error('offline'))
      await line.wait(0)
      expect(screen.getByPlaceholderText(FIELD)).toHaveValue(FIRST)
      await line.wait(2500)
      await line.answerAll()
      expect(line.atTheKp()).toBe(FIRST)
    })
  })

  it('are sent when the crew leaves the form before the 30 s are over', async () => {
    const save = vi.fn<Save>().mockResolvedValue(rapport({ exists: true }))
    const { unmount } = await open(save, 'feld')

    type('Baum weggeräumt.')
    unmount()
    await vi.advanceTimersByTimeAsync(0)

    expect(sent(save)).toEqual(['Baum weggeräumt.'])
    expect(save.mock.calls[0][0].is_draft).toBe(true)
  })

  it.each(['feld', 'kp'] as const)('stand on this device only – the %s form says so until a save works', async mount => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const save = vi.fn<Save>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(rapport({ exists: true }))
    await open(save, mount)

    type('Keller ausgepumpt.')
    await act(() => vi.advanceTimersByTimeAsync(mount === 'kp' ? 2500 : 30000))
    expect(screen.getByRole('status')).toHaveTextContent(/Nicht gespeichert/)
    expect(screen.queryByText(/Wird laufend gespeichert/)).not.toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(30000))

    expect(sent(save)).toEqual(['Keller ausgepumpt.', 'Keller ausgepumpt.'])
    expect(screen.queryByText(/Nicht gespeichert/)).not.toBeInTheDocument()
  })

  it.each(['feld', 'kp'] as const)('are taken back after a save without an answer – the KP may have them (%s)', async mount => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const save = vi.fn<Save>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(rapport({ exists: true }))
    await open(save, mount)

    type('Falscher Keller.')
    await act(() => vi.advanceTimersByTimeAsync(mount === 'kp' ? 2500 : 30000))
    type('')
    await act(() => vi.advanceTimersByTimeAsync(60000))

    expect(sent(save)).toEqual(['Falscher Keller.', null])
    expect(screen.queryByText(/Nicht gespeichert/)).not.toBeInTheDocument()
  })

  it('say so in a toast when the form is closed already', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const save = vi.fn<Save>().mockRejectedValue(new Error('offline'))
    const { unmount } = await open(save, 'kp')

    type('Keller ausgepumpt.')
    unmount()
    await vi.advanceTimersByTimeAsync(0)

    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Rapport nicht gespeichert', expect.anything())
  })

  it('are kept as a change of what the last save brought to the KP', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let answer: (saved: ApiSchadenplatzRapport) => void = () => {}
    const save = vi.fn<Save>().mockReturnValueOnce(new Promise(resolve => (answer = resolve))).mockRejectedValue(new Error('offline'))
    const { unmount } = await open(save, 'feld')

    type('Zwei Pumpen im Keller.')
    await act(() => vi.advanceTimersByTimeAsync(30000))
    type('Eine Pumpe im Keller.')
    await act(async () => answer(rapport({ exists: true, kurzbericht: 'Zwei Pumpen im Keller.' })))
    unmount()
    await vi.advanceTimersByTimeAsync(0)

    // Reopened with the first text on the server, the correction is ours – not somebody else's.
    const kept = JSON.parse(storage.get('feld-rapport-inc-1') ?? 'null') as RapportDraft
    expect([kept.base?.kurzbericht, kept.data.kurzbericht]).toEqual(['Zwei Pumpen im Keller.', 'Eine Pumpe im Keller.'])
  })

  it('are taken back at the KP too when all of them are deleted', async () => {
    const save = vi.fn<Save>().mockResolvedValue(rapport({ exists: true, is_draft: false }))
    await open(save, 'kp', rapport({ exists: true, is_draft: false, kurzbericht: 'Gehört zu einem anderen Einsatz.' }))

    type('')
    await act(() => vi.advanceTimersByTimeAsync(2500))

    expect(sent(save)).toEqual([null])
  })

  it('never go over a rapport that did not load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers()
    const save = vi.fn<Save>().mockResolvedValue(rapport())
    const transport = { load: vi.fn().mockRejectedValue(new Error('offline')), save }
    const { unmount } = renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={transport} />)
    await vi.waitFor(() => expect(screen.getByText('Rapport konnte nicht geladen werden.')).toBeInTheDocument())

    await act(() => vi.advanceTimersByTimeAsync(31000))
    unmount()
    await vi.advanceTimersByTimeAsync(0)

    // The form is empty because nothing came – sent, it would empty the rapport of the KP.
    expect(save).not.toHaveBeenCalled()
  })

  it('are filed after the save that is on its way, never before it', async () => {
    let answer: (saved: ApiSchadenplatzRapport) => void = () => {}
    const save = vi.fn<Save>().mockReturnValueOnce(new Promise(resolve => (answer = resolve))).mockResolvedValue(rapport({ exists: true }))
    const personnel = [{ personnel_id: 'p-1', name: 'Meier Andrea', present: true, on_board: true }]
    await open(save, 'feld', rapport({ personnel }))

    type('Baum weggeräumt.')
    await act(() => vi.advanceTimersByTimeAsync(30000))
    type('Baum weggeräumt. Strasse frei.')
    fireEvent.click(screen.getByRole('button', { name: 'Rapport abschliessen' }))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(sent(save)).toEqual(['Baum weggeräumt.'])

    await act(async () => answer(rapport({ exists: true, personnel, kurzbericht: 'Baum weggeräumt.' })))
    expect(sent(save)).toEqual(['Baum weggeräumt.', 'Baum weggeräumt. Strasse frei.'])
    expect(save.mock.calls[1][0].is_draft).toBe(false)
  })

  it('are sent when they were typed after «Abschliessen» and the crew leaves', async () => {
    const personnel = [{ personnel_id: 'p-1', name: 'Meier Andrea', present: true, on_board: true }]
    const filed = rapport({ exists: true, is_draft: false, personnel, kurzbericht: 'Baum weggeräumt.' })
    const save = vi.fn<Save>().mockResolvedValue(filed)
    const { unmount } = await open(save, 'feld', rapport({ personnel }))

    type('Baum weggeräumt.')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Rapport abschliessen' })))
    type('Baum weggeräumt. Strasse frei.')
    unmount()
    await vi.advanceTimersByTimeAsync(0)

    expect(sent(save)).toEqual(['Baum weggeräumt.', 'Baum weggeräumt. Strasse frei.'])
  })

  it('stay in the form when they were typed while «Abschliessen» was on its way', async () => {
    let answer: (saved: ApiSchadenplatzRapport) => void = () => {}
    const save = vi.fn<Save>().mockReturnValueOnce(new Promise(resolve => (answer = resolve)))
    const personnel = [{ personnel_id: 'p-1', name: 'Meier Andrea', present: true, on_board: true }]
    await open(save, 'feld', rapport({ personnel }))

    type('Baum weggeräumt.')
    fireEvent.click(screen.getByRole('button', { name: 'Rapport abschliessen' }))
    type('Baum weggeräumt. Strasse frei.')
    await act(async () => answer(rapport({ exists: true, is_draft: false, personnel, kurzbericht: 'Baum weggeräumt.' })))

    expect(screen.getByPlaceholderText(FIELD)).toHaveValue('Baum weggeräumt. Strasse frei.')
    expect(screen.getByRole('button', { name: 'Änderungen senden' })).toBeInTheDocument()
  })
})

describe('a rapport that comes back from this device', () => {
  type Save = RapportTransport['save']
  const FIELD = 'Lage, Tätigkeit, Material'
  const KEY = 'feld-rapport-inc-1'
  /** What the phone kept: the text, and what the server had when it was typed. */
  const keep = (kurzbericht: string, base = '') =>
    storage.set(KEY, JSON.stringify({ data: { ...EMPTY_RAPPORT_FORM, kurzbericht }, base: { ...EMPTY_RAPPORT_FORM, kurzbericht: base } }))
  const open = async (save: Mock<Save>, mount: 'feld' | 'kp', loaded = rapport()) => {
    vi.useFakeTimers()
    renderWithIntl(
      <FeldRapportForm incidentId="inc-1" transport={{ load: vi.fn().mockResolvedValue(loaded), save }} mount={mount} />,
    )
    await vi.waitFor(() => expect(screen.getByPlaceholderText(FIELD)).toBeInTheDocument())
  }

  it.each(['feld', 'kp'] as const)('is sent by itself – nobody has to type again (%s)', async mount => {
    keep('Im Funkloch getippt.')
    const save = vi.fn<Save>().mockResolvedValue(rapport({ exists: true }))
    await open(save, mount)
    expect(screen.getByPlaceholderText(FIELD)).toHaveValue('Im Funkloch getippt.')

    await act(() => vi.advanceTimersByTimeAsync(31000))

    expect(save.mock.calls.map(([update]) => update.kurzbericht)).toEqual(['Im Funkloch getippt.'])
    // The KP has it now, so there is nothing left to bring back.
    expect(storage.has(KEY)).toBe(false)
  })

  it('is no draft when the KP has the same words already', async () => {
    keep('Keller ausgepumpt.')
    const save = vi.fn<Save>()
    await open(save, 'kp', rapport({ exists: true, kurzbericht: 'Keller ausgepumpt.', updated_at: '2026-08-09T21:00:00Z' }))
    await act(() => vi.advanceTimersByTimeAsync(31000))

    expect(save).not.toHaveBeenCalled()
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('comes back over a filed rapport too, as a correction that is not sent yet', async () => {
    keep('Keller ausgepumpt. Strom ist aus.', 'Keller ausgepumpt.')
    await open(vi.fn<Save>(), 'feld', rapport({
      exists: true, is_draft: false, submitted_at: '2026-08-09T21:00:00Z', updated_at: '2026-08-09T21:00:00Z',
      kurzbericht: 'Keller ausgepumpt.',
    }))

    expect(screen.getByPlaceholderText(FIELD)).toHaveValue('Keller ausgepumpt. Strom ist aus.')
    expect(screen.getByRole('button', { name: 'Änderungen senden' })).toBeInTheDocument()
  })

  it('goes on with its own text when the save arrived and only the answer was lost', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const type = (value: string) => fireEvent.change(screen.getByPlaceholderText(FIELD), { target: { value } })
    await open(vi.fn<Save>().mockRejectedValue(new Error('offline')), 'feld')
    type('Baum weg.')
    await act(() => vi.advanceTimersByTimeAsync(30000))
    type('Baum weg. Strasse frei.')
    await act(() => vi.advanceTimersByTimeAsync(30000))
    cleanup()

    // The first of the two saves had reached the KP.
    await open(vi.fn<Save>(), 'feld', rapport({ exists: true, kurzbericht: 'Baum weg.' }))
    expect(screen.getByPlaceholderText(FIELD)).toHaveValue('Baum weg. Strasse frei.')
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  describe('and that somebody else has changed meanwhile', () => {
    const CLOSE = 'Diesen Text verwerfen'
    const theirs = rapport({ exists: true, is_draft: false, kurzbericht: 'Vom KP.', updated_at: '2026-08-09T21:00:00Z' })

    it('shows the words that are not in it until somebody closes the note, also after a reload', async () => {
      keep('Im Funkloch getippt.')
      for (const _ of ['first', 'second']) {
        await open(vi.fn<Save>(), 'feld', theirs)
        expect(screen.getByPlaceholderText(FIELD)).toHaveValue('Vom KP.')
        expect(screen.getByRole('note')).toHaveTextContent('Im Funkloch getippt.')
        cleanup()
      }

      await open(vi.fn<Save>(), 'feld', theirs)
      fireEvent.click(screen.getByRole('button', { name: CLOSE }))
      expect(screen.queryByRole('note')).not.toBeInTheDocument()
      cleanup()

      await open(vi.fn<Save>(), 'feld', theirs)
      expect(screen.queryByRole('note')).not.toBeInTheDocument()
      expect(storage.size).toBe(0)
    })

    it('adds to the note what was left out later, each text once', async () => {
      for (const text of ['Keller leer.', 'Strom aus.', 'Keller leer.']) {
        keep(text)
        await open(vi.fn<Save>(), 'feld', theirs)
        cleanup()
      }

      await open(vi.fn<Save>(), 'feld', theirs)
      expect(screen.getByRole('note').textContent).toContain('«Keller leer.\nStrom aus.»')
    })

    it.each(['feld', 'kp'] as const)('never sends the note and counts it as nothing unsent (%s)', async mount => {
      keep('Im Funkloch getippt.')
      const save = vi.fn<Save>().mockResolvedValue(theirs)
      for (const _ of ['first', 'second']) {
        await open(save, mount, theirs)
        await act(() => vi.advanceTimersByTimeAsync(31000))
        expect(screen.queryByRole('button', { name: 'Änderungen senden' })).not.toBeInTheDocument()
        cleanup()
      }
      expect(save).not.toHaveBeenCalled()
      expect(toast.info).not.toHaveBeenCalled()

      // Another change goes out without it, and the note outlives the save.
      await open(save, mount, theirs)
      fireEvent.change(screen.getByPlaceholderText(FIELD), { target: { value: 'Vom KP. Strasse frei.' } })
      await act(() => vi.advanceTimersByTimeAsync(31000))
      expect(save.mock.calls.map(([update]) => update.kurzbericht)).toEqual(['Vom KP. Strasse frei.'])
      cleanup()
      await open(save, mount, theirs)
      expect(screen.getByRole('note')).toHaveTextContent('Im Funkloch getippt.')
    })
  })
})

// Owner pick, sign-off #387: on /feld the one «Rapport abschliessen» stands in the fixed footer.
describe('«Rapport abschliessen» in the footer slot', () => {
  it('is the form\'s own button – it asks about the gaps and files from there', async () => {
    const crew = [{ personnel_id: 'p-1', name: 'Meier Andrea', present: true, on_board: true }]
    const slot = document.body.appendChild(document.createElement('div'))
    const save = vi.fn().mockResolvedValue(rapport({ exists: true, is_draft: false }))
    const load = vi.fn().mockResolvedValue(rapport({ personnel: crew }))
    const { container } = renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save }} submitSlot={slot} />)

    const button = await within(slot).findByRole('button', { name: 'Rapport abschliessen' })
    expect(screen.getAllByRole('button', { name: 'Rapport abschliessen' })).toHaveLength(1)
    expect(container.contains(button)).toBe(false)

    // The same checks as under the form: an empty Kurzbericht asks first.
    await userEvent.click(button)
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Ohne Kurzbericht abschliessen' }))
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect((save.mock.calls[0][0] as ApiRapportUpdate).is_draft).toBe(false)
    slot.remove()
  })
})

describe('Eigentümer / Halter is a name and a phone (§18.31)', () => {
  it('offers a tel: link as soon as the number is dialable', async () => {
    // The entire reason the phone is its own field: somebody rings from the
    // pavement when nobody answers the door. Same affordance the incident
    // already gives the Melder.
    const load = vi.fn().mockResolvedValue(rapport({ exists: true, owner_phone: '079 111 22 33' }))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    const link = await screen.findByRole('link', { name: /Anrufen/ })
    expect(link).toHaveAttribute('href', 'tel:0791112233')
  })

  it('shows no call link for something that is not a number', async () => {
    const load = vi.fn().mockResolvedValue(rapport({ exists: true, owner_phone: 'unbekannt' }))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    await screen.findByLabelText('Telefon')
    expect(screen.queryByRole('link', { name: /Anrufen/ })).toBeNull()
  })

  it('"Melder übernehmen" fills both fields and overwrites neither', async () => {
    const load = vi.fn().mockResolvedValue(
      rapport({
        exists: true,
        owner_name: 'Fam. Meier',
        prefill: {
          ...rapport().prefill,
          melder_name: 'A. Bürgin',
          melder_phone: '079 000 00 00',
        },
      }),
    )
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    await userEvent.click(await screen.findByRole('button', { name: /Melder übernehmen/ }))

    // The crew's own words about who owns the place beat a name the dispatcher
    // took down — but an empty field has nothing to defend.
    expect(screen.getByLabelText('Eigentümer / Halter')).toHaveValue('Fam. Meier')
    expect(screen.getByLabelText('Telefon')).toHaveValue('079 000 00 00')
  })

  it('sends the two fields separately', async () => {
    vi.useFakeTimers()
    const save = vi.fn().mockResolvedValue(rapport({ exists: true }))
    const load = vi.fn().mockResolvedValue(rapport())
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save }} />)

    await vi.waitFor(() => expect(screen.getByLabelText('Eigentümer / Halter')).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('Eigentümer / Halter'), { target: { value: 'Fam. Meier' } })
    fireEvent.change(screen.getByLabelText('Telefon'), { target: { value: '079 111 22 33' } })
    await vi.advanceTimersByTimeAsync(30000)

    const update = save.mock.calls[0][0] as ApiRapportUpdate
    expect(update.owner_name).toBe('Fam. Meier')
    expect(update.owner_phone).toBe('079 111 22 33')
  })
})

describe('a filed rapport on /feld (the amend flow)', () => {
  it('shows no send button until something actually changes, then sends the correction', async () => {
    // The old shape had a «Rapport ergänzen» button that unlocked fields which
    // were never locked — a dead tap — and until it was found, edits to a filed
    // rapport went nowhere at all.
    const filed = rapport({ exists: true, is_draft: false, submitted_at: '2026-08-11T18:41:00Z' })
    const save = vi.fn().mockImplementation((update: ApiRapportUpdate) =>
      Promise.resolve({ ...filed, ...update, is_draft: false }),
    )
    renderWithIntl(
      <FeldRapportForm incidentId="inc-1" transport={{ load: vi.fn().mockResolvedValue(filed), save }} />,
    )

    expect(await screen.findByText(/Abgeschlossen/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Änderungen senden/ })).not.toBeInTheDocument()

    const kurzbericht = screen.getByPlaceholderText('Lage, Tätigkeit, Material')
    fireEvent.change(kurzbericht, { target: { value: 'Keller ausgepumpt, Pumpe bleibt vor Ort.' } })

    const send = await screen.findByRole('button', { name: /Änderungen senden/ })
    expect(screen.getByText(/noch nicht übermittelt/)).toBeInTheDocument()

    await userEvent.click(send)
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ kurzbericht: 'Keller ausgepumpt, Pumpe bleibt vor Ort.', is_draft: false }),
    )
    // …and the button goes away again once the KP has it.
    expect(await screen.findByText(/Abgeschlossen/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Änderungen senden/ })).not.toBeInTheDocument()
  })
})

/**
 * /feld is ONE open card (owner pick 1B «Compact chips», 24.11.2026): no fold
 * to open, the lists as chips. The KP keeps its Kurzbericht open and folds the
 * lists – there the form is one of four things in a ~500px tab column.
 */
describe('the /feld rapport is one open card', () => {
  it('shows every block at once, the lists as chips', async () => {
    const load = vi.fn().mockResolvedValue(
      rapport({
        exists: true,
        kurzbericht: 'Keller ausgepumpt',
        personnel: [
          { personnel_id: 'p-1', name: 'Gatti Olivier', present: true, on_board: true },
          { personnel_id: 'p-2', name: 'Suter Raoul', present: false, on_board: true },
        ],
        vehicles: [{ vehicle_id: 'v-1', name: 'Pio', present: true, on_board: true }],
        prefill: { ...rapport().prefill, leader_personnel_id: 'p-1', vehicle_drivers: { 'v-1': 'Dürring Jan' } },
      }),
    )
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    expect(await screen.findByPlaceholderText('Lage, Tätigkeit, Material')).toHaveValue('Keller ausgepumpt')
    // Nothing to unfold.
    expect(document.querySelector('[aria-expanded]')).toBeNull()
    const crew = screen.getByRole('list', { name: 'Mannschaft' })
    expect(within(crew).getByText('Gatti Olivier')).toBeVisible()
    expect(within(crew).getByText('EL')).toBeVisible()
    // Taken out of the list, not shown as an unticked row.
    expect(within(crew).queryByText('Suter Raoul')).toBeNull()
    expect(within(screen.getByRole('list', { name: 'Fahrzeuge' })).getByText(/Dürring Jan/)).toBeVisible()
    expect(screen.getByLabelText('Eigentümer / Halter')).toBeVisible()
    expect(screen.getByLabelText('Übergeben an (optional)')).toBeVisible()
  })

  it('folds the KP mount\'s LISTS but never its Kurzbericht', async () => {
    const load = vi.fn().mockResolvedValue(rapport({ exists: true }))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" mount="kp" transport={{ load, save: vi.fn() }} />)

    // The block somebody dictating over the radio types into first stays open…
    expect(await screen.findByPlaceholderText('Lage, Tätigkeit, Material')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Kurzbericht/ })).toBeNull()

    // …while the lists state what is in them and stay out of the way.
    const material = screen.getByRole('button', { name: /^Material/ })
    expect(material).toHaveTextContent('kein Material erfasst')
    await userEvent.click(material)
    expect(await screen.findByText('Kein Material erfasst.')).toBeVisible()
  })
})

/**
 * The shorter list must not quietly lose somebody.
 *
 * Personal only lists who the board aufgeboten here now, and this rapport feeds
 * paid hours: its one failure mode is a name nobody remembered to add back. Two
 * things stand against it — the section's own count in its header, and the line
 * that names the board's number as soon as the two disagree.
 */
describe('the crew count is reconciled against the board', () => {
  const withCrew = (present: boolean, boardCount: number) =>
    rapport({
      exists: true,
      personnel: [{ personnel_id: 'p-1', name: 'Meier Andrea', present, on_board: true }],
      prefill: { ...rapport().prefill, board_personnel_count: boardCount },
    })

  it('names the board\'s number as soon as the crew corrects it', async () => {
    const load = vi.fn().mockResolvedValue(withCrew(false, 1))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    expect(await screen.findByText('vom Board: 1')).toBeVisible()
  })

  it('stays quiet while the two agree — a marker that always shows is not a signal', async () => {
    const load = vi.fn().mockResolvedValue(withCrew(true, 1))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    await screen.findByRole('list', { name: 'Mannschaft' })
    expect(screen.queryByText(/vom Board/)).toBeNull()
  })
})

describe('the concurrent-editor banner expires (§P2.8)', () => {
  const editing = (at: string) =>
    rapport({
      exists: true,
      updated_at: at,
      updated_by_name: 'Burri Alessandro',
      concurrent_editor: { name: 'Burri Alessandro', at, in_kp: false },
    })

  it('shows while the other side saved within the window', async () => {
    const load = vi.fn().mockResolvedValue(editing(new Date().toISOString()))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    expect(await screen.findByText(/bearbeitet diesen Rapport gerade/)).toBeInTheDocument()
  })

  it('never shows a banner whose window already lapsed at load', async () => {
    // A stale response (offline queue, dropped tab) must not resurrect a lock.
    const load = vi.fn().mockResolvedValue(editing(new Date(Date.now() - 6 * 60 * 1000).toISOString()))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    await screen.findByPlaceholderText('Lage, Tätigkeit, Material')
    expect(screen.queryByText(/bearbeitet diesen Rapport gerade/)).toBeNull()
  })

  it('clears the banner on its own when the editor stops', async () => {
    // The server scopes the flag to 5 minutes since the last save, but the
    // form loads once — without the client-side clock the banner named an
    // editor who had long stopped, for as long as the detail stayed open.
    // `shouldAdvanceTime` keeps promises and waitFor alive while the 5-minute
    // banner timeout stays under manual control.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const load = vi.fn().mockResolvedValue(editing(new Date().toISOString()))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    expect(await screen.findByText(/bearbeitet diesen Rapport gerade/)).toBeInTheDocument()

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000)
    expect(screen.queryByText(/bearbeitet diesen Rapport gerade/)).toBeNull()
  })
})

/**
 * «Rapport abschliessen» asks only about what can be MISSING (UX-PHONE-05).
 *
 * The old list named Material and Eigentümerdaten on almost every rapport –
 * sections the form itself calls «nur wenn nötig» – so crews tapped through it
 * unread. Now an empty Kurzbericht or Mannschaft asks, the optional blocks ride
 * along as quiet rows, and every row takes the crew to its section.
 */
describe('the Abschluss question (UX-PHONE-05)', () => {
  const crew = [{ personnel_id: 'p-1', name: 'Meier Andrea', present: true, on_board: true }]
  const submitButton = () => screen.getByRole('button', { name: 'Rapport abschliessen' })

  it('files straight away when only optional blocks are empty', async () => {
    const save = vi.fn().mockResolvedValue(rapport({ exists: true, is_draft: false }))
    const load = vi.fn().mockResolvedValue(rapport({ kurzbericht: 'Keller ausgepumpt', personnel: crew }))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save }} />)

    await userEvent.click(await screen.findByRole('button', { name: 'Rapport abschliessen' }))

    expect(screen.queryByRole('alertdialog')).toBeNull()
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect((save.mock.calls[0][0] as ApiRapportUpdate).is_draft).toBe(false)
  })

  it('names the gap, lists the optional blocks quietly, and makes «Zurück» the safe answer', async () => {
    const save = vi.fn().mockResolvedValue(rapport({ exists: true, is_draft: false }))
    const load = vi.fn().mockResolvedValue(rapport({ personnel: crew }))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save }} />)

    await screen.findByRole('button', { name: 'Rapport abschliessen' })
    await userEvent.click(submitButton())

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('heading', { name: 'Kurzbericht fehlt noch' })).toBeInTheDocument()
    expect(within(dialog).getByText('Leer – nur wenn nötig')).toBeInTheDocument()
    // The missing one first, then the quiet optional rows – each a button that goes there.
    expect(within(dialog).getAllByRole('listitem').map(row => row.textContent)).toEqual([
      expect.stringMatching(/^Kurzbericht/),
      expect.stringMatching(/^Material/),
      expect.stringMatching(/^Eigentümer/),
    ])
    // Enter on the question goes back, never files over the gap.
    expect(within(dialog).getByRole('button', { name: 'Zurück zum Rapport' })).toHaveFocus()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Ohne Kurzbericht abschliessen' }))
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect((save.mock.calls[0][0] as ApiRapportUpdate).is_draft).toBe(false)
  })

  it('names the Mannschaft when only the crew is missing', async () => {
    const load = vi.fn().mockResolvedValue(rapport({ kurzbericht: 'Keller ausgepumpt' }))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    await screen.findByRole('button', { name: 'Rapport abschliessen' })
    await userEvent.click(submitButton())

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('heading', { name: 'Mannschaft fehlt noch' })).toBeInTheDocument()
    expect(within(dialog).getByText('Ohne sie weiss der KP nicht, wer hier im Einsatz war.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Ohne Mannschaft abschliessen' })).toBeInTheDocument()
  })

  it('names both when Kurzbericht and Mannschaft are empty', async () => {
    const load = vi.fn().mockResolvedValue(rapport())
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    await screen.findByRole('button', { name: 'Rapport abschliessen' })
    await userEvent.click(submitButton())

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('heading', { name: 'Kurzbericht und Mannschaft fehlen noch' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Ohne Kurzbericht und Mannschaft abschliessen' })).toBeInTheDocument()
  })

  it('a row lands on its block: scrolled to, ringed, and the caret in its text field', async () => {
    const save = vi.fn()
    const load = vi.fn().mockResolvedValue(rapport({ personnel: crew }))
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView')
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save }} />)

    await screen.findByRole('button', { name: 'Rapport abschliessen' })
    await userEvent.click(submitButton())
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: /^Kurzbericht/ }))

    expect(screen.queryByRole('alertdialog')).toBeNull()
    const box = screen.getByPlaceholderText('Lage, Tätigkeit, Material')
    await vi.waitFor(() => expect(box).toHaveFocus())
    expect(box.closest('section')).toHaveClass('this-one-ring')
    expect(scrollIntoView.mock.contexts).toContain(box.closest('section'))
    scrollIntoView.mockRestore()
    // Going there is not going ahead.
    expect(save).not.toHaveBeenCalled()
  })

  it('a checklist block rings, but takes no focus', async () => {
    const load = vi.fn().mockResolvedValue(rapport({ personnel: crew }))
    renderWithIntl(<FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} />)

    await screen.findByRole('button', { name: 'Rapport abschliessen' })
    await userEvent.click(submitButton())
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: /^Material/ }))

    const block = screen.getByRole('list', { name: 'Material' }).closest('section')
    await vi.waitFor(() => expect(block).toHaveClass('this-one-ring'))
    expect(block?.contains(document.activeElement)).toBe(false)
  })
})

describe('the KP Material block (Feld-tab pick 1A, 24.11.2026)', () => {
  const pump = {
    assignment_id: 'a-pump',
    material_id: 'm-pump',
    name: 'Tauchpumpe S-Gr.',
    location: 'Magazin',
    consumable: false,
    used: true,
    left_on_site: false,
    on_board: true,
  }
  const releaseUnit = { assignment_id: 'a-pump', material_id: 'm-pump', name: 'Tauchpumpe S-Gr.', location: 'Magazin', used: true, answered: true }

  it('frees only what the checklist on screen also calls back (Sol review)', async () => {
    const user = userEvent.setup()
    const release = vi.fn()
    const kabel = { ...pump, assignment_id: 'a-kabel', material_id: 'm-kabel', name: 'Kabelrolle', used: false }
    const load = vi.fn().mockResolvedValue(rapport({ exists: true, is_draft: false, materials: [pump, kabel] }))
    renderWithIntl(
      <FeldRapportForm
        // An Einsatz of its own: the next form of this one would wait for the save.
        incidentId="inc-no-answer"
        transport={{ load, save: vi.fn(() => new Promise<never>(() => {})) }}
        mount="kp"
        activeAssignmentIds={['a-pump', 'a-kabel']}
        materialRelease={{
          units: [releaseUnit, { ...releaseUnit, assignment_id: 'a-kabel', material_id: 'm-kabel', name: 'Kabelrolle', used: false }],
          releasing: false,
          release,
        }}
      />,
    )

    await user.click(await screen.findByRole('button', { name: /^Material/ }))
    expect(screen.getByRole('button', { name: /2 Geräte freigeben/ })).toBeInTheDocument()

    // Marked «vor Ort» on screen; the save never answers, so the server set still holds the pump.
    const trigger = document.querySelector<HTMLElement>('[data-material-chip="unit:a-pump"]')
    if (!trigger) throw new Error('chip trigger missing')
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'vor Ort verblieben' }))

    await user.click(screen.getByRole('button', { name: /1 Gerät freigeben/ }))
    expect(release).toHaveBeenCalledExactlyOnceWith(['a-kabel'])
  })

  it('offers nothing the server calls back while the open checklist still shows it on site', async () => {
    // A filing from /feld cleared the tick; this form, loaded before, still shows «vor Ort».
    const load = vi.fn().mockResolvedValue(rapport({ exists: true, is_draft: false, materials: [{ ...pump, left_on_site: true }] }))
    renderWithIntl(
      <FeldRapportForm
        incidentId="inc-1"
        transport={{ load, save: vi.fn() }}
        mount="kp"
        activeAssignmentIds={['a-pump']}
        materialRelease={{ units: [releaseUnit], releasing: false, release: vi.fn() }}
      />,
    )

    expect(await screen.findByRole('list', { name: 'Noch vor Ort' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Gerät freigeben/ })).not.toBeInTheDocument()
  })

  it('reads a unit marked «vor Ort» whose assignment is gone as collected, and opens on one still out', async () => {
    const load = vi.fn().mockResolvedValue(
      rapport({
        exists: true,
        is_draft: false,
        materials: [
          { ...pump, left_on_site: true },
          { ...pump, assignment_id: 'a-gen', material_id: 'm-gen', name: 'Generator', left_on_site: true },
        ],
      }),
    )
    renderWithIntl(
      <FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} mount="kp" activeAssignmentIds={['a-gen']} />,
    )

    // Open by itself: the Generator is still out there.
    const onSite = await screen.findByRole('list', { name: 'Noch vor Ort' })
    expect(within(onSite).getByText('Generator')).toBeInTheDocument()
    const back = screen.getByRole('list', { name: 'Zurück' })
    expect(within(back).getByText('Tauchpumpe S-Gr.')).toBeInTheDocument()
    expect(within(back).getByText('abgeholt')).toBeInTheDocument()
    expect(screen.getByText('2 Positionen · 1 vor Ort')).toBeInTheDocument()
  })

  it('reads the old row of a pump collected and assigned here again as «abgeholt»', async () => {
    // Same material, new assignment: the old row's «vor Ort» is history.
    const load = vi.fn().mockResolvedValue(rapport({ exists: true, is_draft: false, materials: [{ ...pump, left_on_site: true }] }))
    renderWithIntl(
      <FeldRapportForm incidentId="inc-1" transport={{ load, save: vi.fn() }} mount="kp" activeAssignmentIds={['a-pump-2']} />,
    )

    await userEvent.click(await screen.findByRole('button', { name: /^Material/ }))
    expect(screen.queryByRole('list', { name: 'Noch vor Ort' })).not.toBeInTheDocument()
    expect(screen.getByText('abgeholt')).toBeInTheDocument()
  })
})

