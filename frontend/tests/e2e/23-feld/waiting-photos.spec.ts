import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.fixture';
import { FeldPage } from '../../pages/feld.page';
import {
  API_BASE,
  assignPersonnel,
  cookieHeaderFor,
  createEvent,
  createIncident,
  createPersonnel,
  deleteEvent,
  deletePersonnel,
  generateFeldLink,
  getFeldCode,
  selectEvent,
} from '../../helpers/api.helper';

/**
 * A photo taken without a network survives the page: closed and opened again, it goes to the
 * KP by itself, exactly once (`lib/waiting-photos.ts`; the server's half is
 * `uploaded_photo_prefix`). The device's storage is the browser's own here – jsdom has none.
 */

const TIMEOUT = 20_000;
/** The three attempts are 2 s and 4 s apart. */
const GAVE_UP = /Abgebrochen nach/;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const created: { events: string[]; personnel: string[] } = { events: [], personnel: [] };

async function arrange(kp: Page, prefix: string) {
  const cookie = await cookieHeaderFor(kp);
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const event = await createEvent(kp.request, cookie, `${prefix} ${stamp}`);
  created.events.push(event.id);
  const street = `${prefix}weg ${stamp}`;
  const incident = await createIncident(kp.request, cookie, event.id, {
    status: 'active',
    location_address: `${street}, 4104 Oberwil`,
  });
  return { cookie, stamp, event, incident, street };
}

type Fixture = Awaited<ReturnType<typeof arrange>>;

