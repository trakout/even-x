import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = "https://reader.example.test";
const saved = { server, key: "12".repeat(32), token: "34".repeat(32) };
const extractor = await readFile(new URL("../../server/src/following.js", import.meta.url), "utf8");
let browser, vite, page;

before(async () => {
  browser = await chromium.launch({ channel: "chrome" });
  vite = await createServer({ server: { host: "127.0.0.1", port: 0, hmr: false, watch: null }, logLevel: "error" });
  await vite.listen();
});
beforeEach(async () => { page = await browser.newPage(); });
afterEach(async () => { await page.context().close(); });
after(async () => { await vite?.close(); await browser?.close(); });

async function openPaired() {
  await page.addInitScript(record => localStorage.setItem("even-x.connection", JSON.stringify(record)), saved);
  await page.goto(vite.resolvedUrls.local[0]);
  await page.getByRole("button", { name: "Cancel request" }).waitFor();
}

test("cancelling a stalled startup refresh restores the pairing controls", async () => {
  await page.route(server + "/api/following", () => {});
  await openPaired();
  await page.getByRole("button", { name: "Cancel request" }).click();
  await page.getByText("Request cancelled.").waitFor();
  assert.ok(await page.getByRole("button", { name: "Open X sign-in" }).isEnabled());
  await page.getByRole("button", { name: "Forget server" }).click();
  await page.getByText("Connect your server in Settings.").waitFor();
  assert.equal(await page.locator("#address").inputValue(), "");
});

test("the deadline covers a response that stalls after headers, and retry keeps the pairing", async () => {
  await page.clock.install();
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    let first = true;
    window.fetch = (url, options) => {
      if (!String(url).endsWith("/api/following")) return fetchOriginal(url, options);
      if (first) {
        first = false;
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            options.signal.addEventListener("abort", () => controller.error(options.signal.reason));
          },
        })));
      }
      return Promise.resolve(Response.json({ posts: [{ id: "1", author: "@reader", text: "Recovered" }] }));
    };
  });
  await openPaired();
  await page.clock.fastForward(120_001);
  await page.getByText("Server request timed out. You can retry.").waitFor();
  assert.equal(await page.locator("#key").inputValue(), saved.key);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByText("Recovered", { exact: true }).waitFor();
});

test("live pairing decodes frames and closes without a shutter or automatic connection", async () => {
  let cameraCalls = 0;
  await page.exposeFunction("evenHost", payload => {
    switch (JSON.parse(payload).method) {
      case "createStartUpPageContainer": return 1;
      case "getLocalStorage": return "";
      case "captureImageFromCamera": cameraCalls++; return null;
    }
  });
  const matrix = JSON.parse(await readFile(new URL("./pairing-qr.json", import.meta.url), "utf8"));
  await page.addInitScript(matrix => {
    window.flutter_inappwebview = { callHandler: (_name, payload) => window.evenHost(payload) };
    window.stops = 0;
    window.frames = 0;
    window.liveCalls = [];
    const track = new EventTarget();
    track.stop = () => window.stops++;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async constraints => {
      window.liveCalls.push(constraints);
      return { getTracks: () => [track] };
    } });
    Object.defineProperties(HTMLVideoElement.prototype, {
      srcObject: { configurable: true, writable: true, value: null },
      videoWidth: { get: () => matrix.length * 5 },
      videoHeight: { get: () => matrix.length * 5 },
      readyState: { get: () => 4 },
      play: { value: async () => {} },
      pause: { value: () => {} },
    });
    // Real canvas pixels and real jsQR; only camera hardware is simulated.
    CanvasRenderingContext2D.prototype.drawImage = function () {
      window.frames++;
      this.fillStyle = "white";
      this.fillRect(0, 0, this.canvas.width, this.canvas.height);
      if (window.frames < 3) return;
      this.fillStyle = "black";
      matrix.forEach((row, y) => [...row].forEach((bit, x) => {
        if (bit === "1") this.fillRect(x * 5, y * 5, 5, 5);
      }));
    };
  }, matrix);
  await page.goto(vite.resolvedUrls.local[0]);
  const scan = page.getByRole("button", { name: "Scan pairing QR" });
  await scan.click();
  await page.waitForFunction(() => !document.querySelector("#scan").disabled);
  await page.getByText("Check the server address, then tap Connect to server.").waitFor();
  assert.equal(cameraCalls, 0);
  assert.equal(await page.locator("#address").inputValue(), saved.server);
  assert.equal(await page.locator("#key").inputValue(), saved.key);
  assert.equal(await page.locator("#qr-scanner").isVisible(), false);
  assert.deepEqual(await page.evaluate(() => ({ stops, liveCalls })), {
    stops: 1, liveCalls: [{ audio: false, video: { facingMode: { ideal: "environment" } } }],
  });
  assert.equal(await page.evaluate(() => localStorage.getItem("even-x.connection")), null);
  assert.ok(await page.locator("#address").isEditable());
});

