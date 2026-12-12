import { test, expect } from '@playwright/test';
import { CREATOR_BOOTSTRAP_KEY } from './session.js';
import {createPublicSignupHandlers, SIGNUP_PAGE, SIGNUP_START} from '../lib/publicAccountSignup.js';

test('public portal exposes no creator tools, rejects an invalid sign-in, and returns to its entrance', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.dismiss(); });

  await page.goto('/front_door.html');
  await expect(page.locator('#guestPortal')).toBeVisible();
  await expect(page.getByRole('link', {name:'Create an account with email'})).toHaveCount(0);
  const disabledSignup = await page.request.get('/signup', {failOnStatusCode:false});
  expect(disabledSignup.status()).toBe(404);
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

test('enabled signup browser renders canonical form and sends email/password only (no live provider)', async ({page}) => {
  const origin='https://storyengine.jussco.company', ref='iuxworqsqnyilbxrfctv';
  const env={STORYENGINE_PUBLIC_ACCOUNT_SIGNUP:'enabled',STORYENGINE_PUBLIC_ACCOUNT_LOGIN:'enabled',
    STORYENGINE_SUPABASE_PROJECT_REF:ref,SUPABASE_URL:'https://'+ref+'.supabase.co',
    STORYENGINE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture'};
  const handler=createPublicSignupHandlers({env});
  const res={status:500,headers:{},body:'',setHeader(k,v){this.headers[k.toLowerCase()]=v;},
    writeHead(status,headers={}){this.status=status;for(const [k,v] of Object.entries(headers))this.setHeader(k,v);},
    end(body){this.body=body;}};
  handler.page({headers:{host:'storyengine.jussco.company','x-forwarded-proto':'https'}},res);
  expect(res.status).toBe(200);
  await page.route(origin+SIGNUP_PAGE,route=>route.fulfill({status:res.status,headers:res.headers,body:res.body}));
  let posted;
  await page.route(origin+SIGNUP_START,async route=>{
    posted={method:route.request().method(),json:route.request().postDataJSON()};
    await route.fulfill({status:202,json:{status:'check_email'}});
  });
  await page.goto(origin+SIGNUP_PAGE);
  await expect(page.getByRole('heading',{name:'Create your account'})).toBeVisible();
  await page.getByLabel('Email address').fill('creator@example.test');
  await page.getByLabel('Password').fill('synthetic-test-password');
  await page.getByRole('button',{name:'Send confirmation link'}).click();
  await expect(page.getByRole('status')).toContainText('check your email');
  expect(posted).toEqual({method:'POST',json:{email:'creator@example.test',password:'synthetic-test-password'}});
  await expect(page.getByLabel('Password')).toHaveValue('');
});
