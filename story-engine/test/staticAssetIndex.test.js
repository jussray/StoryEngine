import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPublicAssetLookup } from '../lib/staticAssetIndex.js';

test('indexes exact regular-file URLs, including nested assets', t => {
  const root = mkdtempSync(join(tmpdir(), 'story-public-index-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const media = join(root, 'assets');
  mkdirSync(media);
  writeFileSync(join(root, 'front_door.html'), '<title>Fixture</title>');
  const image = join(media, 'cover.svg');
  writeFileSync(image, '<svg/>');
  const lookup = createPublicAssetLookup(root);
  assert.equal(lookup('/front_door.html'), join(root, 'front_door.html'));
  assert.equal(lookup('/assets/cover.svg'), image);
  assert.equal(lookup('/assets'), undefined);
  assert.equal(lookup('/missing.css'), undefined);
});

test('the deployment asset catalog excludes symlink entries', t => {
  const repo = mkdtempSync(join(tmpdir(), 'story-public-index-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const root = join(repo, 'public');
  mkdirSync(root);
  const outside = join(repo, 'fixture.txt');
  writeFileSync(outside, 'local fixture');
  symlinkSync(outside, join(root, 'alias.txt'));
  const lookup = createPublicAssetLookup(root);
  assert.equal(lookup('/alias.txt'), undefined);
});
