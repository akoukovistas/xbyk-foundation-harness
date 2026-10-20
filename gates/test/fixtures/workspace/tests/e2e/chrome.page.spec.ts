import { expect, test } from '@playwright/test';
import { allLocalizedRoutes } from './routes.ts';

for (const route of allLocalizedRoutes) {
  test(`${route.routeKey} draws its chrome`, async ({ page }) => {
    await page.goto(route.path);
    // A loop with no navigation in it is fine, and the lint has to say so.
    for (const landmark of ['header', 'nav', 'footer']) {
      await expect(page.locator(landmark).first()).toBeVisible();
    }
  });
}
