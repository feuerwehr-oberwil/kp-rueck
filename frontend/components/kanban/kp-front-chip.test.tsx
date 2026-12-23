import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { makeOperation } from '@/test-utils/operation-fixtures'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { ApiError, type ApiKpFrontPreview } from '@/lib/api/types'
import type { Operation } from '@/lib/contexts/operations-context'
import { noteFieldEdit, resetFieldSaveForTests } from '@/lib/field-save'
import { intlLocaleFor } from '@/lib/date-locale'
import { formatTime } from '@/lib/format-time'

const { api, refresh } = vi.hoisted(() => ({
  api: { getKpFrontPreview: vi.fn(), markKpFrontRadio: vi.fn(), clearKpFrontRadio: vi.fn() },
  refresh: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({ apiClient: api }))
vi.mock('@/lib/contexts/operations-context', () => ({ useOperations: () => ({ refreshOperations: refresh }) }))

import { KpFrontChip, KpFrontRadioPopover } from '@/components/kanban/kp-front-chip'

const HANDED = new Date('2026-12-23T01:30:00Z')
const READ = new Date('2026-12-23T01:41:00Z')
const at = (date: Date) => formatTime(date, intlLocaleFor('de'))

const card = (status: Operation['kpFrontStatus'], more: Partial<Operation> = {}) =>
  makeOperation({ id: 'op-14', kpFrontHandoffAt: HANDED, kpFrontStatus: status, ...more })

const alarm: ApiKpFrontPreview['alarm'] = {
  source: 'kp-rueck',
  source_id: 'op-14',
  title: 'Hauptstrasse 12, 4104 Oberwil',
  text: 'Wasser im Keller\n\nÜbergeben von KP Rück · Einsatz 14',
  address: 'Hauptstrasse 12, 4104 Oberwil',
  lat: 47.51231,
  lng: 7.55871,
  type: 'Elementarereignis',
  priority: 'HIGH',
  started_at: '2026-12-23T01:20:00Z',
  number: '14',
  upstream_source: null,
  upstream_id: null,
}
const preview = (meldung: string, fingerprint: string): ApiKpFrontPreview => ({
  fingerprint,
  meldung,
  alarm,
  previous: { ...alarm, address: 'Hauptstrasse 10, 4104 Oberwil' },
  read_also: ['priority'],
  sent: 'changed',
  handed_at: HANDED.toISOString(),
  correction: true,
  source_priority: 'high',
  alarm_time_known: true,
})

/** The chip and its popover as the card mounts them. */
function Card({ operation }: { operation: Operation }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div>
          <KpFrontChip operation={operation} onOpen={() => setOpen(true)} expanded={open} />
        </div>
      </PopoverAnchor>
      {open && <KpFrontRadioPopover operation={operation} onDone={() => setOpen(false)} />}
    </Popover>
  )
}

beforeEach(() => {
  resetFieldSaveForTests()
  vi.resetAllMocks()
})

describe('«per Funk abgeglichen» (owner pick 6A, 23.12.2026)', () => {
  it('shows what to read out, what else KP Front may not have, and confirms that version', async () => {
    api.getKpFrontPreview.mockResolvedValue(preview('Wasser im Keller', 'fp-1'))
    api.markKpFrontRadio.mockResolvedValue({})
    const user = userEvent.setup()
    renderWithIntl(<Card operation={card('changed')} />)
    await user.click(screen.getByRole('button', { name: `an KP Front ${at(HANDED)} · seither geändert` }))

    expect(await screen.findByText('Hauptstrasse 12, 4104 Oberwil')).toBeInTheDocument()
    expect(screen.getByText('47.51231, 7.55871')).toBeInTheDocument()
    // The Meldung alone, without the reference the payload carries.
    expect(screen.getByText('Wasser im Keller')).toBeInTheDocument()
    expect(screen.getByText('Hoch')).toBeInTheDocument()
    expect(screen.queryByText('Elementarereignis')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Per Funk abgeglichen' }))
    expect(api.markKpFrontRadio).toHaveBeenCalledWith('op-14', 'fp-1')
    await waitFor(() => expect(screen.queryByText('Mit KP Front abgleichen')).toBeNull())
    expect(refresh).toHaveBeenCalled()
  })

  it('reads the new version when the card changed while it was read out', async () => {
    api.getKpFrontPreview
      .mockResolvedValueOnce(preview('Wasser im Keller', 'fp-1'))
      .mockResolvedValue(preview('Wasser steigt', 'fp-2'))
    api.markKpFrontRadio.mockRejectedValueOnce(
      new ApiError('Der Einsatz wurde inzwischen geändert – die neue Fassung am Funk vorlesen.', 409, true, 'kp_front_changed'),
    )
    api.markKpFrontRadio.mockResolvedValue({})
    const user = userEvent.setup()
    renderWithIntl(<Card operation={card('unconfirmed')} />)
    await user.click(screen.getByRole('button', { name: /gesendet, nicht bestätigt/ }))
    await screen.findByText('Wasser im Keller')
    await user.click(screen.getByRole('button', { name: 'Per Funk abgeglichen' }))

    expect(await screen.findByText(/die neue Fassung am Funk vorlesen/)).toBeInTheDocument()
    await screen.findByText('Wasser steigt')
    await user.click(screen.getByRole('button', { name: 'Per Funk abgeglichen' }))
    expect(api.markKpFrontRadio).toHaveBeenLastCalledWith('op-14', 'fp-2')
  })

  it('shows no rows from an earlier opening while it reads the current version', async () => {
    let arrive = (_: ApiKpFrontPreview) => {}
    api.getKpFrontPreview
      .mockResolvedValueOnce(preview('Wasser im Keller', 'fp-1'))
      .mockReturnValue(new Promise<ApiKpFrontPreview>((resolve) => (arrive = resolve)))
    api.markKpFrontRadio.mockResolvedValue({})
    const user = userEvent.setup()
    renderWithIntl(<Card operation={card('changed')} />)
    const chip = screen.getByRole('button', { name: /seither geändert/ })
    await user.click(chip)
    await screen.findByText('Wasser im Keller')
    await user.click(screen.getByRole('button', { name: 'Schliessen' }))
    await user.click(chip)

    expect(screen.getByRole('button', { name: 'Per Funk abgeglichen' })).toBeDisabled()
    expect(screen.queryByText('Wasser im Keller')).toBeNull()
    await act(async () => arrive(preview('Wasser steigt', 'fp-2')))
    expect(await screen.findByText('Wasser steigt')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Per Funk abgeglichen' }))
    expect(api.markKpFrontRadio).toHaveBeenCalledWith('op-14', 'fp-2')
  })

  it('waits for a Meldung typed here that the server does not have yet', async () => {
    const user = userEvent.setup()
    renderWithIntl(<Card operation={card('changed', { notes: 'Wasser im Keller' })} />)
    act(() => noteFieldEdit('op-14', 'notes', 'Wasser steigt', 'Wasser im Keller'))
    await user.click(screen.getByRole('button'))
    expect(screen.getByRole('button', { name: 'Per Funk abgeglichen' })).toBeDisabled()
    expect(api.getKpFrontPreview).not.toHaveBeenCalled()
  })

  it('says that there are no coordinates, for a pin KP Front may still show', async () => {
    const shown = preview('Wasser im Keller', 'fp-1')
    api.getKpFrontPreview.mockResolvedValue({ ...shown, alarm: { ...shown.alarm, lat: null, lng: null } })
    const user = userEvent.setup()
    renderWithIntl(<Card operation={card('changed')} />)
    await user.click(screen.getByRole('button'))
    expect((await screen.findByText('Koordinaten')).nextElementSibling).toHaveTextContent('keine')
  })

  it('is grey with the time once aligned, and takes it back', async () => {
    api.clearKpFrontRadio.mockResolvedValue({})
    const user = userEvent.setup()
    renderWithIntl(<Card operation={card('radio', { kpFrontRadioAt: READ })} />)
    const chip = screen.getByRole('button', { name: `an KP Front ${at(HANDED)} · per Funk ${at(READ)}` })
    expect(chip).not.toHaveClass('text-warning-foreground')
    await user.click(chip)
    expect(screen.getByText(`Per Funk abgeglichen um ${at(READ)}`)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Schliessen' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Zurücknehmen' }))
    expect(api.clearKpFrontRadio).toHaveBeenCalledWith('op-14')
  })

  it('is no button when there is nothing to say by radio, or for a viewer', () => {
    renderWithIntl(<Card operation={card('same')} />)
    renderWithIntl(<KpFrontChip operation={card('changed')} expanded={false} />)
    expect(screen.getByText(`an KP Front ${at(HANDED)}`)).toBeInTheDocument()
    expect(screen.getByText(/seither geändert/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
