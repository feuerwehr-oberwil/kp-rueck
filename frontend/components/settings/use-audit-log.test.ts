import { createElement, type ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { describe, expect, it, vi } from 'vitest'

import { AUDIT_ACTION_TYPES, AUDIT_RESOURCE_TYPES, auditUser, useAuditLog, useAuditWords } from './use-audit-log'
import { apiClient, type ApiAuditLog } from '@/lib/api-client'
import de from '@/messages/de.json'
import fr from '@/messages/fr.json'

describe('the words of the audit log', () => {
  it.each([['de', de], ['fr', fr]])('has one for every filter value in %s, and shows an unknown value as it is', (locale, messages) => {
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(NextIntlClientProvider, { locale, messages, timeZone: 'Europe/Zurich', children })
    const { result } = renderHook(() => useAuditWords(), { wrapper })
    expect(AUDIT_ACTION_TYPES.filter((a) => result.current.action(a) === a)).toEqual([])
    expect(AUDIT_RESOURCE_TYPES.filter((r) => !(r in messages.settings.page.audit.resources))).toEqual([])
    expect(result.current.action('brand_new_action')).toBe('brand_new_action')
  })

  it('names the user, falls back to the short id, and has nobody for the system', () => {
    const user_id = '12345678-aaaa-bbbb-cccc-000000000000'
    expect(auditUser({ user_id, user_name: 'Muster Anna' })).toBe('Muster Anna')
    expect(auditUser({ user_id, user_name: null })).toBe('12345678…')
    expect(auditUser({ user_id: null, user_name: null })).toBeNull()
  })
})

it('a late answer for the filter before leaves the failure of the one on show', async () => {
  let late = (_: ApiAuditLog[]) => {}
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(apiClient, 'getAuditLogs')
    .mockImplementationOnce(() => new Promise((resolve) => { late = resolve }))
    .mockRejectedValueOnce(new Error('502'))
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(NextIntlClientProvider, { locale: 'de', messages: de, timeZone: 'Europe/Zurich', children })
  const { result } = renderHook(() => useAuditLog({ activeSection: 'audit', isAdmin: true, events: [] }), { wrapper })
  act(() => result.current.setAuditActionFilter('delete'))
  await waitFor(() => expect(result.current.auditError).toBe('502'))

  await act(async () => late([{ id: 'old' } as unknown as ApiAuditLog]))
  expect(result.current.auditError).toBe('502')
  expect(result.current.auditEntries).toEqual([])
})
