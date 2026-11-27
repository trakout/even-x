// Executed in our own, signed-in browser. Only read visible text on X Home.
if (location.origin !== "https://x.com" || location.pathname !== "/home") {
  return { state: "login" };
}
const main = document.querySelector("main");
if (!main) return { state: "wait" };
const visible = element => element.getClientRects().length > 0;
const tab = [...main.querySelectorAll('[role="tab"]')].find(
  element => visible(element) && element.textContent.trim() === "Following"
);
if (!tab) return { state: "wait" };
const articles = scope => [...scope.querySelectorAll('article[data-testid="tweet"]')].filter(visible);
const permalink = entry => entry.querySelector("time")?.closest("a")?.getAttribute("href");
const previous = window.evenXPreviousFeed;
if (tab.getAttribute("aria-selected") !== "true") {
  if (!previous) {
    window.evenXPreviousFeed = {
      entries: articles(main).map(entry => ({ entry, link: permalink(entry) })),
      empty: main.querySelector('[data-testid="emptyState"]'),
      loading: false,
    };
    tab.click();
  }
  return { state: "wait" };
}
const panelId = tab.getAttribute("aria-controls");
const scope = panelId ? document.getElementById(panelId) : main;
if (!scope || !visible(scope)) return { state: "wait" };
if ([...scope.querySelectorAll('[role="progressbar"]')].some(visible)) {
  if (previous) previous.loading = true;
  return { state: "wait" };
}
const entries = articles(scope);
const empty = scope.querySelector('[data-testid="emptyState"]');
if (!entries.length && !(empty && visible(empty))) return { state: "wait" };
// Some tab switches reuse posts. Wait only while the entire old feed is still on screen.
if (previous && !panelId && !previous.loading && previous.empty === empty &&
    previous.entries.length === entries.length &&
    previous.entries.every(({ entry, link }, i) => entry === entries[i] && link === permalink(entry))) {
  return { state: "wait" };
}
delete window.evenXPreviousFeed;
const posts = [];
const seen = new Set();
for (const entry of entries) {
  if (entry.closest('[data-testid="placementTracking"]')) continue;
  const link = permalink(entry);
  const id = link?.match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)$/);
  const body = entry.querySelector('[data-testid="tweetText"]')?.innerText.trim();
  if (!id || !body || seen.has(id[2])) continue;
  posts.push({ id: id[2], author: "@" + id[1], text: body });
  seen.add(id[2]);
}
return { state: "ready", posts };
