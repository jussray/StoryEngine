import { test, expect } from '@playwright/test';
import { CREATOR_BOOTSTRAP_KEY } from './session.js';

test('public portal exposes no creator tools, rejects an invalid sign-in, and returns to its entrance', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.dismiss(); });

  await page.goto('/front_door.html');
  await expect(page.locator('#guestPortal')).toBeVisible();
  await expect(page.locator('#guestLogin')).toBeHidden();
  await expect(page.locator('#creatorShell')).toBeHidden();
  await expect(page.locator('#vision')).toBeHidden();
  await expect(page.locator('.format-rail')).toHaveCount(0);

  await page.getByRole('button', { name: /Enter StoryEngine/ }).click();
  await expect(page.locator('#guestLogin')).toBeVisible();
  await expect(page.locator('#creatorShell')).toBeHidden();

  await page.getByLabel('Account access key').fill('invalid-storyengine-test-key');
  const denied = page.waitForResponse(response =>
    response.url().endsWith('/api/auth/session') &&
    response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: /^Sign in/ }).click();
  expect((await denied).status()).toBe(401);
  await expect(page.getByRole('alert')).toContainText('Sign-in failed');
  await expect(page.locator('#creatorShell')).toBeHidden();
  await expect(page.getByLabel('Account access key')).toHaveValue('');

  await page.getByRole('button', { name: /Back to the storybook/ }).click();
  await expect(page.locator('#guestPortal')).toBeVisible();
  await expect(page.locator('#guestLogin')).toBeHidden();
  expect(dialogs).toEqual([]);
});

test('real creator sign-in mints an HttpOnly cookie, reveals creator flow and logout revokes access', async ({ page }) => {
  await page.goto('/front_door.html?view=login');
  await expect(page.locator('#guestLogin')).toBeVisible();
  await page.getByLabel('Account access key').fill(CREATOR_BOOTSTRAP_KEY);
  await page.getByRole('button', { name: /^Sign in/ }).click();

  await expect(page.locator('#creatorShell')).toBeVisible();
  await expect(page.locator('#guestPortal')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'What do you want to create?' })).toBeVisible();

  const sessionCookies = (await page.context().cookies()).filter(cookie => cookie.name === 'l99_session');
  expect(sessionCookies).toHaveLength(1);
  expect(sessionCookies[0].httpOnly).toBe(true);
  expect(sessionCookies[0].sameSite).toBe('Strict');
  expect(await page.evaluate(() => ({
    local: localStorage.getItem('l99_api_key'),
    session: sessionStorage.getItem('l99_api_key')
  }))).toEqual({ local: null, session: null });

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('#guestPortal')).toBeVisible();
  await expect(page.locator('#creatorShell')).toBeHidden();

  const protectedPage = await page.request.get('/story_engine.html', { failOnStatusCode: false });
  expect(protectedPage.status()).toBe(401);
  const session = await page.request.get('/api/auth/me', { failOnStatusCode: false });
  expect(session.status()).toBe(401);
});


test('mobile entrance and account sign-in are readable without public navigation cards', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/front_door.html');
  await expect(page.locator('#guestPortal')).toBeVisible();
  await expect(page.getByRole('button', { name: /Enter StoryEngine/ })).toBeInViewport();
  await expect(page.locator('.format-rail')).toHaveCount(0);

  await page.getByRole('button', { name: /Enter StoryEngine/ }).click();
  await expect(page.getByLabel('Account access key')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Sign in/ })).toBeInViewport();
  await expect(page.locator('#creatorShell')).toBeHidden();

  const horizontalOverflow = await page.evaluate(() =>
    document.documentElement.scrollWidth > window.innerWidth + 2
  );
  expect(horizontalOverflow).toBe(false);
});
