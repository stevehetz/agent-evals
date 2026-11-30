// The E2E test (#18) that `.github/workflows/e2e.yml` runs after each Vercel deploy, against
// the deployed app (never a local server): E2E_BASE_URL is the deploy's URL. A preview sits
// behind Vercel's login, so with VERCEL_AUTOMATION_BYPASS_SECRET set every request carries
// Vercel's Protection Bypass for Automation header.
import { defineConfig, devices } from '@playwright/test';

const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

export default defineConfig({
    testDir: './e2e',
    timeout: 60_000,
    expect: { timeout: 20_000 },
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['list'], ['github']] : 'list',
    use: {
        baseURL: process.env.E2E_BASE_URL || 'https://console.stevehetzel.com',
        extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : undefined,
        trace: 'retain-on-failure'
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }]
});
