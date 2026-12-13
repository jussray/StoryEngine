import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_CHAPTERS = 500;
const MIME = 'application/epub+zip';
const XML = '<?xml version="1.0" encoding="UTF-8"?>';

function xml(value) {
  return String(value).replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '\ufffd')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function archive(files) {
  const locals = [], central = [];
  let offset = 0, centralSize = 0;
  for (const [path, value] of files) {
    const name = Buffer.from(path), data = Buffer.from(value), crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x800, 6);
    h.writeUInt16LE(33, 12);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(name.length, 26);
    locals.push(h, name, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x800, 8);
    c.writeUInt16LE(33, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    centralSize += c.length + name.length;
    offset += h.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

function xhtml(title, body) {
  return XML + '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="und" xml:lang="und"><head><title>' +
    xml(title) + '</title></head><body>' + body + '</body></html>';
}

// Private draft export: no publication, conversion approval or retailer certification.
export function buildEpub(story, chapters) {
  if (!Array.isArray(chapters) || chapters.length === 0 || chapters.length > MAX_CHAPTERS) {
    throw new Error('Chapter count outside export limit.');
  }
  const title = String(story?.title || 'Untitled');
  const units = [...chapters].sort((a, b) => Number(a.position || 0) - Number(b.position || 0));
  let bytes = Buffer.byteLength(title);
  for (const unit of units) {
    if (typeof unit.content !== 'string' || !unit.content.trim()) throw new Error('Empty chapter cannot be exported.');
    bytes += Buffer.byteLength(unit.content) + Buffer.byteLength(String(unit.title || ''));
    if (bytes > MAX_BYTES) throw new Error('Manuscript exceeds export limit.');
  }
  const identifier = 'urn:sha256:' + createHash('sha256').update(JSON.stringify([title, units.map(u => [u.title, u.content])])).digest('hex');
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const docs = units.map((unit, i) => ({
    name: 'chapter-' + (i + 1) + '.xhtml',
    title: String(unit.title || ('Chapter ' + (i + 1))),
    id: 'chapter-' + (i + 1),
    content: unit.content
  }));
  const nav = '<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>' + docs.map(d =>
    '<li><a href="' + d.name + '">' + xml(d.title) + '</a></li>').join('') + '</ol></nav>';
  const opf = XML + '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    '<dc:identifier id="pub-id">' + identifier + '</dc:identifier><dc:title>' + xml(title) + '</dc:title><dc:language>und</dc:language>' +
    '<meta property="dcterms:modified">' + modified + '</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
    docs.map(d => '<item id="' + d.id + '" href="' + d.name + '" media-type="application/xhtml+xml"/>').join('') +
    '</manifest><spine>' + docs.map(d => '<itemref idref="' + d.id + '"/>').join('') + '</spine></package>';
  return archive([
    ['mimetype', MIME],
    ['META-INF/container.xml', XML + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ['EPUB/package.opf', opf],
    ['EPUB/nav.xhtml', xhtml(title, nav)],
    ...docs.map(d => ['EPUB/' + d.name, xhtml(d.title, '<h1>' + xml(d.title) + '</h1>' + d.content.split(/\r\n|\r|\n/).map(line => '<p>' + xml(line) + '</p>').join(''))])
  ]);
}
