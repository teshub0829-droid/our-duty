// 알림을 받아 보여 주고, 인터넷이 없을 때 화면을 연다.
const CACHE = 'duty-v1', ROOT = new URL('./', location).pathname, FILES = ['', 'style.css', 'app.js', 'cal.js', 'config.js', 'icon-192.png'].map(f => ROOT + f);
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !FILES.includes(u.pathname)) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(CACHE).then(x => x.put(u.pathname, c))); }
    return r;
  }).catch(() => caches.match(u.pathname)));
});

const stored = k => new Promise((ok, no) => {
  const r = indexedDB.open('duty', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onerror = () => no(r.error);
  r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').get(k); g.onsuccess = () => { ok(g.result); r.result.close(); }; g.onerror = () => no(g.error); };
});
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function open(m) {
  if (!m.private) return JSON.parse(m.push);
  const k = await stored('key');
  if (!k || k.person !== m.person) throw new Error('no key');
  const d = bytes(m.push);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: d.slice(0, 12), additionalData: new TextEncoder().encode(m.id + ':push') }, k.key, d.slice(12))));
}
function when(x) {
  const n = Math.round((Date.parse(x.date) - Date.parse(new Date(Date.now() + 324e5).toISOString().slice(0, 10))) / 864e5);
  const day = n === 0 ? '오늘' : n === 1 ? '내일' : n > 1 ? `${n}일 뒤` : '지난 일정';
  const [, m, d] = x.date.split('-').map(Number);
  let t = '';
  if (x.time) { const [h, mi] = x.time.split(':').map(Number); t = ` ${h < 12 ? '오전' : '오후'} ${h % 12 || 12}시${mi ? ` ${mi}분` : ''}`; }
  return `${day}, ${m}월 ${d}일(${'일월화수목금토'[new Date(x.date).getUTCDay()]})${t}`;
}
self.addEventListener('push', e => e.waitUntil((async () => {
  let title = '일정 알림', body = '앱을 열어 확인해 주세요.', date = '', tag;
  try {
    const m = e.data.json();
    if (m.test) { title = '알림이 잘 켜졌습니다'; body = '일정 알림도 이렇게 옵니다.'; tag = 'test'; }
    else {
      tag = m.id; if (m.private) title = '나만 보는 일정이 있습니다';
      const x = await open(m), past = new Date(Date.now() + 324e5 - 864e5).toISOString().slice(0, 10);
      x.date = x.dates.find(d => d >= past) || x.dates.at(-1); // 매년 반복이면 가장 가까운 날
      title = x.title; body = when(x) + (m.private ? ' (나만 보기)' : ''); date = x.date;
    }
  } catch (err) { console.warn(err); }
  await self.registration.showNotification(title, { body, tag, renotify: !!tag, icon: ROOT + 'icon-192.png', badge: ROOT + 'badge.png', vibrate: [200, 100, 200], data: { date } });
})()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = ROOT + '#' + (e.notification.data?.date || '');
  e.waitUntil(clients.matchAll({ type: 'window' }).then(async l => { if (l[0]) { await l[0].focus(); l[0].postMessage({ date: e.notification.data?.date }); } else await clients.openWindow(url); }));
});
