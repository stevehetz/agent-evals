// After each deploy (#18): the Evals pages load, show InvokeDB's data for `invokedb`, and log
// no errors. Read-only: it only opens pages.
import { expect, test, type Page } from '@playwright/test';

const PROJECT = 'invokedb';

/** Every console error and uncaught exception the app's own pages raise. */
function watch_errors(page: Page, base: string): string[] {
    const errors: string[] = [];
    const origin = new URL(base).origin;
    page.on('pageerror', e => errors.push(`uncaught: ${e.message}`));
    page.on('console', msg => {
        if (msg.type() !== 'error') return;
        // Scripts Vercel injects on previews (its toolbar) aren't the app's
        const from = msg.location().url;
        if (from && !from.startsWith(origin)) return;
        errors.push(`console: ${msg.text()}${from ? ` (${from})` : ''}`);
    });
    return errors;
}

test.describe('after a deploy', () => {
    let errors: string[] = [];

    test.beforeEach(({ page, baseURL }) => {
        errors = watch_errors(page, baseURL!);
    });

    test.afterEach(() => {
        expect(errors, 'console errors on the page').toEqual([]);
    });

    test('Evals lists the invokedb project', async ({ page }) => {
        const res = await page.goto('/evals');
        expect(res?.ok()).toBe(true);
        await expect(page.locator(`.projects-table a[href="/evals/${PROJECT}"]`)).toBeVisible();
    });

    test("the project's overview shows its runs", async ({ page }) => {
        const res = await page.goto(`/evals/${PROJECT}`);
        expect(res?.ok()).toBe(true);
        await expect(page.locator('.tiles .tile').first()).toBeVisible();
        await expect(page.locator('.tile-value').first()).not.toBeEmpty();
    });

    test('runs list and a run trace load', async ({ page }) => {
        const res = await page.goto(`/evals/${PROJECT}/runs`);
        expect(res?.ok()).toBe(true);
        const first = page.locator(`tbody a[href^="/evals/${PROJECT}/runs/"]`).first();
        await expect(first).toBeVisible();
        await first.click();
        await expect(page).toHaveURL(new RegExp(`/evals/${PROJECT}/runs/[^/?]+`));
        await expect(page.locator('h1.page-title')).toBeVisible();
        await expect(page.locator('dl.facts')).toBeVisible();
        await expect(page.locator('.waterfall, .card .empty').first()).toBeVisible();
    });

    test('time to signal shows work items', async ({ page }) => {
        const res = await page.goto(`/evals/${PROJECT}/signal`);
        expect(res?.ok()).toBe(true);
        await expect(page.locator('section.card h2').first()).toBeVisible();
    });
});
