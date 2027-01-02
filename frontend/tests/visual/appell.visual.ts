import { test, expect, settle, variableParts, PHONE } from './visual.fixture';

/**
 * `/appell` on a phone, light: the roll-call as one list to read off. The narrow width is
 * where a row has two lines (the name, then «seit 16:45» and where the person is bound) and a
 * clock button as wide as a finger.
 */
test.use({ viewport: PHONE, colorScheme: 'light' });

test('appell, phone', async ({ page }) => {
  await page.goto('/appell');
  const list = page.getByTestId('appell-list');
  await settle(page, list);
  // The rows come with the roster, the «seit» times with its attendance.
  await expect(list.locator('[data-state="present"]').first()).toBeVisible();
  await expect(page).toHaveScreenshot('appell-phone.png', { mask: variableParts(page) });
});

// «Mehrere»: a box on every row, the links over the list and the bar above the tab bar.
test('appell, phone, several', async ({ page }) => {
  await page.goto('/appell');
  const list = page.getByTestId('appell-list');
  await settle(page, list);
  await page.getByRole('button', { name: 'Mehrere' }).click();
  const present = list.locator('[data-state="present"]');
  await present.nth(0).getByRole('button').first().click();
  await present.nth(1).getByRole('button').first().click();
  await expect(page.getByTestId('several-bar')).toBeVisible();
  await expect(page).toHaveScreenshot('appell-several-phone.png', { mask: variableParts(page) });
});
