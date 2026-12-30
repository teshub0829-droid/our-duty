import * as C from './cal.js';
import { API } from './config.js';
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const enc = new TextEncoder();
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const rnd = n => crypto.getRandomValues(new Uint8Array(n));

// ---- 기기 안 저장소
const idb = new Promise((ok, no) => { const r = indexedDB.open('duty', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const kv = async (mode, f) => { const t = (await idb).transaction('kv', mode), q = f(t.objectStore('kv')); return new Promise((ok, no) => { t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error); }); };
const load = k => kv('readonly', s => s.get(k)), save = (k, v) => kv('readwrite', s => s.put(v, k)), wipe = () => kv('readwrite', s => s.clear());

// ---- 암호화: 비밀번호로 만든 열쇠가 개인 열쇠를 잠그고, 개인 열쇠가 '나만 보기' 일정을 잠근다. 서버에는 잠긴 것만 간다.
async function derive(pw, salt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const x = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 600000 }, k, 512);
  return { auth: b64(x.slice(0, 32)), kek: await aes(x.slice(32)) };
}
const aes = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(key, data, ad) {
  const iv = rnd(12), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(ad) }, key, data));
  const o = new Uint8Array(12 + c.length); o.set(iv); o.set(c, 12); return b64(o);
}
const unseal = (key, s, ad) => { const d = unb64(s); return crypto.subtle.decrypt({ name: 'AES-GCM', iv: d.slice(0, 12), additionalData: enc.encode(ad) }, key, d.slice(12)); };

class Err extends Error { constructor(m, status) { super(m); this.status = status; } }
async function api(name, body) {
  const [method, path] = name.split(' ');
  const token = await load('token');
  let r;
  try { r = await fetch(API + path, { method, headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { 'x-session': token }) }, ...(body && { body: JSON.stringify(body) }) }); }
  catch { throw new Err('인터넷 연결을 확인해 주세요.', 0); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Err(j.error || '문제가 생겼습니다. 다시 해 주세요.', r.status);
  return j;
}

const S = { tab: 'cal', month: C.today().slice(0, 7), data: null, events: [], key: null, push: 'unknown', offline: false };
const other = () => S.data.people.find(p => p.id !== S.data.me);
const nameOf = id => S.data.people.find(p => p.id === id)?.name || '상대방';
const hol = d => C.holiday(d, S.data.holidays);
const dayOf = (p, d) => S.data.days.find(x => x.person === p && x.date === d)?.body || {};
const works = p => !!S.data.shift[p]; // 교대근무 표시를 켠 사람만 근무가 보인다
const workers = () => S.data.people.filter(p => works(p.id));
const dutyOf = (p, d) => !works(p) ? '' : C.duty(S.data.rosters[p], d, dayOf(p, d), !!hol(d));
const tone = c => /^[휴비연]/.test(c) ? 'off' : /^야/.test(c) ? 'nite' : '';
const on = d => S.events.filter(e => C.occursOn(e, d)).sort((a, b) => (a.time || '').localeCompare(b.time || ''));

let toastT;
function toast(m) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 3500); }

