import {randomBytes} from 'node:crypto';
import {createPublicAccountThrottle} from './publicAccountThrottle.js';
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
const SIGN_IN_PAGE = '/?view=login';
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
<style>
:root{color-scheme:dark;font-family:system-ui,sans-serif}
*{box-sizing:border-box}
body{margin:0;min-height:100svh;color:#fff3fd;font:1rem/1.55 system-ui;background:
radial-gradient(ellipse 49% 39% at 52% 20%,rgba(220,90,255,.26),transparent 90%),
radial-gradient(ellipse 64% 44% at 87% 91%,rgba(63,209,255,.2),transparent 85%),
linear-gradient(145deg,#120924 10%,#252048 56%,#0a102d 100%)}
body:before{content:'✧   ✦   ✧';position:fixed;top:3%;left:0;right:0;text-align:center;color:#e8b4ff;font-size:clamp(2rem,6vw,4rem);opacity:.65;letter-spacing:2rem;pointer-events:none}
main{position:relative;width:min(32rem,calc(100% - 2rem));padding:clamp(1.5rem,4.3vw,2.6rem);margin:clamp(4.2rem,12vh,8rem) auto 2rem;
border:1px solid rgba(255,226,253,.48);border-radius:1.5rem;
background:linear-gradient(135deg,rgba(45,21,82,.55),rgba(16,26,55,.58));
backdrop-filter:blur(22px) saturate(135%);-webkit-backdrop-filter:blur(22px) saturate(135%);
box-shadow:0 24px 70px rgba(2,2,15,.55),inset 0 1px rgba(255,255,255,.24)}
main:before{content:'✧ 📖 ✧';display:block;text-align:center;color:#ffe6ba;letter-spacing:.25em;font-size:2.6rem;margin:0 0 .2rem}
a{color:#c9eaff;text-decoration:underline;text-underline-offset:3px}
main>a{font-size:.85rem;color:#ffe5ff}
h1{font:400 clamp(2rem,6vw,2.6rem)/1.12 Georgia,serif;letter-spacing:-.035em;margin:.75rem 0}
p{color:#e3daef} .storyline{font:italic 1.3rem Georgia,serif;color:#ffd3f7;margin:.7rem 0}
form{margin-top:1.5rem}label,input,button{display:block}label{margin-top:1rem;font-weight:600}
input,button{width:100%;padding:.84rem 1rem;font:inherit;border-radius:.8rem}
input{margin-top:.36rem;color:white;border:1px solid rgba(235,208,255,.36);background:rgba(18,15,47,.46)}
button{margin-top:1.5rem;color:#160b26;font-weight:750;cursor:pointer;border:0;
background:linear-gradient(90deg,#ff73d6,#b47dff 51%,#60d7ff);
box-shadow:0 3px 25px rgba(235,93,255,.4)}
button:disabled{opacity:.5;cursor:progress}
a:focus-visible,input:focus-visible,button:focus-visible{outline:3px solid #a5f0ff;outline-offset:3px}
#signup-status{min-height:2rem}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){main{background:#24153d}}
</style></head>
<body><main><a href="${SIGN_IN_PAGE}">← StoryEngine sign-in</a><p class="storyline">Ready to tell a story?</p><h1>Create your account</h1><p>Confirm your email before signing in. Open the link in the same browser.</p>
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

const confirmationFailed = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Confirmation unavailable</title></head><body><main><h1>Confirmation unavailable</h1><p>This link may be expired or opened in a different browser. <a href="/signup">Start again</a> or <a href="${SIGN_IN_PAGE}">return to sign-in</a>.</p></main></body></html>`;

export function createPublicSignupHandlers({db, env = process.env, fetchImpl = globalThis.fetch,
  clock = Date.now, writeBrowserToken} = {}) {
  let flowStore;
  const store = () => flowStore ??= createPublicAccountFlowStore(db, {clock, ttlMs: SIGNUP_TTL_SECONDS * 1000});
  const allowAttempt=createPublicAccountThrottle({clock});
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
      if (!allowAttempt(input.email)) return json(res,429,{error:'too_many_attempts'});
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
      return redirect(res,result.confirmed ? SIGN_IN_PAGE : SIGNUP_UNAVAILABLE);
    }
  };
}
