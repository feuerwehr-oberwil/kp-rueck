import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.fixture';
import { cookieHeaderFor, createEventWithIncident, dismissOverlays, selectEvent } from '../../helpers/api.helper';

/**
 * Opening the Lagekarte with an Einsatz selected.
 *
 * «Auf Karte zeigen» on one Einsatz (`/map?highlight=`) flies to it. On a desktop that flight was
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

test('«Auf Karte zeigen» flies to the Einsatz, the header link keeps the view', async ({ authenticatedPage, request }) => {
  const fixture = await createEventWithIncident(request, await cookieHeaderFor(authenticatedPage), 'Kartenflug');
  await selectEvent(authenticatedPage, '/', fixture.eventId);
  await dismissOverlays(authenticatedPage);
  const nav = authenticatedPage.getByRole('navigation');
  const map = authenticatedPage.locator('[data-testid="base-map"]');
  const toBoard = async () => {
    await nav.getByRole('link', { name: 'Board' }).click();
    await authenticatedPage.waitForURL((url) => url.pathname === '/');
  };

  // Three hops: whether the flight fires depends on the map getting ready after the
  // incidents, so a single hop went red only about every other run.
  for (let hop = 0; hop < 3; hop++) {
    await authenticatedPage.getByText(fixture.address).first().click({ button: 'right' });
    await authenticatedPage.getByRole('menuitem', { name: 'Auf Karte zeigen' }).click();
    await authenticatedPage.waitForURL('**/map?highlight=*');
    await expect(map).toBeVisible({ timeout: 20_000 });
    // The flight starts once the map has loaded; give it the time to throw.
    await authenticatedPage.waitForTimeout(1_500);
    await expect(authenticatedPage.getByRole('heading', { name: 'Kartenfehler', exact: true })).toHaveCount(0);
    if (hop < 2) await toBoard();
  }

  // The operator drags the map away from the Einsatz, and leaves for the board.
  const flownTo = await rememberedCamera(authenticatedPage, fixture.eventId);
  const box = (await map.boundingBox())!;
  await authenticatedPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await authenticatedPage.mouse.down();
  await authenticatedPage.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 2 - 120, { steps: 8 });
  await authenticatedPage.mouse.up();
  await expect.poll(() => rememberedCamera(authenticatedPage, fixture.eventId)).not.toEqual(flownTo);
  const left = await rememberedCamera(authenticatedPage, fixture.eventId);
  await toBoard();

  // The card is selected on the board; its header link carries it to the map, which stays put.
  await authenticatedPage.getByText(fixture.address).first().click();
  await authenticatedPage.keyboard.press('Escape');
  const mapLink = nav.getByRole('link', { name: 'Lagekarte' });
  await expect(mapLink).toHaveAttribute('href', `/map?highlight=${fixture.incidents[0].id}&view=keep`);
  await mapLink.click();
  await expect(map).toBeVisible({ timeout: 20_000 });
  // A fit or a flight would end in a `moveend` that rewrites the remembered view.
  await authenticatedPage.waitForTimeout(1_500);
  expect(await rememberedCamera(authenticatedPage, fixture.eventId)).toEqual(left);
  await expect(authenticatedPage.getByRole('heading', { name: 'Kartenfehler', exact: true })).toHaveCount(0);
});
