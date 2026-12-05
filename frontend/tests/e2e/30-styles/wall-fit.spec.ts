import { expect, test, type Locator, type Page } from '@playwright/test'

/**
 * How many lines the text under `heading` takes.
 *
 * It reads the boxes of the text itself, never an element's own box: the wall
 * card's address is a button, and a button's box starts 1px above its text – two
 * tops for one line. Text of two sizes on one line starts at two heights too, so
 * a box opens a new line only when it starts below the middle of the line's
 * first box. A box with no height is no line: the space after a card's number
 * has no size.
 */
function textLineCount(heading: Locator) {
  return heading.evaluate(element => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    const boxes: DOMRect[] = []
    while (texts.nextNode()) {
      range.selectNodeContents(texts.currentNode)
      boxes.push(...range.getClientRects())
    }
    boxes.sort((a, b) => a.top - b.top)
    let lines = 0
    let lineMiddle = -Infinity
    for (const box of boxes) {
      if (box.height === 0 || box.top < lineMiddle) continue
      lines += 1
      lineMiddle = box.top + box.height / 2
    }
    return lines
  })
}

/** The words of `heading` that are drawn on more than one line. */
function wordsBrokenInside(heading: Locator) {
  return heading.evaluate(element => {
    const text = element.firstChild
    if (!text) throw new Error('the heading has no text')
    const range = document.createRange()
    return Array.from((text.textContent ?? '').matchAll(/\S+/g)).flatMap(word => {
      const start = word.index ?? 0
      range.setStart(text, start)
      range.setEnd(text, start + word[0].length)
      return range.getClientRects().length > 1 ? [word[0]] : []
    })
  })
}

const since = '2026-11-17T10:00:00Z'

/**
 * Opens the share-link wall with one incident, 80 minutes after it came in: its
 * column head carries the overdue mark.
 */
async function openSharedWall(page: Page, incident: { location_address: string; status: string }) {
  await page.clock.setFixedTime(new Date('2026-11-17T11:20:00Z'))
  await page.route('**/api/viewer/data?**', route => route.fulfill({
    json: {
      event: { id: 'talbach', name: 'Unwetter Talbach', training_flag: false },
      incidents: [{
        id: 'keller', event_id: 'talbach', title: 'Wasser im Keller', type: 'elementarereignis',
        priority: 'medium', created_at: since, updated_at: since, status_changed_at: since, ...incident,
      }],
      personnel: [], materials: [], vehicles: [], vehicle_positions: [],
    },
  }))
  await page.goto('/display/board?token=fixture')
}

test('the shared wall sizes the address and status to the open columns', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await openSharedWall(page, { location_address: 'Talstrasse 11', status: 'active' })
  const address = page.getByRole('heading', { name: 'Talstrasse 11' })
  const status = page.getByRole('heading', { name: 'Im Einsatz', exact: true })
  await expect(address).toHaveCSS('font-size', '25px')
  await page.evaluate(() => document.fonts.ready.then(() => undefined))

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(() => textLineCount(address)).toBe(1)
  await expect.poll(() => textLineCount(status)).toBe(1)
  await expect(address).toHaveCSS('font-size', '20px')

  // The viewport stays at 1440. Folding empty columns gives the address its large type back.
  for (const name of ['Eingegangen', 'Reko', 'Reko abgeschlossen']) {
    await page.getByRole('heading', { name, exact: true }).click()
  }
  await expect(address).toHaveCSS('font-size', '25px')
})

test('a wall column head gives its name the whole line before it breaks a word', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openSharedWall(page, { location_address: 'Rebbergstrasse 5', status: 'reko_done' })
  const name = page.getByRole('heading', { name: 'Reko abgeschlossen', exact: true })
  await expect(page.getByLabel(/überfällig/)).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await expect(page.getByRole('heading', { name: 'Rebbergstrasse 5' })).toHaveCSS('font-size', '20px')

  // Beside the overdue mark the name would have a third of the column: «REKO ABGESCHLOSSE / N».
  await expect.poll(() => wordsBrokenInside(name)).toEqual([])
})

test('a wall address no dictionary splits breaks inside its card', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  // Coordinates typed as the address: one piece, wider than a 1280 column.
  await openSharedWall(page, { location_address: '2611234/1264321', status: 'active' })
  const address = page.getByRole('heading', { name: '2611234/1264321' })
  await expect(address).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))

  await expect.poll(() => textLineCount(address)).toBeGreaterThan(1)
  expect(await address.evaluate(heading => heading.scrollWidth - heading.clientWidth)).toBe(0)
})
