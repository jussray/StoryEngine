import test from 'node:test';
import assert from 'node:assert/strict';
import { projectJussPayCatalog, observeJussPayCatalog } from '../lib/jussPayStatus.js';

test('JussPay catalog status never authorizes checkout or access', () => {
  for (const [input, expected] of [
    [[], 'not_listed'],
    [[{id:'storyengine',purchaseStatus:'unavailable',offerConfigured:false,providerAvailabilityVerified:false}], 'unavailable'],
    [[{id:'storyengine',purchaseStatus:'requires_provider_validation',offerConfigured:true,providerAvailabilityVerified:false}], 'requires_provider_validation'],
    [[{id:'storyengine',purchaseStatus:'ready',providerAvailabilityVerified:true}], 'unknown'],
    [[{id:'storyengine'},{id:'storyengine'}], 'unknown'],
    [{products:[]}, 'unknown']
  ]) {
    const result = projectJussPayCatalog(input);
    assert.equal(result.catalog_status, expected);
    assert.equal(result.checkout_enabled, false);
    assert.equal(result.entitlement_verified, false);
    assert.equal(result.payment_verified, false);
  }
});

test('catalog observation uses fixed read-only endpoint without identity or credentials', async () => {
  const result = await observeJussPayCatalog({fetchImpl: async (url, options) => {
    assert.equal(url, 'https://jusspay.jussco.company/catalog');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(options.headers, {Accept:'application/json'});
    return Response.json([{id:'other', private_value:'do not project'}]);
  }});
  assert.equal(result.catalog_status,'not_listed');
  assert.equal(JSON.stringify(result).includes('private_value'),false);
});

test('protected, non-JSON, malformed, oversized and redirected responses stay unknown', async () => {
  for (const make of [
    () => new Response('', {status:403}),
    () => new Response('<html>Login</html>', {headers:{'Content-Type':'text/html'}}),
    () => new Response('broken', {headers:{'Content-Type':'application/json'}}),
    () => Response.json('x'.repeat(65537)),
    () => new Response(null,{status:302,headers:{Location:'https://other.example'}}),
    () => {throw new Error('provider unavailable');}
  ]) {
    const result = await observeJussPayCatalog({fetchImpl: async () => make()});
    assert.equal(result.catalog_status,'unknown');
    assert.equal(result.checkout_enabled,false);
  }
});

test('invalid UTF-8 is not repaired into a catalog receipt', async () => {
  const bytes = Buffer.concat([
    Buffer.from('[{"id":"storyengine","purchaseStatus":"unavailable","offerConfigured":false,"providerAvailabilityVerified":false,"name":"'),
    Buffer.from([0xff]), Buffer.from('"}]')
  ]);
  const result = await observeJussPayCatalog({fetchImpl: async () => new Response(bytes, {headers:{'Content-Type':'application/json'}})});
  assert.equal(result.catalog_status,'unknown');
  assert.equal(result.checkout_enabled,false);
  assert.equal(result.payment_verified,false);
  assert.equal(result.entitlement_verified,false);
});

test('valid multibyte UTF-8 catalog remains readable', async () => {
  const result = await observeJussPayCatalog({fetchImpl: async () => Response.json([{id:'storyengine',name:'StoryEngine — café',purchaseStatus:'unavailable',offerConfigured:false,providerAvailabilityVerified:false}])});
  assert.equal(result.catalog_status,'unavailable');
  assert.equal(result.checkout_enabled,false);
});

test('malformed IDs cannot establish a catalog observation', () => {
  for (const id of ['', ' ', ' storyengine', 'StoryEngine']) {
    const result = projectJussPayCatalog([{id}]);
    assert.equal(result.catalog_status, 'unknown', JSON.stringify(id));
    assert.equal(result.checkout_enabled, false);
  }
});

test('duplicate catalog identities cannot establish an absent product', () => {
  assert.equal(projectJussPayCatalog([{id:'other'}, {id:'other'}]).catalog_status, 'unknown');
});

test('canonical unrelated product IDs remain valid absence evidence', () => {
  assert.equal(projectJussPayCatalog([{id:'promptos'}, {id:'protect_one_business'}]).catalog_status, 'not_listed');
});

for (const status of [401,403]) test(`HTTP ${status} reports explicit catalog access denial without authorizing payments`,async()=>{
 const r=await observeJussPayCatalog({fetchImpl:async()=>new Response('Forbidden',{status})});
 assert.equal(r.catalog_status,'unknown');
 assert.equal(r.reason,'catalog_access_denied');
 assert.equal(r.checkout_enabled,false);
 assert.equal(r.entitlement_verified,false);
 assert.equal(r.payment_verified,false);
});
test('malformed successful response is not access denial',async()=>{
 const r=await observeJussPayCatalog({fetchImpl:async()=>new Response('<html>Oops</html>',{headers:{'content-type':'text/html'}})});
 assert.equal(r.reason,'catalog_access_or_format_unverified');
});
test('mapping-only row remains unavailable',async()=>{
 const r=await observeJussPayCatalog({fetchImpl:async()=>Response.json([{id:'storyengine',purchaseStatus:'unavailable',offerConfigured:false,providerAvailabilityVerified:false}])});
 assert.equal(r.catalog_status,'unavailable');assert.equal(r.payment_verified,false);
});

test('unconfigured catalog entries cannot carry contradictory offer metadata', async () => {
  const row = {id:'storyengine',purchaseStatus:'unavailable',offerConfigured:false,providerAvailabilityVerified:false};
  for (const field of ['unitAmount','currency','interval','termsUrl','entitlements','introOffer','priceId','checkoutUrl']) {
    const result = await observeJussPayCatalog({fetchImpl: async () => Response.json([{...row,[field]:null}])});
    assert.equal(result.catalog_status,'unknown',field);
    assert.equal(result.reason,'contradictory_offer_metadata',field);
    assert.equal(result.checkout_enabled,false);
    assert.equal(result.payment_verified,false);
    assert.equal(result.entitlement_verified,false);
  }
  assert.equal(projectJussPayCatalog([row]).catalog_status,'unavailable');
  assert.equal(projectJussPayCatalog([{...row,offerConfigured:true,unitAmount:1000}]).catalog_status,'unavailable');
  assert.equal(projectJussPayCatalog([{...row,offerConfigured:true,purchaseStatus:'requires_provider_validation'}]).catalog_status,'requires_provider_validation');
});
