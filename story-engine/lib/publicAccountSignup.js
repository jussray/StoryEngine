import {randomBytes} from 'node:crypto';
import {json} from './miniRouter.js';
import {createPublicAccountFlowStore} from './publicAccountFlowStore.js';
import {preparePublicAccountEmailRequest, resolvePublicAuthTarget} from './publicAccountIdentity.js';
import {confirmPublicAccountSignup} from './publicAccountSignupCallback.js';
import {carriesExplicitCredentialHeaders} from './securityContext.js';

const HOST = 'storyengine.jussco.company';
const ORIGIN = 'https://' + HOST;
export const SIGNUP_PAGE = '/signup';
export const SIGNUP_START = '/api/auth/public-account/signup';
export const SIGNUP_CONFIRM = '/auth/confirm';
export const SIGNUP_UNAVAILABLE = '/signup/confirmation-unavailable';
export const SIGNUP_COOKIE = '__Secure-storyengine_signup';
export const SIGNUP_TTL_SECONDS = 600;
const HANDLE = /^[A-Za-z0-9_-]{43}$/;
const PROVIDER_CODE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ACCEPTED = Object.freeze({status: 'check_email'});
const FAILED = Object.freeze({error: 'signup_unavailable'});

export function isPublicSignupHost(req, env = process.env) {
  return env.STORYENGINE_PUBLIC_ACCOUNT_SIGNUP === 'enabled' &&
    env.STORYENGINE_PUBLIC_ACCOUNT_LOGIN === 'enabled' &&
    Boolean(resolvePublicAuthTarget(env)) &&
    req.headers?.host === HOST &&
    (req.socket?.encrypted === true || req.headers?.['x-forwarded-proto'] === 'https');
}

export function isPublicSignupStart(req, pathname, env = process.env) {
  return req.method === 'POST' && pathname === SIGNUP_START && isPublicSignupHost(req, env);
}

function cookieHandle(header) {
  if (typeof header !== 'string' || header.length > 8192) return null;
  const matches = header.split(';').map(value => value.trim()).filter(value => value.startsWith(SIGNUP_COOKIE + '='));
  const value = matches.length === 1 ? matches[0].slice(SIGNUP_COOKIE.length + 1) : '';
  return HANDLE.test(value) ? value : null;
}

function pageHeaders(res, nonce = '') {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Content-Security-Policy', "default-src 'none'; " + (nonce ? "script-src 'nonce-" + nonce + "'; connect-src 'self'; " : '') +
    "style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
}

function html(res, status, body, nonce) {
  pageHeaders(res, nonce);
  res.writeHead(status, {'Content-Type': 'text/html; charset=utf-8'});
  res.end(body);
}

function redirect(res, path) {
  res.writeHead(303,{Location:path});
  return res.end();
}

