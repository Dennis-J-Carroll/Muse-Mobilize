import test from 'node:test';
import assert from 'node:assert/strict';
import { betaInfo, maxRestoreBytes, vortexEditorAvailable } from '../src/beta.js';

test('beta details appear only when enabled and keep only https links', () => {
  assert.equal(betaInfo({}), null);
  assert.equal(betaInfo({ MUSE_FEEDBACK_URL: 'https://x.test/f' }), null);
  assert.deepEqual(betaInfo({ MUSE_BETA: '1', MUSE_FEEDBACK_URL: 'https://x.test/f', MUSE_PRIVACY_URL: 'javascript:alert(1)' }), { feedbackUrl: 'https://x.test/f' });
  assert.deepEqual(betaInfo({ MUSE_BETA: '1', MUSE_FEEDBACK_URL: 'not a link' }), {});
});

test('Vortex editor is reported missing when its file is not on this server', () => {
  assert.equal(vortexEditorAvailable({ MUSE_VORTEX_HTML_PATH: '/nope.html' }), false);
  assert.equal(vortexEditorAvailable({ MUSE_VORTEX_HTML_PATH: new URL(import.meta.url).pathname }), true);
});

test('web restore limit is off by default and rejects a malformed value', () => {
  assert.equal(maxRestoreBytes({}), null);
  assert.equal(maxRestoreBytes({ MUSE_MAX_RESTORE_BYTES: '100000000' }), 100_000_000);
  for (const bad of ['lots', '0', '-5', '1.5']) assert.throws(() => maxRestoreBytes({ MUSE_MAX_RESTORE_BYTES: bad }), /MUSE_MAX_RESTORE_BYTES/);
});
