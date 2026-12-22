import { useState } from 'react'
import { expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'

const windows = {
  dialog: (open: boolean, setOpen: (open: boolean) => void) => (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined}><DialogTitle>Fenster</DialogTitle><input autoFocus aria-label="Feld" /></DialogContent>
    </Dialog>
  ),
  sheet: (open: boolean, setOpen: (open: boolean) => void) => (
    <Sheet open={open} onOpenChange={setOpen} modal={false}>
      <SheetContent aria-describedby={undefined}><SheetTitle>Fenster</SheetTitle></SheetContent>
    </Sheet>
  ),
  question: (open: boolean, setOpen: (open: boolean) => void) => (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent aria-describedby={undefined}><AlertDialogTitle>Fenster</AlertDialogTitle><AlertDialogCancel>Abbrechen</AlertDialogCancel></AlertDialogContent>
    </AlertDialog>
  ),
}

function Page({ kind }: { kind: keyof typeof windows }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Öffnen</button>
      {windows[kind](open, setOpen)}
    </>
  )
}

it.each(['dialog', 'sheet', 'question'] as const)('a %s opened from state gives the focus back to its button', async (kind) => {
  renderWithIntl(<Page kind={kind} />)
  screen.getByRole('button', { name: 'Öffnen' }).focus()
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByText('Fenster')).toBeInTheDocument()
  expect(document.activeElement).not.toBe(screen.getByText('Öffnen'))

  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Öffnen' })).toHaveFocus())
})

// Both openers are gone when the last window closes: the button in the sheet that handed over, and
// the menu item. The focus goes to what opened those.
it('gives the focus back past a sheet that handed over, and past a menu', async () => {
  function HandOver() {
    const [open, setOpen] = useState<'sheet' | 'dialog' | null>(null)
    return (
      <>
        <button onClick={() => setOpen('sheet')}>Links</button>
        <DropdownMenu>
          <DropdownMenuTrigger>Mehr</DropdownMenuTrigger>
          <DropdownMenuContent><DropdownMenuItem onSelect={() => setOpen('dialog')}>Appell im Menü</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
        <Sheet open={open === 'sheet'} onOpenChange={(next) => !next && setOpen(null)}>
          <SheetContent aria-describedby={undefined}><SheetTitle>Links</SheetTitle><button onClick={() => setOpen('dialog')}>Appell</button></SheetContent>
        </Sheet>
        {windows.dialog(open === 'dialog', (next) => !next && setOpen(null))}
      </>
    )
  }
  renderWithIntl(<HandOver />)
  screen.getByRole('button', { name: 'Links' }).focus()
  await userEvent.keyboard('{Enter}')
  ;(await screen.findByRole('button', { name: 'Appell' })).focus()
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByText('Fenster')).toBeInTheDocument()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Links' })).toHaveFocus())

  screen.getByRole('button', { name: 'Mehr' }).focus()
  await userEvent.keyboard('{Enter}')
  ;(await screen.findByRole('menuitem', { name: 'Appell im Menü' })).focus()
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByText('Fenster')).toBeInTheDocument()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Mehr' })).toHaveFocus())
})
