import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { makeOperation } from '@/test-utils/operation-fixtures'
import { ApiError, NetworkError } from '@/lib/api/types'
import type { ApiDiveraAlarmResult } from '@/lib/api/types'
import { PROXY_TIMEOUT_MS } from '@/lib/proxy-body'
import { setAlarmProgress } from '@/lib/alarm-progress'

const { api, toast, people } = vi.hoisted(() => ({
  api: { sendIncidentDiveraAlarm: vi.fn(), getAlarmTarget: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
  people: [{ id: 'p-1', name: 'Muster Anna', diveraLinked: true, isDriver: false }],
}))

vi.mock('@/lib/api-client', () => ({ apiClient: api }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/contexts/personnel-context', () => ({ usePersonnel: () => ({ personnel: people }) }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: { id: 'e-1', training_flag: false } }) }))
vi.mock('@/lib/hooks/use-deployment', () => ({ useDeploymentBlock: () => ({ blocked: false }) }))
vi.mock('@/lib/message-template', async (original) => ({
  ...(await original<typeof import('@/lib/message-template')>()),
  getMessageTemplates: () => Promise.resolve({ alarmTitle: 'Brand', alarmText: 'Rauch im Keller' }),
}))

import { DiveraSendDialog } from '@/components/divera/divera-send-dialog'

const crew = [{ assignmentId: 'a-1', personnelId: 'p-1', name: 'Muster Anna' }]
const op = makeOperation({ id: 'op-4', number: 4, location: 'Musterweg 4, Musterdorf', crew })
const other = makeOperation({ id: 'op-5', number: 5, location: 'Bergstrasse 8, Musterdorf', crew })
const SENT: ApiDiveraAlarmResult = {
  success: true,
  foreign_id: 'kprueck-op-4',
  sent: [{ personnel_id: 'p-1', name: 'Muster Anna', divera_user_id: 101, reason: null }],
  skipped: [],
  divera_alarm_id: 902,
  count_recipients: 1,
  error: null,
  simulated: false,
  provider: 'divera',
  mode: null,
  phones: null,
  without_phone: 0,
  repeated: false,
}
const DIVERA = { provider: 'divera', display_name: 'DIVERA 24/7', mode: 'live', linked_personnel_ids: ['p-1'] }
const KP_ALARM = { ...DIVERA, provider: 'kp-alarm', display_name: 'KP Alarm' }

/** The answer of one send, given by the test when it wants. */
function answer() {
  let settle: { resolve: (r: ApiDiveraAlarmResult) => void; reject: (e: Error) => void } | undefined
  api.sendIncidentDiveraAlarm.mockImplementationOnce(() => new Promise((resolve, reject) => { settle = { resolve, reject } }))
  return {
    comes: (result: ApiDiveraAlarmResult) => act(async () => settle?.resolve(result)),
    fails: (error: Error) => act(async () => settle?.reject(error)),
  }
}

const onOpenChange = vi.fn()
const dialog = (operation: typeof op | null) => (
  <DiveraSendDialog open={operation !== null} onOpenChange={onOpenChange} operation={operation} materials={[]} />
)
async function open() {
  const view = renderWithIntl(dialog(op))
  await settled()
  return view
}
/** A server read reaches the window a tick after its answer. */
const settled = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const press = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const NO_ANSWER = /Es ist vielleicht trotzdem angekommen/

beforeEach(() => { vi.useFakeTimers(); api.getAlarmTarget.mockResolvedValue(DIVERA) })
afterEach(() => {
  setAlarmProgress(op.id, { sending: false, unanswered: null })
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('an alarm that takes long', () => {
  it('says that it is still sending, and lets the operator go on', async () => {
    const divera = answer()
    await open()
    press(/^Aufgebot senden/)
    expect(screen.getByRole('button', { name: 'Wird gesendet …' })).toBeDisabled()
    expect(screen.queryByText(/noch keine Antwort/)).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(5_000))
    expect(screen.getByText(/noch keine Antwort/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Schliessen' })[0]).toBeEnabled()
    await divera.comes(SENT)
    expect(toast.success).toHaveBeenCalledOnce()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('does not hold the alarm of another Einsatz, nor closes its window', async () => {
    const divera = answer()
    const { rerender } = await open()
    press(/^Aufgebot senden/)
    rerender(dialog(other))
    await act(async () => {})
    expect(screen.getByRole('button', { name: /^Aufgebot senden/ })).toBeEnabled()
    await divera.comes(SENT)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ description: expect.stringContaining('Musterweg 4') }))
  })

  it('is known to the window of the other page too', async () => {
    const divera = answer()
    const board = await open()
    press(/^Aufgebot senden/)
    board.unmount()
    await open()
    expect(screen.getByRole('button', { name: 'Wird gesendet …' })).toBeDisabled()
    await divera.fails(new NetworkError())
    expect(screen.getByText(NO_ANSWER)).toBeInTheDocument()
  })
})

describe('an alarm without an answer', () => {
  const unknown: Array<[string, Error]> = [
    ['Divera did not answer', new ApiError('Keine Antwort', 502, false, 'alerting_no_answer')],
    ['the server did not answer', new NetworkError()],
    ['a proxy gave up', new ApiError('Bad Gateway', 504)],
    ['the server broke down', new ApiError('Interner Serverfehler', 500)],
    ['a page came back that is not ours', new ApiError('Unbekannter Fehler', 200)],
    ['a proxy gave up on the request', new ApiError('Request Timeout', 408)],
  ]
  it.each(unknown)('never reads as «not sent»: %s', async (_, error) => {
    const divera = answer()
    await open()
    press(/^Aufgebot senden/)
    await divera.fails(error)
    expect(screen.getByText(NO_ANSWER)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Nochmals senden/ })).toBeEnabled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('says it in a toast that stays when the window is closed, and in the window when it is opened again', async () => {
    const divera = answer()
    const { rerender } = await open()
    press(/^Aufgebot senden/)
    rerender(dialog(null))
    await divera.fails(new NetworkError())
    expect(toast.warning).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ description: expect.stringContaining('Musterweg 4'), duration: Infinity }),
    )
    rerender(dialog(op))
    await act(async () => {})
    expect(screen.getByText(NO_ANSWER)).toBeInTheDocument()
  })

  it('takes the words away with the next send', async () => {
    const first = answer()
    await open()
    press(/^Aufgebot senden/)
    await first.fails(new NetworkError())
    answer()
    press(/^Nochmals senden/)
    expect(screen.queryByText(NO_ANSWER)).not.toBeInTheDocument()
  })

  it('keeps the words when the next send is refused: the first one is still open', async () => {
    const first = answer()
    await open()
    press(/^Aufgebot senden/)
    await first.fails(new NetworkError())
    const second = answer()
    press(/^Nochmals senden/)
    await second.fails(new ApiError('Ausalarmierung ist deaktiviert', 403, false, 'alerting_disabled'))
    expect(toast.error).toHaveBeenCalledOnce()
    expect(screen.getByText(NO_ANSWER)).toBeInTheDocument()
  })

  it('takes the words and the toast away once an alarm went out', async () => {
    const first = answer()
    const { rerender } = await open()
    press(/^Aufgebot senden/)
    rerender(dialog(null))
    await first.fails(new NetworkError())
    const { id } = toast.warning.mock.calls[0][1]
    rerender(dialog(op))
    await act(async () => {})
    const second = answer()
    press(/^Nochmals senden/)
    await second.comes(SENT)
    expect(screen.queryByText(NO_ANSWER)).not.toBeInTheDocument()
    expect(toast.dismiss).toHaveBeenCalledWith(id)
  })
})

it.each([
  new ApiError('Senden fehlgeschlagen: Titel fehlt', 502, false, 'alerting_send_failed'),
  new ApiError('Ausalarmierung ist deaktiviert', 403, false, 'alerting_disabled'),
  new ApiError('Zu viele Anfragen', 429),
])('says a refusal as one: $message', async (refusal) => {
  const divera = answer()
  await open()
  press(/^Aufgebot senden/)
  await divera.fails(refusal)
  expect(toast.error).toHaveBeenCalledWith('Aufgebot konnte nicht gesendet werden', { description: refusal.message })
  expect(screen.queryByText(NO_ANSWER)).not.toBeInTheDocument()
})

it('waits longer than the server tries, and shorter than our proxy', async () => {
  const { ALARM_TIMEOUT_MS, DiveraApi } = await import('@/lib/api/resources/divera')
  const server = readFileSync(resolve(process.cwd(), '../backend/app/services/divera_alarm.py'), 'utf8')
  const seconds = (name: string) => Number(new RegExp(`^${name} = ([\\d.]+)$`, 'm').exec(server)?.[1])
  const longest = seconds('FIRST_LOOK_SECONDS') + 3 * seconds('TRY_SECONDS') + 0.5 + 1 + 2 * seconds('LOOK_SECONDS')
  expect(longest).toBe(57.5)
  expect(ALARM_TIMEOUT_MS).toBeGreaterThanOrEqual((longest + 10) * 1000)
  expect(ALARM_TIMEOUT_MS).toBeLessThan(PROXY_TIMEOUT_MS)

  const limit = new AbortController().signal
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit)
  const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(SENT))
  await new DiveraApi().sendIncidentDiveraAlarm('op-4', { personnel_ids: ['p-1'] })
  expect(timeout).toHaveBeenCalledWith(ALARM_TIMEOUT_MS)
  expect(fetched.mock.calls[0][1]?.signal).toBe(limit)
  vi.restoreAllMocks()
})

