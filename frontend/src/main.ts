import { CreateStartUpPageContainer, OsEventTypeList, TextContainerProperty, TextContainerUpgrade, waitForEvenAppBridge, type EvenAppBridge } from "@evenrealities/even_hub_sdk";
import "./style.css";
import { loadConnection, saveConnection, serverOrigin, validKey, type Connection } from "./pairing";
import { scanPairingQr } from "./scanner";

interface Post { id: string; author: string; text: string }
interface Page { post: Post; text: string }
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => element<HTMLButtonElement>(id);
const settings = element<HTMLDetailsElement>("settings");
const address = element<HTMLInputElement>("address");
const key = element<HTMLInputElement>("key");
let pages: Page[] = [];
let index = 0;
let connection: Connection | undefined;
let phone: EvenAppBridge | undefined;
let pendingRequest: AbortController | undefined;
let busy = true;
let restorePhoneOnIdle = false;
let changedInBrowser = false;
let message = "Connecting…";
let bridge: EvenAppBridge | undefined;
let updates = Promise.resolve();

async function api<T>(target: Pick<Connection, "server"> & { token?: string }, path: string, body: object): Promise<T> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (target.token) headers.set("Authorization", "Bearer " + target.token);
  const request = new AbortController();
  pendingRequest = request;
  button("cancel-request").hidden = false;
  // Opening the server browser can take longer than pairing on a cold start.
  const timeout = window.setTimeout(() => request.abort(new Error("Server request timed out. You can retry.")),
    path === "pair" ? 15_000 : 120_000);
  try {
    const response = await fetch(new URL("/api/" + path, target.server), {
      method: "POST", headers, body: JSON.stringify(body), credentials: "omit", redirect: "error", signal: request.signal,
    }).catch(() => { throw new Error("Cannot reach this server. Check the address and your private connection."); });
    if (!response.ok) {
      if (response.status === 401 && target === connection) {
        const details = { server: target.server, key: connection.key };
        showConnection(details);
        pages = [];
        index = 0;
        await saveConnection(details, phone);
      }
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error ?? "Server unavailable. Check the private connection and retry.");
    }
    return await response.json();
  } catch (error) {
    throw request.signal.aborted ? request.signal.reason : error;
  } finally {
    window.clearTimeout(timeout);
    pendingRequest = undefined;
    button("cancel-request").hidden = true;
  }
}

// Bound both the number of lines and the width of unbroken strings on the G2.
function paginate(post: Post): Page[] {
  const parts: Page[] = [];
  let lines: string[] = [];
  let line = "";
  const flushLine = () => {
    lines.push(line);
    line = "";
    if (lines.length === 5) {
      parts.push({ post, text: lines.join("\n") });
      lines = [];
    }
  };
  for (const paragraph of post.text.split("\n")) {
    for (const word of paragraph.trim().split(/\s+/u)) {
      if (line && [...line + " " + word].length > 25) flushLine();
      if (line) line += " ";
      for (const char of word) {
        if ([...line].length >= 25) flushLine();
        line += char;
      }
    }
    flushLine();
  }
  if (lines.length) parts.push({ post, text: lines.join("\n") });
  return parts;
}

function draw() {
  const page = pages[index];
  element("status").textContent = message;
  element("post").hidden = !page;
  element("navigation").hidden = !page;
  element("author").textContent = page?.post.author ?? "";
  element("body").textContent = page?.text ?? "";
  element("position").textContent = page ? (index + 1) + " / " + pages.length : "";
  button("prev").disabled = index <= 0 || busy;
  button("next").disabled = index >= pages.length - 1 || busy;
  const paired = Boolean(connection?.token);
  const hasSavedKey = paired && Boolean(connection?.key);
  button("refresh").disabled = button("signin").disabled = !paired || busy;
  button("submit-pair").disabled = button("scan").disabled = button("forget").disabled = busy;
  button("forget").hidden = !connection;
  button("scan").hidden = !phone || hasSavedKey;
  button("submit-pair").hidden = hasSavedKey;
  element("pair-help").hidden = Boolean(connection);
  address.readOnly = busy || Boolean(connection);
  key.readOnly = busy || hasSavedKey;
  const display = message || (page ? page.post.author + "   " + (index + 1) + "/" + pages.length + "\n\n" + page.text : "Tap to refresh Following");
  const target = bridge;
  if (target) {
    updates = updates.then(async () => {
      if (!await target.textContainerUpgrade(new TextContainerUpgrade({ containerID: 1, containerName: "reading", content: display }))) {
        throw new Error("Display update failed");
      }
    }).catch(() => { element("status").textContent = "Glasses display unavailable. Reopen the plugin to reconnect."; });
  }
}

function move(delta: number) {
  if (busy || !pages.length) return;
  message = "";
  index = Math.max(0, Math.min(pages.length - 1, index + delta));
  draw();
}

function failure(error: unknown) {
  message = error instanceof Error ? error.message : "Could not connect to the server.";
  settings.open = true;
}

function finishAction() {
  busy = false;
  if (restorePhoneOnIdle) {
    restorePhoneOnIdle = false;
    void restorePairing();
  } else draw();
}

async function refresh() {
  if (!connection?.token || busy || !element("desktop").hidden) return;
  busy = true;
  message = "Refreshing Following…";
  draw();
  try {
    const result = await api<{ posts: Post[] }>(connection, "following", {});
    pages = result.posts.flatMap(paginate);
    index = 0;
    message = pages.length ? "" : "No text posts in this batch. Tap to refresh.";
  } catch (error) { failure(error); }
  finally { finishAction(); }
}

