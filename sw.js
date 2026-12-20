/* WantPrompt service worker — offline app shell (library data + pages). AI runs still need network. */
const CACHE = "wp-v160";
const SHELL = ["./", "index.html", "styles.css?v=10", "app.js?v=24", "prompts.json?v=3", "my-vault.html", "vault.js", "utilities.html", "workspace.html", "chain.html", "wp-ai.js", "stack.js", "stack.html", "pricing.html", "dev-kit.html", "manifest.json", "icon-192.png", "icon-512.png"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // only cache same-origin static
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).then(res => {
      // Cache each page under its own URL — never overwrite index.html with
      // whatever page was visited last (offline home must stay the home page).
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then(hit => hit || caches.match("index.html"))));
    return;
  }
  // Agent/machine files: always network-first so mirrors/specs never go stale in-browser.
  if (/\.(md|txt|json|xml)$/.test(url.pathname) || url.pathname.includes("/.well-known/")) {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request).then(hit => hit || new Response("", { status: 504, statusText: "offline" }))));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => new Response("", { status: 504, statusText: "offline" }))));
});
