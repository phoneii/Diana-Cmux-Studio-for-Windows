import assert from 'node:assert/strict';
import test from 'node:test';
import { nextVersion } from './version.mjs';

test('a beta after a release opens the next minor', () => {
  assert.equal(nextVersion('0.2.0', 'beta'), '0.3.0-beta.1');
  assert.equal(nextVersion('0.3.0-beta.1', 'beta'), '0.3.0-beta.2');
});

test('release drops the beta suffix and refuses a plain release', () => {
  assert.equal(nextVersion('0.3.0-beta.2', 'release'), '0.3.0');
  assert.throws(() => nextVersion('0.3.0', 'release'));
  assert.throws(() => nextVersion('v9', 'beta'));
});
