// 시험용: 푸시 발송만 가로채고 실제 함수를 그대로 띄운다.
const real = fetch;
globalThis.fetch = (u, o) => String(u).startsWith('https://fcm.googleapis.com/') ? real('http://localhost:8790/push', { ...o, headers: { ...o.headers, 'x-url': String(u) } }) : real(u, o);
await import('../supabase/functions/duty/index.js');
