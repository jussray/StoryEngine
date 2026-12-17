import {test, expect} from '@playwright/test';

test('storybook entrance displays five visibly distinct genres and approved slogan', async ({page}) => {
  await page.goto('/front_door.html');
  const portal = page.locator('#guestPortal');
  await expect(portal).toBeVisible();
  await expect(page.getByRole('heading',{name:'StoryEngine'}).first()).toBeVisible();
  await expect(portal).toContainText('Ready to tell a story?');
  const art = portal.locator('img.storybook-reference');
  await expect(art).toBeVisible();
  await expect.poll(() => art.evaluate(img => img.complete && img.naturalWidth === 1536)).toBe(true);
  await expect(page.locator('#creatorShell')).toBeHidden();
  await expect(page.locator('#guestLogin')).toBeHidden();
  await expect(portal).toContainText('Turn ideas into visual stories.');
  await expect(portal.locator('.style-chips li')).toHaveText(['Anime','Cinematic','3D / Pixar','Comic','Sketch']);
  await expect(portal.locator('.feature-rail li')).toHaveCount(7);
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
    expect(frame.height / frame.width).toBeCloseTo(790 / 1024, 2);
    expect(card.y).toBeGreaterThanOrEqual(frame.y + frame.height - 2);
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
  await expect(page.getByRole('link',{name:'Create an account with email'})).toHaveCount(0);
  await expect(page.locator('#creatorShell')).toBeHidden();
});

for (const viewport of [{width: 1440, height: 900}, {width: 390, height: 844}]) {
  test('storybook title sits BELOW its emerging story panels at '+viewport.width+'px', async ({page}, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto('/front_door.html');
    const [panels, title, enter] = await Promise.all([
      page.locator('#guestPortal .storybook-stage').boundingBox(),
      page.locator('#guestPortal .portal-brand').boundingBox(),
      page.locator('#guestPortal .portal-entry').boundingBox()
    ]);
    expect(panels).not.toBeNull();
    expect(title).not.toBeNull();
    expect(enter).not.toBeNull();
    expect(title.y).toBeGreaterThanOrEqual(panels.y + panels.height - 3);
    expect(enter.y).toBeGreaterThanOrEqual(title.y + title.height - 3);
    await expect(page.getByRole('heading', {name:'StoryEngine'})).toHaveCSS('clip-path', 'inset(50%)');
    await page.screenshot({path:testInfo.outputPath('portal.png'), animations:'disabled'});
    await page.locator('#enterBtn').click();
    await expect(page.locator('#guestLogin .login-brand')).toHaveCSS('clip-path', 'inset(50%)');
    await expect(page.getByRole('heading', {name:'Your stories are waiting.'})).toBeInViewport();
    await expect.poll(() => page.locator('.login-reference-stage img').evaluate(img => img.complete && img.naturalWidth === 1024)).toBe(true);
    await page.screenshot({path:testInfo.outputPath('entry.png'), animations:'disabled'});
  });
}
