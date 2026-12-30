-- 우리 근무 일정: 표와 예약. 비밀 값은 여기 적지 않고 setup.sql 의 순서대로 따로 넣는다.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create schema if not exists duty;
create table if not exists duty.kv(k text primary key, v text not null);
create table if not exists duty.people(id int primary key check (id in (1,2)), login text unique not null, name text not null, salt text not null, auth text not null, wrap text not null);
create table if not exists duty.sessions(hash text primary key, person int not null, expires bigint not null);
create table if not exists duty.subs(endpoint text primary key, person int not null, p256dh text not null, auth text not null);
create table if not exists duty.events(id text primary key, owner int not null, private int not null, body text not null, push text not null);
create table if not exists duty.days(person int not null, date text not null, body text not null, primary key(person, date));
create table if not exists duty.fires(id bigint generated always as identity primary key, event text not null, person int not null, at bigint not null, tries int not null default 0);
create index if not exists fires_at on duty.fires(at);
create index if not exists fires_event on duty.fires(event);
create table if not exists duty.tries(k text primary key, n int not null, until bigint not null);

-- 이중 잠금: 공개 키를 가진 사람(anon)과 Supabase 로그인 사용자(authenticated)는 스키마에 들어올 수 없고,
-- 혹시 나중에 스키마가 열려도 허용 규칙이 없는 RLS 가 모든 줄을 막는다.
revoke all on schema duty from public, anon, authenticated;
revoke all on all tables in schema duty from public, anon, authenticated;
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'duty' loop execute format('alter table duty.%I enable row level security', t); end loop;
end $$;

-- 1분마다 실행. 보낼 알림이 있을 때만 함수를 불러 무료 호출 횟수를 아낀다.
create or replace function duty.tick() returns void language plpgsql security definer set search_path = '' as $$
declare now_ms bigint := extract(epoch from clock_timestamp()) * 1000;
begin
  insert into duty.kv values ('tick', now_ms::text) on conflict (k) do update set v = excluded.v;
  if exists (select 1 from duty.fires where at <= now_ms) then
    perform net.http_post(
      url := (select v from duty.kv where k = 'url') || '/tick',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron', (select v from duty.kv where k = 'cron')),
      body := '{}'::jsonb, timeout_milliseconds := 30000);
  end if;
end $$;
revoke all on function duty.tick() from public, anon, authenticated;

-- 상태 확인용 함수. 예약이 살아 있고 밀린 알림이 없는지 참, 거짓만 알려 준다.
create or replace function public.duty_ping() returns boolean language plpgsql security definer set search_path = '' as $$
declare now_ms bigint := extract(epoch from clock_timestamp()) * 1000;
begin
  insert into duty.kv values ('ping', now_ms::text) on conflict (k) do update set v = excluded.v;
  return coalesce((select v::bigint from duty.kv where k = 'tick') > now_ms - 600000, false)
     and not exists (select 1 from duty.fires where at < now_ms - 1800000);
end $$;
revoke all on function public.duty_ping() from public, authenticated;
grant execute on function public.duty_ping() to anon;

select cron.schedule('duty-send', '* * * * *', 'select duty.tick()');
-- 이 앱이 만든 예약의 실행 기록만 지운다. 같은 프로젝트의 다른 예약 기록은 그대로 둔다.
select cron.schedule('duty-clean', '20 18 * * *', $$delete from cron.job_run_details where end_time < now() - interval '3 days'
  and jobid in (select jobid from cron.job where jobname in ('duty-send', 'duty-clean'))$$);