async function decode(data) {
  const out = [];
  for (const r of data.events) try {
    const e = r.private ? JSON.parse(new TextDecoder().decode(await unseal(S.key.key, r.body, r.id + ':body'))) : JSON.parse(r.body);
    out.push({ ...e, id: r.id, owner: r.owner, private: !!r.private });
  } catch (x) { console.warn('일정을 열 수 없음', r.id, x); }
  return out;
}
async function refresh() {
  S.key ||= await load('key');
  try {
    const d = await api('GET all');
    if (!S.key || S.key.person !== d.me) return login();
    S.data = d; S.offline = false; await save('all', d);
  } catch (e) {
    if (e.status === 401) { await wipe(); S.key = null; S.data = null; return login(); }
    S.offline = true;
    S.data ||= await load('all');
    if (!S.data || !S.key) { $('#main').innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  }
  S.events = await decode(S.data);
  render();
  if (!S.offline) { await syncPush(); topUp(); }
}
// 매년 일정의 알림은 10년치를 예약한다. 5년 아래로 줄면 다시 채운다.
async function topUp() {
  for (const e of S.events) if (e.repeat && e.reminders.length && (e.until || '') < C.add(C.today(), 1826)) await putEvent(e).catch(console.warn);
}
async function putEvent(e) {
  const { id, owner, private: priv, ...x } = e, dates = C.occurrences(e, C.today());
  if (x.repeat) x.until = C.add(C.today(), Math.round(C.YEARS * 365.25));
  const fires = dates.flatMap(d => C.fireTimes(d, x.reminders)), push = { title: x.title, time: x.time, dates: dates.length ? dates : [x.date] };
  const pack = (o, k) => priv ? seal(S.key.key, enc.encode(JSON.stringify(o)), `${id}:${k}`) : JSON.stringify(o);
  await api('PUT event', { id, private: priv, body: await pack(x, 'body'), push: await pack(push, 'push'), fires, to: priv ? [S.data.me] : [1, 2] });
}
async function act(btn, f) {
  const box = btn.closest('form,dialog,.page'), err = box && $('.err', box);
  btn.disabled = true; if (err) err.textContent = '';
  try { await f(); } catch (e) { if (!(e instanceof Err)) console.error(e); const m = e instanceof Err ? e.message : '문제가 생겼습니다. 다시 해 주세요.'; err ? err.textContent = m : toast(m); }
  btn.disabled = false;
}

// ---- 가입과 로그인
function login(mode = 'login') {
  $('#nav').hidden = true; $('#bar').hidden = true; if ($('#dlg').open) $('#dlg').close();
  const code = mode !== 'login';
  $('#main').innerHTML = `<form class="page" id="auth"><h1>우리 근무 일정</h1><p class="note">${mode === 'join' ? '두 사람이 각각 한 번씩 가입합니다.' : mode === 'reset' ? '비밀번호를 새로 정합니다. 나만 보는 일정은 암호로 잠겨 있어 되살릴 수 없고 모두 지워집니다.' : '가입한 아이디로 로그인하세요.'}</p>
${code ? '<label><span>가입 코드</span><input id="a-code" autocomplete="off" required></label>' : ''}
<label><span>아이디</span><input id="a-login" autocomplete="username" autocapitalize="off" maxlength="20" required></label>
${mode === 'join' ? '<label><span>이름</span><input id="a-name" maxlength="10" required></label>' : ''}
<label><span>비밀번호${code ? ' (8자 이상)' : ''}</span><input id="a-pw" type="password" autocomplete="${code ? 'new' : 'current'}-password" minlength="8" required></label>
${code ? '<label><span>비밀번호 한 번 더</span><input id="a-pw2" type="password" autocomplete="new-password" required></label>' : ''}
${mode === 'join' ? '<p class="note">비밀번호를 잊으면 나만 보는 일정은 아무도 되살릴 수 없습니다. 꼭 기억해 두세요.</p>' : ''}
<p class="err"></p><button class="go">${{ login: '로그인', join: '가입하기', reset: '비밀번호 새로 정하기' }[mode]}</button>
<div class="seg mt">${[['login', '로그인'], ['join', '처음 가입'], ['reset', '비밀번호를 잊었어요']].filter(x => x[0] !== mode).map(x => `<button type="button" data-mode="${x[0]}">${x[1]}</button>`).join('')}</div></form>`;
  const f = $('#auth');
  f.onclick = e => e.target.dataset.mode && login(e.target.dataset.mode);
  f.onsubmit = e => { e.preventDefault(); act($('.go', f), async () => {
    const v = i => $('#a-' + i).value, id = v('login'), pw = v('pw');
    let r, dk;
    if (code) {
      if (pw !== v('pw2')) throw new Err('두 비밀번호가 서로 다릅니다.');
      const n = await newKeys(pw); dk = n.dk;
      r = await api('POST ' + mode, { code: v('code').trim(), login: id, ...(mode === 'join' && { name: v('name') }), ...n.send });
    } else {
      const k = await derive(pw, (await api('POST salt', { login: id })).salt);
      r = await api('POST login', { login: id, auth: k.auth });
      dk = await unseal(k.kek, r.wrap, 'wrap');
    }
    await wipe();
    S.key = { person: r.id, key: await aes(dk) }; S.data = null;
    await save('key', S.key); await save('token', r.token); navigator.storage?.persist?.();
    S.tab = 'cal'; S.month = C.today().slice(0, 7); await refresh();
  }); };
}
async function newKeys(pw, dk = rnd(32)) {
  const salt = b64(rnd(16)), k = await derive(pw, salt);
  return { dk, send: { salt, auth: k.auth, wrap: await seal(k.kek, dk, 'wrap') } };
}

// ---- 알림
let installEvt;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (S.data && S.tab === 'set') render(); });
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const sameKey = (a, b) => a && b64(a) === b;
async function syncPush() {
  if (!canPush) S.push = 'no';
  else if (Notification.permission === 'denied') S.push = 'denied';
  else {
    const reg = await navigator.serviceWorker.ready;
    let s = await reg.pushManager.getSubscription();
    if (s && !sameKey(s.options.applicationServerKey, S.data.vapid)) { await s.unsubscribe(); s = null; }
    if (!s && Notification.permission === 'granted' && !(await load('pushoff'))) s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: S.data.vapid }).catch(() => null);
    if (s) { try { await sendSub(s); S.push = 'on'; } catch { S.push = 'off'; } } else S.push = 'off';
  }
  bar(); if (S.tab === 'set') render();
}
const sendSub = s => { const k = s.toJSON().keys; return api('PUT sub', { endpoint: s.endpoint, p256dh: k.p256dh, auth: k.auth }); };
async function enablePush() {
  if (!canPush) throw new Err('이 브라우저는 알림을 지원하지 않습니다. 크롬으로 열어 주세요.');
  if (await Notification.requestPermission() !== 'granted') { S.push = Notification.permission === 'denied' ? 'denied' : 'off'; bar(); throw new Err('알림이 허용되지 않았습니다. 휴대폰 설정에서 이 앱의 알림을 켜 주세요.'); }
  const reg = await navigator.serviceWorker.ready;
  let s;
  try { s = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: S.data.vapid }); }
  catch (e) { console.warn(e); throw new Err('알림을 등록하지 못했습니다. 크롬으로 열었는지, 인터넷이 되는지 확인해 주세요.'); }
  await sendSub(s); await save('pushoff', false); S.push = 'on'; render();
}
function bar() {
  const b = $('#bar'), m = S.offline ? '인터넷이 끊겨 마지막으로 받은 내용을 보여 줍니다.' : S.push === 'off' ? '이 휴대폰은 아직 알림을 받지 않습니다.' : S.push === 'denied' ? '알림이 차단되어 있습니다. 휴대폰 설정에서 이 앱의 알림을 켜 주세요.' : '';
  b.hidden = !m || !S.data; b.innerHTML = esc(m) + (S.push === 'off' && !S.offline ? '<button>알림 켜기</button>' : '');
  const k = $('button', b); if (k) k.onclick = () => act(k, async () => { await enablePush(); toast('알림을 켰습니다.'); });
}

