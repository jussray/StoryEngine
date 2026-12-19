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
  // Reference blueprint 2026-12-17 elements, auth truth preserved above.
  assert.match(html, /class="se-logo"/);
  assert.match(html, /Turn ideas into visual stories\./);
  assert.match(html, /Same<br \/>Moments/);
  assert.match(html, /Your ideas\.<br \/>Your style\./);
  for (const chip of ['Anime','Cinematic','3D / Pixar','Comic','Sketch']) assert.match(html, new RegExp(chip.replace('/','\\/')));
  for (const f of ['Image to Story','Story Templates','AI Characters','Voice + Dialog','Scenes &amp; Comics','Edit &amp; Remix','Styles &amp; Worlds']) assert.ok(html.includes(f), f);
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
