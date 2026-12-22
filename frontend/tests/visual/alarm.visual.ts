import { test, expect, settle, variableParts, API_BASE, PHONE } from './visual.fixture';

/**
 * `/alarm` — «Alarm erfassen» through its share link, the form a caller's report is typed
 * into on a phone. Filled with an address and a Meldung both longer than the field: the
 * address ends in «…», the Meldung wraps onto a second line (owner, 21.12.2026, pick 1C –
 * before, both were cut mid-letter at the field's edge).
 *
 * Opened WITHOUT the board's session, as a phone at the door would.
 */
test.use({ viewport: PHONE, colorScheme: 'light', signedIn: false });

test('alarm, long address and Meldung', async ({ page, adminRequest, seededEventId }) => {
  const linkRes = await adminRequest.post(`${API_BASE}/api/intake/generate-link?event_id=${seededEventId}`);
  expect(linkRes.ok()).toBeTruthy();
  const { link } = await linkRes.json();

  await page.goto(link);
  const address = page.getByPlaceholder(/Adresse (suchen|eingeben)/);
  await settle(page, address);
  await address.fill('Mühlemattstrasse 15, Hinterhaus, 4104 Oberwil BL');
  // Enter takes the free text; a blur with the geocoder list open does not.
  await address.press('Enter');
  await page.getByPlaceholder(/Brennt im Keller/).fill('Wasser läuft über die Lichtschächte in den Heizungsraum');
  // No focus ring, no caret: the field at rest is the state that was cut.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(page).toHaveScreenshot('alarm-phone.png', { mask: variableParts(page) });
});
