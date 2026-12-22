import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { JournalText } from '@/components/journal/journal-text'

describe('JournalText', () => {
  // Mock pick 23 A: the Verlauf names the old and the new address of a correction.
  it('says a correction to KP Front with the old and the new address', () => {
    renderWithIntl(
      <JournalText
        entry={{ kind: 'incident', data: { action: 'kp_front_handoff', correction_from: 'Hauptstrasse 10', correction_to: 'Hauptstrasse 12' } }}
        text={null}
      />,
    )
    expect(screen.getByText('Korrektur an KP Front gesendet, nicht bestätigt: Hauptstrasse 10 → Hauptstrasse 12')).toBeInTheDocument()
  })
})
