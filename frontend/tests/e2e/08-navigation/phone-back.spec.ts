import { test, expect } from '../../fixtures/auth.fixture';
import type { Page } from '@playwright/test';
import { MOBILE_VIEWPORT, setupBoard } from '../../helpers/api.helper';

/**
 * The phone's back gesture steps out of what is open – the Einsatz, a sheet of the bottom bar –
 * and stays on the page. Each of them is one history entry (`useHistoryLevel`); a way on from an
 * open sheet to another page must not be undone by that entry.
 */

/** `next dev` compiles a route on its first visit. */
const ROUTE_COMPILE_MS = 15_000;

const nav = (page: Page) =>
  page.getByRole('navigation').filter({ has: page.getByRole('button', { name: 'Mehr Optionen' }) });

test.describe('Back on the phone', () => {
  test.beforeEach(async ({ authenticatedPage }) => {
    await authenticatedPage.setViewportSize(MOBILE_VIEWPORT);
  });

  test('closes the Einsatz and keeps the search', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupBoard(page, 'Zurueck', { count: 2, layout: 'mobile' });
    const search = page.getByPlaceholder(/suchen/);
    await search.fill('Zurueckstrasse');
    await page.getByRole('heading', { name: /Zurueckstrasse/ }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();

    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL('/');
    await expect(search).toHaveValue('Zurueckstrasse');

    // Closed by hand, no dead press stays behind: the next back leaves the board.
    await page.getByRole('heading', { name: /Zurueckstrasse/ }).first().click();
    await page.getByRole('dialog').locator('[data-slot="sheet-close"]').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window.history.state as { kpLevel?: string }).kpLevel)).toBeUndefined();
  });

  for (const [tile, title] of [
    ['Personal', 'Personal'],
    [/^Meldungen/, 'Meldungen'],
    ['Mehr Optionen', 'Weitere Funktionen'],
  ] as const) {
    test(`closes the sheet ${String(tile)}`, async ({ authenticatedPage: page }) => {
      await setupBoard(page, 'Zurueck Blatt', { count: 0 });
      await nav(page).getByRole('button', { name: tile }).click();
      await expect(page.getByRole('dialog', { name: title })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page).toHaveURL('/');
    });
  }

  // One sheet hands over to the next: the entry goes with it, and no dead press stays.
  test('closes the Alarmeingang opened from Meldungen', async ({ authenticatedPage: page }) => {
    await setupBoard(page, 'Zurueck Eingang', { count: 0 });
    await nav(page).getByRole('button', { name: /^Meldungen/ }).click();
    await page.getByRole('dialog', { name: 'Meldungen' }).getByRole('button', { name: /Alarmeingang/ }).click();
    await expect(page.getByTestId('alarm-inbox')).toBeVisible();
    await page.waitForTimeout(300);
    await page.goBack();
    await expect(page.getByTestId('alarm-inbox')).toHaveCount(0);
    await expect(page).toHaveURL('/');
    await expect.poll(() => page.evaluate(() => (window.history.state as { kpLevel?: string }).kpLevel)).toBeUndefined();
  });

  test('an Einsatz opened by a link closes for good', async ({ authenticatedPage: page }) => {
    const { incidents } = await setupBoard(page, 'Zurueck Link', { count: 1, layout: 'mobile' });
    await page.goto(`/?highlight=${incidents[0].id}&detail=1`);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: ROUTE_COMPILE_MS });
    // The entry waits for the first touch.
    await dialog.getByRole('heading').first().click();
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(500);
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL('/');
  });

  test('the ways on from an open sheet arrive', async ({ authenticatedPage: page }) => {
    await setupBoard(page, 'Zurueck Weiter', { count: 1, layout: 'mobile' });
    // The Einsatz → the Lagekarte.
    await page.getByRole('heading', { name: /Weiterstrasse/ }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Auf Karte anzeigen' }).click();
    await expect(page.getByTestId('map-incident-peek')).toBeVisible({ timeout: ROUTE_COMPILE_MS });
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/\/map/);
    await page.goBack();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // «Mehr» → the Übungs-Steuerung (the fixture's Ereignis is an Übung).
    await nav(page).getByRole('button', { name: 'Mehr Optionen' }).click({ timeout: ROUTE_COMPILE_MS });
    await page.getByRole('dialog').getByRole('link', { name: 'Übungs-Steuerung' }).click();
    await expect(page).toHaveURL('/training', { timeout: ROUTE_COMPILE_MS });
    await page.waitForTimeout(500);
    await expect(page).toHaveURL('/training');
    await page.goBack();
    await expect(page).toHaveURL('/');
  });
});
