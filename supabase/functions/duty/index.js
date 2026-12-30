// 우리 근무 일정 서버 (Supabase Edge Function). 화면은 GitHub Pages 에 따로 있다.
// 표는 모두 바깥에 열리지 않는 duty 스키마에 있고, 이 함수만 읽고 쓴다. 비밀 값은 이 파일에 넣지 않는다.
import postgres from 'npm:postgres@3.4.7';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL'), { prepare: false, max: 3, idle_timeout: 20, types: { bigint: { to: 20, from: [20], parse: Number, serialize: String } } });

const enc = new TextEncoder();
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const sha = async s => b64(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rand = n => b64(crypto.getRandomValues(new Uint8Array(n)));

class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const need = (ok, msg = '입력을 확인해 주세요.', status = 400) => { if (!ok) throw new Fail(status, msg); };
const str = (v, max, min = 1) => { need(typeof v === 'string' && v.length >= min && v.length <= max); return v; };
const isDate = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v));

const run = (db, q, ...a) => db.unsafe(q, a);
const all = run;
const batch = (db, list) => db.begin(async t => { for (const [q, ...a] of list) await t.unsafe(q, a); });
const one = async (db, q, ...a) => (await db.unsafe(q, a))[0];

async function secret(db, k, make) {
  let r = await one(db, 'SELECT v FROM duty.kv WHERE k=$1', k);
  if (!r) {
    await run(db, 'INSERT INTO duty.kv VALUES($1,$2) ON CONFLICT DO NOTHING', k, await make());
    r = await one(db, 'SELECT v FROM duty.kv WHERE k=$1', k);
  }
  return r.v;
}
const vapid = async db => JSON.parse(await secret(db, 'vapid', async () => {
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return JSON.stringify({ pub: b64(await crypto.subtle.exportKey('raw', k.publicKey)), jwk: await crypto.subtle.exportKey('jwk', k.privateKey) });
}));

// ---- 푸시 발송 (RFC 8291, RFC 8292)
const PUSH_HOSTS = /^(fcm\.googleapis\.com|web\.push\.apple\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
async function encrypt(sub, text) {
  const ua = unb64(sub.p256dh), P = { name: 'ECDH', namedCurve: 'P-256' };
  const pair = await crypto.subtle.generateKey(P, true, ['deriveBits']);
  const as = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', ua, P, false, []) }, pair.privateKey, 256));
  const ikm = await hkdf(unb64(sub.auth), shared, cat(enc.encode('WebPush: info\0'), ua, as), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, cat(enc.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, 65]), as, body);
}
async function sender(db) {
  const v = await vapid(db), sub = Deno.env.get('SUPABASE_URL');
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const tokens = {};
  const token = async aud => {
    const t = b64(enc.encode('{"typ":"JWT","alg":"ES256"}')) + '.' + b64(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 43200, sub })));
    return t + '.' + b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(t)));
  };
  // 'ok' 보냄, 'gone' 받을 기기가 사라짐, 'retry' 다시 시도
  return async (s, payload, tag) => {
    const aud = new URL(s.endpoint).origin;
    try {
      const r = await fetch(s.endpoint, {
        method: 'POST', body: await encrypt(s, JSON.stringify(payload)), signal: AbortSignal.timeout(10000),
        headers: { Authorization: `vapid t=${await (tokens[aud] ??= token(aud))}, k=${v.pub}`, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high', ...(tag && { Topic: tag }) },
      });
      if (r.ok) return 'ok';
      console.log('push failed', r.status, (await r.text()).slice(0, 200));
      if (r.status === 404 || r.status === 410) { await run(db, 'DELETE FROM duty.subs WHERE endpoint=$1', s.endpoint); return 'gone'; }
    } catch (e) { console.log('push error', String(e)); }
    return 'retry';
  };
}
async function sendDue(db, now = Date.now()) {
  const due = await all(db, 'SELECT f.id, f.at, f.tries, f.person, e.id AS event, e.private, e.push FROM duty.fires f JOIN duty.events e ON e.id=f.event WHERE f.at<=$1 ORDER BY f.at LIMIT 40', now);
  if (!due.length) return 0;
  const send = await sender(db);
  let sent = 0;
  for (const f of due) {
    // 먼저 5분 뒤로 미뤄 두면 동시에 실행돼도 두 번 보내지 않고, 중간에 멈춰도 다시 시도한다.
    const claim = await run(db, 'UPDATE duty.fires SET at=$1, tries=tries+1 WHERE id=$2 AND at=$3 AND tries=$4 RETURNING id', now + 3e5, f.id, f.at, f.tries);
    if (!claim.length) continue;
    const subs = await all(db, 'SELECT * FROM duty.subs WHERE person=$1', f.person);
    const res = await Promise.all(subs.map(s => send(s, { id: f.event, person: f.person, private: f.private, push: f.push })));
    if (res.includes('ok')) sent++;
    if (res.includes('ok') || !res.includes('retry') || f.tries >= 5) await run(db, 'DELETE FROM duty.fires WHERE id=$1', f.id);
  }
  return sent;
}

