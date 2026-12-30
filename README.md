# 우리 근무 일정
부부가 함께 쓰는 교대근무 달력과 일정 알림 웹앱. 화면은 GitHub Pages(`docs/`), 저장과 알림은 Supabase(`supabase/`) 무료 요금제를 쓴다.

**이 저장소는 공개다. 일정, 가입 코드, 비밀 키를 올리지 않는다.** 일정은 Supabase 의 `duty` 스키마에만 있고 바깥에서 직접 읽을 수 없다. '나만 보기' 일정은 휴대폰에서 암호화한 뒤 저장한다.

## 올리는 순서
1. Supabase 프로젝트(서울)에 `supabase/schema.sql` 을 실행한다.
2. `supabase/functions/duty` 를 JWT 검사 없이 배포한다. 로그인은 함수가 직접 확인한다.
3. `supabase/setup.sql` 의 꺾쇠를 바꿔 한 번 실행한다. 바꾼 내용은 올리지 않는다.
4. `docs/config.js` 의 PROJECT_REF, `.github/workflows/keepalive.yml` 의 PROJECT_REF 를 바꾼다. Supabase 키는 공개용이라도 올리지 않는다.
5. GitHub Pages 를 `docs` 폴더로 켠다. Actions 에서 '알림 서버 확인'을 한 번 손으로 실행해 본다.

## 멈춤 방지
`keepalive.yml` 이 매일 한 번 데이터베이스를 확인한다. 알림 예약이 멈췄거나 30분 넘게 밀리면 실패하고 GitHub 가 메일을 보낸다.
공개 저장소는 60일 동안 활동이 없으면 예약이 꺼지므로 30일마다 날짜 파일을 커밋한다.

시험: `test/run.sh`