button("refresh").onclick = refresh;
button("cancel-request").onclick = () => pendingRequest?.abort(new Error("Request cancelled."));
button("prev").onclick = () => move(-1);
button("next").onclick = () => move(1);
button("signin").onclick = async () => {
  if (!connection?.token || busy) return;
  busy = true;
  message = "Opening your private browser…";
  draw();
  try {
    const { ticket } = await api<{ ticket: string }>(connection, "setup", {});
    if (!validKey(ticket)) throw new Error("The server could not start sign-in.");
    const root = "/desktop/" + ticket + "/";
    const screen = new URL(root + "vnc.html", connection.server);
    screen.search = new URLSearchParams({ autoconnect: "true", resize: "scale", path: root + "websockify" }).toString();
    element<HTMLIFrameElement>("screen").src = screen.href;
    element("desktop").hidden = false;
    message = "Finish sign-in on your phone.";
  } catch (error) { failure(error); }
  finally { finishAction(); }
};
button("done").onclick = () => {
  element<HTMLIFrameElement>("screen").src = "about:blank";
  element("desktop").hidden = true;
  void refresh();
};

function showConnection(saved?: Connection) {
  connection = saved;
  address.value = saved?.server ?? "";
  key.value = saved?.key ?? "";
}
async function rememberConnection(saved?: Connection) {
  const destination = phone;
  await saveConnection(saved, destination);
  changedInBrowser = !destination;
  showConnection(saved);
}
button("forget").onclick = async () => {
  if (busy) return;
  busy = true;
  draw();
  try {
    await rememberConnection();
    pages = [];
    index = 0;
    message = "Connect your server in Settings.";
    settings.open = true;
  } catch (error) { failure(error); }
  finally { finishAction(); }
};
button("scan").onclick = async () => {
  if (!phone || busy) return;
  busy = true;
  draw();
  try {
    const pairing = await scanPairingQr(element<HTMLDialogElement>("qr-scanner"));
    if (!pairing) { message = "Scan cancelled. You can enter the pairing details manually."; return; }
    address.value = pairing.server;
    key.value = pairing.key;
    message = "Check the server address, then tap Connect to server.";
  } catch (error) { failure(error); }
  finally { finishAction(); }
};
element<HTMLFormElement>("pair").onsubmit = async event => {
  event.preventDefault();
  if (busy || (connection?.token && connection.key)) return;
  busy = true;
  message = "Connecting to your server…";
  draw();
  try {
    const server = serverOrigin(address.value);
    const pairingKey = key.value.trim();
    if (!validKey(pairingKey)) throw new Error("Enter the pairing key printed by your server.");
    const { token } = await api<{ token: string }>({ server }, "pair", { key: pairingKey });
    if (!validKey(token)) throw new Error("This server returned an invalid pairing response.");
    const saved = { server, key: pairingKey, token };
    await rememberConnection(saved);
    settings.open = false;
  } catch (error) { failure(error); return; }
  finally { finishAction(); }
  await refresh();
};

async function attachGlasses(device: EvenAppBridge) {
  const result = await device.createStartUpPageContainer(new CreateStartUpPageContainer({
    containerTotalNum: 1, textObject: [new TextContainerProperty({
      containerID: 1, containerName: "reading", xPosition: 8, yPosition: 4,
      width: 560, height: 280, isEventCapture: 1, content: "Following",
    })],
  }));
  if (result !== 0) throw new Error("Could not open the glasses display.");
  bridge = device;
  device.onEvenHubEvent(event => {
    const input = event.textEvent ?? event.sysEvent;
    if (!input) return;
    switch (input.eventType ?? OsEventTypeList.CLICK_EVENT) {
      case OsEventTypeList.CLICK_EVENT: void refresh(); break;
      case OsEventTypeList.SCROLL_TOP_EVENT: move(-1); break;
      case OsEventTypeList.SCROLL_BOTTOM_EVENT: move(1); break;
    }
  });
  draw();
}

async function restorePairing() {
  busy = true;
  draw();
  try {
    if (phone && changedInBrowser) await rememberConnection(connection);
    const saved = await loadConnection(phone);
    if (saved || connection) showConnection(saved);
    settings.open = !connection?.token;
    message = connection?.token ? "" : "Connect your server in Settings.";
  } catch (error) { failure(error); }
  finally { finishAction(); }
  if (connection?.token) await refresh();
}

async function start() {
  draw();
  const device = await waitForEvenAppBridge();
  const host = window as Window & { flutter_inappwebview?: { callHandler?: unknown } };
  function attachPhone() {
    phone = device;
    void attachGlasses(device).catch(() => {
      if (!message) element("status").textContent = "Glasses unavailable. The phone reader is ready.";
    });
  }
  if (typeof host.flutter_inappwebview?.callHandler === "function") {
    attachPhone();
  } else {
    // Android can inject the native handler after the WebView has loaded.
    window.addEventListener("flutterInAppWebViewPlatformReady", () => {
      attachPhone();
      if (busy) restorePhoneOnIdle = true;
      else void restorePairing();
    }, { once: true });
  }
  await restorePairing();
}
void start().catch(error => { failure(error); finishAction(); });
