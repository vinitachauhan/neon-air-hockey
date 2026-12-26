// The game always needs the server, so nothing is cached.
// If the server is unreachable, show a clear message instead of a browser error page.
const OFFLINE_HTML = `<!DOCTYPE html><html lang="en"><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Neon Air Hockey</title>
<body style="background:#0b0f19;color:#fff;font-family:sans-serif;text-align:center;padding-top:30vh">
<h2>Could not connect to the server</h2><br>
<button onclick="location.reload()" style="padding:12px 24px;font-size:16px">Try again</button>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
    if (e.request.mode !== 'navigate') return;
    e.respondWith(fetch(e.request).catch(() =>
        new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
