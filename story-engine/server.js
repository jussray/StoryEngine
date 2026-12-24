// server.js — L99 Story Engine
// Zero dependencies. Requires Node 22.5+ for node:sqlite.

import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

import db from './config/db.js';
import { createRouter } from './lib/miniRouter.js';
import { configureSessionStore, requestContext, requireAuth, enforceWorkspaceAccess, enforceOperatorApiBoundary, securitySnapshot } from './lib/securityContext.js';
import { enforcePageAccess } from './lib/pageGuard.js';
import { createPublicAssetLookup } from './lib/staticAssetIndex.js';
import { MIME_TYPES as MIME, contentTypeFor } from './lib/mimeTypes.js';
import { filterOodaRecordsForIdentity, startOODALoop } from './lib/oodaProcessor.js';
import { startRuntimeScheduler } from './lib/runtimeDispatcher.js';
import { llmRoutingSnapshot } from './lib/llmClient.js';
import { publicL99GuardrailSnapshot, renderL99GuardrailPage } from './lib/guardrails.js';
import { runtimeIdentitySnapshot } from './lib/runtimeIdentity.js';

import authSessionRoutes, { isPublicAccountLogin, isPublicAccountFrontdoorRequest, isLoopbackAccountPreviewRequest } from './routes/authSession.js';
import {isPublicSignupHost, isPublicSignupStart, SIGNUP_PAGE, SIGNUP_CONFIRM, SIGNUP_UNAVAILABLE} from './lib/publicAccountSignup.js';
import storyRoutes from './routes/story.js';
import outlineRoutes from './routes/outline.js';
import bookOsRoutes from './routes/bookOs.js';
import chapterRoutes from './routes/chapters.js';
import chapterMaintenanceRoutes from './routes/chapterMaintenance.js';
import movieRoutes from './routes/movie.js';
import eventsRoutes from './routes/events.js';
import lindymodeRoutes from './routes/lindymode.js';
import oodaRoutes, { requireOodaIncidentStreamAdmin } from './routes/ooda.js';
import decisionRoutes from './routes/decision.js';
import learningRoutes from './routes/learning.js';
import recoveryRoutes from './routes/recovery.js';
import runtimeRoutes from './routes/runtime.js';
import missionControlRoutes from './routes/missionControl.js';
import eventRetentionRoutes from './routes/eventRetention.js';
import releaseGateRoutes from './routes/releaseGate.js';
import releaseAttemptRoutes from './routes/releaseAttempts.js';
import controlRoomRoutes from './routes/controlRoom.js';
import memoryRoutes from './routes/memory.js';
import performanceRoutes from './routes/performance.js';
import studioRoutes from './routes/studio.js';
import creativeProfileRoutes from './routes/creativeProfile.js';
import auditRoutes from './routes/audit.js';
import storyEngineRoutes from './routes/storyEngine.js';
import assistModeRoutes from './routes/assistMode.js';
import audienceLensRoutes from './routes/audienceLens.js';
import blueprintRoutes from './routes/blueprint.js';
import validationSeedRoutes from './routes/validationSeed.js';
import ipGrowthRoutes from './routes/ipGrowth.js';
import ipStudioRoutes from './routes/ipStudio.js';
import campaignStudioRoutes from './routes/campaignStudio.js';
import bootstrapEngineRoutes from './routes/bootstrapEngine.js';
import ipSeedRoutes from './routes/ipSeed.js';
import artifactRoutes from './routes/artifacts.js';
import revenueRoutes from './routes/revenue.js';
import syncAvenueRoutes from './routes/syncAvenue.js';
import videoEngineRoutes from './routes/videoEngine.js';
import imageEngineRoutes from './routes/imageEngine.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicAsset = createPublicAssetLookup(join(__dirname, 'public'));
const PORT = process.env.PORT || 3000;
const API_MAX_BODY_BYTES = Number(process.env.API_MAX_BODY_BYTES || 2 * 1024 * 1024);
const RUNTIME_IDENTITY = runtimeIdentitySnapshot();
const EXTERNAL_AUTHORITY_PATHS = new Set(['/api/revenue/stripe/webhook']);
const DOCUMENT_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'"
].join('; ');

// Configure durable auth before accepting any session-bearing request.
configureSessionStore(db);

