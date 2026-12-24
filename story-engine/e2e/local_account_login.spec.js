import { test, expect } from '@playwright/test';

test('only direct opt-in preview renders email sign-in', async ({ page, request }) => {
  const preview = process.env.STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW === 'true';
  const proxied = await request.get('/?view=login', {headers:{'x-forwarded-host':'preview.example.test'}});
  expect(await proxied.text()).not.toContain('<meta name="storyengine-local-account-preview">');
  await page.goto('/?view=login');
  await expect(page.getByLabel('Account access key')).toHaveCount(0);
  if (preview) {
    await expect(page.getByLabel('Email address')).toBeVisible();
    await expect(page.locator('#accountUnavailable')).toBeHidden();
  } else {
    await expect(page.getByLabel('Email address')).toBeHidden();
    await expect(page.locator('#accountUnavailable')).toBeVisible();
  }
});

test('a verified creator session is required before opening the studio', async ({page}) => {
  test.skip(process.env.STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW !== 'true', 'requires explicit loopback preview');
  let attempts = 0;
  let session = false;
  await page.route('**/api/auth/me', route => route.fulfill({
    status:session ? 200 : 401,
    json:session ? {authenticated:true,session:{role:'creator'}} : {error:'unauthorized'}
  }));
  await page.route('**/api/auth/public-account/login', route => {
    expect(route.request().postDataJSON()).toEqual({email:'creator@example.test',password:'fixture-password'});
    expect(route.request().headers()['x-api-key']).toBeUndefined();
    session = ++attempts === 2;
    return route.fulfill({status:session ? 201 : 401,json:{authenticated:session}});
  });
  await page.goto('/?view=login');
  await page.getByLabel('Email address').fill('creator@example.test');
  const password = page.getByLabel('Password',{exact:true});
  const submit = page.locator('#emailLoginBtn');
  await password.fill('fixture-password');
  await submit.click();
  await expect(page.locator('#emailLoginMessage')).toContainText('make sure your email is confirmed');
  await expect(page.locator('#creatorShell')).toBeHidden();
  await expect(password).toHaveValue('');
  await password.fill('fixture-password');
  await submit.click();
  await expect(page.locator('#creatorShell')).toBeVisible();
  expect(attempts).toBe(2);
  expect(await page.evaluate(() => JSON.stringify({...localStorage,...sessionStorage}))).not.toContain('fixture-password');
});

test('email code doorway uses real fields and requires verified creator session, never claims delivery', async ({page})=>{
  test.skip(process.env.STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW!=='true','requires explicit loopback preview');
  let requested=0, verified=0, session=false;
  const sessionId='session_123e4567-e89b-42d3-a456-426614174002';
  await page.route('**/api/auth/me',route=>route.fulfill({status:session?200:401,json:session?{authenticated:true,session:{role:'creator',auth_type:'session',principal_type:'human',session_id:sessionId}}:{error:'unauthorized'}}));
  await page.route('**/api/auth/public-account/request-code',route=>{
    requested++;expect(route.request().postDataJSON()).toEqual({email:'creator@example.test'});
    return route.fulfill({status:202,json:{accepted:true}});
  });
  await page.route('**/api/auth/public-account/verify-code',route=>{
    expect(route.request().postDataJSON()).toEqual({email:'creator@example.test',code:'123456'});
    session=++verified===2;return route.fulfill({status:session?201:401,json:session?{authenticated:true,session_id:sessionId}:{authenticated:false}});
  });
  await page.goto('/?view=login');
  await page.getByRole('button',{name:'Use email code'}).click();
  await page.getByLabel('Account email for code').fill('creator@example.test');
  await page.getByRole('button',{name:'Request email code'}).click();
  await expect(page.locator('#codeLoginMessage')).toContainText('If your confirmed account is eligible');
  await expect(page.locator('#creatorShell')).toBeHidden();
  const code=page.getByLabel('One-time code');
  await code.fill('123456');await page.getByRole('button',{name:'Verify code'}).click();
  await expect(page.locator('#codeLoginMessage')).toContainText('Check your email and one-time code');
  await expect(code).toHaveValue('');
  await code.fill('123456');await page.getByRole('button',{name:'Verify code'}).click();
  await expect(page.locator('#creatorShell')).toBeVisible();
  expect(requested).toBe(1);expect(verified).toBe(2);
  expect(await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}))).not.toContain('123456');
});
