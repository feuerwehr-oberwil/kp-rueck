/**
 * The words of docs/FRONTEND.md › «Words and wall text», held for each catalogue:
 * - the bell has ONE name – on the phone tile, the desk rail, its tooltip and the command list;
 * - Kennzahlen count Einsätze: «Meldung» is an Einsatz's text, never the count;
 * - the tile that counts every Einsatz says «Total»: the wall's column head «Einsätze» counts
 *   only the ones not yet done.
 */
import { describe, expect, it } from 'vitest'
import de from '@/messages/de.json'
import fr from '@/messages/fr.json'

/** Every string under `node`, with its key path. */
function* leaves(node: unknown, path: string): Generator<[path: string, text: string]> {
  if (typeof node === 'string') yield [path, node]
  else if (node && typeof node === 'object') {
    for (const [key, child] of Object.entries(node)) yield* leaves(child, `${path}.${key}`)
  }
}

describe.each([
  { locale: 'de', messages: de, bell: 'Meldungen', oldBell: /Benachrichtigung/i, incidentText: /Meldung/i },
  { locale: 'fr', messages: fr, bell: 'Annonces', oldBell: /notification/i, incidentText: /annonce/i },
])('the words in $locale', ({ messages, bell, oldBell, incidentText }) => {
  it('gives the bell one name on the phone and on the desk', () => {
    expect({
      phoneTile: messages.nav.mobileBottomNav.notifications,
      deskRail: messages.notifications.sidebar.title,
      tooltip: messages.notifications.sidebar.bellTitle,
      commandList: messages.common.commandPalette.notifications,
    }).toEqual({ phoneTile: bell, deskRail: bell, tooltip: bell, commandList: bell })
  })

  it('has no second word for the bell or for an entry in it', () => {
    const { sidebar, todo, toasts } = messages.notifications
    const second = [...leaves({ sidebar, todo, toasts }, 'notifications')].filter(([, text]) => oldBell.test(text))
    expect(second).toEqual([])
  })

  it('calls the count of every Einsatz «Total», not the word of the column head', () => {
    expect(messages.events.figures.total).toBe('Total')
  })

  it('counts Einsätze in Kennzahlen, not their texts', () => {
    const texts = [...leaves(messages.events.figures, 'events.figures')].filter(([, text]) => incidentText.test(text))
    expect(texts).toEqual([])
  })
})