// ---- 로그인
const DAY = 864e5;
async function limited(db, name, ip, check) {
  const now = Date.now(), keys = [[`${name}:${ip}`, 10], [name, 100]];
  for (const [k, max] of keys) {
    // 확인하기 전에 횟수를 먼저 올려 동시에 여러 번 시도해도 한도를 넘지 못하게 한다.
    const t = await one(db, 'INSERT INTO duty.tries AS t VALUES($1,1,$2) ON CONFLICT(k) DO UPDATE SET n=CASE WHEN t.until>$3 THEN t.n+1 ELSE 1 END, until=CASE WHEN t.until>$3 THEN t.until ELSE excluded.until END RETURNING n', k, now + 9e5, now);
    if (t.n > max) throw new Fail(429, '여러 번 틀려서 15분 동안 막았습니다. 잠시 뒤에 다시 해 주세요.');
  }
  const ok = await check();
  if (ok) for (const [k] of keys) await run(db, 'DELETE FROM duty.tries WHERE k=$1', k);
  return ok;
}
async function session(db, person) {
  const t = rand(32);
  await run(db, 'DELETE FROM duty.sessions WHERE expires<$1', Date.now());
  await run(db, 'INSERT INTO duty.sessions VALUES($1,$2,$3)', await sha(t), person, Date.now() + 365 * DAY);
  return t;
}
const token = req => req.headers.get('x-session');
async function who(db, req) {
  const t = token(req);
  const s = t && await one(db, 'SELECT person FROM duty.sessions WHERE hash=$1 AND expires>$2', await sha(t), Date.now());
  need(s, '로그인이 필요합니다.', 401);
  return s.person;
}
const checkCode = async (db, code, ip) => {
  const h = await one(db, "SELECT v FROM duty.kv WHERE k='setup'"); // 가입 코드는 SHA-256 값만 저장한다
  need(h, '가입 코드가 아직 설정되지 않았습니다.', 503);
  need(await limited(db, 'code', ip, async () => await sha(str(code, 100)) === h.v), '가입 코드가 맞지 않습니다.', 403);
};
const creds = b => [str(b.salt, 64, 16), str(b.auth, 64, 40), str(b.wrap, 200, 40)];
const clean = s => { const v = str(s, 20).trim().toLowerCase(); need(v); return v; };

