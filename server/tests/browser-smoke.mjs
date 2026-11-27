// Run against an isolated stack built from compose.yaml with PAIR_KEY = 64 zeros.
// Requires `npm ci --prefix frontend` and the frontend test browser (Chrome).
// This test visits X's public sign-in page but never enters account credentials.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const project = 'even-x-camofox-test';
const container = `${project}-browser-1`;
const base = 'http://127.0.0.1:8787';
const key = '0'.repeat(64);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] });

function browserRequest(path, data) {
  const code = `const r=await fetch('http://localhost:9377'+${JSON.stringify(path)}, {
    method:${JSON.stringify(data === undefined ? 'GET' : 'POST')},
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.CAMOFOX_API_KEY},
    body:${JSON.stringify(data === undefined ? undefined : JSON.stringify(data))},signal:AbortSignal.timeout(30000)});
    if(!r.ok)throw new Error('Browser HTTP '+r.status+': '+await r.text());console.log(await r.text());`;
  return JSON.parse(docker('exec', container, 'node', '--input-type=module', '-e', code));
}
async function api(path, data, token) {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token || ''}` }, body: JSON.stringify(data), signal: AbortSignal.timeout(90000) });
  assert.equal(r.status, 200, await r.clone().text());
  return r.json();
}
async function ready() {
  for (let attempt = 0; attempt < 45; attempt++) {
    try { if (browserRequest('/health').browserConnected) return; } catch {}
    await delay(1000);
  }
  throw new Error('Browser did not become ready');
}
function fixtureServer() {
  const html = '<!doctype html><html><body tabindex="0" style="background:#e8f5e9;font:24px sans-serif"><h1>Camofox VNC test</h1><p>Keyboard input is captured here.</p><script>window.typed="";document.addEventListener("keydown",e=>window.typed+=e.key);document.body.focus();</script></body></html>';
  docker('exec', '-d', container, 'node', '-e', `require('http').createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end(${JSON.stringify(html)})}).listen(8000,'127.0.0.1')`);
}
let tab;
const evaluate = expression => browserRequest(`/tabs/${tab}/evaluate`, { userId: 'even-x', expression }).result;
const navigateFixture = () => browserRequest(`/tabs/${tab}/navigate`, { userId: 'even-x', url: 'http://127.0.0.1:8000' });

await ready();
const { token } = await api('/api/pair', { key });
const { ticket } = await api('/api/setup', {}, token);
assert.match(ticket, /^[a-f0-9]{64}$/);
const tabs = browserRequest('/tabs?userId=even-x').tabs;
assert.equal(tabs.length, 1);
tab = tabs[0].tabId;
assert.equal((await fetch(`${base}/desktop/${'f'.repeat(64)}/vnc.html`)).status, 403);
assert.equal((await fetch(`${base}/desktop/${ticket}/vnc.html`)).status, 200);
assert.equal((await fetch(`${base}/tabs`)).status, 404);
console.log('PASS: real X navigation, API pairing, ticket-protected noVNC assets, browser API not exposed');
fixtureServer();
navigateFixture();
evaluate('window.typed=""; document.addEventListener("keydown", e => window.typed += e.key); true');
assert.deepEqual(evaluate('({width:innerWidth,height:innerHeight})'), { width: 412, height: 640 });
evaluate(`document.cookie='smoke=persisted; max-age=3600; path=/'; localStorage.setItem('smoke','persisted'); true`);
const client = await chromium.launch({ channel: 'chrome' });
try {
  const page = await client.newPage({ viewport: { width: 600, height: 900 } });
  await page.goto(`${base}/desktop/${ticket}/vnc.html?autoconnect=true&resize=scale&path=desktop/${ticket}/websockify`);
  await page.waitForFunction(() => document.querySelector('#noVNC_status')?.textContent.includes('Connected'), { timeout: 30000 });
  const canvas = page.locator('#noVNC_container canvas');
  await canvas.click({ position: { x: 150, y: 220 } });
  await page.keyboard.type('vncworks');
  for (let attempt = 0; attempt < 20 && !evaluate('window.typed').includes('vncworks'); attempt++) await delay(100);
  assert.ok(evaluate('window.typed').includes('vncworks'));
  if (process.env.SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.SMOKE_SCREENSHOT });
  console.log('PASS: real noVNC WebSocket connection, portrait canvas, keyboard input reaches Camoufox');
} finally { await client.close(); }

// Exercise the production extractor in Camoufox against an explicit feed fixture.
evaluate(`document.body.innerHTML='<main><button role="tab" aria-selected="true">Following</button><article data-testid="tweet"><a href="/reader/status/42"><time>now</time></a><p data-testid="tweetText">Fixture post</p></article></main>'; true`);
const extractor = readFileSync(new URL('../src/following.js', import.meta.url), 'utf8');
assert.deepEqual(evaluate(`new Function('location', ${JSON.stringify(extractor)})({origin:'https://x.com',pathname:'/home'})`), { state: 'ready', posts: [{ id: '42', author: '@reader', text: 'Fixture post' }] });
console.log('PASS: production Following extractor reads a fixture in real Camoufox');

docker('restart', `${project}-api-1`);
await api('/api/setup', {}, token);
assert.equal(browserRequest('/tabs?userId=even-x').tabs[0].tabId, tab);
assert.equal((await fetch(`${base}/desktop/${ticket}/vnc.html`)).status, 403);
console.log('PASS: API restart reattaches to existing tab and invalidates old desktop ticket');
docker('restart', container);
await ready();
fixtureServer();
tab = browserRequest('/tabs', { userId: 'even-x', sessionKey: 'following', url: 'http://127.0.0.1:8000' }).tabId;
assert.equal(evaluate('localStorage.getItem("smoke")'), 'persisted');
assert.ok(evaluate('document.cookie').includes('smoke=persisted'));
console.log('PASS: cookies and localStorage survive graceful browser-container restart');
