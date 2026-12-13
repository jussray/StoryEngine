import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { buildEpub } from '../lib/bookEpub.js';

function entries(zip) {
  const result = new Map();
  let at = 0;
  while (zip.readUInt32LE(at) === 0x04034b50) {
    assert.equal(zip.readUInt16LE(at + 8), 0);
    assert.equal(zip.readUInt16LE(at + 28), 0);
    const size = zip.readUInt32LE(at + 18);
    const nameLen = zip.readUInt16LE(at + 26);
    const name = zip.subarray(at + 30, at + 30 + nameLen).toString();
    const data = zip.subarray(at + 30 + nameLen, at + 30 + nameLen + size);
    assert.equal(crc32(data), zip.readUInt32LE(at + 14));
    result.set(name, data.toString());
    at += 30 + nameLen + size;
  }
  assert.equal(zip.readUInt32LE(at), 0x02014b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt16LE(zip.length - 12), result.size);
  return result;
}

test('private EPUB contains ordered chapters, package, navigation and escaped manuscript text', () => {
  const zip = buildEpub({title: 'Cloud & Garden'}, [
    {title: 'First', content: 'A <flower> & rain.', position: 0},
    {title: 'Second', content: 'A cloud.\nAnother line.', position: 1}
  ]);
  const files = entries(zip);
  assert.equal([...files.keys()][0], 'mimetype');
  assert.equal(files.get('mimetype'), 'application/epub+zip');
  assert.match(files.get('META-INF/container.xml'), /EPUB\/package.opf/);
  assert.match(files.get('EPUB/package.opf'), /Cloud &amp; Garden/);
  assert.match(files.get('EPUB/nav.xhtml'), /chapter-1.xhtml.*chapter-2.xhtml/s);
  assert.match(files.get('EPUB/chapter-1.xhtml'), /A &lt;flower&gt; &amp; rain\./);
  assert.match(files.get('EPUB/chapter-2.xhtml'), /Another line/);
});

test('reject empty or partially empty manuscripts and excessive content', () => {
  assert.throws(() => buildEpub({title:'Book'}, []), /chapter/i);
  assert.throws(() => buildEpub({title:'Book'}, [{title:'Blank',content:' '}]), /chapter/i);
  assert.throws(() => buildEpub({title:'Book'}, [{title:'Big',content:'x'.repeat(8*1024*1024+1)}]), /limit/i);
});
