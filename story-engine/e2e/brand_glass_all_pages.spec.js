import {test, expect} from '@playwright/test';

// Full /brand glass layer: representative page families (front door, app
// shell, dashboard, studio) all render the shared layer with no overflow,
// and screenshots land as CI artifacts for the Media View Gate.
const PAGES = [
  'front_door.html',
  'story_home.html',
  'story_engine.html',
  'studio.html',
  'movie.html',
  'video_studio.html',
  'mission_control.html',
  'chapters.html'
];

for (const name of PAGES) {
  test(`brand glass renders on ${name}`, async ({page}) => {
    await page.goto('/' + name);
    const linked = await page.evaluate(() =>
      [...document.querySelectorAll('link[rel="stylesheet"]')]
        .some((link) => link.getAttribute('href') === '/brand-glass.css'));
    expect(linked).toBe(true);
    const scroll = await page.evaluate(() =>
      getComputedStyle(document.documentElement).scrollBehavior);
    expect(scroll).toBe('smooth');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2);
    expect(overflow).toBe(false);
    await page.screenshot({
      path: 'test-results/brand-glass-' + name.replace('.html', '.png'),
      fullPage: true
    });
  });
}

test('brand glass respects reduced motion', async ({page}) => {
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.goto('/story_home.html');
  const scroll = await page.evaluate(() =>
    getComputedStyle(document.documentElement).scrollBehavior);
  expect(scroll).toBe('auto');
});