// ---- 화면
function render() {
  if (!S.data) return;
  const n = $('#nav'); n.hidden = false;
  n.innerHTML = [['cal', '달력'], ['list', '일정'], ['roster', '근무표'], ['set', '설정']].map(([k, t]) => `<button data-t="${k}"${k === S.tab ? ' aria-current="page"' : ''}>${t}</button>`).join('');
  bar(); ({ cal: calendar, list, roster, set: settings })[S.tab]();
}
$('#nav').onclick = e => { const t = e.target.dataset.t; if (t) { if (t === 'cal' && S.tab === 'cal') S.month = C.today().slice(0, 7); S.tab = t; R = null; render(); scrollTo(0, 0); } };
const shift = n => { const [y, m] = S.month.split('-').map(Number); S.month = new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); calendar(); };

function calendar() {
  const first = S.month + '-01', start = C.add(first, -C.dow(first)), now = C.today();
  const ids = workers().map(p => p.id);
  let h = '';
  for (let i = 0; i < 42; i++) {
    const d = C.add(start, i); if (i % 7 === 0 && i && d.slice(0, 7) > S.month) break;
    const name = hol(d), w = C.dow(d), ev = on(d), l = C.lunar(d), emo = ids.map(p => dayOf(p, d).emoji || '').join('');
    h += `<button data-d="${d}" class="${d.slice(0, 7) === S.month ? '' : 'out'} ${d === now ? 'now' : ''}" aria-label="${C.label(d)}"><span class="num"><span class="${name || w % 6 === 0 ? 'off' : ''}">${+d.slice(8)}</span><small class="${name ? 'off' : 'note'}">${name ? esc(name) : l.d === 1 || l.d === 15 ? `음${l.m}.${l.d}` : ''}</small></span>
${ids.length ? `<span class="duty ${ids.length > 1 ? 'two' : ''}">${ids.map(p => { const c = dutyOf(p, d); return `<span class="${tone(c)}">${esc(c)}</span>`; }).join('')}</span>` : ''}${emo ? `<span class="ev">${esc(emo)}</span>` : ''}${ev.slice(0, ev.length > 3 ? 2 : 3).map(e => `<span class="ev ${hue(e)}">${esc(e.title)}</span>`).join('')}${ev.length > 3 ? `<span class="ev note">외 ${ev.length - 2}개</span>` : ''}</button>`;
  }
  $('#main').innerHTML = `<div class="head"><h1>${+S.month.slice(0, 4)}년 ${+S.month.slice(5)}월</h1><button data-m="-1" aria-label="지난달">이전</button><button data-m="1" aria-label="다음 달">다음</button></div>
<div class="wk">${[...C.WD].map((w, i) => `<span class="${i % 6 ? '' : 'off'}">${w}</span>`).join('')}</div><div class="cal">${h}</div>`;
  $('#main').onclick = e => { const b = e.target.closest('button'); if (!b) return; const { d, m } = b.dataset; if (m) shift(+m); if (d) daySheet(d); };
}
let tx, ty;
$('#main').addEventListener('touchstart', e => { tx = e.touches[0].clientX; ty = e.touches[0].clientY; }, { passive: true });
$('#main').addEventListener('touchend', e => { if (S.tab !== 'cal' || !S.data) return; const x = e.changedTouches[0].clientX - tx, y = e.changedTouches[0].clientY - ty; if (Math.abs(x) > 80 && Math.abs(x) > 2 * Math.abs(y)) shift(x < 0 ? 1 : -1); }, { passive: true });

const D = $('#dlg');
function sheet(html, click) { D.innerHTML = html; D.onclick = e => { const b = e.target.closest('button'); if (b?.dataset.x !== undefined) D.close(); else if (b && click) click(b); }; if (!D.open) D.showModal(); D.scrollTop = 0; }
const hue = e => e.private ? 'pv' : `c${+e.color || 0}`;
const evLine = (e, d) => `<button class="item" data-e="${e.id}" data-on="${d}"><b><span class="${hue(e)}">${esc(e.title)}</span></b><span class="note">${esc([C.timeLabel(e.time), e.private && '나만 보기', e.repeat && (e.repeat === 'lunar' ? '매년 음력' : '매년'), !e.reminders.length && '알림 없음'].filter(Boolean).join(', '))}</span>${e.memo ? `<br><span class="note">${esc(e.memo)}</span>` : ''}</button>`;

