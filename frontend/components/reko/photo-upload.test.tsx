import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

/** This device's store, as `lib/waiting-photos.ts` keeps it in IndexedDB (jsdom has none; the
 *  real one is proven in tests/e2e/23-feld/waiting-photos.spec.ts). */
const device = vi.hoisted(() => ({ photos: new Map<string, { scope: string; name: string; file: File }>(), discarded: new Set<string>(), blocked: false, lets: true }))
vi.mock('@/lib/waiting-photos', () => ({
  keepPhoto: async ({ id, ...photo }: { id: string; scope: string; name: string; file: File }) => {
    if (!device.blocked) device.photos.set(id, photo)
    return !device.blocked
  },
  keptPhotos: async (scope: string) =>
    [...device.photos].filter(([, photo]) => photo.scope === scope).map(([id, { name, file }]) => ({ id, name, file })),
  discardPhoto: async (id: string) => {
    if (!device.lets) return false
    device.photos.delete(id)
    device.discarded.add(id)
    return true
  },
  sendOnce: async (id: string, send: () => Promise<string>, kept: boolean) => {
    if (kept && device.discarded.has(id)) return null
    const filename = await send()
    device.photos.delete(id)
    return filename
  },
}))

import { toast } from 'sonner'
import PhotoUpload from '@/components/reko/photo-upload'

/**
 * The blob URLs behind the instant previews are released when the uploader goes away.
 *
 * The unmount cleanup used to be a mount-only effect closing over the FIRST render's
 * preview map – always empty – so every preview of a session leaked until the page was
 * left (FE-08: a silenced exhaustive-deps).
 */
describe('PhotoUpload previews', () => {
  const realCreate = URL.createObjectURL
  const realRevoke = URL.revokeObjectURL

  beforeEach(() => {
    // jsdom draws nothing: just enough canvas for the JPEG conversion to come through.
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 10, height: 10, close() {} })))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage() {},
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['x'])))
    URL.createObjectURL = vi.fn(() => 'blob:preview-1')
    URL.revokeObjectURL = vi.fn()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    URL.createObjectURL = realCreate
    URL.revokeObjectURL = realRevoke
  })

  it('revokes an uploaded photo’s preview URL on unmount', async () => {
    const onPhotosChange = vi.fn()
    const { container, unmount } = renderWithIntl(
      <PhotoUpload
        photos={[]}
        incidentId="i-1"
        transport={{ scope: 'reko/i-1@p-1', upload: async () => 'a.jpg', remove: async () => {} }}
        onPhotosChange={onPhotosChange}
      />,
    )
    const input = container.querySelector('input[type="file"]:not([capture])') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'storm.png', { type: 'image/png' })] } })
    await waitFor(() => expect(onPhotosChange).toHaveBeenCalled())

    unmount()

    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1')
  })
})

describe('PhotoUpload ✕', () => {
  it.each([{ dense: true }, { dense: false }])('asks before the file is deleted on the server ($dense)', async ({ dense }) => {
    const remove = vi.fn().mockRejectedValueOnce(new Error('502')).mockResolvedValue(undefined)
    const onPhotosChange = vi.fn()
    const Reko = () => {
      const [photos, setPhotos] = useState(['a.jpg'])
      onPhotosChange.mockImplementation(setPhotos)
      return <PhotoUpload photos={photos} incidentId="i-1" dense={dense} transport={{ scope: 'reko/i-1@p-1', upload: async () => '', remove }} onPhotosChange={onPhotosChange} />
    }
    renderWithIntl(<Reko />)

    await userEvent.click(screen.getByRole('button', { name: 'Foto 1 löschen' }))
    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))
    expect(remove).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Foto 1 löschen' }))
    await userEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    // A failed delete keeps the question for a second try.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Löschen' })).toBeEnabled())
    expect(onPhotosChange).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    await waitFor(() => expect(onPhotosChange).toHaveBeenCalled())
    expect(screen.queryByText('Foto löschen?')).not.toBeInTheDocument()
    // The ✕ is gone with its photo: the focus stays at the photos, not on the page.
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-focus-home'))
  })
})

