import {test, expect} from '@playwright/test';
import { establishBrowserSession } from './session.js';

test('storybook entrance displays only approved art and linked wordmark', async ({page}) => {
  await page.goto('/front_door.html?view=storybook');
  const portal = page.locator('#guestPortal');
  await expect(portal).toBeVisible();
  await expect(page.getByRole('heading',{name:'StoryEngine'}).first()).toBeVisible();
  const art = portal.locator('img.storybook-reference');
  await expect(art).toBeVisible();
  await expect.poll(() => art.evaluate(img => img.complete && img.naturalWidth === 1536)).toBe(true);
  await expect(page.locator('#creatorShell')).toBeHidden();
  await expect(page.locator('#guestLogin')).toBeHidden();
  await expect(portal.locator(':is(a,button,input,select)')).toHaveCount(1);
  await expect(portal.getByRole('link', { name: 'StoryEngine' })).toHaveAttribute('href', '?view=login');
  await expect(portal.locator('.style-chips,.feature-rails,.portal-entry')).toHaveCount(0);
  await page.screenshot({path:'test-results/storybook-portal-brand.png', fullPage:true});
});

for (const viewport of [{width:1440,height:900},{width:390,height:844}]) {
  test('storybook welcome screen stays usable without a key at '+viewport.width+'px', async ({page}) => {
    await page.setViewportSize(viewport);
    await page.goto('/front_door.html?view=storybook');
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
    const back = page.getByRole('button', {name:/Back to the storybook/});
    await back.scrollIntoViewIfNeeded();
    await expect(back).toBeInViewport();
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
    await page.goto('/?view=storybook');
    const image = page.locator('#guestPortal .storybook-reference');
    const link = page.getByRole('link', { name: 'StoryEngine' });
    const [art, hit] = await Promise.all([image.boundingBox(), link.boundingBox()]);
    expect(art).not.toBeNull();
    expect(hit).not.toBeNull();
    expect(hit.x - art.x).toBeCloseTo(art.width * 0.24, 0);
    expect((hit.y + hit.height / 2) - art.y).toBeCloseTo(art.height * 0.745, 0);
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
    await expect(page.locator(selector)).toHaveCSS('backdrop-filter', /^blur\((16|17)px\) saturate\((1\.26|1\.45)\)$/);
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

const followOnPages = [
  'chapter_builder','chapters','control_room','creative_profile','decision_dashboard','events_view',
  'ip_studio','learning_dashboard','lindymode_dashboard','mission_control','movie','ooda_dashboard',
  'outline','performance_dashboard','recovery_dashboard','release_gate','runtime_dashboard','story_architect',
  'story_engine','story_home','story_universe','studio','video_studio'
];
test('all eligible follow-on pages serve the pinned glass theme without opening Outline', async ({page}) => {
  await establishBrowserSession(page);
  for(const path of followOnPages){
    const response=await page.request.get('/'+path+'.html',{maxRedirects:0});
    if(path==='outline') { expect(response.status(),path).toBe(404); continue; }
    expect(response.status(),path).toBe(200);
    const html=await response.text();
    expect(html,path).toMatch(/<body[^>]*data-story-ref/);
    expect(html,path).toMatch(/story-reference-glass\.css\?v=[a-f0-9]{16}/);
  }
  await page.goto('/studio.html');
  expect(await page.locator('body').evaluate(node=>getComputedStyle(node).backgroundImage)).toContain('radial-gradient');
});
for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
  test('creator-desk reference, real glass and usable scroll at '+viewport.width+'px',async ({page}, testInfo)=>{
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('#guestPortal')).toBeVisible();
    await expect(page.locator('#guestLogin')).toBeHidden();
    const motion=page.locator('#storybookMotion');
    await expect.poll(()=>motion.evaluate(v=>v.readyState>=2 && v.currentTime>0)).toBe(true);
    await page.screenshot({path:testInfo.outputPath('video-first.png')});
    await page.getByRole('link',{name:'StoryEngine'}).click();
    await expect(page).toHaveURL(/view=login/);
    await expect(page.locator('#guestPortal')).toBeHidden();
    const glass=page.locator('#guestLogin .login-glass');
    const stage=page.locator('.login-reference-stage');
    const art=stage.locator('img');
    await expect.poll(()=>art.evaluate(img=>img.complete&&img.naturalWidth===1024)).toBe(true);
    await expect(stage).toHaveCSS('overflow','hidden');
    await expect(glass).toHaveCSS('backdrop-filter',/blur/);
    await expect(page.locator('#creatorShell')).toBeHidden();
    await expect(page.getByRole('button',{name:/continue with (google|apple)/i})).toHaveCount(0);
    await page.screenshot({path:testInfo.outputPath('login-reference.png'),fullPage:true});
    await page.getByText('StoryEngine help',{exact:true}).click();
    await expect(page.getByRole('heading',{name:'Find your next page'})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2)).toBe(true);
    await page.emulateMedia({reducedMotion:'reduce'});
    expect(await stage.evaluate(el=>getComputedStyle(el,'::after').animationName)).toBe('none');
    expect(await page.evaluate(()=>getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');
    await establishBrowserSession(page);
    await page.goto('/studio.html');
    const header=page.locator('body > header');
    await expect(header).toHaveCSS('position','sticky');
    await expect(header).toHaveCSS('backdrop-filter',/blur/);
    await page.getByText('Studio guide',{exact:true}).click();
    await page.screenshot({path:testInfo.outputPath('studio-reference.png'),fullPage:true});
    await page.getByRole('link',{name:'Open Story Architect →'}).first().click();
    await expect(page.locator('#architectForm')).toBeVisible();
  });
}

test('the exact entrance video supports iPhone-style range requests and a no-motion poster', async ({page})=>{
  const source='/assets/front-door/storyengine-entrance.mp4';
  const range=await page.request.get(source,{headers:{Range:'bytes=0-1'}});
  expect(range.status()).toBe(206);
  expect(range.headers()['content-type']).toBe('video/mp4');
  expect(range.headers()['content-range']).toBe('bytes 0-1/1843357');
  expect((await range.body()).length).toBe(2);
  expect((await page.request.get(source,{headers:{Range:'bytes=9999999-'}})).status()).toBe(416);
  const head=await page.request.head(source);
  expect(head.headers()['content-length']).toBe('1843357');
  expect((await head.body()).length).toBe(0);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/');
  await expect(page.locator('.storybook-reference')).toBeVisible();
  await expect(page.locator('#storybookMotion')).toBeHidden();
  await expect(page.locator('.storybook-caption-mask')).toBeHidden();
  await expect(page.getByRole('link',{name:'StoryEngine'})).toBeVisible();
});

test('the exact first entrance auto-fits both orientations and its artwork-only wordmark remains interactive',async ({page})=>{
  await page.goto('/');
  const video=page.locator('#storybookMotion');
  const entry=page.getByRole('link',{name:'StoryEngine'});
  await expect.poll(()=>video.evaluate(v=>[v.videoWidth,v.videoHeight])).toEqual([818,512]);
  await expect(video).toHaveCSS('object-fit','contain');
  await expect(video).toHaveCSS('clip-path','none');
  const captionMask=page.locator('.storybook-caption-mask');
  await expect(captionMask).toBeVisible();
  await expect(captionMask).toHaveText('Juss & Co');
  await expect(captionMask).toHaveCSS('pointer-events','none');
  for(const viewport of [{width:320,height:568},{width:390,height:844},{width:844,height:390},{width:1920,height:700}]){
    await page.setViewportSize(viewport);
    await expect(video).toBeInViewport({ratio:1});
    await expect(entry).toBeInViewport({ratio:1});
    const frame=await video.boundingBox();
    expect(frame.width/frame.height).toBeCloseTo(818/512,2);
    const mask=await captionMask.boundingBox();
    expect(mask.x).toBeCloseTo(frame.x,0);
    expect(mask.y+mask.height).toBeCloseTo(frame.y+frame.height,0);
    expect(mask.width/frame.width).toBeCloseTo(152/818,3);
    expect(mask.height/frame.height).toBeCloseTo(22/512,3);

    expect(frame.width).toBeLessThanOrEqual(viewport.width+1);
    expect(frame.height).toBeLessThanOrEqual(viewport.height+1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  }
  await expect(entry).toHaveText('');
  await expect(entry).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await expect(video).toHaveAttribute('loop','');
  await expect(video).toHaveAttribute('playsinline','');
  await entry.click();
  await expect(page.locator('#guestLogin .login-glass')).toHaveCSS('backdrop-filter',/blur/);
  await expect(page.getByRole('button',{name:/Back to the storybook/})).toHaveCSS('backdrop-filter',/blur/);
});
