import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { WaitingPhoto } from '@/lib/waiting-photos'
import { useKeptPhotos } from './use-kept-photos'

const { keptPhotos } = vi.hoisted(() => ({ keptPhotos: vi.fn<(scope: string) => Promise<WaitingPhoto[]>>() }))
vi.mock('@/lib/waiting-photos', () => ({ keptPhotos }))

const photo = (id: string): WaitingPhoto => ({ id, name: `${id}.jpg`, file: new File(['x'], `${id}.jpg`) })

describe('useKeptPhotos', () => {
  const onFound = vi.fn()
  beforeEach(() => {
    onFound.mockReset()
    keptPhotos.mockReset()
  })

  it('drops the photos of a scope that was left while they were read', async () => {
    const answers = new Map<string, (photos: WaitingPhoto[]) => void>()
    keptPhotos.mockImplementation(scope => new Promise(resolve => answers.set(scope, resolve)))
    const { rerender } = renderHook(({ scope }) => useKeptPhotos(scope, false, onFound), {
      initialProps: { scope: 'feld/i-1@p-1' },
    })
    rerender({ scope: 'feld/i-1@p-2' })
    await act(async () => {
      answers.get('feld/i-1@p-2')?.([photo('b')])
      answers.get('feld/i-1@p-1')?.([photo('a')])
    })

    expect(onFound).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ id: 'b' })])
  })

  it('reads only once the form can send', async () => {
    keptPhotos.mockResolvedValue([photo('a')])
    const { rerender } = renderHook(({ disabled }) => useKeptPhotos('feld/i-1@p-1', disabled, onFound), {
      initialProps: { disabled: true },
    })
    expect(keptPhotos).not.toHaveBeenCalled()
    await act(async () => rerender({ disabled: false }))

    expect(onFound).toHaveBeenCalledOnce()
  })
})
