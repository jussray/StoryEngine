import {test, expect} from '@playwright/test';
import { establishBrowserSession } from './session.js';

test('storybook entrance displays only approved art and linked wordmark', async ({page}) => {
  await page.goto('/front_door.html');
  const portal = page.locator('#guestPortal');
  await expect(portal).toBeVisible();
  await expect(page.getByRole('heading',{name:'StoryEngine'}).first()).toBeVisible();
  const art = portal.locator('img.storybook-reference');
  await expect(art).toBeVisible();
  await expect.poll(() => art.evaluate(img => img.complete && img.naturalWidth === 1536)).toBe(true);
  await expect(page.locator('#creatorShell')).toBeHidden();
  await expect(page.locator('#guestLogin')).toBeHidden();
  await expect(portal.locator(':is(a,button,input,select)')).toHaveCount(1);
  await expect(portal.getByRole('link', { name: 'Enter StoryEngine' })).toHaveAttribute('href', '?view=login');
  await expect(portal.locator('.style-chips,.feature-rails,.portal-entry')).toHaveCount(0);
  await page.screenshot({path:'test-results/storybook-portal-brand.png', fullPage:true});
});

for (const viewport of [{width:1440,height:900},{width:390,height:844}]) {
  test('storybook welcome screen stays usable without a key at '+viewport.width+'px', async ({page}) => {
    await page.setViewportSize(viewport);
    await page.goto('/front_door.html');
    await expect(page.locator('#enterBtn')).toBeVisible();
    await page.locator('#enterBtn').click();
    await expect(page.locator('#guestLogin')).toBeVisible();
    await expect(page.locator('#creatorShell')).toBeHidden();
    const art = page.locator('.login-reference-stage img');
    await expect.poll(() => art.evaluate(img => img.complete && img.naturalWidth === 1024)).toBe(true);
    const [frame, card] = await Promise.all([
      page.locator('.login-reference-stage').boundingBox(),
      page.locator('.login-glass').boundingBox(),
    ]);
    expect(frame.height / frame.width).toBeCloseTo(820 / 1024, 2);
    expect(frame.y + frame.height - card.y).toBeGreaterThanOrEqual(8);
    expect(frame.y + frame.height - card.y).toBeLessThanOrEqual(30);
    await expect(page.getByLabel('Account access key')).toHaveCount(0);
    await expect(page.locator('#loginForm')).toHaveCount(0);
    const unavailable = page.getByRole('status').filter({hasText:'Account sign-in is temporarily unavailable.'});
    await expect(unavailable).toBeVisible();
    await expect(unavailable).toBeInViewport();
    await expect(unavailable).toBeFocused();
    await expect(page.getByRole('button', {name:/Back to the storybook/})).toBeInViewport();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2
    );
    expect(overflow).toBe(false);
  });
}

test('storybook respects reduced motion', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/front_door.html');
  const animation = await page.locator('.se-logo').first().evaluate(
    el => getComputedStyle(el).animationName
  );
  expect(animation).toBe('none');
});

test('public signup is not invented by the visual redesign', async ({page}) => {
  await page.goto('/front_door.html');
  await expect(page.getByRole('link',{name:'Sign Up',exact:true})).toHaveCount(0);
  await expect(page.locator('#creatorShell')).toBeHidden();
});

for (const viewport of [{width: 1440, height: 900}, {width: 390, height: 844}]) {
  test('artwork wordmark is the only entrance at '+viewport.width+'px', async ({page}, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const image = page.locator('#guestPortal .storybook-reference');
    const link = page.getByRole('link', { name: 'Enter StoryEngine' });
    const [art, hit] = await Promise.all([image.boundingBox(), link.boundingBox()]);
    expect(art).not.toBeNull();
    expect(hit).not.toBeNull();
    expect(hit.y - art.y).toBeGreaterThan(art.height * 0.60);
    expect(hit.y + hit.height).toBeLessThanOrEqual(art.y + art.height);
    expect(hit.height).toBeGreaterThanOrEqual(44);
    await expect(image).toBeInViewport({ratio:1});
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1)).toBe(true);
    await page.screenshot({path:testInfo.outputPath('portal.png'), animations:'disabled'});
    await link.focus();
    await expect(link).toBeFocused();
    await link.press('Enter');
    await expect(page).toHaveURL(/view=login/);
    await expect(page.locator('#guestLogin .login-brand')).toHaveCSS('clip-path', 'inset(50%)');
    await expect(page.getByRole('heading', {name:'StoryEngine'})).toBeInViewport();
    await expect.poll(() => page.locator('.login-reference-stage img').evaluate(img => img.complete && img.naturalWidth === 1024)).toBe(true);
    await page.screenshot({path:testInfo.outputPath('entry.png'), animations:'disabled'});
  });
}

const livePages = [
  ['/studio.html', '#forgeForm'],
  ['/story_architect.html', '#architectForm'],
  ['/chapter_builder.html', '#builderForm'],
  ['/story_engine.html', '#creationCard'],
  ['/video_studio.html', '#jobForm'],
];

test('glass is scoped to the live creator forms, not all dashboard pages', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await establishBrowserSession(page);
  for (const [path, selector] of livePages) {
    await page.goto(path);
    await expect(page.locator('body')).toHaveAttribute('data-storybook-scroll', '');
    await expect(page.locator(selector)).toHaveCSS('backdrop-filter', 'blur(16px) saturate(1.26)');
    await expect(page.locator(selector)).toBeVisible();
  }
  await page.goto('/release_gate.html');
  await expect(page.locator('link[href*="storybook-live-glass.css"]')).toHaveCount(0);
});

test('creator choices, keyboard focus, and reduced motion still work', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await establishBrowserSession(page);
  await page.goto('/story_engine.html');
  await expect(page.locator('body')).toHaveCSS('scroll-behavior', 'auto');
  await page.getByRole('button', { name: /Movie/ }).click();
  await expect(page.locator('[data-medium="movie"]')).toHaveClass(/active/);
  await page.getByLabel('Your idea').fill('A story about a clock that remembers music.');
  await expect(page.getByLabel('Your idea')).toHaveValue('A story about a clock that remembers music.');
  await expect(page.getByLabel('Your idea')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)).toBe(true);
});