describe('PhotoUpload – photos the KP has not confirmed', () => {
  const upload = vi.fn<(file: File, photoId: string) => Promise<string>>()
  const onPhotosChange = vi.fn()

  beforeEach(() => {
    device.photos.clear()
    device.blocked = false
    device.discarded.clear()
    device.lets = true
    upload.mockReset()
    onPhotosChange.mockReset()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 10, height: 10, close() {} })))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(new Blob(['x'])))
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function open(scope: string) {
    return renderWithIntl(
      <StrictMode>
        <PhotoUpload photos={[]} incidentId="i-1" transport={{ scope, upload, remove: async () => {} }} onPhotosChange={onPhotosChange} />
      </StrictMode>,
    )
  }
  async function take(container: HTMLElement) {
    const input = container.querySelector('input[type="file"]:not([capture])') as HTMLInputElement
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'keller.png', { type: 'image/png' })] } })
    })
  }
  const waits = (scope: string) =>
    device.photos.set('id-1', { scope, name: 'keller.png', file: new File(['x'], 'keller.png', { type: 'image/jpeg' }) })

  it('goes on by itself with what waited when the form was closed, once, with the same id', async () => {
    waits('reko/i-1@p-1')
    upload.mockResolvedValue('a.jpg')
    open('reko/i-1@p-1')
    await waitFor(() => expect(onPhotosChange).toHaveBeenCalled())

    expect(upload).toHaveBeenCalledExactlyOnceWith(expect.any(File), 'id-1', expect.any(Function))
    expect(device.photos.size).toBe(0)
    // The report may show it already: the first upload arrived, only its answer did not.
    const update = onPhotosChange.mock.calls[0][0] as (current: string[]) => string[]
    expect(update(['a.jpg'])).toEqual(['a.jpg'])
  })

  it.each(['reko/i-1@p-2', 'reko/i-2@p-1', 'feld/i-1@p-1'])('shows and sends nothing of another person, Einsatz or door (%s)', async scope => {
    waits('reko/i-1@p-1')
    open(scope)
    await act(async () => {})

    expect(screen.queryByText('keller.png')).not.toBeInTheDocument()
    expect(upload).not.toHaveBeenCalled()
    expect(device.photos.size).toBe(1)
  })

  it('«Verwerfen» takes the photo off the device', async () => {
    vi.useFakeTimers()
    upload.mockRejectedValue(new Error('Link ungültig'))
    const { container } = open('reko/i-1@p-1')
    await take(container)
    expect(device.photos.size).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verwerfen' })) })

    expect(device.photos.size).toBe(0)
    expect(screen.queryByText('keller.png')).not.toBeInTheDocument()
  })

  it('«Verwerfen» reaches the device also when the photo seemed to be in memory only', async () => {
    vi.useFakeTimers()
    device.blocked = true
    upload.mockRejectedValue(new Error('Link ungültig'))
    const { container } = open('reko/i-1@p-1')
    await take(container)
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verwerfen' })) })

    expect(device.discarded.size).toBe(1)
    expect(screen.queryByText('keller.png')).not.toBeInTheDocument()
  })

  it('«Verwerfen» keeps the row and says so when the device does not let the photo go', async () => {
    vi.useFakeTimers()
    upload.mockRejectedValue(new Error('Link ungültig'))
    const { container } = open('reko/i-1@p-1')
    await take(container)
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    device.lets = false
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verwerfen' })) })

    expect(screen.getByText('keller.png')).toBeInTheDocument()
    expect(toast.error).toHaveBeenCalledWith('Foto konnte nicht gelöscht werden')
  })

  it('a photo that another tab discarded is not sent, and its row goes', async () => {
    vi.useFakeTimers()
    upload.mockRejectedValue(new Error('offline'))
    const { container } = open('reko/i-1@p-1')
    await take(container)
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    upload.mockClear()
    for (const id of device.photos.keys()) device.discarded.add(id)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Erneut senden' })) })

    expect(upload).not.toHaveBeenCalled()
    expect(onPhotosChange).not.toHaveBeenCalled()
    expect(screen.queryByText('keller.png')).not.toBeInTheDocument()
  })

  it.each([true, false])('promises the photo is safe only when the device stored it (blocked: %s)', async blocked => {
    device.blocked = blocked
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    upload.mockReturnValue(new Promise(() => {}))
    const { container } = open('reko/i-1@p-1')
    await take(container)

    const warning = 'Dieses Gerät kann Fotos nicht sichern. Seite offen lassen, bis alles gesendet ist.'
    expect(screen.queryAllByText(warning)).toHaveLength(blocked ? 1 : 0)
    expect(screen.queryAllByText(/Nichts geht verloren/)).toHaveLength(blocked ? 0 : 1)
    // Sent from memory either way.
    expect(upload).toHaveBeenCalledOnce()
  })

  it.each(['uploading', 'failed'])('says it also while the phone believes it is online (%s)', async status => {
    vi.useFakeTimers()
    device.blocked = true
    upload.mockImplementation(() => (status === 'failed' ? Promise.reject(new Error('502')) : new Promise(() => {})))
    const { container } = open('reko/i-1@p-1')
    await take(container)
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })

    expect(screen.queryByRole('button', { name: 'Verwerfen' }) !== null).toBe(status === 'failed')
    expect(screen.getByText('Dieses Gerät kann Fotos nicht sichern. Seite offen lassen, bis alles gesendet ist.')).toBeInTheDocument()
    expect(screen.queryByText(/auf Verbindung/)).not.toBeInTheDocument()
  })
})
