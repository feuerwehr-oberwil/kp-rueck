import { describe, expect, it, vi } from 'vitest'
import { keepPhoto, keptPhotos, sendOnce } from '@/lib/waiting-photos'

describe('sendOnce', () => {
  it('a form opened again joins the upload the closed one started', async () => {
    let answer!: (filename: string) => void
    const first = vi.fn(() => new Promise<string>(resolve => { answer = resolve }))
    const second = vi.fn(async () => 'second.jpg')
    const both = [sendOnce('id-1', first), sendOnce('id-1', second)]
    await vi.waitFor(() => expect(first).toHaveBeenCalledOnce())
    answer('a.jpg')

    expect(await Promise.all(both)).toEqual(['a.jpg', 'a.jpg'])
    expect(second).not.toHaveBeenCalled()
  })

  it('a failed upload can be sent again', async () => {
    const send = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('a.jpg')
    await expect(sendOnce('id-2', send)).rejects.toThrow('offline')
    expect(await sendOnce('id-2', send)).toBe('a.jpg')
  })
})

// jsdom has no IndexedDB, like a browser that blocks it.
describe('a device without a storage', () => {
  it('says so and never throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const photo = { id: 'id-3', scope: 'reko/i-1@p-1', name: 'a.png', file: new File(['x'], 'a.png') }
    expect(await keepPhoto(photo)).toBe(false)
    expect(await keptPhotos('reko/i-1@p-1')).toEqual([])
  })
})
