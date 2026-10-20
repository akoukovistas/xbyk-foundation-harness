import { defineConfig, devices } from '@playwright/test';
import { channels, primaryChannel } from './tests/e2e/channels.ts';

// Xperience routes a request to a channel by matching the host *including its port*, so a request
// to any other origin resolves no channel and 404s every route. `tests/e2e/channels.ts` is rendered
// by the build harness from stage-spec.resolved.json and owns the origins; nothing here restates
// them, so the config and the specs cannot disagree about where a channel lives.

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 60_000,
  expect: { timeout: 10_000 },

  use: {
    // A project-level baseURL always wins over this one; it is here so that a stray `page.goto`
    // outside a project still resolves somewhere real.
    baseURL: primaryChannel.baseUrl,
    ignoreHTTPSErrors: true,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  /**
   * Two projects per channel - one for the page suites, one for the accessibility suites.
   *
   * The suite axis is the file name. The **channel axis is the tag**: every test carries its
   * channel's tag (from `channels.ts`) and each project greps for one of them, so a spec file may
   * declare tests for several channels and each test still runs exactly once, against the origin
   * that serves it. Pinning `baseURL` per project is what makes that true: a relative
   * `page.goto(route.path)` cannot reach the wrong channel.
   */
  projects: channels.flatMap((channel) => [
    {
      name: `${channel.displayName} · pages`,
      testMatch: /.*\.page\.spec\.ts/,
      grep: new RegExp(channel.tag),
      use: { ...devices['Desktop Chrome'], baseURL: channel.baseUrl },
    },
    {
      name: `${channel.displayName} · accessibility`,
      testMatch: /.*\.a11y\.spec\.ts/,
      grep: new RegExp(channel.tag),
      use: { ...devices['Desktop Chrome'], baseURL: channel.baseUrl },
    },
  ]),

  /**
   * The build harness keeps the site up for the whole stage, so this entry normally just adopts the
   * running instance. It exists for a developer running `npx playwright test` by hand.
   *
   * One entry, not one per channel: every channel is the same host process on another port, so a
   * second entry would try to start a second copy and fail to bind.
   *
   * Readiness is probed on `/_harness/health`, never on `/`: Playwright treats a 404 as "not
   * running" and would spawn a second host - and `/` legitimately 404s whenever a channel has no
   * published home page, which is exactly the state before content exists.
   */
  webServer: {
    command: 'pwsh -File tools/Start-Site.ps1',
    url: '{{HEALTH_URL}}',
    ignoreHTTPSErrors: true,
    reuseExistingServer: true,
    timeout: 300_000,
    stdout: 'ignore',
    stderr: 'pipe',
    env: {
      ASPNETCORE_ENVIRONMENT: 'Development',
      // Kentico parses the application's own command line and rejects --urls; all bindings are
      // required, because a missing one 404s a whole channel.
      ASPNETCORE_URLS: '{{BINDING_URLS}}',
    },
  },
});
