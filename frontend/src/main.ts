import { CreateStartUpPageContainer, OsEventTypeList, TextContainerProperty, TextContainerUpgrade, waitForEvenAppBridge, type EvenAppBridge } from "@evenrealities/even_hub_sdk";
import "./style.css";

interface Post { id: string; author: string; text: string }
interface Page { post: Post; text: string }
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => element<HTMLButtonElement>(id);
const settings = element<HTMLDetailsElement>("settings");
let pages: Page[] = [];
let index = 0;
let paired = false;
let busy = false;
let message = "Connecting…";
let bridge: EvenAppBridge | undefined;
let updates = Promise.resolve();

async function api<T>(path: string, body?: object): Promise<T> {
  const response = await fetch("/api/" + path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    if (response.status === 401) {
      paired = false;
      pages = [];
      index = 0;
    }
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error ?? "Server unavailable. Check the private connection and retry.");
  }
  return response.status === 204 ? undefined as T : response.json();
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
  button("refresh").disabled = button("signin").disabled = !paired || busy;
  element("pair").hidden = paired;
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

async function refresh() {
  if (!paired || busy || !element("desktop").hidden) return;
  busy = true;
  message = "Refreshing Following…";
  draw();
  try {
    const result = await api<{ posts: Post[] }>("following", {});
    pages = result.posts.flatMap(paginate);
    index = 0;
    message = pages.length ? "" : "No text posts in this batch. Tap to refresh.";
  } catch (error) { failure(error); }
  finally { busy = false; draw(); }
}

button("refresh").onclick = refresh;
button("prev").onclick = () => move(-1);
button("next").onclick = () => move(1);
button("signin").onclick = async () => {
  busy = true;
  message = "Opening your private browser…";
  draw();
  try {
    await api("setup", {});
    element<HTMLIFrameElement>("screen").src = "/desktop/vnc.html?autoconnect=true&resize=scale&path=%2Fdesktop%2Fwebsockify";
    element("desktop").hidden = false;
    message = "Finish sign-in on your phone.";
  } catch (error) { failure(error); }
  finally { busy = false; draw(); }
};
button("done").onclick = () => {
  element<HTMLIFrameElement>("screen").src = "about:blank";
  element("desktop").hidden = true;
  void refresh();
};

async function connect(key?: string) {
  try {
    if (key) await api("pair", { key });
    paired = (await api<{ paired: boolean }>("status")).paired;
    message = paired ? "Tap to refresh Following." : "Scan the pairing QR from your server.";
    settings.open = !paired;
    if (paired) await refresh();
  } catch (error) { failure(error); }
  draw();
}
element<HTMLFormElement>("pair").onsubmit = event => {
  event.preventDefault();
  const input = element<HTMLInputElement>("key");
  void connect(input.value.trim());
  input.value = "";
};
element("server").textContent = location.host;
const pairingKey = new URLSearchParams(location.hash.slice(1)).get("pair");
if (pairingKey) history.replaceState(null, "", location.pathname);
void connect(pairingKey ?? undefined);

async function attachGlasses() {
  const device = await waitForEvenAppBridge();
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
void attachGlasses().catch(() => { element("status").textContent = "Glasses unavailable. The phone reader is ready."; });
