import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { type Choice, ChoiceDiagram, ChoiceDialog } from '@/components/ui/choice-dialog'

const choice = (shortcut: string, label: string): Choice => ({
  shortcut,
  label,
  icon: null,
  diagram: null,
  consequence: `${label} – Folge`,
  onSelect: vi.fn(),
})

describe('ChoiceDialog', () => {
  // `disabled` buttons dropped the focus out of the dialog: after a failed answer no key worked.
  it('keeps the focus while an answer runs, and takes the next key after it failed', async () => {
    let fail = () => {}
    const move = { ...choice('v', 'Jetzt verschieben'), onSelect: () => new Promise<void>((_, reject) => { fail = () => reject(new Error('offline')) }) }
    const plan = choice('d', 'Danach vormerken')
    const onCancel = vi.fn()
    const onWindow = vi.fn()
    window.addEventListener('keydown', onWindow)
    renderWithIntl(<ChoiceDialog title="Doppelbelegung" description="…" choices={[move, plan]} onCancel={onCancel} />)
    const cancel = screen.getByRole('button', { name: 'Abbrechen' })

    await userEvent.keyboard('v')
    expect(cancel).toHaveAttribute('aria-disabled', 'true')
    await userEvent.keyboard('d0{Enter}')
    expect(cancel).toHaveFocus()
    expect(plan.onSelect).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(onWindow).not.toHaveBeenCalled()

    fail()
    await waitFor(() => expect(cancel).toHaveAttribute('aria-disabled', 'false'))
    await userEvent.keyboard('d')
    expect(plan.onSelect).toHaveBeenCalledOnce()
    window.removeEventListener('keydown', onWindow)
  })

  // Sol review E round 3: on a short screen the stacked cards pushed Abbrechen off-screen. The
  // height cap and the scroll itself are geometry jsdom cannot measure; the structure it can.
  it('scrolls only the cards: title and Abbrechen stay outside the scroller', () => {
    renderWithIntl(
      <ChoiceDialog
        title="Doppelbelegung"
        description="TLF ist schon gebunden."
        choices={[choice('v', 'Jetzt verschieben'), choice('d', 'Danach vormerken')]}
        onCancel={vi.fn()}
      />,
    )

    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveClass('modal-h-tall')
    // Sign-off 24.11.2026: at M a mini card cut «2 · Mühlemattstra…» – the question is C (832).
    expect(dialog).toHaveAttribute('data-size', 'choice')
    const cards = dialog.querySelector('[data-slot="choice-cards"]')
    expect(cards).toHaveClass('overflow-y-auto', 'min-h-0')
    expect(cards).toContainElement(screen.getByRole('button', { name: 'Jetzt verschieben' }))
    expect(cards).not.toContainElement(screen.getByRole('button', { name: 'Abbrechen' }))
    expect(cards).not.toContainElement(screen.getByText('Doppelbelegung'))
  })

  // Sign-off 24.11.2026: the outline Cancel's `dark:bg-input/30` survived under the ink class –
  // dark text on a dark fill. Abbrechen is the plain ink button in both themes.
  it('draws Abbrechen as the ink main button, without the outline variant\'s dark fill', () => {
    renderWithIntl(
      <ChoiceDialog
        title="Doppelbelegung"
        description="TLF ist schon gebunden."
        choices={[choice('v', 'Jetzt verschieben'), choice('d', 'Danach vormerken')]}
        onCancel={vi.fn()}
      />,
    )

    const cancel = screen.getByRole('button', { name: /Abbrechen/ })
    expect(cancel).toHaveClass('bg-action', 'text-action-foreground')
    expect(cancel.className).not.toMatch(/dark:bg-input/)
  })

  // Manuel, round 19 (27.11.2026): «Abbrechen Enter» read as two words – the cap is the key symbol.
  it('marks Abbrechen with the ↵ cap, not the word Enter', () => {
    renderWithIntl(
      <ChoiceDialog
        title="Doppelbelegung"
        description="TLF ist schon gebunden."
        choices={[choice('v', 'Jetzt verschieben'), choice('d', 'Danach vormerken')]}
        onCancel={vi.fn()}
      />,
    )

    const cancel = screen.getByRole('button', { name: 'Abbrechen' })
    expect(cancel).toHaveAttribute('aria-keyshortcuts', 'Enter')
    expect(cancel.querySelector('kbd [aria-hidden]')?.textContent).toBe('↵')
  })
})

describe('ChoiceDiagram', () => {
  // Sign-off 24.11.2026: «Hoffmann Li…», «1 · Langegasse …» – a mini card's words take up to
  // two lines before they clamp.
  it('lets names and addresses take two lines instead of cutting them to one', () => {
    renderWithIntl(
      <ChoiceDiagram
        from={[{ id: 'a', title: '1 · Langegasse 28', chips: [{ label: 'Hoffmann Lisa', tone: 'plain' }] }]}
        to={{ id: 'b', title: '2 · Mühlemattstrasse 12', chips: [{ label: 'Hoffmann Lisa', tone: 'danach' }] }}
        link="next"
      />,
    )

    for (const el of [screen.getByText('1 · Langegasse 28'), ...screen.getAllByText('Hoffmann Lisa')]) {
      expect(el).toHaveClass('line-clamp-2')
      expect(el).not.toHaveClass('truncate')
    }
  })
})
