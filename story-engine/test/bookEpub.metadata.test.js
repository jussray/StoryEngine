import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEpub } from '../lib/bookEpub.js';
const book = {title:'Synthetic'};
const chapters = [{title:'Opening',content:'Test prose'}];
test('credited private export includes explicit creator and language', () => {
  const zip = buildEpub(book, chapters, {author:'A & B',language:'en-US'});
  assert.ok(zip.includes(Buffer.from('<dc:creator>A &amp; B</dc:creator>')));
  assert.ok(zip.includes(Buffer.from('<dc:language>en-US</dc:language>')));
  assert.ok(zip.includes(Buffer.from('xml:lang="en-US"')));
});
test('credited export rejects missing and invalid metadata', () => {
  for (const metadata of [{author:'',language:'en'},{author:'A',language:'und'},{author:'A',language:'not a locale'}]) assert.throws(() => buildEpub(book, chapters, metadata));
});
test('legacy draft remains available without asserted authorship', () => {
  const zip = buildEpub(book, chapters);
  assert.ok(zip.includes(Buffer.from('<dc:language>und</dc:language>')));
  assert.ok(!zip.includes(Buffer.from('<dc:creator>')));
});
