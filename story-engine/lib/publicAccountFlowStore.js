import { randomBytes, createHash } from 'node:crypto';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const validFlow = flow => flow === 'signup' || flow === 'recovery';
const digest = token => createHash('sha256').update(token).digest('hex');

// Server-only callback transactions. The caller must keep the returned token
// in a Secure, HttpOnly, SameSite=Lax cookie, separately for each flow.
export function createPublicAccountFlowStore(db, { clock = Date.now, ttlMs = 10 * 60_000, capacity = 1000 } = {}) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > 10 * 60_000 ||
      !Number.isSafeInteger(capacity) || capacity <= 0 || capacity > 10000) throw new Error('invalid flow store configuration');
  db.exec(`CREATE TABLE IF NOT EXISTS public_account_flows (
    token_hash TEXT PRIMARY KEY,
    flow TEXT NOT NULL CHECK (flow IN ('signup','recovery')),
    verifier TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
  const purge = db.prepare('DELETE FROM public_account_flows WHERE expires_at <= ?');
  const count = db.prepare('SELECT count(*) AS n FROM public_account_flows');
  const insert = db.prepare('INSERT INTO public_account_flows (token_hash, flow, verifier, expires_at) VALUES (?, ?, ?, ?)');
  const consume = db.prepare('DELETE FROM public_account_flows WHERE token_hash = ? AND flow = ? AND expires_at > ? RETURNING verifier');
  return {
    begin(flow, verifier) {
      if (!validFlow(flow) || typeof verifier !== 'string' || !VERIFIER.test(verifier)) throw new Error('invalid flow or verifier');
      const now = clock();
      const token = randomBytes(32).toString('base64url');
      db.exec('BEGIN IMMEDIATE');
      try {
        purge.run(now);
        if (count.get().n >= capacity) throw new Error('flow store capacity exceeded');
        insert.run(digest(token), flow, verifier, now + ttlMs);
        db.exec('COMMIT');
        return token;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    consume(flow, token) {
      if (!validFlow(flow) || typeof token !== 'string' || !TOKEN.test(token)) return null;
      return consume.get(digest(token), flow, clock())?.verifier ?? null;
    }
  };
}
