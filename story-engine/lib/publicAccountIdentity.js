// Server-only account identity adapter. Never accepts caller-supplied roles or tenant claims.
const REF = /^[a-z0-9]{20}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolvePublicAuthTarget(env = process.env) {
  const ref = String(env.STORYENGINE_SUPABASE_PROJECT_REF || '').trim();
  const url = String(env.SUPABASE_URL || '').trim();
  const key = String(env.STORYENGINE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (!REF.test(ref) || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return null;
  const origin = `https://${ref}.supabase.co`;
  if (url !== origin && url !== origin + '/') return null;
  return {origin, key};
}

export async function verifyPublicAccount(accessToken, {env = process.env, fetchImpl = globalThis.fetch} = {}) {
  const target = resolvePublicAuthTarget(env);
  if (!target || typeof accessToken !== 'string' || !accessToken || accessToken.length > 8192 || /\s/.test(accessToken)) return null;
  try {
    const response = await fetchImpl(target.origin + '/auth/v1/user', {
      method: 'GET',
      headers: {apikey: target.key, Authorization: 'Bearer ' + accessToken, Accept:'application/json'},
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;
    const user = await response.json();
    if (!user || typeof user.id !== 'string' || !UUID.test(user.id) ||
        user.is_anonymous !== false || typeof user.email_confirmed_at !== 'string' ||
        !Number.isFinite(Date.parse(user.email_confirmed_at))) return null;
    const identity = 'supabase:' + user.id.toLowerCase();
    return {actor_id: identity, tenant_id: identity, role:'creator', principal_type:'human', workspace_ids:[]};
  } catch {
    // Provider details, access tokens and personal information must not enter logs.
    return null;
  }
}
