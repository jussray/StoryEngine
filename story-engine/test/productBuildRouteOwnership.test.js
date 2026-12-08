import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const controlRoom = readFileSync(new URL('../routes/controlRoom.js', import.meta.url), 'utf8');

test('product-build federation has one canonical registered route owner', () => {
  assert.match(controlRoom, /router\.post\('\/api\/control-room\/product-build\/execute'/);
  assert.doesNotMatch(server, /import productBuildControlRoutes from '\.\/routes\/productBuildControl\.js';/);
  assert.doesNotMatch(server, /productBuildControlRoutes\(router, db\);/);
});
