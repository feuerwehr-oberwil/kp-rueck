import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const mocks = vi.hoisted(() => ({
  getDeployment: vi.fn(),
}))

vi.mock('@/lib/api-client', () => ({
  apiClient: { getDeployment: mocks.getDeployment },
}))

import { DeploymentBanner } from '@/components/deployment-banner'

beforeEach(() => {
  mocks.getDeployment.mockReset()
  localStorage.clear()
})

describe('DeploymentBanner', () => {
  it('names a staging deployment permanently, with no way to dismiss it', async () => {
    mocks.getDeployment.mockResolvedValue({
      role: 'staging',
      label: 'Staging – Übungssystem',
      blocked_domains: ['alerting'],
    })

    renderWithIntl(<DeploymentBanner />)

    const band = await screen.findByRole('note', { name: /Staging – Übungssystem/ })
    expect(band).toHaveTextContent('Staging – Übungssystem')
    // Nothing to click away: a band that can be dismissed is a band somebody dismisses.
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('renders nothing on an ordinary production deployment', async () => {
    mocks.getDeployment.mockResolvedValue({ role: 'production', label: null, blocked_domains: [] })

    const { container } = renderWithIntl(<DeploymentBanner />)

    await waitFor(() => expect(mocks.getDeployment).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('keeps its room from the last visit until the answer is in, without the claim', async () => {
    localStorage.setItem('kp-deployment-band', '"Staging – Übungssystem"')
    let answer!: (value: unknown) => void
    mocks.getDeployment.mockReturnValue(new Promise((resolve) => { answer = resolve }))

    const { container } = renderWithIntl(<DeploymentBanner />)
    expect(container.querySelector('[data-deployment-band]')).toHaveClass('invisible')

    answer({ role: 'production', label: null, blocked_domains: [] })
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it('keeps that room when the request fails: no claim, and no jump', async () => {
    localStorage.setItem('kp-deployment-band', '"Staging – Übungssystem"')
    let answer!: (value: unknown) => void
    mocks.getDeployment.mockReturnValue(new Promise((resolve) => { answer = resolve }))

    const { container } = renderWithIntl(<DeploymentBanner />)
    // the query hands its result on in a later task: wait past it, or this passes before the answer
    await act(async () => { answer(null); await new Promise((r) => setTimeout(r, 50)) })

    expect(container.querySelector('[data-deployment-band]')).toHaveClass('invisible')
  })

  it('stays silent when the backend cannot be reached', async () => {
    mocks.getDeployment.mockResolvedValue(null)

    const { container } = renderWithIntl(<DeploymentBanner />)

    await waitFor(() => expect(mocks.getDeployment).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
})
