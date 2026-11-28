// Requires the native simulator QA driver and disposable Colima stack.
// Run frontend/scripts/simulator-qa.mjs with QA_SERVER set to that stack's
// private HTTPS origin, then run this script. No production server is touched.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const qa = 'http://127.0.0.1:5174/__qa';
const browser = 'even-x-camofox-test-browser-1';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 });
assert.equal(docker('context', 'show').trim(), 'colima-even-x', 'Use only the disposable Colima context');
const state = async () => (await fetch(`${qa}/state`)).json();
const action = async action => {
  const r = await fetch(`${qa}/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
  assert.equal(r.status, 200);
};
async function waitFor(predicate, timeout = 50000) {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    const s = await state();
    if (predicate(s)) return s;
    await delay(200);
  }
  const s = await state();
  throw new Error(`Simulator timeout: ${s.status}, busy=${s.busy}`);
}
async function refresh(actionName = 'refresh') {
  await action(actionName);
  await waitFor(s => s.busy, 5000);
  return waitFor(s => !s.busy);
}
if ((await state()).desktopVisible) {
  const s = await refresh('done');
  assert.match(s.status, /Open X sign-in/);
}
for (let attempt = 0; attempt < 2; attempt++) {
  const s = await refresh();
  assert.match(s.status, /Open X sign-in/);
  console.log('PASS: native simulator refresh completes with explicit signed-out result');
}
try {
  docker('pause', browser);
  const start = performance.now();
  const s = await refresh();
  const elapsed = (performance.now() - start) / 1000;
  assert.match(s.status, /private browser timed out/);
  assert.ok(elapsed >= 39 && elapsed < 48, `Unexpected deadline: ${elapsed}`);
  assert.equal(s.cancelVisible, false);
  console.log(`PASS: stalled Colima browser clears native simulator busy state in ${elapsed.toFixed(1)}s`);
} finally {
  docker('unpause', browser);
}
for (let attempt = 0; attempt < 2; attempt++) {
  const s = await refresh();
  assert.match(s.status, /Open X sign-in/);
}
console.log('PASS: repeated native simulator refresh works after browser recovery (no stuck lock)');
await action('signin');
await waitFor(s => s.desktopVisible && !s.busy);
assert.match((await state()).status, /Finish sign-in/);
console.log('PASS: native simulator can reopen private sign-in after stall recovery');
