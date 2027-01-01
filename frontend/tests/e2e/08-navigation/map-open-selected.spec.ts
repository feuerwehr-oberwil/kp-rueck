import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.fixture';
import { cookieHeaderFor, createEventWithIncident, dismissOverlays, selectEvent } from '../../helpers/api.helper';

/**
 * Opening the Lagekarte with an Einsatz selected.
 *
 * «Auf Karte zeigen» on one Einsatz (`/map?highlight=`) brings it into view: a pin in view stays
 * where it is, one outside is flown to. On a desktop that flight was
 * `flyTo({ offset: undefined })`; MapLibre spreads the options over its own `offset: [0, 0]`, so
 * the explicit undefined won and `Point.convert(undefined)` threw – «Kartenfehler». Only on the
 * client-side hop from the board: a fresh load of /map has no incidents yet when the map is
 * ready, so there is nothing to fly to.
 *
 * The header link «Lagekarte» brings the selected Einsatz along too (`&view=keep`,
 * lib/map-memory.ts), but the map keeps the view the operator left: no fit, no flight.
 */

/** The view this browser remembers for the Ereignis – written at the end of every map move. */
const rememberedCamera = (page: Page, eventId: string) =>
  page.evaluate((id) => JSON.parse(localStorage.getItem('kp-map-camera') ?? '{}')[id] ?? null, eventId);

/** Where the Einsatz' pin stands on the screen – the live camera, read off the map. (Not its
 *  label: that one changes sides.) The fixture has one Einsatz, so one pin. */
const pinSpot = async (page: Page) => {
  const box = await page.locator('[data-testid="base-map"]').getByRole('button', { name: /^Einsatz: / }).boundingBox();
  expect(box, 'the Einsatz has its pin on the map').not.toBeNull();
  return { x: Math.round(box!.x + box!.width / 2), y: Math.round(box!.y + box!.height / 2) };
};

test('«Auf Karte zeigen» brings the Einsatz into view, the header link keeps the view', async ({ authenticatedPage, request }) => {
  const fixture = await createEventWithIncident(request, await cookieHeaderFor(authenticatedPage), 'Kartenflug');
  await selectEvent(authenticatedPage, '/', fixture.eventId);
  await dismissOverlays(authenticatedPage);
  const nav = authenticatedPage.getByRole('navigation');
  const map = authenticatedPage.locator('[data-testid="base-map"]');
  const railCard = authenticatedPage.locator(`#map-incident-card-${fixture.incidents[0].id}`);
  const toBoard = async () => {
    await nav.getByRole('link', { name: 'Board' }).click();
    await authenticatedPage.waitForURL((url) => url.pathname === '/');
  };
  /** The pin of a flown-to Einsatz is the map's centre. */
  const expectFlownTo = async () => {
    const box = (await map.boundingBox())!;
    await expect
      .poll(async () => {
        const spot = await pinSpot(authenticatedPage);
        return Math.hypot(spot.x - (box.x + box.width / 2), spot.y - (box.y + box.height / 2));
      })
      .toBeLessThan(20);
  };

  /** The operator left the map somewhere else: the Einsatz is out of view when it opens. */
  const leaveElsewhere = () =>
    authenticatedPage.evaluate((id) => {
      localStorage.setItem('kp-map-camera', JSON.stringify({ [id]: { longitude: 8.2, latitude: 46.9, zoom: 13 } }));
    }, fixture.eventId);

  // Three hops: whether the flight fires depends on the map getting ready after the
  // incidents, so a single hop went red only about every other run.
  for (let hop = 0; hop < 3; hop++) {
    await leaveElsewhere();
    await authenticatedPage.getByText(fixture.address).first().click({ button: 'right' });
    await authenticatedPage.getByRole('menuitem', { name: 'Auf Karte zeigen' }).click();
    await authenticatedPage.waitForURL('**/map?highlight=*');
    await expect(map).toBeVisible({ timeout: 20_000 });
    await expect(railCard).toHaveAttribute('aria-current', 'true');
    await expectFlownTo();
    await expect(authenticatedPage.getByRole('heading', { name: 'Kartenfehler', exact: true })).toHaveCount(0);
    if (hop < 2) await toBoard();
  }

  // The operator drags the map away from the Einsatz, and leaves for the board.
  const box = (await map.boundingBox())!;
  // The flight (800 ms) has ended and stored its view, so the next stored view is the drag's.
  await authenticatedPage.waitForTimeout(1_000);
  const flownTo = await pinSpot(authenticatedPage);
  const flownCamera = await rememberedCamera(authenticatedPage, fixture.eventId);
  expect(flownCamera, 'the flight was remembered').not.toBeNull();
  // On open map, below the pin and its card: a mouse-up on the zoom buttons does not end the drag.
  const from = { x: box.x + box.width / 2, y: box.y + box.height * 0.8 };
  await authenticatedPage.mouse.move(from.x, from.y);
  await authenticatedPage.mouse.down();
  await authenticatedPage.mouse.move(from.x - 200, from.y - 120, { steps: 8 });
  await authenticatedPage.mouse.up();
  // The drag (and its glide) has ended when the map has stored the new view.
  await expect.poll(() => rememberedCamera(authenticatedPage, fixture.eventId)).not.toEqual(flownCamera);
  const left = await pinSpot(authenticatedPage);
  expect(Math.hypot(left.x - flownTo.x, left.y - flownTo.y)).toBeGreaterThan(150);
  await toBoard();

  // The card is selected on the board; its header link carries it to the map, which stays put:
  // the Einsatz is selected and stands where the operator left it, not in the centre again.
  await authenticatedPage.getByText(fixture.address).first().click();
  await authenticatedPage.keyboard.press('Escape');
  const mapLink = nav.getByRole('link', { name: 'Lagekarte' });
  await expect(mapLink).toHaveAttribute('href', `/map?highlight=${fixture.incidents[0].id}&view=keep`);
  await mapLink.click();
  await expect(map).toBeVisible({ timeout: 20_000 });
  await expect(railCard).toHaveAttribute('aria-current', 'true');
  // Long enough for a fit or a flight (800 ms) to have moved it.
  await authenticatedPage.waitForTimeout(1_500);
  const back = await pinSpot(authenticatedPage);
  expect(Math.hypot(back.x - left.x, back.y - left.y)).toBeLessThan(4);

  // «Auf Karte zeigen» with the pin in view: marked, and the map stays too.
  await toBoard();
  await authenticatedPage.getByText(fixture.address).first().click({ button: 'right' });
  await authenticatedPage.getByRole('menuitem', { name: 'Auf Karte zeigen' }).click();
  await expect(railCard).toHaveAttribute('aria-current', 'true', { timeout: 20_000 });
  await authenticatedPage.waitForTimeout(1_500);
  const shown = await pinSpot(authenticatedPage);
  expect(Math.hypot(shown.x - left.x, shown.y - left.y)).toBeLessThan(4);
  await expect(authenticatedPage.getByRole('heading', { name: 'Kartenfehler', exact: true })).toHaveCount(0);
});
