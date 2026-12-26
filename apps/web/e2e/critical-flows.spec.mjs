import { test, expect } from '@playwright/test';
import { E2E_FIXTURES } from './fixtures.mjs';

async function loginThroughUi(page, { cafeSlug, username = '', password }) {
    await page.goto('/login');
    await page.locator('#email').fill(cafeSlug);
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(password);
    await page.getByRole('button', { name: 'Sign In' }).click();
}

test.describe('CafeChaska critical E2E flows (local PGlite)', () => {
    test('1. Owner login and logout', async ({ page }) => {
        await loginThroughUi(page, {
            cafeSlug: E2E_FIXTURES.cafeSlug,
            password: E2E_FIXTURES.ownerPassword,
        });

        await expect(page).toHaveURL(new RegExp(`/${E2E_FIXTURES.cafeSlug}/dashboard`));
        await expect(page.getByRole('heading', { name: E2E_FIXTURES.cafeName }).first()).toBeVisible();

        await page.getByRole('button', { name: 'Logout' }).click();
        await expect(page).toHaveURL(/\/login$/);
    });

    test('2. Forced password change for a new staff member', async ({ page }) => {
        await loginThroughUi(page, {
            cafeSlug: E2E_FIXTURES.cafeSlug,
            username: E2E_FIXTURES.staffTempUsername,
            password: E2E_FIXTURES.staffTempPassword,
        });

        await expect(page).toHaveURL(new RegExp(`/${E2E_FIXTURES.cafeSlug}/change-password`));
        await expect(page.getByRole('heading', { name: 'Set Your New Password' })).toBeVisible();

        await page.locator('#force-current-pw').fill(E2E_FIXTURES.staffTempPassword);
        await page.locator('#force-new-pw').fill(E2E_FIXTURES.staffTempNewPassword);
        await page.locator('#force-confirm-pw').fill(E2E_FIXTURES.staffTempNewPassword);
        await page.getByRole('button', { name: 'Update Password & Continue' }).click();

        await expect(page).toHaveURL(new RegExp(`/${E2E_FIXTURES.cafeSlug}/order-management`));

        await page.getByRole('button', { name: 'Logout' }).click();
        await expect(page).toHaveURL(/\/login$/);

        // Verify updated password works cleanly
        await loginThroughUi(page, {
            cafeSlug: E2E_FIXTURES.cafeSlug,
            username: E2E_FIXTURES.staffTempUsername,
            password: E2E_FIXTURES.staffTempNewPassword,
        });
        await expect(page).toHaveURL(new RegExp(`/${E2E_FIXTURES.cafeSlug}/order-management`));
    });

    test('3. Customer QR scan -> counter order -> staff order progression', async ({ browser }) => {
        const customerCtx = await browser.newContext();
        const staffCtx = await browser.newContext();
        const customerPage = await customerCtx.newPage();
        const staffPage = await staffCtx.newPage();

        try {
            await customerPage.goto(`/scan/${E2E_FIXTURES.cafeSlug}/${E2E_FIXTURES.tableId}`);
            await expect(customerPage.getByRole('heading', { name: E2E_FIXTURES.itemName })).toBeVisible();

            await customerPage.getByRole('button', { name: 'Add', exact: true }).first().click();
            await customerPage.getByRole('button', { name: /View Cart/i }).click();
            await customerPage.getByLabel('Your name (optional)').fill('Counter Guest');
            await customerPage.getByRole('button', { name: /Pay at counter \/ waiter/i }).click();
            await customerPage.getByRole('button', { name: /Place Order \(Pay at Counter\)/i }).click();

            await expect(customerPage.getByText(/Order received, please pay at counter/i)).toBeVisible();

            // Staff logs in and advances the counter order
            await loginThroughUi(staffPage, {
                cafeSlug: E2E_FIXTURES.cafeSlug,
                username: E2E_FIXTURES.staffActiveUsername,
                password: E2E_FIXTURES.staffActivePassword,
            });
            await expect(staffPage).toHaveURL(new RegExp(`/${E2E_FIXTURES.cafeSlug}/order-management`));

            await expect(staffPage.getByText('Counter Guest')).toBeVisible();
            await staffPage.getByRole('button', { name: 'Confirm for Kitchen' }).first().click();

            await staffPage.getByRole('tab', { name: /Confirmed Kitchen/i }).click();
            await staffPage.getByRole('button', { name: 'Accept & Prepare' }).first().click();

            await staffPage.getByRole('tab', { name: /Preparing/i }).click();
            await staffPage.getByRole('button', { name: 'Mark Ready' }).first().click();

            await staffPage.getByRole('tab', { name: /Ready \/ Served/i }).click();
            await staffPage.getByRole('button', { name: 'Complete Order' }).first().click();

            await staffPage.getByRole('tab', { name: /Completed \/ Cancelled/i }).click();
            await expect(staffPage.getByText('Counter Guest')).toBeVisible();
        } finally {
            await customerCtx.close();
            await staffCtx.close();
        }
    });

    test('4. Customer UPI order -> UTR submission -> staff approval -> customer sees confirmation', async ({ browser }) => {
        const customerCtx = await browser.newContext();
        const staffCtx = await browser.newContext();
        const customerPage = await customerCtx.newPage();
        const staffPage = await staffCtx.newPage();

        try {
            await customerPage.goto(`/scan/${E2E_FIXTURES.cafeSlug}/${E2E_FIXTURES.tableId}`);
            await expect(customerPage.getByRole('heading', { name: E2E_FIXTURES.itemName })).toBeVisible();

            await customerPage.getByRole('button', { name: 'Add', exact: true }).first().click();
            await customerPage.getByRole('button', { name: /View Cart/i }).click();
            await customerPage.getByLabel('Your name (optional)').fill('UPI Guest');
            await customerPage.getByRole('button', { name: /Pay online \(UPI\)/i }).click();
            await customerPage.getByRole('button', { name: /Continue to UPI Pay/i }).click();

            await expect(customerPage.locator('#utr-input')).toBeVisible();
            await customerPage.locator('#utr-input').fill('123456789012');
            await customerPage.getByRole('button', { name: /I have paid.*Submit UTR/i }).click();

            await expect(customerPage.getByText('Waiting for payment verification')).toBeVisible();

            // Staff approves claimed UPI payment
            await loginThroughUi(staffPage, {
                cafeSlug: E2E_FIXTURES.cafeSlug,
                username: E2E_FIXTURES.staffActiveUsername,
                password: E2E_FIXTURES.staffActivePassword,
            });
            await expect(staffPage).toHaveURL(new RegExp(`/${E2E_FIXTURES.cafeSlug}/order-management`));

            await staffPage.getByRole('tab', { name: /Awaiting UPI Payment/i }).click();
            await expect(staffPage.getByText('123456789012')).toBeVisible();
            await staffPage.getByRole('button', { name: 'Payment received' }).first().click();

            // Customer sees Order confirmed after reload / status check
            await customerPage.reload();
            await expect(customerPage.getByText(/Order confirmed/i)).toBeVisible();
        } finally {
            await customerCtx.close();
            await staffCtx.close();
        }
    });

    test('5. Staff cannot access owner-only pages', async ({ page }) => {
        await loginThroughUi(page, {
            cafeSlug: E2E_FIXTURES.cafeSlug,
            username: E2E_FIXTURES.staffActiveUsername,
            password: E2E_FIXTURES.staffActivePassword,
        });
        await expect(page).toHaveURL(new RegExp(`/${E2E_FIXTURES.cafeSlug}/order-management`));

        await page.goto(`/${E2E_FIXTURES.cafeSlug}/settings`);
        await expect(page).toHaveURL(new RegExp(`/${E2E_FIXTURES.cafeSlug}/order-management`));

        const settingsRes = await page.evaluate(async () => {
            const res = await fetch('/api/cafe/settings', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Hijacked Name' }),
            });
            return res.status;
        });
        expect(settingsRes).toBe(403);
    });

    test('6. Suspended cafe blocks customer ordering with clear message', async ({ page }) => {
        await page.goto(`/scan/${E2E_FIXTURES.suspendedSlug}/${E2E_FIXTURES.suspendedTableId}`);
        await expect(page.getByRole('heading', { name: E2E_FIXTURES.suspendedItemName })).toBeVisible();

        await page.getByRole('button', { name: 'Add', exact: true }).first().click();
        await page.getByRole('button', { name: /View Cart/i }).click();
        await page.getByRole('button', { name: /Place Order \(Pay at Counter\)/i }).click();

        await expect(
            page.getByText('This cafe is temporarily unable to take online orders')
        ).toBeVisible();
    });

    test('7. Public SEO routes (robots.txt, sitemap.xml, manifest) and private noindex tags serve cleanly', async ({ page }) => {
        const robotsRes = await page.request.get('/robots.txt');
        expect(robotsRes.status()).toBe(200);
        const robotsText = await robotsRes.text();
        expect(robotsText).toContain('Disallow: /superadmin/');
        expect(robotsText).toContain('Disallow: /scan/');

        const sitemapRes = await page.request.get('/sitemap.xml');
        expect(sitemapRes.status()).toBe(200);
        const sitemapXml = await sitemapRes.text();
        expect(sitemapXml).toContain('/login');
        expect(sitemapXml).not.toContain('/superadmin');

        const manifestRes = await page.request.get('/manifest.webmanifest');
        expect(manifestRes.status()).toBe(200);

        await page.goto('/superadmin/login');
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/i);

        await page.goto(`/scan/${E2E_FIXTURES.cafeSlug}/${E2E_FIXTURES.tableId}`);
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/i);
    });
});