async function rekoLink(kp: Page, { cookie, incident }: Fixture): Promise<string> {
  const response = await kp.request.post(`${API_BASE}/api/reko/generate-link?incident_id=${incident.id}`, {
    headers: { cookie },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).link;
}

async function rekoPhotos(kp: Page, { cookie, incident }: Fixture): Promise<string[]> {
  const response = await kp.request.get(`${API_BASE}/api/reko/incident/${incident.id}/reports`, { headers: { cookie } });
  const [report] = await response.json();
  return report?.photos_json ?? [];
}

async function rapportPhotos(kp: Page, { cookie, incident }: Fixture): Promise<string[]> {
  const response = await kp.request.get(`${API_BASE}/api/incidents/${incident.id}/rapport`, { headers: { cookie } });
  return (await response.json()).photos;
}

/** Pick a photo as «Mediathek» does. */
async function choosePhoto(page: Page) {
  await page
    .locator('input[type="file"]:not([capture])')
    .first()
    .setInputFiles({ name: 'keller.png', mimeType: 'image/png', buffer: PNG });
}

/** Take a photo without a network, then lose the page. Leaves the phone online on an empty tab. */
async function takeOfflineAndClose(context: BrowserContext, page: Page) {
  await context.setOffline(true);
  await choosePhoto(page);
  await expect(page.getByText('keller.png')).toBeVisible();
  await expect(page.getByText('1 Foto wartet auf Verbindung')).toBeVisible();
  // `about:blank` ends the page while there is still no network, so nothing leaves before.
  await page.goto('about:blank');
  await context.setOffline(false);
}

async function arrivedOnce(page: Page, photos: () => Promise<string[]>) {
  await expect.poll(async () => (await photos()).length, { timeout: TIMEOUT }).toBe(1);
  await expect(page.getByRole('img', { name: 'Foto 1', exact: true })).toBeVisible();
  await expect(page.getByText('keller.png')).toHaveCount(0);
  // Nothing is left to send: opening the form again changes nothing.
  await page.reload();
  await expect(page.getByRole('img', { name: 'Foto 1', exact: true })).toBeVisible({ timeout: TIMEOUT });
  await expect(page.getByText('keller.png')).toHaveCount(0);
  expect(await photos()).toHaveLength(1);
}

test.describe('Wartende Fotos überstehen das Neuladen', () => {
  test.afterEach(async ({ authenticatedPage: kp }) => {
    const cookie = await cookieHeaderFor(kp);
    for (const id of created.events.splice(0)) await deleteEvent(kp.request, cookie, id);
    for (const id of created.personnel.splice(0)) await deletePersonnel(kp.request, cookie, id);
  });

  test('Reko-Link: offline fotografiert, Seite zu, wieder offen – genau ein Foto beim KP', async ({
    authenticatedPage: kp,
    browser,
  }) => {
    const fixture = await arrange(kp, 'Fotoreko');
    const link = await rekoLink(kp, fixture);
    const context = await browser.newContext();
    const phone = await context.newPage();
    await phone.goto(link);
    await expect(phone.getByRole('button', { name: 'Mediathek' })).toBeVisible({ timeout: TIMEOUT });
    await takeOfflineAndClose(context, phone);

    // The next person on this phone, with a link of their own, gets nothing of it.
    await phone.goto(await rekoLink(kp, fixture));
    await expect(phone.getByText('Noch keine Fotos hochgeladen')).toBeVisible({ timeout: TIMEOUT });
    expect(await rekoPhotos(kp, fixture)).toEqual([]);

    await phone.goto(link);
    await arrivedOnce(phone, () => rekoPhotos(kp, fixture));
    await context.close();
  });

  test('/feld: offline fotografiert, Seite zu, wieder offen – genau ein Foto beim KP', async ({
    authenticatedPage: kp,
    browser,
  }) => {
    const fixture = await arrange(kp, 'Fotofeld');
    const person = await createPersonnel(kp.request, fixture.cookie, `Trupp Muster ${fixture.stamp}`, {
      role: 'Feuerwehrmann',
      roleSortOrder: 10,
    });
    created.personnel.push(person.id);
    await assignPersonnel(kp.request, fixture.cookie, fixture.incident.id, person.id);
    const link = await generateFeldLink(kp.request, fixture.cookie, fixture.event.id);
    const context = await browser.newContext();
    const phone = await context.newPage();
    const feld = new FeldPage(phone);
    await feld.open(link, await getFeldCode(kp.request, fixture.cookie, fixture.event.id));
    await feld.pickPerson(person.name);
    await feld.openAssignment(fixture.street);
    await expect(phone.getByRole('button', { name: 'Mediathek' })).toBeVisible({ timeout: TIMEOUT });
    await takeOfflineAndClose(context, phone);

    // The device remembers its person and its Schadenplatz.
    await phone.goto(link);
    await arrivedOnce(phone, () => rapportPhotos(kp, fixture));
    await context.close();
  });

  test('KP: das Foto im Rapport geht nach dem Neuladen von selbst raus', async ({ authenticatedPage: kp }) => {
    const fixture = await arrange(kp, 'Fotokp');
    const openRapport = async () => {
      await kp.getByTestId('incident-card').filter({ hasText: fixture.street }).first().click();
      const detail = kp.locator('[data-testid="operation-detail-content"]').first();
      await detail.getByRole('tab', { name: /^Feld/ }).click();
      await expect(detail.getByRole('button', { name: /^Fotos/ })).toBeVisible({ timeout: TIMEOUT });
      return detail;
    };
    await selectEvent(kp, '/', fixture.event.id);
    const detail = await openRapport();
    await kp.route('**/rapport/photos', route => route.abort());
    await detail.getByRole('button', { name: /^Fotos/ }).click();
    await choosePhoto(kp);
    await expect(detail.getByText(GAVE_UP)).toBeVisible({ timeout: TIMEOUT });

    await kp.unroute('**/rapport/photos');
    await kp.reload();
    await openRapport();
    await expect.poll(() => rapportPhotos(kp, fixture), { timeout: TIMEOUT }).toHaveLength(1);
  });

  test('die Antwort geht verloren – das Foto kommt trotzdem nur einmal an', async ({
    authenticatedPage: kp,
    browser,
  }) => {
    const fixture = await arrange(kp, 'Fotoantwort');
    const link = await rekoLink(kp, fixture);
    const context = await browser.newContext();
    const phone = await context.newPage();
    await phone.goto(link);
    await expect(phone.getByRole('button', { name: 'Mediathek' })).toBeVisible({ timeout: TIMEOUT });
    // The server stores the photo each time; its answer never reaches the phone.
    // (In the page, not `route.fetch()`: WebKit hands that no upload body.) Gone with the reload.
    await phone.evaluate(() => {
      const send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (body) {
        this.onload = this.onerror;
        send.call(this, body);
      };
    });
    await choosePhoto(phone);
    await expect(phone.getByText(GAVE_UP)).toBeVisible({ timeout: TIMEOUT });
    expect(await rekoPhotos(kp, fixture)).toHaveLength(1);

    await phone.reload();
    await arrivedOnce(phone, () => rekoPhotos(kp, fixture));
    await context.close();
  });
});
