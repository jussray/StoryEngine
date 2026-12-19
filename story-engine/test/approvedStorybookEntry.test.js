import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createPublicSignupHandlers} from '../lib/publicAccountSignup.js';

// Approved static artwork stays outside public/; embed only this exact source as an image.
const comicSource = readFileSync(new URL('../assets-source/story/panel-comic-original.svg', import.meta.url), 'utf8');
const comicDataUri = 'data:image/svg+xml,' + encodeURIComponent(comicSource);

const env = {
  STORYENGINE_PUBLIC_ACCOUNT_SIGNUP: 'enabled',
  STORYENGINE_PUBLIC_ACCOUNT_LOGIN: 'enabled',
  STORYENGINE_SUPABASE_PROJECT_REF: 'iuxworqsqnyilbxrfctv',
  SUPABASE_URL: 'https://iuxworqsqnyilbxrfctv.supabase.co',
  STORYENGINE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture'
};

function pageResponse() {
  return {
    status: 0, headers: {}, body: '',
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    writeHead(code, headers = {}) { this.status = code; Object.entries(headers).forEach(([name,value]) => this.setHeader(name,value)); },
    end(body = '') { this.body = body; }
  };
}

test('storybook signup theme keeps canonical guarded account form and privacy headers', () => {
  const res = pageResponse();
  createPublicSignupHandlers({env}).page({
    method: 'GET',
    headers: {host:'storyengine.jussco.company','x-forwarded-proto':'https'},
    socket: {encrypted:false}
  },res);
  assert.equal(res.status,200);
  assert.match(res.body,/Ready to tell a story\?/);
  assert.match(res.body,/backdrop-filter:blur\(22px\)/);
  assert.match(res.body,/form id="signup" method="post" action="\/api\/auth\/public-account\/signup"/);
  assert.match(res.body,/name="email" type="email"/);
  assert.match(res.body,/name="password" type="password"/);
  assert.match(res.headers['content-security-policy'],/default-src 'none'/);
  assert.match(res.headers['content-security-policy'],/form-action 'self'/);
  assert.doesNotMatch(res.body,/Continue with Google/);
});

test('visual guest entry leaves existing authentication code and signup gate in place', () => {
  const html = readFileSync(new URL('../public/front_door.html', import.meta.url),'utf8');
  const css = readFileSync(new URL('../public/storybook-entry.css', import.meta.url),'utf8');
  assert.match(html,/Ready to tell a story\?/);
  assert.doesNotMatch(html,/loginAccessKey|Account access key|signInWithAccessKey/);
  assert.match(html,/id="emailLoginForm"/);
  assert.match(html,/<!-- PUBLIC_ACCOUNT_SIGNUP -->/);
  assert.match(html,/window\.L99Auth\.signInWithEmail/);
  assert.equal(html.split(comicDataUri).length - 1, 1);
  assert.match(css,/@media \(prefers-reduced-motion:reduce\)/);
  assert.match(html,/class="se-logo"/);
  assert.match(html,/Turn ideas into visual stories\./);
  assert.match(css,/\.sticky-note/);
  assert.match(css,/\.feature-rails/);
});

test('reference artwork is separate from the live forms', () => {
  const html = readFileSync(new URL('../public/front_door.html', import.meta.url),'utf8');
  const css = readFileSync(new URL('../public/storybook-entry.css', import.meta.url),'utf8');
  assert.ok(html.indexOf('storybook-reference.jpg') < html.indexOf('id="enterBtn"'));
  assert.ok(html.indexOf('creator-desk-reference.jpg') > html.indexOf('id="guestLogin"'));
  assert.ok(html.indexOf('creator-desk-reference.jpg') < html.indexOf('id="emailLoginForm"'));
  assert.ok(css.includes('aspect-ratio: 1024 / 820'));
  const expectedArtwork = {
    'storybook-reference.jpg': '25592061f3ec0647831916e36272683c3f4273b8105a522ba8c089aca6892a3c',
    'creator-desk-reference.jpg': '996ecbbf5431ca972a2bbe3cea482aefbb858f07ae685f67e625447f59338816',
  };
  for (const [filename, sha] of Object.entries(expectedArtwork)) {
    const reference = readFileSync(new URL('../public/assets/front-door/' + filename, import.meta.url));
    assert.equal(createHash('sha256').update(reference).digest('hex'), sha, filename);
  }
});

test('authenticated Comic Polaroid uses unmistakable inked comic artwork', () => {
  const html = readFileSync(new URL('../public/front_door.html', import.meta.url), 'utf8');
  const creatorStart = html.indexOf('<main id="creatorShell"');
  const creatorEnd = html.indexOf('id="shapeView"', creatorStart);
  assert.ok(creatorStart >= 0 && creatorEnd > creatorStart);
  const collage = html.slice(creatorStart, creatorEnd);
  const comic = collage.match(/<figure class="polaroid">\s*<img src="([^"]+)"[^>]*\/>\s*<span>Comic<\/span>\s*<\/figure>/);
  assert.equal(comic?.[1], comicDataUri);
});


test('approved comic artwork is embedded as a static image, never served as a standalone SVG', () => {
  const html = readFileSync(new URL('../public/front_door.html', import.meta.url), 'utf8');
  assert.equal(existsSync(new URL('../public/assets/story/panel-comic-original.svg', import.meta.url)), false);
  assert.doesNotMatch(comicSource, /<(?:script|foreignObject|iframe|image|a|style)\b|\s(?:on[a-z]+|(?:xlink:)?href)\s*=/i);
  for (const match of comicSource.matchAll(/url\(([^)]+)\)/g)) assert.match(match[1], /^#[A-Za-z0-9_-]+$/);
  assert.equal(html.split(comicDataUri).length - 1, 1);
  assert.equal(decodeURIComponent(comicDataUri.slice('data:image/svg+xml,'.length)), comicSource);
});


test('dedicated storybook browser coverage is included in the required guardrails command', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const workflow = readFileSync(new URL('../../.github/workflows/guardrails-playwright.yml', import.meta.url), 'utf8');
  assert.ok(pkg.scripts['test:guardrails'].split(/\s+/).includes('e2e/storybook_entry.spec.js'));
  assert.match(workflow, /npm run test:guardrails/);
});
