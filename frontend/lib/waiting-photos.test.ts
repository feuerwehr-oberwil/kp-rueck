import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Just enough IndexedDB for `lib/waiting-photos.ts` (jsdom has none; the real one is proven in
 *  tests/e2e/23-feld/waiting-photos.spec.ts). `works` false: every request is refused. */
const device = { photos: new Map<string, { id: string; scope: string; savedAt: number }>(), works: true }

function answer<T>(result: () => T, transaction?: { oncomplete?: () => void }) {
  const request: { result?: T; onsuccess?: () => void } = {}
  queueMicrotask(() => {
    request.result = result()
    request.onsuccess?.()
    transaction?.oncomplete?.()
  })
  return request
}

const fakeIndexedDB = {
  open: () => {
    if (!device.works) throw new Error('blocked')
    return answer(() => ({
      transaction: () => {
        if (!device.works) throw new Error('blocked')
        const transaction = {
          oncomplete: undefined as (() => void) | undefined,
          objectStore: () => ({
            put: (photo: { id: string; scope: string; savedAt: number }) => answer(() => device.photos.set(photo.id, photo), transaction),
            delete: (id: string) => answer(() => device.photos.delete(id), transaction),
            count: (id: string) => answer(() => Number(device.photos.has(id)), transaction),
            index: () => ({
              openCursor: () => answer(() => null),
              getAll: (scope: string) => answer(() => [...device.photos.values()].filter(photo => photo.scope === scope), transaction),
            }),
          }),
        }
        return transaction
      },
    }))
  },
}

let lib: typeof import('@/lib/waiting-photos')
const photo = (id: string) => ({ id, scope: 'reko/i-1@p-1', name: 'a.png', file: new File(['x'], 'a.png') })

beforeEach(async () => {
  device.photos.clear()
  device.works = true
  vi.stubGlobal('indexedDB', fakeIndexedDB)
  vi.stubGlobal('IDBKeyRange', { upperBound: () => null })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.resetModules()
  lib = await import('@/lib/waiting-photos')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('sendOnce', () => {
  it('a form opened again joins the upload the closed one started', async () => {
    let answerUpload!: (filename: string) => void
    const first = vi.fn(() => new Promise<string>(resolve => { answerUpload = resolve }))
    const second = vi.fn(async () => 'second.jpg')
    const both = [lib.sendOnce('id-1', first, false), lib.sendOnce('id-1', second, false)]
    await vi.waitFor(() => expect(first).toHaveBeenCalledOnce())
    answerUpload('a.jpg')

    expect(await Promise.all(both)).toEqual(['a.jpg', 'a.jpg'])
    expect(second).not.toHaveBeenCalled()
  })

  it('a form that read the photo just before it arrived still gets its filename', async () => {
    await lib.keepPhoto(photo('id-1'))
    await lib.sendOnce('id-1', async () => 'a.jpg', true)
    const again = vi.fn(async () => 'second.jpg')

    expect(await lib.sendOnce('id-1', again, true)).toBe('a.jpg')
    expect(again).not.toHaveBeenCalled()
  })

  it('a failed upload can be sent again', async () => {
    const send = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('a.jpg')
    await expect(lib.sendOnce('id-2', send, false)).rejects.toThrow('offline')
    expect(await lib.sendOnce('id-2', send, false)).toBe('a.jpg')
  })

  it('does not send a kept photo that is not on the device any more', async () => {
    await lib.keepPhoto(photo('id-3'))
    expect(await lib.forgetPhoto('id-3')).toBe(true)
    const send = vi.fn(async () => 'a.jpg')

    expect(await lib.sendOnce('id-3', send, true)).toBeNull()
    expect(send).not.toHaveBeenCalled()
  })

  it('sends a kept photo from memory when the device cannot be read', async () => {
    await lib.keepPhoto(photo('id-4'))
    device.works = false
    expect(await lib.sendOnce('id-4', async () => 'a.jpg', true)).toBe('a.jpg')
  })
})

describe('a device without a storage', () => {
  it('says so and never throws', async () => {
    device.works = false
    expect(await lib.keepPhoto(photo('id-5'))).toBe(false)
    expect(await lib.forgetPhoto('id-5')).toBe(false)
    expect(await lib.keptPhotos('reko/i-1@p-1')).toEqual([])
  })
})
