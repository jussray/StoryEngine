import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/story_home.html', import.meta.url), 'utf8');
const load = source.slice(source.indexOf('async function load()'), source.indexOf('async function startConversion('));

async function run(storyStatus, runStatus) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '', disabled: true, style: { display: 'none' } });
    return elements.get(id);
  };
  let calls = 0;
  const context = {
    workspaceId: 'proof', headers: {},
    document: { getElementById: element },
    fetch: async () => {
      const first = calls++ === 0;
      const status = first ? storyStatus : runStatus;
      if (status === 'offline') throw new Error('offline');
      return { ok: status === 200, status, json: async () => first ? { title: 'Saved manuscript' } : {} };
    },
    renderRun() {},
    renderConversions() { element('convertSection').style.display = ''; }
  };
  await vm.runInNewContext(load + '\nload()', context);
  return { element, calls };
}

for (const status of [500, 403, 'offline']) {
  test('saved manuscript remains exportable when run status is ' + status, async () => {
    const { element } = await run(200, status);
    assert.equal(element('storyTitle').textContent, 'Saved manuscript');
    assert.equal(element('epubExport').disabled, false);
    assert.equal(element('convertSection').style.display, 'none');
    assert.match(element('progressMeta').textContent, /unavailable/i);
  });
}
test('unauthorized workspace never enables export', async () => {
  const { element, calls } = await run(403, 200);
  assert.equal(element('epubExport').disabled, true);
  assert.equal(calls, 1);
});
test('workspace without a run still enables private export', async () => {
  const { element } = await run(200, 404);
  assert.equal(element('epubExport').disabled, false);
});
