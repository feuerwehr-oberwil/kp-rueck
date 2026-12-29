import { createElement, type ReactNode } from 'react'
import { renderHook } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { describe, expect, it } from 'vitest'

import { AUDIT_ACTION_TYPES, AUDIT_RESOURCE_TYPES, auditUser, useAuditWords } from './use-audit-log'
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
