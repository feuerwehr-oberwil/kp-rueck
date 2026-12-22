import { useEffect, type ComponentType } from 'react'
import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bootGates, launchCover } from '@/lib/boot-cover'
import { renderWithIntl as render } from '@/test-utils/render-with-intl'
import { lazySurface, prefetchOn, severalDialogs } from './lazy-surface'

interface DialogProps { title: string; open: boolean }
const Dialog = ({ title, open }: DialogProps) => (open ? <p>{title}</p> : <i data-testid="closed" />)
const loader = () => vi.fn(async (): Promise<ComponentType<DialogProps>> => Dialog)
const closed = (props: DialogProps) => !props.open
const onClose = vi.fn()
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  bootGates.reset()
})

describe('lazySurface', () => {
  it('leaves a closed surface alone until the launch cover is gone and the page is quiet', async () => {
    const load = loader()
    const Surface = lazySurface(load, { closed })

    render(<Surface title="Verlauf" open={false} />)
    await wait(60_000)
    expect(load).not.toHaveBeenCalled()

    act(() => launchCover.set(false))
    await wait(0)
    expect(load).not.toHaveBeenCalled()
    await wait(2_000)
    expect(screen.getByTestId('closed')).toBeInTheDocument()
  })

  it('fetches it on the first sign of the operator, once the cover is gone', async () => {
    const load = loader()
    const Surface = lazySurface(load, { closed })

    render(<Surface title="Verlauf" open={false} />)
    fireEvent.pointerMove(document.body)
    act(() => launchCover.set(false))
    expect(load).not.toHaveBeenCalled()
    fireEvent.pointerMove(document.body)

    expect(load).toHaveBeenCalledTimes(1)
  })

  it('fetches a surface that opens under the cover at once, and says so until it is in', async () => {
    const Surface = lazySurface(loader(), { closed })

    render(<Surface title="Verlauf" open />)
    expect(screen.getByRole('status')).toHaveTextContent('Wird geladen …')
    await wait(0)

    expect(screen.getByText('Verlauf')).toBeInTheDocument()
  })

  it('one that opens over the page before its chunk is in holds the keyboard but for ⌘K, and Esc closes it', async () => {
    const Surface = lazySurface(() => new Promise<ComponentType<DialogProps>>(() => {}), { closed, close: onClose })
    const boardKeys = vi.fn()
    window.addEventListener('keydown', boardKeys)

    render(<Surface title="Verlauf" open />)
    fireEvent.keyDown(document.activeElement!, { key: '0' })
    fireEvent.keyDown(document.activeElement!, { key: '0', ctrlKey: true })
    expect(boardKeys).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement!, { key: 'k', ctrlKey: true })
    expect(boardKeys).toHaveBeenCalledOnce()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()

    window.removeEventListener('keydown', boardKeys)
  })

  it('a chunk with several dialogs stands in for the open ones, and Esc cancels one at a time', () => {
    const cancelFirst = vi.fn()
    const cancelSecond = vi.fn()
    const Surface = lazySurface<{ first: boolean; second: boolean }>(
      () => new Promise(() => {}),
      severalDialogs((props) => [[props.first, cancelFirst], [props.second, cancelSecond]]),
    )

    const { rerender } = render(<Surface first={false} second={false} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    rerender(<Surface first second />)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(cancelFirst).toHaveBeenCalledOnce()
    expect(cancelSecond).not.toHaveBeenCalled()
    rerender(<Surface first={false} second />)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(cancelSecond).toHaveBeenCalledOnce()
  })

  it('gives the focus back to the control that opened it, on Esc and before the surface itself opens', async () => {
    let arrive = (_: ComponentType<DialogProps>) => {}
    const Surface = lazySurface(() => new Promise<ComponentType<DialogProps>>((resolve) => { arrive = resolve }), { closed, close: onClose })
    const page = (open: boolean) => <><button>Öffnen</button><Surface title="Verlauf" open={open} /></>
    const { rerender } = render(page(false))
    const opener = screen.getByRole('button', { name: 'Öffnen' })
    opener.focus()

    rerender(page(true))
    expect(opener).not.toHaveFocus()
    rerender(page(false))
    expect(opener).toHaveFocus()

    let openedFrom: Element | null = null
    rerender(page(true))
    arrive(() => {
      useEffect(() => { openedFrom = document.activeElement }, [])
      return <p>Verlauf</p>
    })
    await wait(0)
    expect(screen.getByText('Verlauf')).toBeInTheDocument()
    expect(openedFrom).toBe(opener)
  })

  it('shows the controls of the place around it over the wait', () => {
    const Surface = lazySurface<DialogProps>(() => new Promise(() => {}), { controls: (props) => <button>{props.title} schliessen</button> })
    render(<Surface title="Detail" open />)
    expect(screen.getByRole('button', { name: 'Detail schliessen' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Wird geladen …')
  })

  it('stands without a chunk that fails, and asks for it again until it is in', async () => {
    const load = loader()
      .mockRejectedValueOnce(new Error('ChunkLoadError'))
      .mockRejectedValueOnce(new Error('ChunkLoadError'))
    const Surface = lazySurface(load)

    render(<><p>Board</p><Surface title="Verlauf" open /></>)
    await wait(0)
    expect(screen.getByText('Board')).toBeInTheDocument()
    expect(screen.getByText('Laden fehlgeschlagen – wird erneut versucht.')).toBeInTheDocument()

    const prefetched = vi.fn()
    void Surface.prefetch().then(prefetched)
    await wait(0)
    expect(prefetched).not.toHaveBeenCalled()

    await wait(10_000)
    expect(screen.getByText('Verlauf')).toBeInTheDocument()
    expect(prefetched).toHaveBeenCalledOnce()
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('stops asking when the surface goes while the next try waits, and starts over with the next one', async () => {
    const load = loader().mockRejectedValueOnce(new Error('ChunkLoadError'))
    const Surface = lazySurface(load)

    const { unmount } = render(<Surface title="Verlauf" open />)
    await wait(0)
    unmount()
    await wait(60_000)
    expect(load).toHaveBeenCalledTimes(1)

    render(<Surface title="Verlauf" open />)
    await wait(0)
    expect(screen.getByText('Verlauf')).toBeInTheDocument()
  })

  it('does not keep asking for a chunk nobody has mounted', async () => {
    const load = loader().mockRejectedValue(new Error('ChunkLoadError'))
    const Surface = lazySurface(load)

    render(<button {...prefetchOn(Surface.prefetch)}>Öffnen</button>)
    fireEvent.pointerEnter(screen.getByRole('button'))
    await wait(60_000)

    expect(load).toHaveBeenCalledTimes(1)
  })

  it('is there on the first render once the control that opens it was hovered', async () => {
    const load = loader()
    const Surface = lazySurface(load)

    render(<button {...prefetchOn(Surface.prefetch)}>Öffnen</button>)
    fireEvent.pointerEnter(screen.getByRole('button'))
    fireEvent.focus(screen.getByRole('button'))
    await wait(0)
    render(<Surface title="Verlauf" open />)

    expect(screen.getByText('Verlauf')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(1)
  })
})
