import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testOutput } from '../helpers/outputs.mjs';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));

test('test output stays in this checkout regardless of the launch directory', () => {
  const cwd = process.cwd();
  try {
    for (const app of ['.', 'apps/server', 'apps/renderer']) {
      process.chdir(path.join(root, app));
      for (const kind of ['running', 'evidence', 'failures']) {
        assert.equal(realpathSync(testOutput(kind)), path.join(root, '.local', 'tests', kind));
      }
      assert.throws(() => testOutput('../outside'), /Unknown test output type/);
      assert.deepEqual(readdirSync('.').filter(name => name.startsWith('.test-')), []);
    }
  } finally {
    process.chdir(cwd);
  }
});