describe('through KP Alarm', () => {
  const orders = () => api.sendIncidentDiveraAlarm.mock.calls.map(([, o]) => o)
  const BY_KP_ALARM: ApiDiveraAlarmResult = { ...SENT, provider: 'kp-alarm', mode: 'live', phones: 2 }

  it('says before the order that no phone rings in the trial run, and never «gesendet» after it', async () => {
    api.getAlarmTarget.mockResolvedValue({ ...KP_ALARM, mode: 'shadow' })
    const server = answer()
    await open()
    expect(screen.getByText(/Probebetrieb: Kein Telefon klingelt/)).toBeInTheDocument()
    press(/^Aufgebot senden/)
    await server.comes({ ...BY_KP_ALARM, mode: 'shadow', phones: 0 })
    expect(orders()[0]).toMatchObject({ expected_provider: 'kp-alarm', expected_mode: 'shadow' })
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/Kein Telefon klingelt/), expect.anything())
  })

  it('asks for the same order again without an answer, and says when it had gone out before', async () => {
    api.getAlarmTarget.mockResolvedValue(KP_ALARM)
    let server = answer()
    await open()
    press(/^Aufgebot senden/)
    await server.fails(new NetworkError('gone'))
    expect(screen.getByText(/Kein Telefon klingelt zweimal/)).toBeInTheDocument()
    server = answer()
    press(/^Nochmals senden/)
    await server.comes({ ...BY_KP_ALARM, repeated: true })
    expect(toast.warning).toHaveBeenLastCalledWith(expect.stringMatching(/ging schon hinaus, an 2 Telefone/), expect.anything())
    expect(orders()[1]).toEqual(orders()[0])
  })

  it('leaves alone whom the operator unticked while KP Alarm is still asked', async () => {
    let known = (_: typeof KP_ALARM) => {}
    api.getAlarmTarget.mockReturnValue(new Promise((done) => { known = done }))
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: /Muster Anna/ }))
    await act(async () => known(KP_ALARM))
    await settled()
    expect(screen.getByRole('button', { name: /^Aufgebot senden/ })).toBeEnabled()
    expect(screen.getByRole('checkbox', { name: /Muster Anna/ })).not.toBeChecked()
  })

  it.each([
    ['alerting_unanswered', /Vielleicht ging schon.*Über DIVERA klingelt es dann ein zweites Mal/],
    ['alerting_rang', /Vor Kurzem ging ein Aufgebot.*Über DIVERA klingelt es dann ein zweites Mal/],
  ])('sends through Divera what went out before only when the operator says so: %s', async (code, says) => {
    const server = answer()
    await open()
    press(/^Aufgebot senden/)
    await server.fails(new ApiError('klingelt zweimal', 409, false, code))
    expect(orders()).toHaveLength(1)
    expect(orders()[0].despite_earlier).toBe(false)
    expect(screen.getByText(says)).toBeInTheDocument()
    answer()
    press(/^Trotzdem über DIVERA senden/)
    expect(orders()[1].despite_earlier).toBe(true)
  })

  it('shows the present state when it is no longer as shown, and sends nothing by itself', async () => {
    api.getAlarmTarget.mockResolvedValueOnce(KP_ALARM).mockResolvedValue({ ...KP_ALARM, mode: 'off' })
    const server = answer()
    await open()
    press(/^Aufgebot senden/)
    await server.fails(new ApiError('anders', 409, false, 'alerting_changed'))
    await settled()
    expect(screen.getByText(/Alarmversand ist ausgeschaltet: Kein Telefon klingelt/)).toBeInTheDocument()
    expect(orders()).toHaveLength(1)
  })

  const DIVERA = { ...KP_ALARM, provider: 'divera', display_name: 'DIVERA 24/7' }

  it('keeps the warning for an order that perhaps went through KP Alarm when Divera takes over', async () => {
    api.getAlarmTarget.mockResolvedValueOnce(KP_ALARM).mockResolvedValue(DIVERA)
    let server = answer()
    await open()
    press(/^Aufgebot senden/)
    await server.fails(new NetworkError('gone'))
    server = answer()
    press(/^Nochmals senden/)
    await server.fails(new ApiError('anders', 409, false, 'alerting_changed'))
    await settled()
    expect(toast.warning).toHaveBeenLastCalledWith(expect.stringMatching(/Dieser Versuch hat nichts gesendet/), expect.anything())
    expect(screen.getByText(/Vielleicht ging schon.*über KP Alarm/)).toBeInTheDocument()
    expect(screen.queryByText(/zuerst in Divera nachsehen/)).not.toBeInTheDocument()
    answer()
    press(/^Trotzdem über DIVERA senden/)
    expect(orders()[2]).toMatchObject({ expected_provider: 'divera', despite_earlier: true })
  })

  it('sends only through the system that it names, so not while nobody says which one', async () => {
    api.getAlarmTarget.mockRejectedValueOnce(new NetworkError('gone')).mockResolvedValue(DIVERA)
    await open()
    press(/^Aufgebot senden/)
    expect(orders()).toHaveLength(0)
    expect(screen.getByText(/lässt es sich nicht senden/)).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(3_001) })
    answer()
    press(/^Aufgebot senden/)
    expect(orders()).toEqual([expect.objectContaining({ expected_provider: 'divera' })])
  })

  it('does not promise a single ring for an order that perhaps went through Divera', async () => {
    setAlarmProgress(op.id, { unanswered: 'divera' })
    api.getAlarmTarget.mockResolvedValue(KP_ALARM)
    await open()
    expect(screen.getByText(/zuerst in Divera nachsehen/)).toBeInTheDocument()
    expect(screen.queryByText(/klingelt zweimal/)).not.toBeInTheDocument()
  })

  it('names those without a phone', async () => {
    api.getAlarmTarget.mockResolvedValue(KP_ALARM)
    const server = answer()
    await open()
    press(/^Aufgebot senden/)
    await server.comes({ ...BY_KP_ALARM, without_phone: 1 })
    expect(toast.warning).toHaveBeenCalledWith('Aufgebot geht an 2 Telefone', expect.objectContaining({ description: '1 ohne Telefon' }))
  })
})
