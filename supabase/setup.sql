-- 한 번만 실행한다. 꺾쇠 부분을 바꿔 SQL 편집기에서 실행하고, 바꾼 내용은 저장소에 올리지 않는다.
insert into duty.kv values
  ('url', 'https://<프로젝트 주소>.supabase.co/functions/v1/duty'),
  ('cron', translate(encode(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()), 'base64'), '+/=', '-_')),
  ('setup', translate(encode(sha256(convert_to('<가입 코드>', 'UTF8')), 'base64'), '+/=', '-_'))
on conflict (k) do update set v = excluded.v;