const router = createRouter({ maxBodyBytes: API_MAX_BODY_BYTES });
router.use('/api', requestContext);
router.use('/api', (req, res, next) => {
  req.db = db;
  next();
});
router.use('/api', (req, res, next) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (EXTERNAL_AUTHORITY_PATHS.has(pathname) || isPublicAccountLogin(req, pathname) || isPublicSignupStart(req, pathname)) return next();
  return requireAuth(req, res, next);
});
router.use('/api', (req, res, next) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (EXTERNAL_AUTHORITY_PATHS.has(pathname) || isPublicAccountLogin(req, pathname) || isPublicSignupStart(req, pathname)) return next();
  return enforceWorkspaceAccess(req, res, next);
});
router.use('/api/control-room', enforceOperatorApiBoundary);
authSessionRoutes(router, {db});
storyRoutes(router, db);
outlineRoutes(router, db);
bookOsRoutes(router, db);
chapterRoutes(router, db);
chapterMaintenanceRoutes(router, db);
movieRoutes(router, db);
eventsRoutes(router, db);
lindymodeRoutes(router, db);
oodaRoutes(router, db);
decisionRoutes(router, db);
learningRoutes(router, db);
recoveryRoutes(router, db);
runtimeRoutes(router, db);
missionControlRoutes(router, db);
eventRetentionRoutes(router, db);
releaseGateRoutes(router, db);
releaseAttemptRoutes(router, db);
controlRoomRoutes(router, db);
memoryRoutes(router, db);
performanceRoutes(router, db);
studioRoutes(router, db);
creativeProfileRoutes(router, db);
auditRoutes(router, db);
storyEngineRoutes(router, db);
assistModeRoutes(router, db);
audienceLensRoutes(router, db);
blueprintRoutes(router, db);
validationSeedRoutes(router, db);
ipGrowthRoutes(router, db);
ipStudioRoutes(router, db);
campaignStudioRoutes(router, db);
bootstrapEngineRoutes(router, db);
ipSeedRoutes(router, db);
artifactRoutes(router, db);
revenueRoutes(router, db);
syncAvenueRoutes(router, db);
videoEngineRoutes(router, db);
imageEngineRoutes(router, db);

const oodaClients = new Map();
let latestIncidents = [];

