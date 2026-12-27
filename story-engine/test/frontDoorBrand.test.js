import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../public/front_door.html', import.meta.url), 'utf8');
const auth = readFileSync(new URL('../public/l99_auth.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/front-door-cinematic.css', import.meta.url), 'utf8');

test('public front door has only the immersive portal and real sign-in, no tools or bottom cards', () => {
  assert.match(html, /id="guestPortal"/);
  assert.match(html, /id="guestLogin"/);
  assert.doesNotMatch(html, /loginAccessKey|Account access key|signInWithAccessKey/);
  assert.match(html, /id="emailLoginForm"/);
  assert.match(html, /id="accountUnavailable"/);
  assert.match(html, /id="creatorShell"[^>]*hidden/);
  assert.doesNotMatch(html, /class="format-rail"/);
  assert.doesNotMatch(html, /data-quick-medium=/);
  assert.doesNotMatch(html, /feature-tile/);
  assert.doesNotMatch(html, /Continue with Google|Continue with Apple/);
  const portal = html.slice(html.indexOf('id="guestPortal"'), html.indexOf('id="guestLogin"'));
  assert.match(portal, /storybook-reference\.jpg/);
  assert.match(portal, /id="enterBtn"[^>]*href="\?view=login"[^>]*aria-label="StoryEngine"[^>]*><\/a>/);
  assert.doesNotMatch(portal, /Enter StoryEngine|portal-entry/);
  assert.equal((portal.match(/<(?:a|button)\b/g) || []).length, 1);
  assert.doesNotMatch(portal, /portal-entry|sticky-note|feature-rails|style-chips/);

});

