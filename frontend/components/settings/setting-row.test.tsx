import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'

import { SettingRow } from '@/components/settings/setting-row'
import { DetailField } from '@/components/kanban/detail-field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { setViewportWidth } from '@/test-utils/viewport'

/**
 * Owner rule (02.10.2026): on the phone a label sits ABOVE its field. `SettingRow` and
 * `DetailField` decide that themselves (`useStackedFields`, < 768px); the callers pass nothing.
 */

const row = () => document.querySelector<HTMLElement>('[data-slot="setting-row"]')!
const control = () => row().querySelector<HTMLElement>('[data-slot="setting-control"]')!

function GeneralRow() {
  return (
    <SettingRow label="Einsatzgebiet (Ort)" htmlFor="area" hint="Haupteinsatzgebiet für vereinfachte Adressanzeige">
      <Input id="area" defaultValue="Oberwil, BL" />
    </SettingRow>
  )
}

describe('SettingRow on the phone', () => {
  it('stacks label → hint → full-width control at 390px', () => {
    setViewportWidth(390)
    renderWithIntl(<GeneralRow />)
    expect(row()).toHaveAttribute('data-stacked')
    // DOM order is reading order: label, hint, then the control
    const label = screen.getByText('Einsatzgebiet (Ort)')
    const hint = screen.getByText(/Haupteinsatzgebiet/)
    const input = screen.getByLabelText('Einsatzgebiet (Ort)')
    expect(label.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(hint.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps a switch beside its label (the phone settings norm)', () => {
    setViewportWidth(390)
    renderWithIntl(
      <SettingRow label="Ton bei neuen Einsätzen" htmlFor="sound">
        <Switch id="sound" />
      </SettingRow>,
    )
    // The row turns back into a line through CSS `:has(… [data-slot=switch])`, which jsdom
    // cannot apply: what can break here is the hook that rule keys on.
    expect(row()).toHaveAttribute('data-stacked')
    expect(control().querySelector('[data-slot="switch"]')).toBe(screen.getByRole('switch'))
  })

  it('keeps the side-by-side row on desktop', () => {
    setViewportWidth(1440)
    renderWithIntl(<GeneralRow />)
    expect(row()).not.toHaveAttribute('data-stacked')
  })
})

describe('DetailField on the phone', () => {
  it('puts the label above the control without the caller asking', () => {
    setViewportWidth(390)
    renderWithIntl(
      <DetailField label="Name" htmlFor="name">
        <Input id="name" />
      </DetailField>,
    )
    const label = screen.getByText('Name', { selector: 'label' })
    expect(label.closest('[data-stacked]')).not.toBeNull()
    expect(label.nextElementSibling).toContainElement(screen.getByLabelText('Name'))
  })

  it('keeps the label beside the control on desktop, and an explicit `stacked` wins', () => {
    setViewportWidth(1440)
    const { unmount } = renderWithIntl(
      <DetailField label="Name" htmlFor="name">
        <Input id="name" />
      </DetailField>,
    )
    expect(screen.getByText('Name', { selector: 'label' }).closest('[data-stacked]')).toBeNull()
    unmount()
    renderWithIntl(
      <DetailField label="Name" htmlFor="name" stacked>
        <Input id="name" />
      </DetailField>,
    )
    expect(screen.getByText('Name', { selector: 'label' }).closest('[data-stacked]')).not.toBeNull()
  })
})
