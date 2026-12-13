import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiKeptElsewhere } from '@/lib/api-client'

const unmutedToast = vi.hoisted(() => vi.fn())
vi.mock('@/lib/toast-lifetime', () => ({ unmutedToast }))
const emitAppEvent = vi.hoisted(() => vi.fn())
vi.mock('@/lib/app-events', () => ({ emitAppEvent }))
const requestIncidentHighlight = vi.hoisted(() => vi.fn())
vi.mock('@/lib/notification-highlight', () => ({ requestIncidentHighlight }))

import { reopenKeptToast } from './reopen-kept-toast'

const kept = (name: string, holder: Partial<ApiKeptElsewhere>): ApiKeptElsewhere => ({
  resource_type: 'vehicle',
  resource_id: `id-${name}`,
  name,
  holder_kind: null,
  holder_id: null,
  holder_label: null,
  ...holder,
})
const kellerSued = { holder_kind: 'group', holder_id: 'g-1', holder_label: 'Keller Süd' } as const

/** The one toast shown: title, description and its action. */
function shown() {
  expect(unmutedToast).toHaveBeenCalledOnce()
  const [title, options] = unmutedToast.mock.calls[0]
  return { title, description: options.description, action: options.action }
}

/** The board is still on the Ereignis the reopen happened in. */
const onBoard = () => true

beforeEach(() => {
  unmutedToast.mockReset()
  emitAppEvent.mockReset()
  requestIncidentHighlight.mockReset()
})

describe('reopenKeptToast', () => {
  it('says the picked sentence, and «Zum Auftrag» opens that Auftrag', () => {
    reopenKeptToast('Konsumstrasse 22', [kept('TLF', kellerSued)], onBoard)

    const { title, description, action } = shown()
    expect(title).toBe('Konsumstrasse 22 wieder offen')
    expect(description).toBe('TLF bleibt bei Auftrag «Keller Süd» – nicht zurückgeholt.')
    expect(action.label).toBe('Zum Auftrag')
    action.onClick()
    expect(emitAppEvent).toHaveBeenCalledExactlyOnceWith('kp:open-auftraege', { groupId: 'g-1' })
  })

  it('one sentence per holder; the action goes to the first one, an Einsatz here', () => {
    reopenKeptToast(
      'Konsumstrasse 22',
      [
        kept('Meier Hans', { holder_kind: 'incident', holder_id: 'inc-7', holder_label: '7 · Bahnhofstrasse 3' }),
        kept('TLF', kellerSued),
        kept('MTW', kellerSued),
        kept('Pio', {}),
      ],
      onBoard,
    )

    const { description, action } = shown()
    expect(description).toBe(
      'Meier Hans bleibt bei Einsatz «7 · Bahnhofstrasse 3» – nicht zurückgeholt. ' +
        'TLF, MTW bleiben bei Auftrag «Keller Süd» – nicht zurückgeholt. ' +
        'Pio ist anderswo eingeteilt – nicht zurückgeholt.',
    )
    expect(action.label).toBe('Zum Einsatz')
    action.onClick()
    expect(requestIncidentHighlight).toHaveBeenCalledExactlyOnceWith('inc-7')
  })

  // Sol review r3: the toast stands for seconds; after a switch to another Ereignis its holder is
  // on no board here, so the button does nothing.
  it('does nothing once the board switched to another Ereignis', () => {
    let sameEreignis = true
    reopenKeptToast('Konsumstrasse 22', [kept('TLF', kellerSued)], () => sameEreignis)
    sameEreignis = false
    shown().action.onClick()
    expect(emitAppEvent).not.toHaveBeenCalled()
  })

  // Sol review r1: both actions are the board's events – on the Lagekarte nobody listens.
  it('offers no action away from the board', () => {
    window.history.pushState({}, '', '/map')
    try {
      reopenKeptToast('Konsumstrasse 22', [kept('TLF', kellerSued)], onBoard)
      expect(shown().action).toBeUndefined()
    } finally {
      window.history.pushState({}, '', '/')
    }
  })

  it('no action when nothing kept it in this Ereignis; no toast when nothing was kept', () => {
    reopenKeptToast('Konsumstrasse 22', [kept('Pio', {})], onBoard)
    expect(shown().action).toBeUndefined()

    unmutedToast.mockReset()
    reopenKeptToast('Konsumstrasse 22', [], onBoard)
    expect(unmutedToast).not.toHaveBeenCalled()
  })
})