function signupDocument(nonce) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Create a StoryEngine account</title>
<style>body{margin:0;background:#131525;color:#f5eee8;font:1rem/1.5 system-ui}main{max-width:28rem;padding:2rem;margin:8vh auto}a{color:#f3ca82}label,input,button{display:block}label{margin-top:1rem}input,button{box-sizing:border-box;width:100%;padding:.7rem;font:inherit}button{margin-top:1rem}a:focus-visible,input:focus-visible,button:focus-visible{outline:3px solid #f3ca82;outline-offset:3px}</style></head>
<body><main><a href="/">StoryEngine sign-in</a><h1>Create your account</h1><p>Confirm your email before signing in. Open the link in the same browser.</p>
<form id="signup" method="post" action="${SIGNUP_START}"><label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" maxlength="254" required>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="256" required>
<button type="submit">Send confirmation link</button></form><p id="signup-status" role="status" aria-live="polite"></p></main>
<script nonce="${nonce}">const form=document.querySelector('#signup'), status=document.querySelector('#signup-status');
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(!form.reportValidity())return;
  const button=form.querySelector('button'), password=form.elements.namedItem('password');
  if(button.disabled)return;
  button.disabled=true;
  status.textContent='Checking your signup request…';
  try{
    const response=await fetch(form.action,{method:'POST',redirect:'error',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:form.elements.namedItem('email').value,password:password.value})});
    if(response.status!==202)throw Error();
    status.textContent='If your address can be registered, check your email for a confirmation link.';
  }catch{status.textContent='Signup could not start. Check the form or try again later.'}
  finally{password.value='';button.disabled=false;}
});</script></body></html>`;
}

const confirmationFailed = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Confirmation unavailable</title></head><body><main><h1>Confirmation unavailable</h1><p>This link may be expired or opened in a different browser. <a href="/signup">Start again</a> or <a href="/">return to sign-in</a>.</p></main></body></html>';

export function createPublicSignupHandlers({db, env = process.env, fetchImpl = globalThis.fetch,
  clock = Date.now, writeBrowserToken} = {}) {
  let flowStore;
  const store = () => flowStore ??= createPublicAccountFlowStore(db, {clock, ttlMs: SIGNUP_TTL_SECONDS * 1000});
  let windowStart = 0;
  let attempts = 0;
  return {
    page(req,res) {
      if (!isPublicSignupHost(req,env)) {
        pageHeaders(res);
        return json(res,404,{error:'not_found'});
      }
      const nonce = randomBytes(18).toString('base64');
      return html(res, 200, signupDocument(nonce), nonce);
    },
    async start(req,res) {
      pageHeaders(res);
      if (!isPublicSignupStart(req,SIGNUP_START,env)) return json(res,404,{error:'not_found'});
      if (req.headers?.origin !== ORIGIN || req.headers?.['sec-fetch-site'] !== 'same-origin' ||
          !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || '') ||
          carriesExplicitCredentialHeaders(req)) return json(res,403,{error:'public_account_origin_forbidden'});
      const input = req.body;
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join(',') !== 'email,password' ||
          typeof input.password !== 'string' || input.password.length < 8 || input.password.length > 256)
        return json(res,400,{error:'invalid_signup_input'});
      const transport = preparePublicAccountEmailRequest('signup',input,{env});
      if (!transport) return json(res,400,{error:'invalid_signup_input'});
      const now = clock();
      if (now - windowStart >= 60_000) {windowStart = now; attempts = 0;}
      if (++attempts > 12) return json(res,429,{error:'too_many_attempts'});
      let handle;
      try {
        handle = store().begin('signup', transport.verifier);
        const provider = resolvePublicAuthTarget(env);
        const response = await fetchImpl(transport.url,{
          method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
          headers:{apikey:provider.key, Accept:'application/json','Content-Type':'application/json'},
          body:JSON.stringify(transport.body)
        });
        // An already-registered address can be a provider 400/422. Match the
        // same public response and handle lifetime as the normal request.
        if (response.status !== 400 && response.status !== 422) {
          if (!response.ok) throw Error('provider unavailable');
          const result = await response.json();
          if (!result || typeof result !== 'object' || Array.isArray(result) ||
              result.access_token || result.refresh_token || result.session)
            throw Error('unexpected signup session');
        }
        writeBrowserToken(res, handle);
        return json(res,202,ACCEPTED);
      } catch {
        if (handle) {
          try { store().consume('signup',handle); } catch {}
        }
        return json(res,503,FAILED);
      }
    },
    unavailable(req,res) {
      if (!isPublicSignupHost(req,env)) {
        pageHeaders(res);
        return json(res,404,{error:'not_found'});
      }
      return html(res,400,confirmationFailed);
    },
    async confirm(req,res) {
      pageHeaders(res);
      if (!isPublicSignupHost(req,env)) return json(res,404,{error:'not_found'});
      if ((req.headers?.['sec-fetch-mode'] && req.headers['sec-fetch-mode'] !== 'navigate') ||
          (req.headers?.['sec-fetch-dest'] && req.headers['sec-fetch-dest'] !== 'document'))
        return redirect(res,SIGNUP_UNAVAILABLE);
      const query = new URL(req.url,ORIGIN).searchParams;
      const codes = query.getAll('code');
      const handle = cookieHandle(req.headers?.cookie);
      if (!handle || codes.length !== 1 || !PROVIDER_CODE.test(codes[0]) || query.has('error') || query.has('error_code'))
        return redirect(res,SIGNUP_UNAVAILABLE);
      // Clear only the signup handle. No session, role, provider token, claims
      // or credentials are issued to the browser by this callback.
      writeBrowserToken(res,'');
      let result;
      try {result = await confirmPublicAccountSignup({store:store(),browserToken:handle,code:codes[0]}, {env,fetchImpl});}
      catch {result = {confirmed:false};}
      return redirect(res,result.confirmed ? '/' : SIGNUP_UNAVAILABLE);
    }
  };
}
