import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const releaseReview = process.env.THECLOCKPOKER_E2E_RELEASE_REVIEW === '1';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  workers: 1,
  timeout: 120_000,
  outputDir: 'artifacts/test-results',
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  use: { trace: 'on' },
  reporter: releaseReview
    ? [
        ['list'],
        ['html', { open: 'never', outputFolder: join(process.cwd(), 'e2e/packaged/artifacts/playwright-report') }],
      ]
    : [['list']],
});
