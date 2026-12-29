import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/env', () => ({
  getApiUrl: () => 'http://test-backend',
}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }),
}))

import { apiClient, FeldUnlockError } from '@/lib/api-client'
import { ApiError } from './types'
import { errorCodeOf, messageForErrorCode } from './error-codes'
import { setTestLanguage } from '@/test-utils/page-language'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('messageForErrorCode', () => {
  const body = { detail: 'Bitte den Code neu eingeben.', code: 'feld_code_reenter' }

  it('says a known code in the page’s language', () => {
    expect(messageForErrorCode(body)).toBe('Bitte den Code neu eingeben.')
    setTestLanguage('fr')
    expect(messageForErrorCode(body)).toBe('Saisis à nouveau le code.')
  })

  it('fills the numbers a sentence needs from `params`', () => {
    setTestLanguage('fr')
    expect(messageForErrorCode({ detail: 'File too large…', code: 'photo_too_large', params: { max_mb: 10 } })).toBe(
      'Fichier trop volumineux – 10 Mo au maximum.',
    )
  })

  it('knows nothing about a code from a newer backend, a plain detail or junk — the caller keeps `detail`', () => {
    expect(messageForErrorCode({ detail: 'Neu', code: 'feld_from_the_future' })).toBeNull()
    expect(messageForErrorCode({ detail: 'Einsatz nicht gefunden' })).toBeNull()
    expect(messageForErrorCode({ code: 'errors.api.title' })).toBeNull()
    expect(messageForErrorCode(null)).toBeNull()
    expect(errorCodeOf({ code: 'x' })).toBe('x')
  })

  it('Italian (an empty overlay) gets the German sentence, not a key path', () => {
    setTestLanguage('it')
    expect(messageForErrorCode(body)).toBe('Bitte den Code neu eingeben.')
  })
})

describe('a /feld request that fails with a code', () => {
  const answer = (body: object, status: number) =>
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
      ),
    )

  it('rejects with the sentence in the crew’s language and the code on the ApiError', async () => {
    setTestLanguage('fr')
    answer({ detail: 'Diese Einsatzstelle ist dir nicht zugeteilt.', code: 'feld_incident_not_assigned' }, 403)

    const error = await apiClient.feldReportArrived('incident', 'person', 'token').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).message).toBe('Cette place sinistrée ne t’est pas attribuée.')
    expect((error as ApiError).code).toBe('feld_incident_not_assigned')
    expect((error as ApiError).status).toBe(403)
  })

  it('keeps the German detail when the code is unknown to this build', async () => {
    setTestLanguage('fr')
    answer({ detail: 'Etwas Neues ging schief.', code: 'feld_from_the_future' }, 403)

    const error = await apiClient.feldReportArrived('incident', 'person', 'token').catch((e: unknown) => e)

    expect((error as ApiError).message).toBe('Etwas Neues ging schief.')
  })
})

describe('unlockFeld reads the code of a refused door', () => {
  const answer = (body: object, status: number) =>
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
      ),
    )
  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (e: unknown) => (e as FeldUnlockError).failure,
    )

  it('feld_reopen_qr: scan the QR again — no code can open this', async () => {
    answer({ detail: 'Bitte den QR-Code erneut öffnen', code: 'feld_reopen_qr' }, 403)
    expect(await failure(apiClient.unlockFeld('device-token', '1234'))).toEqual({ kind: 'reopen' })
  })

  it('feld_event_ended: the access ended with the archiving, and the sentence says whom to call', async () => {
    answer({ detail: 'x', code: 'feld_event_ended', params: { station: 'Feuerwehr Muster' } }, 410)
    expect(await failure(apiClient.unlockFeld('link-token', '1234'))).toEqual({
      kind: 'ended', reason: expect.stringContaining('Kommando an (Feuerwehr Muster)'),
    })
  })

  it('a wrong code stays «wrong», with the attempts left', async () => {
    answer({ detail: { error: 'wrong_code', attempts_left: 3, message: 'Falscher Code' } }, 403)
    expect(await failure(apiClient.unlockFeld('link-token', '1234'))).toEqual({ kind: 'wrong', attemptsLeft: 3 })
  })

  it('event_locked: the whole Ereignis is shut to new phones, not just this one', async () => {
    answer({ detail: { error: 'event_locked', retry_after: 1800, message: 'Zu viele Fehlversuche' } }, 429)
    expect(await failure(apiClient.unlockFeld('link-token', '1234'))).toEqual({
      kind: 'locked', retryAfterSeconds: 1800, wholeEvent: true,
    })
  })
})
