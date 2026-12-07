import { defineConfig } from '@playwright/test';

const channel = process.env.CLARIVEYRA_BROWSER_CHANNEL ?? process.env.CLARIFYAI_BROWSER_CHANNEL;

export default defineConfig({
  testDir: './tests/e2e',
  workers: 1,
  timeout: 45000,
  use: {
    browserName: 'chromium',
    ...(channel ? { channel } : {}),
    trace: 'retain-on-failure',
  },
});
