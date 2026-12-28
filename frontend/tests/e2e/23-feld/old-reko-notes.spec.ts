import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.fixture';
import { API_BASE, cookieHeaderFor, createEvent, createIncident, deleteEvent } from '../../helpers/api.helper';
import released from '../../fixtures/old-reko-notes.json' with { type: 'json' };

/**
 * A Reko note an older version left on the phone (`components/reko/old-notes.ts`): shown above
 * the form of a new link, at the KP only after «Übernehmen» and «Übermitteln», then gone. The
 * values are what the released forms stored themselves.
 */

const TIMEOUT = 20_000;
const TITLE = 'Nicht gesendete Notiz auf diesem Handy';
const events: string[] = [];

async function rekoLink(kp: Page, cookie: string, incidentId: string): Promise<string> {
  const response = await kp.request.post(`${API_BASE}/api/reko/generate-link?incident_id=${incidentId}`, {
    headers: { cookie },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).link;
}

test.describe('Alte, nicht gesendete Reko-Notiz', () => {
  test.afterEach(async ({ authenticatedPage: kp }) => {
    const cookie = await cookieHeaderFor(kp);
    for (const id of events.splice(0)) await deleteEvent(kp.request, cookie, id);
  });

  for (const [version, note] of Object.entries(released)) {
    test(`Notiz von ${version}: erst nach «Übernehmen» und «Übermitteln» beim KP, genau einmal`, async ({
      authenticatedPage: kp,
      browser,
    }) => {
      const cookie = await cookieHeaderFor(kp);
      const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
      const event = await createEvent(kp.request, cookie, `Altnotiz ${stamp}`);
      events.push(event.id);
      const incident = await createIncident(kp.request, cookie, event.id, {
        status: 'active',
        location_address: `Altnotizweg ${stamp}, 4104 Oberwil`,
      });
      const summaries = async () => {
        const response = await kp.request.get(`${API_BASE}/api/reko/incident/${incident.id}/reports`, { headers: { cookie } });
        const reports: { summary_text: string | null }[] = await response.json();
        return reports.map(report => report.summary_text ?? '');
      };
      const { summary_text: text } = JSON.parse(note.text).data;

      const context = await browser.newContext();
      const phone = await context.newPage();
      const link = await rekoLink(kp, cookie, incident.id);
      await phone.goto(link);
      const summary = phone.getByLabel('Kurzzusammenfassung');
      await expect(summary).toBeVisible({ timeout: TIMEOUT });
      await expect(phone.getByText(TITLE)).toHaveCount(0);
      await phone.evaluate(([key, value]) => localStorage.setItem(key, value), [`reko-form-${incident.id}`, note.text]);
      await phone.reload();

      await expect(phone.getByText(TITLE)).toBeVisible({ timeout: TIMEOUT });
      await expect(summary).toHaveValue('');
      expect((await summaries()).join('')).toBe('');

      await phone.getByRole('button', { name: 'Übernehmen' }).click();
      await expect(summary).toHaveValue(text);
      await expect(phone.getByText(TITLE)).toHaveCount(0);
      await phone.getByRole('button', { name: 'Übermitteln' }).click();
      await expect.poll(summaries, { timeout: TIMEOUT }).toEqual([text]);
      await phone.waitForURL(/\/reko\/success/, { timeout: TIMEOUT });

      await phone.goto(await rekoLink(kp, cookie, incident.id));
      await expect(summary).toHaveValue(text, { timeout: TIMEOUT });
      await expect(phone.getByText(TITLE)).toHaveCount(0);
      expect(await summaries()).toEqual([text]);
      await context.close();
    });
  }
});
