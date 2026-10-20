import { expect, test } from '@playwright/test';
import { allLocalizedRoutes } from './routes.ts';

for (const route of allLocalizedRoutes) {
  test(`${route.routeKey} declares its metadata`, async ({ page }) => {
    await page.goto(route.path);
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
  });
}
