import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// Full /brand contract (founder reference, 2026-12-17): every public page
// carries the shared glass layer, loaded last so one brand governs all pages.
const publicDir = new URL('../public/', import.meta.url);
const pages = readdirSync(publicDir).filter((name) => name.endsWith('.html')).sort();

test('every public page links the shared brand-glass layer', () => {
  assert.ok(pages.length >= 24, `expected the full page set, saw ${pages.length}`);
  for (const page of pages) {
    const html = readFileSync(new URL(page, publicDir), 'utf8');
    assert.match(html, /<link rel="stylesheet" href="\/brand-glass\.css" \/>/, page);
    const glassAt = html.indexOf('/brand-glass.css');
    const headEnd = html.indexOf('</head>');
    assert.ok(glassAt > -1 && (headEnd === -1 || glassAt < headEnd), `${page}: glass layer inside head`);
  }
});

test('brand-glass carries reference palette, glass, smooth scroll, motion guard', () => {
  const css = readFileSync(new URL('brand-glass.css', publicDir), 'utf8');
  assert.match(css, /#ff6fd8/);
  assert.match(css, /#7d6bff/);
  assert.match(css, /#4fb8ff/);
  assert.match(css, /backdrop-filter: blur\(18px\)/);
  assert.match(css, /scroll-behavior: smooth/);
  assert.match(css, /animation-timeline: view\(\)/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /animation: none !important/);
});
