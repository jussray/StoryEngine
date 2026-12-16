// Read-only observation of the existing JussPay catalog, never payment authority.
const CATALOG = 'https://jusspay.jussco.company/catalog';
const MAX_BYTES = 65536;

function status(catalog_status, reason) {
  return {
    provider: 'jusspay', product: 'storyengine', catalog_status, reason,
    checkout_enabled: false, entitlement_verified: false, payment_verified: false,
    evidence_scope: 'catalog_only'
  };
}

export function projectJussPayCatalog(payload) {
  if (!Array.isArray(payload) || payload.some(row => !row || typeof row.id !== 'string' || !/^[a-z][a-z0-9_]*$/.test(row.id))) return status('unknown','invalid_catalog');
  if (new Set(payload.map(row => row.id)).size !== payload.length) return status('unknown','ambiguous_product');
  const rows = payload.filter(row => row.id === 'storyengine');
  if (!rows.length) return status('not_listed','product_not_in_observed_catalog');
  if (rows.length !== 1) return status('unknown','ambiguous_product');
  const row = rows[0];
  if (row.providerAvailabilityVerified !== false || typeof row.offerConfigured !== 'boolean') return status('unknown','unsupported_provider_claim');
  if (!row.offerConfigured && ['unitAmount','currency','interval','termsUrl','entitlements','introOffer','priceId','checkoutUrl'].some(field => Object.hasOwn(row, field))) return status('unknown','contradictory_offer_metadata');
  if (row.purchaseStatus === 'unavailable') return status('unavailable','provider_catalog_unavailable');
  if (row.purchaseStatus === 'requires_provider_validation' && row.offerConfigured === true) return status('requires_provider_validation','provider_validation_required');
  return status('unknown','unsupported_catalog_status');
}

export async function observeJussPayCatalog({ fetchImpl = globalThis.fetch } = {}) {
  let response, reader;
  try {
    response = await fetchImpl(CATALOG, {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500)
    });
    if (response && !response.redirected && (!response.url || response.url === CATALOG) && [401, 403].includes(response.status)) {
      if (response.body) void response.body.cancel().catch(() => {});
      return status('unknown','catalog_access_denied');
    }
    if (!response || response.status !== 200 || response.redirected ||
        (response.url && response.url !== CATALOG) ||
        !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
      if (response?.body) void response.body.cancel().catch(() => {});
      return status('unknown','catalog_access_or_format_unverified');
    }
    if (Number(response.headers.get('content-length') || 0) > MAX_BYTES) {
      if (response.body) void response.body.cancel().catch(() => {});
      return status('unknown','catalog_too_large');
    }
    reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) { void reader.cancel().catch(() => {}); return status('unknown','catalog_too_large'); }
      chunks.push(Buffer.from(value));
    }
    // Malformed UTF-8 must not be silently repaired into provider evidence.
    return projectJussPayCatalog(JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks))));
  } catch {
    return status('unknown','catalog_observation_failed');
  } finally {
    if (reader) reader.releaseLock();
  }
}
