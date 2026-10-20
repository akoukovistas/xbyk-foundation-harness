import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allLocalizedRoutes } from './routes.ts';

for (const route of allLocalizedRoutes) {
  for (const theme of ['light', 'dark']) {
    test(`${route.routeKey} is accessible in ${theme}`, async ({ page }) => {
      await page.goto(route.path);
      await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
    });
  }
}
