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

test("the phone can open its pairing camera when the glasses display is unavailable", async () => {
  let cameraCalls = 0;
  await page.exposeFunction("evenHost", payload => {
    switch (JSON.parse(payload).method) {
      case "createStartUpPageContainer": return 1;
      case "getLocalStorage": return "";
      case "captureImageFromCamera": cameraCalls++; return null;
    }
  });
  await page.addInitScript(() => {
    window.flutter_inappwebview = { callHandler: (_name, payload) => window.evenHost(payload) };
  });
  await page.goto(vite.resolvedUrls.local[0]);
  const scan = page.getByRole("button", { name: "Scan pairing QR" });
  await scan.click();
  await page.waitForFunction(() => !document.querySelector("#scan").disabled);
  assert.equal(cameraCalls, 1);
  assert.ok(await page.locator("#address").isEditable());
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
