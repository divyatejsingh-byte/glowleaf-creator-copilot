import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  use: { baseURL: 'http://localhost:3112', headless: true },
  // Serves the production build (run `npm run build` first). RATE_LIMIT is raised: all tests share one client IP.
  webServer: {
    command: 'npx next start -p 3112',
    url: 'http://localhost:3112/api/health',
    reuseExistingServer: false,
    timeout: 60_000,
    env: { RATE_LIMIT_HEAVY_PER_MIN: '1000', RATE_LIMIT_PER_MIN: '10000' },
  },
});
