// गेम हमेशा सर्वर से चलता है, इसलिए कुछ cache नहीं करते।
// सर्वर न मिले तो खाली error पेज की जगह साफ़ संदेश दिखाते हैं।
const OFFLINE_HTML = `<!DOCTYPE html><html lang="hi"><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Neon Air Hockey</title>
<body style="background:#0b0f19;color:#fff;font-family:sans-serif;text-align:center;padding-top:30vh">
<h2>सर्वर से कनेक्ट नहीं हो पाया</h2><br>
<button onclick="location.reload()" style="padding:12px 24px;font-size:16px">फिर कोशिश करें</button>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
    if (e.request.mode !== 'navigate') return;
    e.respondWith(fetch(e.request).catch(() =>
        new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
