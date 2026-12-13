import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPublicSignupHandlers} from '../lib/publicAccountSignup.js';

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
  assert.match(html,/id="loginAccessKey"/);
  assert.match(html,/id="emailLoginForm"/);
  assert.match(html,/<!-- PUBLIC_ACCOUNT_SIGNUP -->/);
  assert.match(html,/window\.L99Auth\.signInWithAccessKey/);
  assert.equal((html.match(/<figure class="storybook-panel(?: |")/g)||[]).length,5);
  assert.match(html,/panel-comic-original\.svg/);
  assert.match(css,/@media \(prefers-reduced-motion:reduce\)/);
});

test('each story genre has its own source art and Real Life centers the realistic girl', () => {
  const html = readFileSync(new URL('../public/front_door.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/storybook-entry.css', import.meta.url), 'utf8');
  const expected = [
    ['Anime', 'panel-headphones.jpg'],
    ['Horror', 'panel-moonlit-castle.jpg'],
    ['Real Life', 'hero-art.jpg'],
    ['Cartoon', 'panel-lanterns-cat.jpg'],
    ['Comic', 'panel-comic-original.svg']
  ];
  const frames = [...html.matchAll(/<figure class="storybook-panel(?: [^"]*)?">\s*<img src="([^"]+)"[^>]*>\s*<figcaption>([^<]+)<\/figcaption>\s*<\/figure>/g)]
    .map(match => [match[2], match[1].split('/').at(-1)]);
  assert.deepEqual(frames, expected);
  assert.match(css, /#guestPortal \.storybook-panel:nth-child\(3\) img\s*\{[^}]*object-position:\s*38% center/);
});

test('authenticated Comic Polaroid uses unmistakable inked comic artwork', () => {
  const html = readFileSync(new URL('../public/front_door.html', import.meta.url), 'utf8');
  const creatorStart = html.indexOf('<main id="creatorShell"');
  const creatorEnd = html.indexOf('id="shapeView"', creatorStart);
  assert.ok(creatorStart >= 0 && creatorEnd > creatorStart);
  const collage = html.slice(creatorStart, creatorEnd);
  assert.match(collage, /<figure class="polaroid">\s*<img src="\/assets\/story\/panel-comic-original\.svg"[^>]*\/>\s*<span>Comic<\/span>\s*<\/figure>/);
});