function sendSse(res, name, data) {
  res.write(`event: ${name}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function workspaceIdentitySnapshot(identity = {}) {
  return {
    workspace_ids: Array.isArray(identity?.workspace_ids)
      ? identity.workspace_ids.map(String)
      : []
  };
}

function broadcastIncidents(incidents) {
  latestIncidents = incidents;
  for (const [res, identity] of oodaClients) {
    sendSse(res, 'incidents', filterOodaRecordsForIdentity(incidents, identity));
  }
}

function openOodaStream(req, res) {
  const identity = workspaceIdentitySnapshot(req.auth);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  sendSse(res, 'heartbeat', { t: Date.now(), request_id: req.request_id });
  sendSse(res, 'incidents', filterOodaRecordsForIdentity(latestIncidents, identity));
  oodaClients.set(res, identity);
  req.on('close', () => oodaClients.delete(res));
}

function setPublicSecurityHeaders(res, contentType) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
}

function serveStatic(filePath, ext, res, { accountPreview = false, accountPublic = false, accountSignup = false } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (ext === '.html') {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', DOCUMENT_CSP);
    const html = readFileSync(filePath, 'utf8');
    const withSignup = accountSignup ? html.replace('<!-- PUBLIC_ACCOUNT_SIGNUP -->', '<p><a class="signup-action" href="/signup">Sign Up</a></p>') : html;
    const injected = withSignup.includes('/l99_auth.js')
      ? withSignup
      : withSignup.replace('</head>', '  <script src="/l99_auth.js"></script>\n</head>');
    res.writeHead(200, { 'Content-Type': MIME[ext] });
    res.end(accountPublic
      ? injected.replace('<!-- LOCAL_ACCOUNT_PREVIEW -->', '<meta name="storyengine-public-account-login">')
      : accountPreview ? injected.replace('<!-- LOCAL_ACCOUNT_PREVIEW -->', '<meta name="storyengine-local-account-preview">') : injected);
    return;
  }
  res.writeHead(200, { 'Content-Type': contentTypeFor(ext) });
  res.end(readFileSync(filePath));
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/healthz') {
    setPublicSecurityHeaders(res, 'application/json; charset=utf-8');
    res.writeHead(200);
    res.end(JSON.stringify({
      status: 'ok',
      service: RUNTIME_IDENTITY.service,
      release_sha: RUNTIME_IDENTITY.release_sha
    }));
    return;
  }

  if (url.pathname === '/runtime-identity') {
    setPublicSecurityHeaders(res, 'application/json; charset=utf-8');
    res.writeHead(200);
    res.end(JSON.stringify(RUNTIME_IDENTITY));
    return;
  }

  if (url.pathname === '/guardrails') {
    setPublicSecurityHeaders(res, 'text/html; charset=utf-8');
    res.writeHead(200);
    res.end(renderL99GuardrailPage());
    return;
  }

  if (url.pathname === '/guardrails.json') {
    setPublicSecurityHeaders(res, 'application/json; charset=utf-8');
    res.writeHead(200);
    res.end(JSON.stringify(publicL99GuardrailSnapshot()));
    return;
  }

  if (url.pathname === '/api/ooda/incidents') {
    requestContext(req, res, () => requireAuth(req, res, () => requireOodaIncidentStreamAdmin(req, res, () => openOodaStream(req, res))));
    return;
  }

  if (url.pathname === SIGNUP_PAGE || url.pathname === SIGNUP_CONFIRM || url.pathname === SIGNUP_UNAVAILABLE || req.url.startsWith('/api/')) {
    router.handle(req, res);
    return;
  }

  let urlPath = req.url.split('?')[0];
  if (urlPath === '/') urlPath = '/front_door.html';

  const filePath = publicAsset(urlPath);
  if (!filePath) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = extname(filePath);

  // The approved first-party entrance clip is public. Single byte ranges keep
  // inline playback compatible with clients that probe media before decoding.
  if (urlPath === '/assets/front-door/storyengine-entrance.mp4') {
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, {Allow: 'GET, HEAD'});
      return res.end();
    }
    const bytes = readFileSync(filePath);
    res.setHeader('Content-Type', contentTypeFor(ext));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Accept-Ranges', 'bytes');
    let start = 0, end = bytes.length - 1;
    const range = req.headers.range;
    if (range !== undefined) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) {
        res.writeHead(416, {'Content-Range': 'bytes */' + bytes.length});
        return res.end();
      }
      if (!match[1]) start = Math.max(0, bytes.length - Number(match[2]));
      else {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= bytes.length) {
        res.writeHead(416, {'Content-Range': 'bytes */' + bytes.length});
        return res.end();
      }
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + bytes.length);
    }
    res.writeHead(range === undefined ? 200 : 206, {'Content-Length': end - start + 1});
    return res.end(req.method === 'HEAD' ? undefined : bytes.subarray(start, end + 1));
  }

  if (ext === '.html' || ext === '.js') {
    enforcePageAccess(urlPath, req, res, () => {
      if (existsSync(filePath)) serveStatic(filePath, ext, res, {
        accountPreview: urlPath === '/front_door.html' && isLoopbackAccountPreviewRequest(req),
        accountPublic: urlPath === '/front_door.html' && isPublicAccountFrontdoorRequest(req),
        accountSignup: urlPath === '/front_door.html' && isPublicSignupHost(req)
      });
      else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    return;
  }

  if (existsSync(filePath)) serveStatic(filePath, ext, res, {
        accountPreview: urlPath === '/front_door.html' && isLoopbackAccountPreviewRequest(req),
        accountPublic: urlPath === '/front_door.html' && isPublicAccountFrontdoorRequest(req),
        accountSignup: urlPath === '/front_door.html' && isPublicSignupHost(req)
      });
  else {
    res.writeHead(404);
    res.end('Not found');
  }
});

server.requestTimeout = Number(process.env.HTTP_REQUEST_TIMEOUT_MS || 120_000);
server.headersTimeout = Number(process.env.HTTP_HEADERS_TIMEOUT_MS || 15_000);
server.keepAliveTimeout = Number(process.env.HTTP_KEEP_ALIVE_TIMEOUT_MS || 5_000);

// Browser fixtures are inserted after startup; only the test process can
// shorten the polling interval. Production keeps its original cadence.
const testOodaInterval = Number(process.env.OODA_INTERVAL_MS);
const oodaInterval = process.env.NODE_ENV === 'test' && Number.isFinite(testOodaInterval)
  ? Math.max(250, Math.min(30_000, testOodaInterval))
  : 30_000;
startOODALoop(db, oodaInterval, incidents => {
  console.log(`[OODA] Active incidents: ${incidents.length}`);
  broadcastIncidents(incidents);
});

startRuntimeScheduler(db, {
  scanIntervalMs: Number(process.env.RUNTIME_SCAN_INTERVAL_MS || 300000),
  drainIntervalMs: Number(process.env.RUNTIME_DRAIN_INTERVAL_MS || 15000)
});

server.listen(PORT, () => {
  const llmSnapshot = llmRoutingSnapshot();
  console.log(`L99 Story Engine running at http://localhost:${PORT}`);
  console.log('Runtime identity:', JSON.stringify(RUNTIME_IDENTITY));
  console.log('Security snapshot:', JSON.stringify(securitySnapshot()));
  console.log(`API body limit: ${API_MAX_BODY_BYTES} bytes`);
  console.log('LLM routing:', JSON.stringify(llmSnapshot));
  console.log(`LLM client started at: ${new Date(llmSnapshot.client_started_at).toISOString()} (${llmSnapshot.circuit_state_scope})`);
  console.log('Creator entry point: http://localhost:' + PORT + '/ → /front_door.html');
  console.log('Operator entry point: http://localhost:' + PORT + '/control_room.html (administrator session required)');
  console.log('L99 OS Alpha entry point: http://localhost:' + PORT + '/story_engine.html');
  console.log('Public guardrails: http://localhost:' + PORT + '/guardrails');
  console.log('OODA SSE: GET /api/ooda/incidents for authenticated live incidents.');
  console.log('Founder Economics: GET /api/bootstrap-engine/overview');
  console.log('IP Seed Memory Graph: GET /api/ip-seeds/overview');
  console.log('Artifacts: GET /api/workspaces/:workspace_id/artifacts');
  console.log('Video Engine: GET /api/video-engine/options');
  console.log('Business metrics: GET /api/performance/business/:workspace_id');
});
