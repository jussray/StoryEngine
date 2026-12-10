// Bind deployed-domain proof to the source-controlled public authority.
export function productionTarget(contract, expectedRuntimeSha) {
  if (contract?.mode !== 'production' || contract.productionOrigin !== 'https://storyengine.jussco.company') {
    throw new Error('Production proof requires the canonical StoryEngine HTTPS origin.');
  }
  const runtime = new URL(contract.runtimeOrigin);
  if (runtime.protocol !== 'https:' || runtime.origin !== contract.runtimeOrigin || runtime.origin === contract.productionOrigin) {
    throw new Error('Production proof requires a distinct HTTPS runtime origin.');
  }
  if (typeof expectedRuntimeSha !== 'string' || !/^[0-9a-f]{40}$/.test(expectedRuntimeSha)) {
    throw new Error('Production proof requires an exact expected runtime commit.');
  }
  return contract.productionOrigin;
}