async function openScanner(mode = "active") {
  await page.goto(vite.resolvedUrls.local[0]);
  await page.evaluate(async mode => {
    const { scanPairingQr } = await import("/src/scanner.ts");
    window.stops = 0;
    window.track = new EventTarget();
    window.track.stop = () => window.stops++;
    window.camera = { getTracks: () => [window.track] };
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: () => {
      if (mode === "denied") return Promise.reject(new DOMException("Denied", "NotAllowedError"));
      if (mode === "pending") return new Promise(resolve => { window.grant = () => resolve(window.camera); });
      return Promise.resolve(window.camera);
    } });
    if (mode === "unsupported") Object.defineProperty(navigator, "mediaDevices", { value: undefined });
    if (mode === "canvas-error") HTMLCanvasElement.prototype.getContext = () => null;
    Object.defineProperty(HTMLVideoElement.prototype, "srcObject", { writable: true, value: null });
    HTMLVideoElement.prototype.play = async () => {
      if (mode === "play-error") throw new Error("Playback failed");
    };
    window.scanResult = "pending";
    window.scanPromise = scanPairingQr(document.querySelector("#qr-scanner"))
      .then(result => { window.scanResult = result ?? "cancelled"; })
      .catch(error => { window.scanResult = error.message; });
  }, mode);
}

test("camera termination closes the scanner with manual pairing guidance", async () => {
  await openScanner();
  await page.evaluate(() => window.track.dispatchEvent(new Event("ended")));
  await page.waitForFunction(() => window.scanResult !== "pending");
  assert.match(await page.evaluate(() => window.scanResult), /enter the server address and pairing key manually/);
  assert.equal(await page.evaluate(() => window.stops), 1);
});

for (const action of ["cancel", "escape", "pagehide"]) {
  test(`${action} closes live camera and stops its stream`, async () => {
    await openScanner();
    if (action === "cancel") await page.getByRole("button", { name: "Cancel scan" }).click();
    if (action === "escape") await page.keyboard.press("Escape");
    if (action === "pagehide") await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await page.waitForFunction(() => window.scanResult === "cancelled");
    assert.equal(await page.locator("#qr-scanner").isVisible(), false);
    assert.equal(await page.evaluate(() => window.stops), 1);
    assert.equal(await page.locator("#qr-scanner video").evaluate(video => video.srcObject), null);
  });
}

test("cancelling pending permission releases UI immediately and stops a late stream", async () => {
  await openScanner("pending");
  await page.getByRole("button", { name: "Cancel scan" }).click();
  await page.waitForFunction(() => window.scanResult === "cancelled");
  await page.evaluate(() => window.grant());
  await page.waitForFunction(() => window.stops === 1);
  assert.equal(await page.locator("#qr-scanner").isVisible(), false);
});

for (const mode of ["denied", "unsupported", "play-error", "canvas-error"]) {
  test(`${mode} closes the scanner with actionable manual pairing guidance`, async () => {
    await openScanner(mode);
    await page.waitForFunction(() => window.scanResult !== "pending");
    assert.match(await page.evaluate(() => window.scanResult), /Allow camera access.*enter the server address and pairing key manually/);
    assert.equal(await page.locator("#qr-scanner").isVisible(), false);
    assert.equal(await page.evaluate(() => window.stops), ["denied", "unsupported"].includes(mode) ? 0 : 1);
  });
}