test('the founder-requested first entrance is the exact preserved clip with its original frame', () => {
  const asset = readFileSync(new URL('../public/assets/front-door/storyengine-entrance.mp4', import.meta.url));
  assert.equal(asset.length, 1843357);
  const hash = createHash('sha256').update(asset).digest('hex');
  assert.equal(hash, '2b49c39e2df2ca8cac36e4bd2985198d13b746c7d33d72e5df27dd317e5abc4d');
  assert.ok(html.includes(`src="/assets/front-door/storyengine-entrance.mp4?v=${hash.slice(0,16)}"`));
  assert.match(html, /#guestPortal\.portal-stage:not\(\.hidden\) \.storybook-stage\s*\{[^}]*width:\s*min\(100%,\s*159\.765625dvh\)[^}]*aspect-ratio:\s*818\s*\/\s*512/s);
  assert.match(html, /#guestPortal\.portal-stage #enterBtn\.storybook-wordmark-link\s*\{[^}]*left:\s*24%;[^}]*right:\s*23%;[^}]*top:\s*74\.5%/s);
  const shared = readFileSync(new URL('../public/story-reference-glass.css', import.meta.url), 'utf8');
  assert.match(shared, /object-fit:contain/);
  assert.match(shared, /@media\(prefers-reduced-motion:reduce\)\{ #guestPortal \.storybook-motion \{display:none\} \}/);
});

test('only the historical caption rectangle is masked when actual original video frames exist', () => {
  const portal = html.slice(html.indexOf('id="guestPortal"'), html.indexOf('id="guestLogin"'));
  assert.match(portal, /<span class="storybook-caption-mask" aria-hidden="true">Juss &amp; Co<\/span>/);
  assert.match(html, /#guestPortal \.storybook-caption-mask\s*\{[^}]*display: none;[^}]*left: 0; bottom: 0;[^}]*width: 18\.581907%; height: 4\.296875%;[^}]*pointer-events: none;/s);
  assert.match(html, /\[data-original-frame\] \.storybook-caption-mask \{ display: flex; \}/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{[^}]*\[data-original-frame\] \.storybook-caption-mask \{ display: none; \}/s);
  assert.match(html, /storybookMotion.readyState >= 2 && !storybookMotion.error &&\s*storybookMotion.videoWidth === 818 && storybookMotion.videoHeight === 512/);
  assert.match(html, /\['loadeddata', 'playing', 'emptied', 'error'\]/);
});

test('creator workflow remains present behind the authenticated screen', () => {
  for (const id of ['frontView','shapeView','vision','startBtn','continueBtn','ideaPreview']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /L99Auth\.currentSession/);
  assert.match(html, /L99Auth\.signInWithEmail/);
  assert.match(html, /id="signOutBtn"/);
});

test('manual sign-in is an explicit interaction and never stores the bootstrap credential', () => {
  assert.match(html, /name="storyengine-manual-auth"/);
  assert.match(auth, /signInWithAccessKey/);
  assert.match(auth, /document\.querySelector\('meta\[name="storyengine-manual-auth"\]'\)/);
  assert.doesNotMatch(auth, /localStorage\.setItem\(/);
  assert.doesNotMatch(auth, /sessionStorage\.setItem\(/);
});

test('visual composition uses background art, glass sign-in, and mobile layout', () => {
  assert.match(css, /\.guest-stage/);
  assert.match(css, /\.login-glass/);
  assert.match(css, /backdrop-filter:\s*blur/);
  assert.match(css, /@media\s*\(max-width:\s*720px\)/);
  assert.match(css, /:focus-visible/);
});

test('historical artwork is confined to the authenticated creator card', () => {
  const start = html.indexOf('<main id="creatorShell" class="app hidden">');
  const collage = html.indexOf('<div class="collage"');
  const end = html.indexOf('id="shapeView"');
  assert.ok(start >= 0 && collage > start && collage < end);
  assert.equal((html.slice(collage, end).match(/class="polaroid"/g) || []).length, 5);
});


test('format directory is inside the authenticated creator view and matches available choices', () => {
  const shell = html.indexOf('<main id="creatorShell" class="app hidden">');
  const start = html.indexOf('<ul class="medium-strip"');
  const end = html.indexOf('</ul>', start);
  assert.ok(shell >= 0 && start > shell && end > start && end < html.indexOf('id="shapeView"'));
  const listed = [...html.slice(start, end).matchAll(/<li>([^<]+)<\/li>/g)].map(m => m[1].toLowerCase());
  const choices = [...html.matchAll(/data-value="(book|movie|series|song|game|comic|podcast)"/g)].map(m => m[1]);
  assert.deepEqual(listed, choices);
  assert.equal(listed.length, 7);
});

test('public HTML pins the storybook stylesheet to its current bytes', () => {
  const bytes = readFileSync(new URL('../public/storybook-entry.css', import.meta.url));
  const fingerprint = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  assert.ok(html.includes(`href="/storybook-entry.css?v=${fingerprint}"`));
});

test('the fingerprinted glass stylesheet is opt-in only for working creator pages', () => {
  const sources = ['front_door', 'studio', 'story_architect', 'chapter_builder', 'story_engine', 'video_studio'].sort();
  const root = new URL('../public/', import.meta.url);
  const glass = readFileSync(new URL('storybook-live-glass.css', root));
  const hash = createHash('sha256').update(glass).digest('hex').slice(0, 16);
  const enabled = readdirSync(root).filter(name => name.endsWith('.html')).filter(name => {
    const source = readFileSync(new URL(name, root), 'utf8');
    if (!source.includes('/storybook-live-glass.css')) return false;
    assert.ok(source.includes(`href="/storybook-live-glass.css?v=${hash}"`), name);
    assert.match(source, /data-storybook-scroll/);
    return true;
  }).map(name => name.slice(0, -5)).sort();
  assert.deepEqual(enabled, sources);
});

test('every e2e entrance locator matches the front-door wordmark accessible name', () => {
  // Recurrence guard (2026-12-23): #242 renamed the entrance aria-label from
  // 'Enter StoryEngine' to 'StoryEngine' and updated storybook_entry.spec.js
  // but not public_auth_boundary.spec.js, so Guardrails Playwright failed on
  // main. Any future rename must update every spec in the same change.
  const label = portalEntranceLabel();
  const e2eDir = new URL('../e2e/', import.meta.url);
  const stale = [];
  for (const name of readdirSync(e2eDir).filter(n => n.endsWith('.spec.js'))) {
    const source = readFileSync(new URL(name, e2eDir), 'utf8');
    for (const match of source.matchAll(/getByRole\(\s*'link'\s*,\s*\{\s*name:\s*(?:'([^']*)'|\/([^/]*)\/[a-z]*)/g)) {
      const wanted = match[1] ?? match[2];
      if (/StoryEngine/.test(wanted) && wanted !== label && !new RegExp(wanted).test(label)) {
        stale.push(`${name}: link name ${JSON.stringify(wanted)} != entrance aria-label ${JSON.stringify(label)}`);
      }
    }
  }
  assert.deepEqual(stale, []);
});

function portalEntranceLabel() {
  const portal = html.slice(html.indexOf('id="guestPortal"'), html.indexOf('id="guestLogin"'));
  const match = portal.match(/id="enterBtn"[^>]*aria-label="([^"]*)"/);
  assert.ok(match, 'entrance link must carry an aria-label');
  return match[1];
}
