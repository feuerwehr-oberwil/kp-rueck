import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import { renderWithIntl } from '@/test-utils/render-with-intl'

import { RetryNotice } from './retry-notice'

it('holds the retry in the box, and takes no second tap while it runs', async () => {
  let settle = () => {}
  const onRetry = vi.fn(() => new Promise<void>((resolve) => { settle = resolve }))
  renderWithIntl(<RetryNotice title="Fahrer nicht geladen" onRetry={onRetry} />)

  const box = screen.getByRole('alert')
  const button = screen.getByRole('button', { name: 'Erneut versuchen' })
  expect(box).toContainElement(button)
  expect(box).toHaveTextContent('Fahrer nicht geladen')

  await userEvent.click(button)
  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')
  await userEvent.click(button)
  expect(onRetry).toHaveBeenCalledTimes(1)

  await act(async () => settle())
  expect(button).toBeEnabled()
})
