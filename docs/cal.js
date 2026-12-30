// 날짜, 공휴일, 음력, 근무 계산. 화면과 시험에서 같이 쓴다. 날짜는 모두 'YYYY-MM-DD' 문자열이다.
export const WD = '일월화수목금토';
const DAY = 864e5;
export const ms = d => Date.parse(d + 'T00:00:00Z');
export const iso = t => new Date(t).toISOString().slice(0, 10);
export const add = (d, n) => iso(ms(d) + n * DAY);
export const diff = (a, b) => Math.round((ms(a) - ms(b)) / DAY);
export const dow = d => new Date(ms(d)).getUTCDay();
export const today = () => iso(Date.now() + 9 * 36e5); // 한국 시간
export const label = d => `${+d.slice(5, 7)}월 ${+d.slice(8)}일(${WD[dow(d)]})`;
export const timeLabel = t => {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}시${m ? ` ${m}분` : ''}`;
};

const dangi = new Intl.DateTimeFormat('en-u-ca-dangi', { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
const lunarCache = new Map();
export function lunar(d) {
  if (!lunarCache.has(d)) {
    const p = Object.fromEntries(dangi.formatToParts(new Date(ms(d))).map(x => [x.type, x.value]));
    lunarCache.set(d, { m: parseInt(p.month), d: +p.day, leap: /\D/.test(p.month) });
  }
  return lunarCache.get(d);
}

// 규칙으로 계산할 수 없는 선거일과 임시공휴일. 정부나 선거관리위원회가 확정한 날만 넣는다.
const FIXED = {
  '2024-04-10': '국회의원선거일', '2024-10-01': '임시공휴일', '2025-01-27': '임시공휴일', '2025-06-03': '대통령선거일',
  '2026-06-03': '지방선거일', '2028-04-12': '국회의원선거일',
};
const holidayCache = new Map();
export function yearHolidays(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const out = {}, put = (d, n) => { (out[d] ??= []).push(n); };
  const groups = [], singles = [];
  const single = (md, n, sub) => { const d = `${y}-${md}`; put(d, n); if (sub) singles.push(d); };
  single('01-01', '신정');
  single('03-01', '삼일절', 1);
  if (y >= 2026) single('05-01', '노동절', 1);
  single('05-05', '어린이날', 1);
  single('06-06', '현충일');
  if (y >= 2026) single('07-17', '제헌절', 1);
  single('08-15', '광복절', 1);
  single('10-03', '개천절', 1);
  single('10-09', '한글날', 1);
  single('12-25', '성탄절', 1);
  for (let d = `${y}-01-15`; d < `${y}-10-15`; d = add(d, 1)) {
    const l = lunar(d);
    if (l.leap) continue;
    if (l.m === 4 && l.d === 8) single(d.slice(5), '부처님오신날', 1);
    for (const [m, day, n] of [[1, 1, '설날'], [8, 15, '추석']]) if (l.m === m && l.d === day) {
      const g = [add(d, -1), d, add(d, 1)];
      g.forEach((x, i) => put(x, i === 1 ? n : n + ' 연휴'));
      groups.push(g);
    }
  }
  // 대체공휴일: 설날과 추석은 일요일, 나머지는 토요일과 일요일, 또는 다른 공휴일과 겹칠 때
  const need = [];
  for (const g of groups) for (const d of g) if (dow(d) === 0) need.push(g[2]);
  for (const d of new Set(singles)) {
    const g = groups.find(x => x.includes(d));
    if (dow(d) % 6 === 0 || out[d].length > 1) need.push(g ? g[2] : d);
  }
  for (const from of need.sort()) {
    let d = add(from, 1);
    while (dow(d) % 6 === 0 || out[d]) d = add(d, 1);
    put(d, '대체공휴일');
  }
  for (const [d, n] of Object.entries(FIXED)) if (+d.slice(0, 4) === y) put(d, n);
  holidayCache.set(y, out);
  return out;
}
export const holiday = (d, custom = []) =>
  [...new Set([...(yearHolidays(+d.slice(0, 4))[d] || []), ...custom.filter(h => h.date === d).map(h => h.name)])].join(', ');

export const PRESETS = [
  ['일근 (주말, 공휴일 휴무)', '주', true],
  ['3교대: 주야비', '주야비'],
  ['4교대: 주야비휴', '주야비휴'],
  ['4교대: 주주야야비휴휴휴', '주주야야비휴휴휴'],
  ['4조 3교대: 조조중중야야휴휴', '조조중중야야휴휴'],
  ['5교대: 주야비휴휴', '주야비휴휴'],
];
// 근무표는 적용 시작일(from)이 다른 여러 장을 가질 수 있다. 부서를 옮겨도 지난 근무가 바뀌지 않는다.
export const rosterOn = (rosters, d) => (rosters || []).filter(r => r.from <= d).sort((a, b) => a.from < b.from ? 1 : -1)[0];
export function teamDuty(team, d, isHoliday) {
  if (!team?.codes?.length) return '';
  if (team.restDays && (dow(d) % 6 === 0 || isHoliday)) return '휴';
  const n = team.codes.length;
  return team.codes[((diff(d, team.anchor) % n) + n) % n];
}
export function duty(rosters, d, day, isHoliday) {
  if (day?.code) return day.code;
  const r = rosterOn(rosters, d);
  return r ? teamDuty(r.teams[r.my], d, isHoliday) : '';
}
// 알림이 나갈 시각(밀리초). 한국은 서머타임이 없어 9시간을 뺀다.
export const fireTimes = (d, reminders) =>
  [...new Set(reminders.map(r => ms(add(d, -r.days)) + (+r.at.slice(0, 2) * 60 + +r.at.slice(3) - 540) * 6e4))].sort((a, b) => a - b);

// 매년 반복. repeat 가 'year' 면 양력, 'lunar' 면 음력 e.lunar {m, d} 기준이다.
export function occursOn(e, d) {
  if (d < e.date) return false;
  if (!e.repeat) return d === e.date;
  if (e.repeat === 'year') {
    const md = e.date.slice(5);
    return d.slice(5) === md || (md === '02-29' && d.slice(5) === '02-28' && add(d, 1).slice(5) === '03-01');
  }
  const l = lunar(d);
  // 음력 30일이 없는 달에는 그달 마지막 날에 표시한다. 윤달은 제외한다.
  return !l.leap && l.m === e.lunar.m && (l.d === e.lunar.d || (e.lunar.d === 30 && l.d === 29 && lunar(add(d, 1)).d === 1));
}
export const YEARS = 10;
export function occurrences(e, from, years = YEARS) {
  if (!e.repeat) return e.date >= from ? [e.date] : [];
  const out = [], start = e.date > from ? e.date : from, end = add(from, Math.round(years * 365.25));
  for (let d = start; d < end; d = add(d, 1)) if (occursOn(e, d)) { out.push(d); d = add(d, 300); }
  return out;
}

// 음력 연, 월, 일을 양력으로 바꾼다. 없는 날이면 null, last 면 30일 대신 그달 마지막 날을 준다. 윤달은 제외한다.
const newYear = y => { for (let d = `${y}-01-15`; d < `${y}-03-01`; d = add(d, 1)) { const l = lunar(d); if (l.m === 1 && l.d === 1 && !l.leap) return d; } };
export const lunarYear = d => { const y = +d.slice(0, 4); return d < newYear(y) ? y - 1 : y; };
export function toSolar({ y, m, d }, last) {
  if (!(Number.isInteger(y) && y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 30)) return null;
  for (let x = newYear(y), i = 0; i < 385 && x; i++, x = add(x, 1)) {
    const l = lunar(x);
    if (!l.leap && l.m === m && (l.d === d || (last && d === 30 && l.d === 29 && lunar(add(x, 1)).d === 1))) return x;
  }
  return null;
}
