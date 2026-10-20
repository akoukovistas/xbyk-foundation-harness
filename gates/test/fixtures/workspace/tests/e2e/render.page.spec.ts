import { expect, test } from '@playwright/test';
import { allLocalizedRoutes } from './routes.ts';

for (const route of allLocalizedRoutes) {
  test(`${route.routeKey} paints its headings`, async ({ page }) => {
    await page.goto(route.path);
    const colors = await page.locator('h1, h2').evaluateAll((els) => els.map((el) => getComputedStyle(el).color));
    for (const color of colors) {
      expect(color).not.toBe('transparent');
    }
  });
}
