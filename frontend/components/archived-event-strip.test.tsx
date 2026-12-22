import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'

import { renderWithIntl } from '@/test-utils/render-with-intl'
import { ArchivedEventStrip } from './archived-event-strip'

describe('ArchivedEventStrip', () => {
  it('says when and who, and leads to the current Ereignis', () => {
    const at = new Date()
    at.setHours(4, 12, 0, 0)
    renderWithIntl(<ArchivedEventStrip archivedAt={at} archivedBy="Meier Hans" chooseHref="/events" />)

    expect(screen.getByRole('status')).toHaveTextContent('Ereignis archiviert · Stand 04:12')
    expect(screen.getByText(/Meier Hans hat archiviert – hier kommt nichts Neues mehr dazu/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Aktuelles Ereignis wählen' })).toHaveAttribute('href', '/events')
  })

  it('names nobody when the name is not known (a signed-in viewer)', () => {
    renderWithIntl(<ArchivedEventStrip archivedAt={new Date()} archivedBy={null} />)

    expect(screen.getByText(/^Hier kommt nichts Neues mehr dazu/)).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('is the title alone on a share link', () => {
    const at = new Date()
    at.setHours(4, 12, 0, 0)
    renderWithIntl(<ArchivedEventStrip archivedAt={at} firstLineOnly />)

    expect(screen.getByRole('status')).toHaveTextContent(/^Ereignis archiviert · Stand 04:12$/)
  })
})
