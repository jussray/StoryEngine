import { test, expect } from '@playwright/test';
import { establishBrowserSession } from './session.js';

test('guest sees the video door, not the authenticated creator collage', async ({ page }) => {
  await page.goto('/front_door.html');
  await expect(page.locator('#guestPortal')).toBeVisible();
  await expect(page.locator('#guestLogin')).toBeHidden();
  await expect(page.locator('.collage')).toBeHidden();
  await expect(page.locator('.medium-strip')).toBeHidden();
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test('authenticated collage stays in flow at ' + viewport.width, async ({ page }) => {
    await page.setViewportSize(viewport);
    await establishBrowserSession(page);
    await page.goto('/front_door.html');
    await expect(page.locator('#frontTitle')).toBeVisible();
    await page.locator('.collage').scrollIntoViewIfNeeded();
    await expect(page.locator('.polaroid')).toHaveCount(5);
    await expect(page.locator('.medium-strip')).toBeVisible();
    await expect(page.locator('.medium-strip li')).toHaveText(['Book', 'Movie', 'Series', 'Song', 'Game', 'Comic', 'Podcast']);
    await expect.poll(() => page.locator('.polaroid img').evaluateAll(imgs => imgs.every(img => img.complete && img.naturalWidth > 0))).toBe(true);
    const bottom = await page.locator('.polaroid').evaluateAll(els => Math.max(...els.map(el => el.getBoundingClientRect().bottom)));
    const headingTop = await page.locator('#frontTitle').evaluate(el => el.getBoundingClientRect().top);
    expect(bottom).toBeLessThanOrEqual(headingTop);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await expect(page.locator('#startBtn')).toBeDisabled();
    await page.locator('#vision').fill('A cartographer discovers a city that moves at midnight.');
    await expect(page.locator('#startBtn')).toBeEnabled();
  });
}