function daySheet(d) {
  const l = C.lunar(d), h = hol(d), ev = on(d), mates = workers().flatMap(p => { const r = C.rosterOn(S.data.rosters[p.id], d); return (r?.teams || []).map((t, i) => t.show && i !== r.my ? `${t.name} ${C.teamDuty(t, d, !!h)}` : '').filter(Boolean); });
  sheet(`<h2>${C.label(d)} <span class="note">음력 ${l.leap ? '윤' : ''}${l.m}.${l.d}${h ? ', ' + esc(h) : ''}</span></h2>
${workers().map(p => { const x = dayOf(p.id, d), c = dutyOf(p.id, d); return `<div class="row mb"><span class="fx"><b>${esc(p.name)}</b> <b class="${tone(c)}">${esc(c || '근무 없음')}</b>${x.code ? ' <span class="note">변경됨</span>' : ''} ${esc(x.emoji || '')}${x.ot ? ` <span class="note">오티 ${+x.ot}시간</span>` : ''}${x.leave ? ` <span class="note">연차 ${+x.leave}일</span>` : ''}</span><button data-p="${p.id}">근무변경</button></div>`; }).join('')}
${mates.length ? `<p class="note">동료 근무: ${esc(mates.join(', '))}</p>` : ''}
${ev.map(e => evLine(e, d)).join('') || '<p class="note">등록한 일정이 없습니다.</p>'}
<div class="act"><button data-x>닫기</button><button class="go" data-new>일정 추가</button></div>`,
  b => b.dataset.p ? workSheet(+b.dataset.p, d) : b.dataset.e ? eventSheet(S.events.find(e => e.id === b.dataset.e), d) : eventSheet(null, d));
}
function workSheet(p, d) {
  const x = dayOf(p, d), r = C.rosterOn(S.data.rosters[p], d);
  const codes = [...new Set([...(r?.teams[r.my]?.codes || []), '주', '야', '비', '휴', '연'])].filter(Boolean);
  sheet(`<h2>${esc(nameOf(p))}, ${C.label(d)}</h2><p class="note">이날 하루만 바뀝니다.</p>
<label><span>근무</span><input id="w-code" maxlength="2" value="${esc(x.code || '')}" placeholder="근무표대로"></label><div class="seg">${codes.map(c => `<button data-c="${esc(c)}">${esc(c)}</button>`).join('')}<button data-c="">근무표대로</button></div>
<div class="row"><label><span>오티 (시간)</span><input id="w-ot" type="number" min="0" max="24" step="0.5" inputmode="decimal" value="${+x.ot || ''}"></label><label><span>연차</span><select id="w-leave">${[['0', '없음'], ['1', '하루'], ['0.5', '반차'], ['0.25', '반반차']].map(([v, t]) => `<option value="${v}"${+v === (+x.leave || 0) ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
<label><span>이모티콘 (휴대폰 자판에서 입력)</span><input id="w-emoji" maxlength="8" value="${esc(x.emoji || '')}"></label>
<p class="err"></p><div class="act"><button data-back>뒤로</button><button class="go" data-save>저장</button></div>`, b => {
    if (b.dataset.c !== undefined) $('#w-code').value = b.dataset.c;
    else if ('back' in b.dataset) daySheet(d);
    else act(b, async () => {
      const ot = +$('#w-ot').value; if (!(ot >= 0 && ot <= 24)) throw new Err('오티는 0에서 24시간 사이로 적어 주세요.');
      const body = Object.fromEntries(Object.entries({ code: $('#w-code').value.trim(), ot, leave: +$('#w-leave').value, emoji: $('#w-emoji').value.trim() }).filter(q => q[1]));
      await api('PUT day', { person: p, date: d, body: Object.keys(body).length ? body : null }); await refresh(); daySheet(d);
    });
  });
}

const COLORS = ['파랑', '빨강', '초록', '주황', '검정'];
function eventSheet(e, d) {
  const mine = !e || e.owner === S.data.me, l0 = C.lunar(d);
  const v = e ? structuredClone(e) : { title: '', date: d, time: '', repeat: '', memo: '', color: 0, private: false, reminders: [{ days: 1, at: '09:00' }] };
  v.cal = v.lunar ? 'lunar' : 'solar'; v.lunar ||= { y: C.lunarYear(d), m: l0.m, d: l0.d };
  const seg = (k, opts) => `<div class="seg">${opts.map(([o, t]) => `<button data-k="${k}" data-o="${o}">${esc(t)}</button>`).join('')}</div>`;
  const DAYS = [0, 1, 2, 3, 7, 14, 30], dn = n => n ? `${n}일 전` : '당일';
  sheet(`<h2>${e ? '일정 고치기' : '새 일정'}</h2>
<label><span>제목</span><input id="e-title" maxlength="60" value="${esc(v.title)}"></label>
${mine ? `<label class="ck"><input type="checkbox" id="e-pv"${v.private ? ' checked' : ''}>나만 보기</label>` : ''}<p class="note" id="e-priv"></p>
<div class="box"><b>날짜</b>${seg('cal', [['solar', '양력'], ['lunar', '음력']])}
<div id="e-solar"><input id="e-date" type="date" aria-label="날짜" value="${v.date}"></div>
<div class="row" id="e-lunar"><label><span>음력 연도</span><input id="e-ly" type="number" min="1900" max="2100" inputmode="numeric" value="${v.lunar.y}"></label><label><span>월</span><input id="e-lm" type="number" min="1" max="12" inputmode="numeric" value="${v.lunar.m}"></label><label><span>일</span><input id="e-ld" type="number" min="1" max="30" inputmode="numeric" value="${v.lunar.d}"></label></div>
<p class="note" id="e-conv"></p>
<label class="ck"><input type="checkbox" id="e-year"${v.repeat ? ' checked' : ''}>매년 반복 (생일, 기념일)</label></div>
<label><span>시간 (없으면 비워 두세요)</span><input id="e-time" type="time" value="${esc(v.time)}"></label>
<div class="box"><b>알림</b><div id="e-rem"></div>
<div class="row"><label><span>언제</span><select id="e-days">${DAYS.map(n => `<option value="${n}"${n === 1 ? ' selected' : ''}>${dn(n)}</option>`).join('')}<option value="x">직접 입력</option></select></label><label id="e-nl" hidden><span>며칠 전</span><input id="e-n" type="number" min="0" max="365" inputmode="numeric" value="5"></label><label><span>몇 시에</span><input id="e-at" type="time" value="09:00"></label><button data-add>알림 추가</button></div>
<p class="note" id="e-when"></p></div>
<label><span>메모</span><textarea id="e-memo" rows="2" maxlength="1000">${esc(v.memo)}</textarea></label>
<div class="seg" id="e-color">${COLORS.map((c, i) => `<button data-k="color" data-o="${i}" class="sw" aria-label="${c}"><span class="c${i}">●</span></button>`).join('')}</div>
<p class="err"></p><div class="act">${e ? '<button class="del" data-del>삭제</button>' : ''}<button data-back>뒤로</button><button class="go" data-save>저장</button></div>`, b => {
    const k = b.dataset;
    if (k.k) { read(); v[k.k] = k.k === 'color' ? +k.o : k.o; paint(); }
    else if (k.rm !== undefined) { v.reminders.splice(+k.rm, 1); paint(); }
    else if ('add' in k) {
      const n = +($('#e-days').value === 'x' ? $('#e-n').value : $('#e-days').value), at = $('#e-at').value;
      if (!Number.isInteger(n) || n < 0 || n > 365 || !at) return toast('며칠 전인지와 시각을 확인해 주세요.');
      if (v.reminders.length >= 10) return toast('알림은 10개까지 넣을 수 있습니다.');
      if (!v.reminders.some(r => r.days === n && r.at === at)) v.reminders.push({ days: n, at });
      v.reminders.sort((a, c) => c.days - a.days || a.at.localeCompare(c.at)); paint();
    }
    else if ('back' in k) daySheet(d);
    else if ('del' in k) { if (b.dataset.sure) act(b, async () => { await api('DELETE event', { id: e.id }); await refresh(); daySheet(d); toast('일정을 지웠습니다.'); }); else { b.dataset.sure = 1; b.textContent = e.repeat ? '매년 일정을 모두 지울까요?' : '정말 지울까요?'; } }
    else if ('save' in k) act(b, async () => {
      read();
      if (!v.title) throw new Err('제목을 적어 주세요.');
      if (v.cal === 'lunar') {
        v.date = C.toSolar(v.lunar, !!v.repeat); if (!v.date) throw new Err('그해에 없는 음력 날짜입니다. 연도와 월, 일을 확인해 주세요.');
      } else { if (!v.date) throw new Err('날짜를 골라 주세요.'); delete v.lunar; }
      delete v.cal;
      const s = { ...v, id: v.id || b64(rnd(16)), owner: v.owner || S.data.me };
      await putEvent(s); await refresh();
      const next = C.occurrences(s, C.today())[0], show = s.repeat ? next || d : s.date;
      S.month = show.slice(0, 7); if (S.tab === 'cal') calendar(); daySheet(show); toast('저장했습니다.');
    });
  });
  function read() {
    const g = i => $('#e-' + i).value;
    Object.assign(v, { title: g('title').trim(), date: g('date'), time: g('time'), memo: g('memo').trim(), private: mine && $('#e-pv').checked, lunar: { y: +g('ly'), m: +g('lm'), d: +g('ld') } });
    v.repeat = $('#e-year').checked ? (v.cal === 'lunar' ? 'lunar' : 'year') : '';
  }
  function paint() {
    const lun = v.cal === 'lunar', day = lun ? C.toSolar(v.lunar, !!v.repeat) : v.date;
    D.querySelectorAll('[data-k]').forEach(b => b.setAttribute('aria-pressed', String(v[b.dataset.k]) === b.dataset.o));
    $('#e-priv').textContent = v.private ? '상대방에게는 보이지 않고, 달력에 보라색 칸으로 표시됩니다.' : '';
    $('#e-solar').style.display = lun ? 'none' : ''; $('#e-lunar').style.display = lun ? '' : 'none'; $('#e-color').style.display = v.private ? 'none' : '';
    const l = !lun && day && C.lunar(day);
    $('#e-conv').textContent = !day ? (lun ? '그해에 없는 음력 날짜입니다.' : '') : lun ? `양력 ${+day.slice(0, 4)}년 ${C.label(day)}` : `음력 ${l.leap ? '윤' : ''}${l.m}월 ${l.d}일`;
    $('#e-nl').hidden = $('#e-days').value !== 'x'; $('#e-nl').style.display = $('#e-days').value === 'x' ? '' : 'none';
    $('#e-rem').innerHTML = v.reminders.map((r, i) => `<div class="row"><span class="fx">${dn(r.days)} ${C.timeLabel(r.at)}</span><button data-rm="${i}" class="del">빼기</button></div>`).join('') || '<p class="note">알림이 없습니다.</p>';
    const tmp = { ...v, date: day };
    let msg = '';
    if (v.reminders.length && tmp.date) {
      const next = C.occurrences(tmp, C.today()).flatMap(x => C.fireTimes(x, v.reminders)).filter(t => t > Date.now()).sort((a, c) => a - c)[0];
      const t = next && new Date(next + 324e5).toISOString();
      msg = t ? `첫 알림: ${t.slice(0, 4) === C.today().slice(0, 4) ? '' : t.slice(0, 4) + '년 '}${C.label(t.slice(0, 10))} ${C.timeLabel(t.slice(11, 16))}` : '알림 시각이 모두 지나서 알림이 가지 않습니다.';
    }
    $('#e-when').textContent = msg;
  }
  for (const i of ['date', 'days', 'ly', 'lm', 'ld', 'year', ...(mine ? ['pv'] : [])]) $('#e-' + i).oninput = () => { read(); paint(); };
  paint();
}

function list() {
  const now = C.today(), rows = S.events.flatMap(e => C.occurrences(e, now, 1).slice(0, 1).map(d => ({ e, d }))).sort((a, b) => a.d.localeCompare(b.d) || (a.e.time || '').localeCompare(b.e.time || ''));
  let last = '';
  $('#main').innerHTML = `<div class="page"><div class="head"><h1>다가오는 일정</h1><button class="go" data-new>일정 추가</button></div>${rows.map(({ e, d }) => { const n = C.diff(d, now), h = d === last ? '' : `<h2>${d.slice(0, 4) === now.slice(0, 4) ? '' : +d.slice(0, 4) + '년 '}${C.label(d)} <span class="note">${n === 0 ? '오늘' : n === 1 ? '내일' : n + '일 뒤'}</span></h2>`; last = d; return h + evLine(e, d); }).join('') || '<p class="empty">앞으로 1년 안에 등록한 일정이 없습니다.</p>'}</div>`;
  $('#main').onclick = e => { const b = e.target.closest('button'); if (!b) return; b.dataset.e ? eventSheet(S.events.find(x => x.id === b.dataset.e), b.dataset.on) : eventSheet(null, now); };
}

// ---- 근무표 편집. R 은 저장 전 편집 상태다.
let R = null, clip = null;
const blank = from => ({ from, my: 0, teams: Array.from({ length: 6 }, (_, i) => ({ name: `${i + 1}조`, codes: [], anchor: from, restDays: false, show: false })) });
function roster() {
  R ||= { p: S.data.me };
  if (!R.all) { R.all = structuredClone(S.data.rosters[R.p]).sort((a, b) => a.from.localeCompare(b.from)); if (!R.all.length) R.all.push(blank(C.today().slice(0, 4) + '-01-01')); R.i = Math.max(0, R.all.indexOf(C.rosterOn(R.all, C.today()))); R.t = R.all[R.i].my; }
  const r = R.all[R.i], t = r.teams[R.t], ref = r.from > C.today() ? r.from : C.today(), n = t.codes.length, at = n ? ((C.diff(ref, t.anchor) % n) + n) % n : 0;
  const top = `<div class="page"><h1 class="mb">근무표</h1>
${other() ? `<div class="seg">${S.data.people.map(p => `<button data-p="${p.id}" aria-pressed="${p.id === R.p}">${esc(p.name)}</button>`).join('')}</div>` : ''}
<label class="ck mb"><input type="checkbox" id="r-on"${works(R.p) ? ' checked' : ''}>달력에 교대근무 표시</label>`, hook = () => $('#r-on').onchange = async e => {
    e.target.disabled = true;
    try { await api('PUT shift', { person: R.p, on: e.target.checked }); await refresh(); } catch (x) { toast(x.message); roster(); }
  };
  if (!works(R.p)) {
    $('#main').innerHTML = top + '<p class="note">교대근무를 하지 않으면 꺼 두세요. 달력에 근무 글자가 나오지 않습니다.</p></div>';
    hook(); $('#main').onclick = e => { const p = e.target.closest('[data-p]'); if (p) { R = { p: +p.dataset.p }; roster(); } };
    return;
  }
  $('#main').innerHTML = top + `
<div class="box"><div class="row"><label><span>적용 기간</span><select id="r-i">${R.all.map((x, i) => `<option value="${i}"${i === R.i ? ' selected' : ''}>${x.from} 부터</option>`).join('')}</select></label><button data-newp>부서 이동, 새 근무표</button></div>
<label class="m0"><span>이 근무표를 적용할 첫날</span><input id="r-from" type="date" value="${r.from}"></label>${R.all.length > 1 ? '<button class="del mt" data-delp>이 기간 지우기</button>' : ''}</div>
<div class="teams">${r.teams.map((x, i) => `<button data-t="${i}" aria-pressed="${i === R.t}">${i + 1}조</button>`).join('')}</div>
<div class="row"><label><span>조 이름</span><input id="r-name" maxlength="10" value="${esc(t.name)}"></label><label class="ck"><input type="checkbox" id="r-my"${r.my === R.t ? ' checked' : ''}>나의 조</label><label class="ck"><input type="checkbox" id="r-show"${t.show ? ' checked' : ''}>동료 근무 표시</label></div>
<label><span>근무 고르기</span><select id="r-pre"><option value="">고르면 아래 칸이 채워집니다</option>${C.PRESETS.map((p, i) => `<option value="${i}">${p[0]}</option>`).join('')}</select></label>
<p><b>${n}일 반복 근무</b> <span class="note">글자는 자유롭게 고칠 수 있습니다. 칠해진 칸이 ${C.label(ref)} 근무입니다.</span></p>
<div class="cells">${t.codes.map((c, i) => `<input data-c="${i}" maxlength="2" aria-label="${i + 1}번째 근무" class="${i === at ? 'on' : ''} ${tone(c)}" value="${esc(c)}">`).join('')}</div>
<div class="seg"><button data-n="1">칸 추가</button><button data-n="-1"${n ? '' : ' disabled'}>칸 빼기</button><button data-s="-1"${n > 1 ? '' : ' disabled'}>◀ 오늘 근무</button><button data-s="1"${n > 1 ? '' : ' disabled'}>오늘 근무 ▶</button><button data-copy>복사</button><button data-paste${clip ? '' : ' disabled'}>붙이기</button><button data-clear>지우기</button></div>
<label class="ck"><input type="checkbox" id="r-rest"${t.restDays ? ' checked' : ''}>주말과 공휴일은 휴무로 표시</label>
<p class="err"></p><button class="go full" data-save>저장</button></div>`;
  hook();
  $('#r-i').onchange = e => { R.i = +e.target.value; R.t = R.all[R.i].my; roster(); };
  $('#r-from').onchange = e => { if (e.target.value) r.from = e.target.value; roster(); };
  $('#r-name').oninput = e => t.name = e.target.value;
  $('#r-my').onchange = () => { r.my = R.t; roster(); };
  $('#r-show').onchange = e => t.show = e.target.checked;
  $('#r-rest').onchange = e => t.restDays = e.target.checked;
  $('#r-pre').onchange = e => { const p = C.PRESETS[e.target.value]; if (p) { t.codes = [...p[1]]; t.anchor = ref; t.restDays = !!p[2]; roster(); } };
  $('.cells').oninput = e => t.codes[+e.target.dataset.c] = e.target.value.trim();
  $('#main').onclick = e => {
    const b = e.target.closest('button'); if (!b) return; const k = b.dataset;
    if (k.p) R = { p: +k.p };
    else if ('newp' in k) { const x = structuredClone(r); x.from = C.add(R.all.at(-1).from > C.today() ? R.all.at(-1).from : C.today(), 1); R.all.push(x); R.i = R.all.length - 1; toast('새 근무표입니다. 적용할 첫날과 근무를 정한 뒤 저장하세요.'); }
    else if ('delp' in k) { R.all.splice(R.i, 1); R.i = 0; R.t = R.all[0].my; toast('저장을 눌러야 지워집니다.'); }
    else if (k.t) R.t = +k.t;
    else if (k.n) { if (+k.n > 0) { if (n < 60) t.codes.push('휴'); } else t.codes.pop(); t.anchor = C.add(ref, -Math.min(at, Math.max(0, t.codes.length - 1))); }
    else if (k.s) t.anchor = C.add(t.anchor, -k.s);
    else if ('copy' in k) { clip = structuredClone({ codes: t.codes, anchor: t.anchor, restDays: t.restDays }); toast('복사했습니다. 다른 조를 골라 붙이세요.'); }
    else if ('paste' in k) Object.assign(t, structuredClone(clip));
    else if ('clear' in k) { t.codes = []; t.restDays = false; }
    else if ('save' in k) return act(b, async () => {
      if (new Set(R.all.map(x => x.from)).size < R.all.length) throw new Err('적용할 첫날이 같은 근무표가 있습니다. 날짜를 다르게 정해 주세요.');
      if (R.all.some(x => x.teams.some(y => y.codes.some(c => !c)))) throw new Err('비어 있는 근무 칸이 있습니다. 글자를 넣거나 칸을 빼 주세요.');
      await api('PUT roster', { person: R.p, rosters: R.all }); R = null; S.tab = 'cal'; await refresh(); toast('근무표를 저장했습니다.');
    });
    roster();
  };
}

function settings() {
  const y = C.today().slice(0, 4), m = C.today().slice(0, 7), sum = (p, k, pre) => S.data.days.filter(d => d.person === p && d.date.startsWith(pre)).reduce((a, d) => a + (+d.body[k] || 0), 0);
  const st = { on: '이 휴대폰은 알림을 받고 있습니다.', off: '이 휴대폰은 아직 알림을 받지 않습니다.', denied: '알림이 차단되어 있습니다. 휴대폰 설정의 애플리케이션에서 이 앱(또는 크롬)의 알림을 켜 주세요.', no: '이 브라우저는 알림을 지원하지 않습니다. 크롬으로 열어 주세요.', unknown: '알림 상태를 확인하는 중입니다.' }[S.push];
  $('#main').innerHTML = `<div class="page"><h1>설정</h1>
<h2>알림</h2><p>${st}</p><div class="seg">${S.push === 'on' ? '<button data-a="test">시험 알림 보내기</button><button data-a="off">이 휴대폰 알림 끄기</button>' : S.push === 'off' ? '<button class="go" data-a="on">알림 켜기</button>' : ''}</div>
<h2>홈 화면에 추가</h2>${matchMedia('(display-mode: standalone)').matches ? '<p>홈 화면 앱으로 쓰고 있습니다.</p>' : installEvt ? '<button data-a="install">홈 화면에 추가</button>' : '<p>크롬 오른쪽 위 점 세 개 메뉴에서 ‘홈 화면에 추가’를 누르세요.</p>'}
${workers().length ? `<h2>오티와 연차</h2><table><tr><th></th><th>이번 달 오티</th><th>올해 오티</th><th>올해 연차</th></tr>${workers().map(p => `<tr><td>${esc(p.name)}</td><td>${sum(p.id, 'ot', m)}시간</td><td>${sum(p.id, 'ot', y)}시간</td><td>${sum(p.id, 'leave', y)}일</td></tr>`).join('')}</table>` : ''}
<h2>공휴일 직접 추가</h2><p class="note">법정 공휴일, 대체공휴일, 확정된 선거일(2028년 국회의원선거까지)은 자동으로 나옵니다. 앞으로 새로 정해지는 임시공휴일은 여기에 넣어 주세요.</p>
${S.data.holidays.map((h, i) => `<div class="row"><span class="fx">${esc(h.date)} ${esc(h.name)}</span><button class="del" data-a="hdel" data-i="${i}">지우기</button></div>`).join('')}
<div class="row"><label><span>날짜</span><input id="h-date" type="date"></label><label><span>이름</span><input id="h-name" maxlength="15" value="임시공휴일"></label><button data-a="hadd">추가</button></div>
<h2>비밀번호 바꾸기</h2><form id="pw"><input type="text" autocomplete="username" value="${esc(S.data.people.find(p => p.id === S.data.me).login)}" hidden><label><span>지금 비밀번호</span><input id="p-old" type="password" autocomplete="current-password" required></label><label><span>새 비밀번호 (8자 이상)</span><input id="p-new" type="password" autocomplete="new-password" minlength="8" required></label><p class="err"></p><button class="go">바꾸기</button></form>
<h2>계정</h2><p>${esc(nameOf(S.data.me))}님으로 로그인했습니다.${other() ? '' : ' 상대방은 아직 가입하지 않았습니다.'}</p><button class="del" data-a="logout">로그아웃</button></div>`;
  const sub = async () => (await (await navigator.serviceWorker.ready).pushManager.getSubscription());
  $('#pw').onsubmit = e => { e.preventDefault(); act($('#pw .go'), async () => {
    const login = S.data.people.find(p => p.id === S.data.me).login, old = await derive($('#p-old').value, (await api('POST salt', { login })).salt);
    const { wrap, token } = await api('POST login', { login, auth: old.auth });
    await save('token', token);
    const n = await newKeys($('#p-new').value, await unseal(old.kek, wrap, 'wrap'));
    await save('token', (await api('POST password', { old: old.auth, ...n.send })).token); $('#pw').reset(); toast('비밀번호를 바꿨습니다. 다른 기기에서는 다시 로그인하세요.');
  }); };
  $('#main').onclick = e => { const b = e.target.closest('[data-a]'); if (!b) return; act(b, async () => {
    const a = b.dataset.a, H = S.data.holidays;
    if (a === 'on') { await enablePush(); toast('알림을 켰습니다.'); }
    if (a === 'test') { await api('POST test', { endpoint: (await sub())?.endpoint || '-' }); toast('시험 알림을 보냈습니다. 곧 화면 위에 나타납니다.'); }
    if (a === 'off') { const s = await sub(); if (s) await s.unsubscribe(); await save('pushoff', true); S.push = 'off'; render(); }
    if (a === 'install') { await installEvt.prompt(); installEvt = null; render(); }
    if (a === 'hadd') { const h = { date: $('#h-date').value, name: $('#h-name').value.trim() }; if (!h.date || !h.name) throw new Err('날짜와 이름을 적어 주세요.'); await api('PUT holidays', { holidays: [...H, h].sort((x, y) => x.date.localeCompare(y.date)) }); await refresh(); }
    if (a === 'hdel') { await api('PUT holidays', { holidays: H.filter((_, i) => i !== +b.dataset.i) }); await refresh(); }
    if (a === 'logout') { const s = canPush && await sub().catch(() => null); await api('POST logout', { endpoint: s?.endpoint }); if (s) await s.unsubscribe(); await wipe(); S.key = null; S.data = null; login(); }
  }); };
}

// ---- 시작
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(console.warn);
  navigator.serviceWorker.addEventListener('message', e => { if (e.data.date && S.data) go(e.data.date); });
}
function go(d) { S.tab = 'cal'; S.month = d.slice(0, 7); render(); daySheet(d); }
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.data && !D.open && S.tab !== 'roster' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) refresh(); });
await refresh();
const h = location.hash.slice(1);
if (/^\d{4}-\d\d-\d\d$/.test(h) && S.data) { history.replaceState(null, '', location.pathname); go(h); }
