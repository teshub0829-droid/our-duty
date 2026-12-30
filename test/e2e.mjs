// 실행 방법은 test/run.sh
import http from 'node:http'; import fs from 'node:fs'; import postgres from 'postgres'; import { chromium } from 'playwright'; import crypto from 'node:crypto'; import assert from 'node:assert';
const got=[];let pushStatus=201;
http.createServer(async(q,r)=>{const c=[];for await(const x of q)c.push(x);got.push({url:q.headers['x-url'],h:q.headers,b:Buffer.concat(c)});r.writeHead(pushStatus).end()}).listen(8790);
const T={html:'text/html',js:'text/javascript',css:'text/css',json:'application/json',png:'image/png'};
http.createServer((q,r)=>{let f=q.url.split(/[?#]/)[0].replace(/^\/duty-app\//,'')||'index.html';try{let d=fs.readFileSync('docs/'+f);if(f==='config.js')d="export const API='https://testref.supabase.co/functions/v1/duty/';";r.writeHead(200,{'Content-Type':T[f.split('.').pop()]}).end(d)}catch{r.writeHead(404).end()}}).listen(8791);
const U='http://localhost:8791',FN='http://localhost:8000/duty/',sql=postgres(process.env.DB,{types:{bigint:{to:20,from:[20],parse:Number,serialize:String}},onnotice(){}});
const b=await chromium.launch({executablePath:'/usr/bin/google-chrome'}).catch(()=>chromium.launch());
const errs=[];
async function dev(n){const c=await b.newContext({viewport:{width:384,height:780},deviceScaleFactor:2,locale:'ko-KR',timezoneId:'Asia/Seoul',serviceWorkers:'allow'});await c.route('https://testref.supabase.co/**',async r=>r.fulfill({response:await r.fetch({url:r.request().url().replace('https://testref.supabase.co/functions/v1/duty/',FN)})}).catch(()=>r.abort()));const p=await c.newPage();p.on('pageerror',e=>errs.push(n+':'+e));p.on('console',m=>m.type()=='error'&&errs.push(n+':'+m.text()));await p.goto(U+'/duty-app/');return p}
const shot=(p,n)=>p.screenshot({path:`/tmp/s/${n}.png`});
async function join(p,id,name,code='test-setup-code-1'){await p.click('[data-mode=join]');await p.fill('#a-code',code);await p.fill('#a-login',id);await p.fill('#a-name',name);await p.fill('#a-pw','password-'+id);await p.fill('#a-pw2','password-'+id);await p.click('#auth .go')}
const A=await dev('A'),B=await dev('B');
await join(A,'aaa','남편','wrong-code-000');await A.waitForFunction(()=>document.querySelector('.err').textContent);console.log('틀린 코드:',await A.innerText('.err'));
await A.fill('#a-code','test-setup-code-1');await A.click('#auth .go');await A.waitForSelector('.cal');
await join(B,'bbb','아내');await B.waitForSelector('.cal');
const X=await dev('X');await join(X,'ccc','남');await X.waitForFunction(()=>document.querySelector('.err').textContent);console.log('세 번째 가입:',await X.innerText('.err'));
// 근무표
await A.reload();await A.waitForSelector('.cal');
assert(!(await A.innerText('.cal')).match(/[주야비휴]/)&&!(await A.innerText('#main')).match(/남편|아내|같이|공통/));await A.click('#nav [data-t=roster]');await A.click('#r-on');await A.waitForSelector('#r-pre');await A.selectOption('#r-pre','0');await A.click('[data-save]');await A.waitForSelector('.cal');
await B.click('#nav [data-t=roster]');await B.click('#r-on');await B.waitForSelector('#r-pre');await B.selectOption('#r-pre','3');await B.click('[data-t="1"]');await B.selectOption('#r-pre','2');await B.check('#r-show');await B.click('[data-t="0"]:not(#nav *)');await B.click('[data-s="1"]');await shot(B,'roster');await B.click('[data-save]');await B.waitForSelector('.cal');
// 토요일과 일요일은 빨간색, 새 일정의 알림 기본값은 오전 9시
assert(await A.evaluate(()=>{const c=[...document.querySelectorAll('.cal [data-d]')],red=x=>x.querySelector('.num span').classList.contains('off'),w=x=>new Date(x.dataset.d).getUTCDay();return c.length>27&&c.filter(x=>w(x)%6===0).every(red)&&!document.querySelector('.wk .nite')}));
await A.click('#nav [data-t=list]');await A.click('[data-new]');assert.equal(await A.inputValue('#e-at'),'09:00');assert.match(await A.innerText('#e-rem'),/오전 9시/);await A.click('[data-back]');await A.evaluate(()=>document.querySelector('#dlg').close?.());
// 일정
async function ev(p,o){await p.click('#nav [data-t=list]');await p.click('[data-new]');await p.fill('#e-title',o.t);if(o.priv)await p.check('#e-pv');if(o.rep)await p.check('#e-year');if(o.l){await p.click('[data-k=cal][data-o=lunar]');await p.fill('#e-ly',o.l[2]);await p.fill('#e-lm',o.l[0]);await p.fill('#e-ld',o.l[1])}else await p.fill('#e-date',o.d);if(o.time)await p.fill('#e-time',o.time);if(o.c)await p.click(`[data-k=color][data-o="${o.c}"]`);
 if(o.two){await p.selectOption('#e-days','2');await p.fill('#e-at','21:30');await p.click('[data-add]')}
 const w=await p.innerText('#e-when');if(o.shot){await shot(p,o.shot);}await p.click('[data-save]');await p.waitForFunction(()=>!document.querySelector('#e-title')&&document.querySelector('#dlg[open]'));await p.click('[data-x]');return w}
console.log(await ev(A,{t:'저녁 약속',d:'2027-01-16',time:'18:00',two:1,shot:'form'}));
console.log(await ev(A,{t:'<img src=x onerror=alert(1)>',d:'2027-01-20',c:3}));
console.log(await ev(A,{t:'비밀 선물',d:'2027-01-14',priv:1,shot:'priv'}));
console.log(await ev(A,{t:'어머니 생신',l:['12','10','1960'],shot:'lunar',rep:'lunar',c:4}));
console.log(await ev(A,{t:'음력 한 번',l:['12','15','2026']}));
console.log(await ev(B,{t:'결혼기념일',d:'2027-01-09',rep:'year',c:2}));
await A.click('#nav [data-t=cal]');await A.click('[data-m="1"]');await A.waitForTimeout(200);
await A.reload();await A.waitForSelector('.cal');await A.click('[data-m="1"]');await shot(A,'cal');
await A.click('[data-d="2027-01-16"]');await A.click('[data-p="1"]');await A.click('[data-c=연]');await A.fill('#w-ot','2');await A.click('[data-save]');await A.waitForSelector('[data-new]');await A.waitForTimeout(300);await shot(A,'day');await A.click('[data-x]');
await B.reload();await B.waitForSelector('.cal');await B.click('[data-m="1"]');const bt=await B.innerText('.cal');assert(!bt.includes('비밀')&&bt.includes('저녁 약속')&&bt.includes('어머니 생신'));
// 서버 저장 내용과 상대방 접근
const rows=await sql`select * from duty.events`,priv=rows.find(r=>r.private);
assert(!JSON.stringify(priv).includes('비밀')&&!JSON.stringify(priv).includes('2027'));
const tok=p=>p.evaluate(()=>new Promise(r=>{const q=indexedDB.open('duty');q.onsuccess=()=>{const g=q.result.transaction('kv').objectStore('kv').get('token');g.onsuccess=()=>r(g.result)}}));
const call=async(p,m,path,body)=>{const t=await tok(p),r=await fetch(FN+path,{method:m,headers:{...(t&&{'x-session':t})},...(body&&{body:JSON.stringify(body)})});return[r.status,await r.text()]};
assert(!(await call(B,'GET','all'))[1].includes(priv.id));
const base={id:priv.id,private:false,body:'{}',push:'{}',fires:[],to:[1]};
console.log('상대방이 고치기/지우기:',await call(B,'PUT','event',base),await call(B,'DELETE','event',{id:priv.id}));
console.log('로그인 없이:',(await call(X,'GET','all'))[0]);
console.log('예약',(await sql`select person,count(*) n from duty.fires group by person`).map(r=>r.person+':'+r.n).join(' '));
// 알림 발송: 가짜 휴대폰 두 대
const phone=()=>{const e=crypto.createECDH('prime256v1');e.generateKeys();return{e,auth:crypto.randomBytes(16)}};const ph={A:phone(),B:phone()};
for(const[n,p]of[['A',A],['B',B]])assert.equal((await call(p,'PUT','sub',{endpoint:'https://fcm.googleapis.com/fcm/send/'+n,p256dh:ph[n].e.getPublicKey().toString('base64url'),auth:ph[n].auth.toString('base64url')}))[0],200);
console.log('다른 주소 차단:',(await call(A,'PUT','sub',{endpoint:'https://evil.example/x',p256dh:'a',auth:'b'}))[0]);
const hk=(s,k,i,l)=>Buffer.from(crypto.hkdfSync('sha256',k,s,i,l));
function dec(g,p){const b=g.b,salt=b.subarray(0,16),as=b.subarray(21,86),ct=b.subarray(86);const ikm=hk(p.auth,p.e.computeSecret(as),Buffer.concat([Buffer.from('WebPush: info\0'),p.e.getPublicKey(),as]),32);const d=crypto.createDecipheriv('aes-128-gcm',hk(salt,ikm,'Content-Encoding: aes128gcm\0',16),hk(salt,ikm,'Content-Encoding: nonce\0',12));d.setAuthTag(ct.subarray(-16));const o=Buffer.concat([d.update(ct.subarray(0,-16)),d.final()]);assert.equal(o.at(-1),2);return JSON.parse(o.subarray(0,-1))}
const vk=JSON.parse((await sql`select v from duty.kv where k='vapid'`)[0].v);
function jwt(h){const m=/t=([^,]+), k=(.+)/.exec(h.authorization),[a,c,s]=m[1].split('.');const pk=crypto.createPublicKey({key:{...vk.jwk,d:undefined,key_ops:undefined},format:'jwk'});assert(crypto.verify('sha256',Buffer.from(a+'.'+c),{key:pk,dsaEncoding:'ieee-p1363'},Buffer.from(s,'base64url')));return Buffer.from(c,'base64url').toString()}
const cron=(await sql`select v from duty.kv where k='cron'`)[0].v,tick=()=>fetch(FN+'tick',{method:'POST',body:'{}',headers:{'x-cron':cron}}).then(r=>r.json());
assert.equal((await fetch(FN+'tick',{method:'POST',body:'{}',headers:{'x-cron':'x'}})).status,403);
const nets=async()=>(await sql`select count(*)::int n from net.calls`)[0].n;await sql`select duty.tick()`;assert.equal(await nets(),0);
await tick();assert.equal(got.length,0);
const sh=rows.find(r=>r.body.includes('저녁'));
await sql`update duty.fires set at=${Date.now()-1000} where event in ${sql([priv.id,sh.id])}`;await sql`select duty.tick()`;assert.equal(await nets(),1);
pushStatus=500;await tick();const first=got.length;console.log('실패 뒤 남은 예약',(await sql`select count(*)::int n from duty.fires where tries>0`)[0].n,'시도',first);
await sql`update duty.fires set at=${Date.now()-1000} where tries>0`;got.length=0;pushStatus=201;await Promise.all([tick(),tick()]);await tick();await tick();
const msgs=got.map(g=>{const n=g.url.at(-1);return[n,dec(g,ph[n]),g.h.urgency,jwt(g.h)]});console.log('보낸 알림',msgs.map(m=>m[0]+(m[1].private?' 나만':' 함께')).join(', '),msgs[0][3]);
assert.equal(msgs.filter(m=>m[1].private).length,1);assert.equal(msgs.filter(m=>m[1].private)[0][0],'A');
// 휴대폰에서 알림 표시
await A.context().grantPermissions(['notifications'],{origin:U});const cdp=await A.context().newCDPSession(A);let reg;cdp.on('ServiceWorker.workerRegistrationUpdated',e=>reg=e.registrations[0]?.registrationId||reg);await cdp.send('ServiceWorker.enable');await A.waitForTimeout(500);
for(const m of [{test:1},...msgs.filter(m=>m[0]=='A').map(m=>m[1])]){await cdp.send('ServiceWorker.deliverPushMessage',{origin:U,registrationId:reg,data:JSON.stringify(m)});await A.waitForTimeout(400)}
console.log('A 화면 알림:',await A.evaluate(async()=>(await(await navigator.serviceWorker.ready).getNotifications()).map(n=>n.title+' | '+n.body)));
// 비밀번호 변경, 재로그인
await A.click('#nav [data-t=set]');await A.waitForTimeout(500);await shot(A,'set');await A.fill('#p-old','password-aaa');await A.fill('#p-new','new-password-1');await A.click('#pw .go');await A.waitForFunction(()=>document.querySelector('#p-new').value==='');
await A.click('[data-a=logout]');await A.waitForSelector('#auth');assert.equal(await A.evaluate(()=>new Promise(r=>{const q=indexedDB.open('duty');q.onsuccess=()=>{const g=q.result.transaction('kv').objectStore('kv').count();g.onsuccess=()=>r(g.result)}})),0);
await A.fill('#a-login','aaa');await A.fill('#a-pw','new-password-1');await A.click('#auth .go');await A.waitForSelector('.cal');await A.click('[data-m="1"]');assert((await A.innerText('.cal')).includes('비밀 선물'));
// 오프라인
await A.context().setOffline(true);await A.reload();await A.waitForSelector('.cal');console.log('오프라인:',await A.innerText('#bar'));await A.context().setOffline(false);
// 가로 넘침, 하루 삭제
for(const t of['cal','list','roster','set']){await B.click(`#nav [data-t=${t}]`);const o=await B.evaluate(()=>document.documentElement.scrollWidth-innerWidth);if(o>0)console.log('넘침',t,o)}
await B.click('#nav [data-t=list]');await shot(B,'list');
for(let i=0;i<11;i++){const r=await call(X,'POST','login',{login:'aaa',auth:'x'.repeat(43)});if(i>8)console.log('반복 로그인',i+1,r[0])}
console.log('오류:',errs);
await B.click('#nav [data-t=roster]');await B.click('#r-on');await B.waitForFunction(()=>!document.querySelector('#r-pre'));await B.click('#nav [data-t=cal]');await B.waitForTimeout(200);await shot(B,'cal1');
// 외부인 시험: 공개 키만 가진 역할로 직접 읽기
for(const role of['anon','authenticated'])for(const q of['select * from duty.events','select * from duty.kv','select * from duty.people','select duty.tick()','insert into duty.events values(1,1,0,1,1)']){let r='뚫림';try{await sql.begin(async t=>{await t.unsafe('set local role '+role);await t.unsafe(q)})}catch(e){r=e.message}assert(/permission denied/.test(r),role+q+r)}
await sql.begin(async t=>{await t.unsafe('grant usage on schema duty to anon');await t.unsafe('grant select on duty.events to anon');await t.unsafe('set local role anon');assert.equal((await t.unsafe('select * from duty.events')).length,0)});await sql.unsafe('revoke all on schema duty from anon;revoke all on duty.events from anon');
const ping=()=>sql.begin(async t=>{await t.unsafe('set local role anon');return(await t.unsafe('select public.duty_ping() p'))[0].p});
await sql`delete from duty.fires where at<${Date.now()}`;const p1=await ping();await sql`update duty.kv set v='1' where k='tick'`;const p2=await ping();console.log('외부인 직접 읽기 모두 막힘, 상태 확인 정상/멈춤:',p1,p2);assert(p1===true&&p2===false);await sql`select duty.tick()`;assert.equal(await(await fetch(FN+'ping',{method:'POST',body:'{}'})).text(),'{"ok":true}');console.log('ping 통과');
for(const h of[{},{'x-session':'x'.repeat(43)},{Authorization:'Bearer sb_publishable_x',apikey:'x'}])assert.equal((await fetch(FN+'all',{headers:h})).status,401);
const o=await fetch(FN+'all',{method:'OPTIONS'});console.log('CORS',o.status,o.headers.get('access-control-allow-headers'));
await b.close();process.exit(0);
