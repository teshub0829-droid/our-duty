#!/bin/bash
# 시험: 임시 Postgres 에 스키마를 넣고 함수와 화면을 띄워 가상 휴대폰 두 대로 확인한다. (postgresql, deno, npm 의 postgres 와 playwright 필요)
set -e; cd "$(dirname "$0")/.."
D=$(mktemp -d); PG=$(ls -d /usr/lib/postgresql/*/bin | tail -1); chown postgres "$D"; P=54329
su postgres -c "$PG/initdb -D $D/db -A trust >/dev/null && $PG/pg_ctl -D $D/db -o '-p $P -k $D' -l $D/log -w start >/dev/null"
export DB=postgres://postgres@localhost:$P/postgres
trap 'kill $FN 2>/dev/null || true; su postgres -c "$PG/pg_ctl -D $D/db -m immediate stop >/dev/null"' EXIT
# Supabase 에만 있는 예약과 호출 기능은 흉내만 낸다
psql -q "$DB" -v ON_ERROR_STOP=1 -c "create role anon; create role authenticated; create schema cron; create schema net; create table net.calls(url text);
create function cron.schedule(text,text,text) returns int language sql as 'select 1';
create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) returns int language sql as 'insert into net.calls values(url); select 1';" >/dev/null
grep -v '^create extension' supabase/schema.sql | psql -q "$DB" -v ON_ERROR_STOP=1 >/dev/null
sed 's/<가입 코드>/test-setup-code-1/; s/<프로젝트 주소>/testref/' supabase/setup.sql | psql -q "$DB" -v ON_ERROR_STOP=1
SUPABASE_DB_URL=$DB SUPABASE_URL=https://testref.supabase.co deno run -A --no-lock --node-modules-dir=none --no-config test/server.js >"$D/fn.log" 2>&1 & FN=$!
for i in $(seq 40); do curl -s localhost:8000/ >/dev/null && break; kill -0 $FN || { cat "$D/fn.log"; exit 1; }; sleep .5; done
timeout 70 node test/e2e.mjs || { tail -20 "$D/fn.log"; exit 1; }