const API = {
  async 'POST salt'({ db, b }) {
    const l = clean(b.login), p = await one(db, 'SELECT salt FROM duty.people WHERE login=$1', l);
    // 없는 아이디에도 그럴듯한 값을 돌려줘 가입 여부를 알 수 없게 한다.
    return { salt: p?.salt || (await sha(l + await secret(db, 'pepper', () => rand(32)))).slice(0, 22) };
  },
  async 'POST join'({ db, b, ip }) {
    await checkCode(db, b.code, ip);
    const login = clean(b.login), name = str(b.name, 10).trim(), [salt, auth, wrap] = creds(b);
    need(name);
    const people = await all(db, 'SELECT id, login FROM duty.people');
    need(people.length < 2, '이미 두 사람이 모두 가입했습니다.', 409);
    need(!people.some(p => p.login === login), '이미 쓰는 아이디입니다.', 409);
    const id = people.some(p => p.id === 1) ? 2 : 1;
    await run(db, 'INSERT INTO duty.people VALUES($1,$2,$3,$4,$5,$6)', id, login, name, salt, await sha(auth), wrap);
    return { id, token: await session(db, id) };
  },
  async 'POST login'({ db, b, ip }) {
    const login = clean(b.login), auth = str(b.auth, 64, 40);
    let p;
    const ok = await limited(db, 'login:' + login, ip, async () => { p = await one(db, 'SELECT * FROM duty.people WHERE login=$1', login); return p && p.auth === await sha(auth); });
    need(ok, '아이디나 비밀번호가 맞지 않습니다.', 403);
    return { id: p.id, wrap: p.wrap, token: await session(db, p.id) };
  },
  async 'POST reset'({ db, b, ip }) {
    await checkCode(db, b.code, ip);
    const [salt, auth, wrap] = creds(b), p = await one(db, 'SELECT id FROM duty.people WHERE login=$1', clean(b.login));
    need(p, '그 아이디로 가입한 사람이 없습니다.', 404);
    // 비밀번호를 모르면 암호화한 일정은 되살릴 수 없으므로 함께 지운다.
    await batch(db, [
      ['DELETE FROM duty.fires WHERE event IN (SELECT id FROM duty.events WHERE owner=$1 AND private=1)', p.id],
      ['DELETE FROM duty.events WHERE owner=$1 AND private=1', p.id],
      ['DELETE FROM duty.sessions WHERE person=$1', p.id],
      ['DELETE FROM duty.subs WHERE person=$1', p.id],
      ['UPDATE duty.people SET salt=$1, auth=$2, wrap=$3 WHERE id=$4', salt, await sha(auth), wrap, p.id],
    ]);
    return { id: p.id, token: await session(db, p.id) };
  },
  async 'POST logout'({ db, b, req }) {
    const t = token(req);
    if (t) {
      const h = await sha(t);
      if (b.endpoint) await run(db, 'DELETE FROM duty.subs WHERE endpoint=$1 AND person=(SELECT person FROM duty.sessions WHERE hash=$2)', str(b.endpoint, 1000), h);
      await run(db, 'DELETE FROM duty.sessions WHERE hash=$1', h);
    }
  },
  async 'POST password'({ db, b, me, ip }) {
    const old = str(b.old, 64, 40), [salt, auth, wrap] = creds(b);
    need(await limited(db, 'pw:' + me, ip, async () => (await one(db, 'SELECT auth FROM duty.people WHERE id=$1', me)).auth === await sha(old)), '지금 비밀번호가 맞지 않습니다.', 403);
    await run(db, 'UPDATE duty.people SET salt=$1, auth=$2, wrap=$3 WHERE id=$4', salt, await sha(auth), wrap, me);
    await run(db, 'DELETE FROM duty.sessions WHERE person=$1', me);
    return { token: await session(db, me) };
  },
  async 'GET all'({ db, me }) {
    const [people, events, days, kv] = await Promise.all([
      all(db, 'SELECT id, name, login FROM duty.people ORDER BY id'),
      all(db, 'SELECT id, owner, private, body FROM duty.events WHERE private=0 OR owner=$1', me),
      all(db, 'SELECT * FROM duty.days'),
      all(db, "SELECT * FROM duty.kv WHERE k IN ('roster:1','roster:2','shift:1','shift:2','holidays')")]);
    const get = k => JSON.parse(kv.find(x => x.k === k)?.v || '[]');
    return { me, people, events, days: days.map(d => ({ ...d, body: JSON.parse(d.body) })), rosters: { 1: get('roster:1'), 2: get('roster:2') }, shift: { 1: get('shift:1') === true, 2: get('shift:2') === true }, holidays: get('holidays'), vapid: (await vapid(db)).pub };
  },
  async 'PUT event'({ db, b, me }) {
    need(/^[\w-]{16,40}$/.test(b.id));
    const priv = b.private ? 1 : 0, body = str(b.body, 12000), push = str(b.push, 1500);
    need(Array.isArray(b.fires) && b.fires.length <= 120 && b.fires.every(Number.isSafeInteger));
    need(Array.isArray(b.to) && b.to.every(x => x === 1 || x === 2));
    const old = await one(db, 'SELECT owner, private FROM duty.events WHERE id=$1', b.id);
    need(!old || !old.private || old.owner === me, '일정을 찾을 수 없습니다.', 404);
    need(!old || !priv || old.owner === me, '상대방이 만든 일정은 나만 보기로 바꿀 수 없습니다.', 403);
    const to = priv ? [me] : [...new Set(b.to)], now = Date.now();
    await batch(db, [
      ['INSERT INTO duty.events VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET private=excluded.private, body=excluded.body, push=excluded.push', b.id, me, priv, body, push],
      ['DELETE FROM duty.fires WHERE event=$1', b.id],
      ['INSERT INTO duty.fires(event,person,at) SELECT $1, p::int, t::bigint FROM jsonb_array_elements_text($2::text::jsonb) t, jsonb_array_elements_text($3::text::jsonb) p', b.id, JSON.stringify([...new Set(b.fires)].filter(t => t > now)), JSON.stringify(to)],
    ]);
  },
  async 'DELETE event'({ db, b, me }) {
    const old = await one(db, 'SELECT owner, private FROM duty.events WHERE id=$1', str(b.id, 40));
    need(!old || !old.private || old.owner === me, '일정을 찾을 수 없습니다.', 404);
    await batch(db, [['DELETE FROM duty.fires WHERE event=$1', b.id], ['DELETE FROM duty.events WHERE id=$1', b.id]]);
  },
  async 'PUT day'({ db, b }) {
    need((b.person === 1 || b.person === 2) && isDate(b.date));
    if (!b.body) return void await run(db, 'DELETE FROM duty.days WHERE person=$1 AND date=$2', b.person, b.date);
    await run(db, 'INSERT INTO duty.days VALUES($1,$2,$3) ON CONFLICT(person, date) DO UPDATE SET body=excluded.body', b.person, b.date, str(JSON.stringify(b.body), 500));
  },
  async 'PUT roster'({ db, b }) {
    need((b.person === 1 || b.person === 2) && Array.isArray(b.rosters) && b.rosters.every(r => isDate(r.from) && Array.isArray(r.teams)));
    await run(db, 'INSERT INTO duty.kv VALUES($1,$2) ON CONFLICT(k) DO UPDATE SET v=excluded.v', 'roster:' + b.person, str(JSON.stringify(b.rosters), 60000));
  },
  async 'PUT shift'({ db, b }) {
    need((b.person === 1 || b.person === 2) && typeof b.on === 'boolean');
    await run(db, 'INSERT INTO duty.kv VALUES($1,$2) ON CONFLICT(k) DO UPDATE SET v=excluded.v', 'shift:' + b.person, String(b.on));
  },
  async 'PUT holidays'({ db, b }) {
    need(Array.isArray(b.holidays) && b.holidays.length <= 100 && b.holidays.every(h => isDate(h.date) && typeof h.name === 'string'));
    await run(db, "INSERT INTO duty.kv VALUES('holidays',$1) ON CONFLICT(k) DO UPDATE SET v=excluded.v", str(JSON.stringify(b.holidays), 20000));
  },
  async 'PUT sub'({ db, b, me }) {
    const u = new URL(str(b.endpoint, 1000));
    need(u.protocol === 'https:' && !u.port && PUSH_HOSTS.test(u.hostname), '이 브라우저의 알림은 지원하지 않습니다. 크롬으로 열어 주세요.');
    need(unb64(str(b.p256dh, 100)).length === 65 && unb64(str(b.auth, 40)).length === 16);
    await run(db, 'INSERT INTO duty.subs VALUES($1,$2,$3,$4) ON CONFLICT(endpoint) DO UPDATE SET person=excluded.person, p256dh=excluded.p256dh, auth=excluded.auth', b.endpoint, me, b.p256dh, b.auth);
  },
  async 'POST test'({ db, b, me }) {
    const s = await one(db, 'SELECT * FROM duty.subs WHERE endpoint=$1 AND person=$2', str(b.endpoint, 1000), me);
    need(s, '이 휴대폰의 알림이 아직 켜지지 않았습니다.', 404);
    need(await (await sender(db))(s, { test: 1 }) === 'ok', '알림을 보내지 못했습니다. 알림을 껐다가 다시 켜 주세요.', 502);
  },
};
// 데이터베이스의 1분 예약이 보낼 알림이 있을 때만 부른다.
API['POST tick'] = async ({ db, req }) => {
  const k = await one(db, "SELECT v FROM duty.kv WHERE k='cron'");
  need(k && req.headers.get('x-cron') === k.v, '허용하지 않는 요청입니다.', 403);
  return { sent: await sendDue(db) };
};
// 하루 한 번 바깥에서 부르는 상태 확인. 예약이 살아 있고 밀린 알림이 없는지만 알려 준다.
API['POST ping'] = async ({ db }) => ({ ok: (await one(db, 'SELECT public.duty_ping() AS ok')).ok });
const OPEN = new Set(['POST ping', 'POST tick', 'POST salt', 'POST join', 'POST login', 'POST reset', 'POST logout']);

// 화면이 다른 주소(GitHub Pages)에 있어 모든 주소의 요청을 받는다. 쿠키를 쓰지 않고 로그인 토큰을 직접 확인하므로 안전하다.
const HEAD = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, x-session', 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE', 'Access-Control-Max-Age': '86400', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEAD });
  const name = `${req.method} ${new URL(req.url).pathname.split('/').pop()}`, fn = Object.hasOwn(API, name) && API[name];
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...HEAD, 'Content-Type': 'application/json' } });
  try {
    need(fn, '없는 주소입니다.', 404);
    const db = sql;
    let b = {};
    if (req.method !== 'GET') {
      const text = await req.text();
      need(text.length < 100000, '내용이 너무 깁니다.', 413);
      try { b = JSON.parse(text); } catch { need(false); }
      need(b && typeof b === 'object');
    }
    const me = OPEN.has(name) ? 0 : await who(db, req);
    return json(await fn({ db, b, req, me, ip: (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() }) || {});
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.status);
    console.error(e.stack || e);
    return json({ error: '서버에서 문제가 생겼습니다. 잠시 뒤에 다시 해 주세요.' }, 500);
  }
});
