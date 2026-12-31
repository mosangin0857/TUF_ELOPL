-- 프로리그 경기 다시보기 (유튜브 영상 링크) — 일정의 '경기 다시보기' 버튼 · PL 관리 › 다시보기
-- Supabase > SQL Editor 에서 한 번 실행. 기존 테이블은 건드리지 않고 새 테이블 1개만 만든다.
-- 실행 전에도 사이트는 그대로 동작한다 (다시보기 버튼만 안 보이고, PL 관리 › 다시보기에 'SQL 실행 필요' 안내).
--
-- 영상 파일이 아니라 **유튜브 영상 ID(11자)와 제목만** 저장한다. 버튼은 https://www.youtube.com/watch?v=<video_id> 로 연결.
-- 클랜 유튜브 채널(TuF Clan) 영상 목록(RSS)의 제목 '… 팀 VS 팀 20261230'에서 날짜 · 팀 이름으로 경기를 찾아 자동으로 넣는다 (source = 'auto').
-- 관리자가 PL 관리 › 다시보기에서 바꾸면 source = 'manual' → 자동 연결이 덮어쓰지 않는다.
-- video_id가 null이고 source = 'manual'이면 '이 경기는 다시보기 없음'(자동 연결도 안 함). 행을 지우면 다시 자동 연결 대상.

begin;

create table if not exists public.pl_match_vods (
  match_id    uuid primary key references public.pl_matches (id) on delete cascade,
  video_id    text check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  title       text check (title is null or char_length(title) <= 200),
  source      text not null default 'auto' check (source in ('auto', 'manual')),
  updated_at  timestamptz not null default now()
);

-- 조회는 누구나 (공개 정보), 쓰기는 서버(service_role)에서만 — app/pl/actions.ts · lib/data/pl-vods.ts(자동 연결)
alter table public.pl_match_vods enable row level security;
drop policy if exists pl_match_vods_select_all on public.pl_match_vods;
create policy pl_match_vods_select_all on public.pl_match_vods for select using (true);

commit;

select count(*) as pl_match_vods from public.pl_match_vods;
