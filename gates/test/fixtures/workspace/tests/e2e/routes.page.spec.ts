import { expect, test } from '@playwright/test';
import { allLocalizedRoutes } from './routes.ts';

for (const route of allLocalizedRoutes) {
  test(`${route.routeKey} resolves`, async ({ page }) => {
    const response = await page.goto(route.path);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle(/\S/);
  });
}
