import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from './alert-dialog'
import { Dialog, DialogContent, DialogTitle } from './dialog'

const modal = () => document.documentElement.hasAttribute('data-modal')

function Page({ window, question, isModal = true }: { window: boolean; question: boolean; isModal?: boolean }) {
  return (
    <>
      <Dialog open={window} modal={isModal}>
        <DialogContent showCloseButton={false} aria-describedby={undefined}><DialogTitle>Fenster</DialogTitle></DialogContent>
      </Dialog>
      <AlertDialog open={question}>
        <AlertDialogContent aria-describedby={undefined}><AlertDialogTitle>Frage</AlertDialogTitle></AlertDialogContent>
      </AlertDialog>
    </>
  )
}

describe('html[data-modal]', () => {
  it('stands while any modal dialog is open, also when one of two closes', () => {
    const { rerender, unmount } = render(<Page window={false} question={false} />)
    expect(modal()).toBe(false)
    rerender(<Page window question={false} />)
    expect(modal()).toBe(true)
    rerender(<Page window question />)
    rerender(<Page window={false} question />)
    expect(modal()).toBe(true)
    rerender(<Page window={false} question={false} />)
    expect(modal()).toBe(false)
    rerender(<Page window question />)
    unmount()
    expect(modal()).toBe(false)
  })

  it('is not set by a non-modal dialog', () => {
    render(<Page window question={false} isModal={false} />)
    expect(modal()).toBe(false)
  })
})
