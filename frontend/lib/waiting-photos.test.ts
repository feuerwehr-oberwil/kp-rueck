import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Just enough IndexedDB for `lib/waiting-photos.ts` (jsdom has none; the real one is proven in
 *  tests/e2e/23-feld/waiting-photos.spec.ts). `works` false: every request is refused. While `held` is
 *  an array, requests wait in it instead of being answered. */
const device = {
  photos: new Map<string, { id: string; scope?: string; savedAt: number }>(),
  works: true,
  held: null as (() => void)[] | null,
}
const wake = () => {
  const held = device.held ?? []
  device.held = null
  held.forEach(run => run())
}

function answer<T>(result: () => T, transaction?: { oncomplete?: () => void; aborted: boolean }) {
  const request: { result?: T; onsuccess?: () => void } = {}
  const enqueue = (run: () => void) => (device.held ? device.held.push(run) : queueMicrotask(run))
  enqueue(() => {
    if (transaction?.aborted) return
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
          aborted: false,
          abort() { this.aborted = true },
          objectStore: () => ({
            put: (photo: { id: string; scope?: string; savedAt: number }) => answer(() => device.photos.set(photo.id, photo), transaction),
            delete: (id: string) => answer(() => device.photos.delete(id), transaction),
            getAll: () => answer(() => [...device.photos.values()], transaction),
            get: (id: string) => answer(() => device.photos.get(id), transaction),
            index: () => ({
              openCursor: () => answer(() => null),
              getAll: (scope: string) => answer(() => [...device.photos.values()].filter(photo => photo.scope === scope), transaction),
              count: () => answer(() => [...device.photos.values()].filter(photo => photo.scope !== undefined).length, transaction),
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
  device.held = null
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

  it('asks the server again for a photo that arrived earlier: the KP may have deleted it since', async () => {
    await lib.sendOnce('id-1', async () => 'a.jpg', false)
    expect(await lib.sendOnce('id-1', async () => 'b.jpg', false)).toBe('b.jpg')
  })

  it('a failed upload can be sent again', async () => {
    const send = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('a.jpg')
    await expect(lib.sendOnce('id-2', send, false)).rejects.toThrow('offline')
    expect(await lib.sendOnce('id-2', send, false)).toBe('a.jpg')
  })

  it('does not send a kept photo that was discarded, and does not bring it back', async () => {
    await lib.keepPhoto(photo('id-3'))
    expect(await lib.discardPhoto('id-3')).toBe(true)
    const send = vi.fn(async () => 'a.jpg')

    expect(await lib.sendOnce('id-3', send, true)).toBeNull()
    expect(send).not.toHaveBeenCalled()
    expect(await lib.keptPhotos('reko/i-1@p-1')).toEqual([])
    expect(device.photos.get('id-3')).not.toHaveProperty('bytes')
  })

  it('sends a kept photo from memory when the browser cleared its storage', async () => {
    await lib.keepPhoto(photo('id-10'))
    device.photos.clear()
    expect(await lib.sendOnce('id-10', async () => 'a.jpg', true)).toBe('a.jpg')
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
    expect(await lib.discardPhoto('id-5')).toBe(false)
    expect(await lib.keptPhotos('reko/i-1@p-1')).toBeNull()
  })
})

describe('a storage that hangs', () => {
  /** How long the page waits for the answer, in ms. */
  async function waitedFor(work: Promise<unknown>) {
    const start = Date.now()
    let done = 0
    void work.then(() => { done = Date.now() })
    await vi.advanceTimersByTimeAsync(60_000)
    return done - start
  }

  it('costs its time limit once, not per photo, and nothing lands later', async () => {
    vi.useFakeTimers()
    await lib.keepPhoto(photo('id-6'))
    device.held = []
    const kept: boolean[] = []
    const send = vi.fn(async () => 'a.jpg')
    const batch = (async () => {
      for (const id of ['id-7', 'id-8', 'id-9']) kept.push(await lib.keepPhoto(photo(id)))
      await lib.sendOnce('id-6', send, true)
    })()

    expect(await waitedFor(batch)).toBe(5_000)
    expect(kept).toEqual([false, false, false])
    expect(send).toHaveBeenCalledOnce()
    wake()
    await vi.advanceTimersByTimeAsync(0)
    expect(device.photos.has('id-7')).toBe(false)
  })

  it('is used again once it answers', async () => {
    vi.useFakeTimers()
    device.photos.set('id-6', { ...photo('id-6'), savedAt: 1 })
    device.held = []
    const first = lib.keptPhotos('reko/i-1@p-1')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await first).toBeNull()

    device.held = null
    expect(await lib.keptPhotos('reko/i-1@p-1')).toEqual([expect.objectContaining({ id: 'id-6' })])
    expect(await lib.keepPhoto(photo('id-7'))).toBe(true)
  })
})

describe('countKeptPhotos', () => {
  it('counts what waits on the device, whoever took it, without the discarded ones', async () => {
    await lib.keepPhoto(photo('id-20'))
    await lib.keepPhoto({ ...photo('id-21'), scope: 'rapport/i-2@p-2' })
    await lib.keepPhoto(photo('id-22'))
    await lib.discardPhoto('id-22')
    expect(await lib.countKeptPhotos()).toBe(2)
  })

  it('does not answer «none» when the storage cannot be read', async () => {
    device.works = false
    expect(await lib.countKeptPhotos()).toBeNull()
  })
})