test("pairing QR rejects malformed data, insecure URLs and invalid keys", async () => {
  await page.goto(vite.resolvedUrls.local[0]);
  const rejected = await page.evaluate(async () => {
    const { parsePairingQr } = await import("/src/pairing.ts");
    const valid = { server: "https://reader.example.test", key: "12".repeat(32) };
    return ["not json", "null", ...[
      { ...valid, key: "short" }, { ...valid, key: "g".repeat(64) },
      { ...valid, server: "http://reader.example.test" },
      { ...valid, server: "https://user:pass@reader.example.test" },
      { ...valid, server: "https://reader.example.test/path" },
      { ...valid, server: "https://reader.example.test?query" },
    ].map(JSON.stringify)].map(value => {
      try { parsePairingQr(value); return false; } catch { return true; }
    });
  });
  assert.ok(rejected.every(Boolean));
});

async function showFeed() {
  await page.setContent(`<main><button role="tab" aria-selected="false">Following</button>
    <section><article data-testid="tweet"><a href="/reader/status/1"><time>now</time></a>
    <p data-testid="tweetText">Shared post</p></article></section></main>`);
  await page.locator("button").evaluate(tab => {
    tab.onclick = () => tab.setAttribute("aria-selected", "true");
  });
}

function pollFeed() {
  // Only the document is real. Never navigate to X during this test.
  return page.evaluate(script => new Function("location", script)({ origin: "https://x.com", pathname: "/home" }), extractor);
}

test("Following waits for the old feed, then accepts a new post alongside a reused post", async () => {
  await showFeed();
  assert.equal((await pollFeed()).state, "wait");
  assert.equal((await pollFeed()).state, "wait");
  await page.locator("article").evaluate(shared => {
    const fresh = shared.cloneNode(true);
    fresh.querySelector("a").setAttribute("href", "/reader/status/2");
    fresh.querySelector("p").textContent = "Following post";
    shared.after(fresh);
  });
  const result = await pollFeed();
  assert.deepEqual(result.posts.map(p => p.text), ["Shared post", "Following post"]);
});

test("Following can show identical posts once the new panel finishes loading", async () => {
  await showFeed();
  assert.equal((await pollFeed()).state, "wait");
  await page.locator("section").evaluate(section => {
    section.insertAdjacentHTML("beforeend", '<p role="progressbar">Loading</p>');
    section.id = "following";
    document.querySelector("button").setAttribute("aria-controls", section.id);
    const outside = section.querySelector("article").cloneNode(true);
    outside.querySelector("a").setAttribute("href", "/reader/status/99");
    section.after(outside);
  });
  assert.equal((await pollFeed()).state, "wait");
  await page.locator('[role="progressbar"]').evaluate(el => el.remove());
  assert.deepEqual((await pollFeed()).posts.map(p => p.id), ["1"]);
});

test("a completed loading cycle confirms an identical feed without a linked tab panel", async () => {
  await showFeed();
  assert.equal((await pollFeed()).state, "wait");
  await page.locator("section").evaluate(section => {
    section.insertAdjacentHTML("beforeend", '<p role="progressbar">Loading</p>');
  });
  assert.equal((await pollFeed()).state, "wait");
  await page.locator('[role="progressbar"]').evaluate(el => el.remove());
  assert.deepEqual((await pollFeed()).posts.map(p => p.id), ["1"]);
});

test("an empty Following feed becomes ready when its empty state is visible", async () => {
  await showFeed();
  assert.equal((await pollFeed()).state, "wait");
  await page.locator("section").evaluate(section => {
    section.innerHTML = '<p hidden data-testid="emptyState">No posts</p>';
  });
  assert.equal((await pollFeed()).state, "wait");
  await page.locator('[data-testid="emptyState"]').evaluate(el => { el.hidden = false; });
  assert.deepEqual(await pollFeed(), { state: "ready", posts: [] });
});
