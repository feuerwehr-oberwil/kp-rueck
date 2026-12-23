import { expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Truck } from 'lucide-react'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { ToolbarToggle } from '@/components/board/board-footer'

it('a footer tool opens once by mouse, Enter, Space and a screen reader’s click – never by a right-click', async () => {
  const onActivate = vi.fn()
  renderWithIntl(<ToolbarToggle icon={Truck} label="Fahrzeuge" active={false} onActivate={onActivate} />)
  const button = screen.getByRole('button', { name: 'Fahrzeuge' })

  await userEvent.click(button)
  expect(onActivate).toHaveBeenCalledTimes(1)
  button.focus()
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard(' ')
  expect(onActivate).toHaveBeenCalledTimes(3)
  fireEvent.click(button, { detail: 0 })
  expect(onActivate).toHaveBeenCalledTimes(4)
  await userEvent.pointer({ keys: '[MouseRight]', target: button })
  expect(onActivate).toHaveBeenCalledTimes(4)
})
