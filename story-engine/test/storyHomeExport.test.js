import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/story_home.html', import.meta.url), 'utf8');
const load = source.slice(source.indexOf('async function load()'), source.indexOf('async function startConversion('));

async function run(storyStatus, runStatus, runPayload = {}) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '', disabled: true, style: { display: 'none' } });
    return elements.get(id);
  };
  let calls = 0, rendered = 0;
  const context = {
    workspaceId: 'proof', headers: {}, runId: null,
    document: { getElementById: element },
    fetch: async () => {
      const first = calls++ === 0;
      const status = first ? storyStatus : runStatus;
      if (status === 'offline') throw new Error('offline');
      return { ok: status === 200, status, json: async () => first ? { title: 'Saved manuscript' } : runPayload };
    },
    renderRun() { rendered++; },
    renderConversions() { element('convertSection').style.display = ''; }
  };
  await vm.runInNewContext(load + '\nload()', context);
  return { element, calls, rendered };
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

const download = source.slice(source.indexOf('async function downloadEpub()'), source.indexOf("    document.getElementById('epubExport').addEventListener"));
async function exportBook({ code = 200, mime = 'application/epub+zip', size = 42, title = 'EPUB proof' } = {}) {
  const button = { disabled: false }, status = {}, downloads = [];
  let revoked = 0;
  const document = {
    getElementById(id) { return id === 'epubExport' ? button : id === 'pageStatus' ? status : { textContent: title }; },
    createElement() { return { click() { downloads.push(this.download); }, remove() {} }; },
    body: { append() {} }
  };
  const context = {
    document, workspaceId: 'proof',
    fetch: async () => ({ status: code, ok: code === 200, headers: { get: () => mime }, blob: async () => ({ size }) }),
    URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL() { revoked++; } },
    setTimeout: callback => callback()
  };
  await vm.runInNewContext(download + '\ndownloadEpub()', context);
  return { button, status, downloads, revoked };
}
test('private EPUB uses a safe title filename and revokes the object URL', async () => {
  const result = await exportBook();
  assert.deepEqual(result.downloads, ['epub-proof.epub']);
  assert.equal(result.revoked, 1);
  assert.deepEqual((await exportBook({ title: 'CON' })).downloads, ['story.epub']);
  assert.deepEqual((await exportBook({ title: '../A / B' })).downloads, ['a-b.epub']);
});
test('empty and non-EPUB responses do not create a download', async () => {
  for (const options of [{ size: 0 }, { mime: 'text/html' }]) {
    const result = await exportBook(options);
    assert.deepEqual(result.downloads, []);
    assert.equal(result.status.className, 'status error');
    assert.equal(result.button.disabled, false);
  }
});
test('access loss disables download while transient failures permit retry', async () => {
  for (const code of [401, 403, 404, 422, 503]) {
    const result = await exportBook({ code });
    assert.deepEqual(result.downloads, []);
    assert.equal(result.button.disabled, [401, 403, 404].includes(code));
  }
});

for (const payload of [null, {}, [], {run_id:'r',workspace_id:'other'}, {run_id:'',workspace_id:'proof'}, {run_id:42,workspace_id:'proof'}]) {
  test('invalid latest-run identity leaves saved manuscript export available: ' + JSON.stringify(payload), async () => {
    const {element, rendered} = await run(200, 200, payload);
    assert.equal(element('epubExport').disabled, false);
    assert.equal(rendered, 0);
    assert.equal(element('convertSection').style.display, 'none');
    assert.match(element('progressMeta').textContent, /unavailable/i);
  });
}
test('matching latest-run identity preserves current conversion interface', async () => {
  const {element, rendered} = await run(200, 200, {run_id:'r',workspace_id:'proof'});
  assert.equal(rendered, 1);
  assert.equal(element('convertSection').style.display, '');
  assert.equal(element('epubExport').disabled, false);
});
