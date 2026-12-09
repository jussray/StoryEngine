// Index only files shipped in the public directory. Request paths select an
// exact key; they are never used to construct a filesystem path.
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function createPublicAssetLookup(publicRoot) {
  const assets = new Map();

  function indexDirectory(directory, prefix) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      const path = prefix + '/' + entry.name;
      if (entry.isDirectory()) indexDirectory(file, path);
      else if (entry.isFile()) assets.set(path, file);
    }
  }

  indexDirectory(resolve(publicRoot), '');
  return path => assets.get(path);
}
