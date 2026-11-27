import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from './portrait.mjs';

test('portrait launch removes fixed window dimensions that deadlock viewport resizing', () => {
  let launch;
  register(null, { events: { on(name, callback) { assert.equal(name, 'browser:launching'); launch = callback; } } });
  const config = JSON.stringify({ 'window.innerWidth': 2560, 'window.outerHeight': 1440, 'document.body.clientWidth': 2560, 'navigator.language': 'en-US' });
  const options = { args: ['-no-remote'], env: { DISPLAY: ':0', CAMOU_CONFIG_1: config.slice(0, 40), CAMOU_CONFIG_2: config.slice(40) } };
  launch({ options });
  assert.deepEqual(JSON.parse(options.env.CAMOU_CONFIG_1), { 'navigator.language': 'en-US' });
  assert.equal(options.env.CAMOU_CONFIG_2, undefined);
  assert.equal(options.env.DISPLAY, ':0');
  assert.deepEqual(options.args, ['-no-remote', '--width=412', '--height=732']);
});
