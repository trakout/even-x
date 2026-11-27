import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { createServer } from "vite";

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const { loadConnection, saveConnection } = await vite.ssrLoadModule("/src/pairing.ts");
after(() => vite.close());

const storageKey = "even-x.connection";
const server = "https://reader.example.test:8443";
const key = "12".repeat(32);
const token = "34".repeat(32);
const web = new Map();
const phone = new Map();
const native = {
  async getLocalStorage(name) { return phone.get(name) ?? ""; },
  async setLocalStorage(name, value) { phone.set(name, value); return true; },
};

beforeEach(() => {
  web.clear();
  phone.clear();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: name => web.get(name) ?? null,
    setItem: (name, value) => web.set(name, value),
    removeItem: name => web.delete(name),
  } });
});

test("the phone restores the address and key after its WebView is recreated", async () => {
  await saveConnection({ server, key, token }, native);
  web.clear();
  assert.deepEqual(await loadConnection(native), { server, key, token });
  await saveConnection({ server, key }, native);
  assert.deepEqual(await loadConnection(native), { server, key, token: undefined });
});

test("a token from an older installation remains usable after migration", async () => {
  web.set(storageKey, JSON.stringify({ server, token }));
  assert.deepEqual(await loadConnection(native), { server, token, key: undefined });
  assert.equal(web.has(storageKey), false);
  assert.deepEqual(JSON.parse(phone.get(storageKey)), { server, token });
});

test("a failed native write preserves the previous record", async () => {
  const unavailable = { ...native, setLocalStorage: async () => false };
  web.set(storageKey, JSON.stringify({ server, token }));
  assert.equal((await loadConnection(unavailable)).token, token);
  assert.ok(web.has(storageKey));
  await assert.rejects(saveConnection({ server, key, token }, unavailable));
});

test("forget clears the pairing details and prevents stale data from being migrated", async () => {
  await saveConnection({ server, key, token }, native);
  await saveConnection(undefined, native);
  assert.equal(phone.get(storageKey), "null");
  web.set(storageKey, JSON.stringify({ server, key, token }));
  assert.equal(await loadConnection(native), undefined);
});
