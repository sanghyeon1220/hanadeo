-- 하나더 마이그레이션 2026-12-03 — 매칭 수락 · 구매 완료 · 거래 채팅
-- 1) 구매자가 예약하면 '수락 대기'(pending) → 판매자가 수락하면 '예약 중'(reserved) + 구매자에게 승인 알림
--    (판매자가 TOP 3·배정에서 직접 고른 경우는 판매자가 이미 동의한 것이라 바로 '예약 중')
-- 2) 거래 후 구매자가 '구매 완료'를 누르면 거래 완료 → 판매자 평가
-- 3) 거래 당사자끼리 채팅 (messages 테이블, 실시간)
--
-- 먼저 20261122_five_factor_model.sql, 20261122b_seller_ratings.sql, 20261129_final_assignment.sql 이 적용되어 있어야 합니다.
-- SQL Editor 에서 이 파일 하나만 실행하세요. 여러 번 실행해도 안전합니다.

begin;

-- ---------- 1. matches: 수락 대기 상태 ----------
alter table public.matches drop constraint if exists matches_status_check;
alter table public.matches add constraint matches_status_check
  check (status in ('pending','reserved','completed','cancelled'));
alter table public.matches add column if not exists accepted_at timestamptz;
alter table public.matches add column if not exists completed_by uuid references auth.users(id);
alter table public.matches add column if not exists before_accept boolean not null default false;  -- 수락 전에 끝난 요청(거절·요청 철회)
update public.matches set accepted_at = created_at where status in ('reserved','completed') and accepted_at is null;

-- 한 상품·한 구매요청은 동시에 하나의 진행 중(수락 대기 또는 예약 중) 매칭만
drop index if exists public.matches_one_active_product;
drop index if exists public.matches_one_active_request;
create unique index if not exists matches_one_open_product on public.matches(product_id) where status in ('pending','reserved');
create unique index if not exists matches_one_open_request on public.matches(request_id) where status in ('pending','reserved');

-- 수락 대기 중인 요청도 판매자가 구매 요청 정보(장소·긴급도)를 볼 수 있게
drop policy if exists "requests_owner_or_reserved_seller_select" on public.buyer_requests;
create policy "requests_owner_or_reserved_seller_select" on public.buyer_requests for select to authenticated
  using (
    buyer_id = (select auth.uid()) or exists (
      select 1 from public.matches m
      where m.request_id = buyer_requests.id
      and m.seller_id = (select auth.uid())
      and m.status in ('pending','reserved','completed')
    )
  );

-- 신뢰도: 수락 전에 철회·거절된 요청은 약속 불이행으로 세지 않음
create or replace function private.trade_stats(p_user uuid, out completed_count integer, out closed_count integer)
language sql stable security definer set search_path = '' as $$
  select
    count(*) filter (where status = 'completed')::integer,
    count(*) filter (where status = 'completed' or (status = 'cancelled' and cancelled_by = p_user and not before_accept))::integer
  from public.matches where buyer_id = p_user;
$$;
revoke all on function private.trade_stats(uuid) from public, anon, authenticated;

-- ---------- 2. 매칭 생성: 누가 시작했는지에 따라 상태 ----------
create or replace function private.create_match_v2(p_product_id uuid, p_request_id uuid, p_status text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_product public.products%rowtype; v_request public.buyer_requests%rowtype; v_eval record; v_id uuid;
begin
  if p_status not in ('pending','reserved') then raise exception '허용되지 않은 상태입니다'; end if;
  select * into v_request from public.buyer_requests where id = p_request_id for update;
  if not found then raise exception '구매 요청을 찾을 수 없습니다'; end if;
  if v_request.status <> 'open' then raise exception '닫힌 구매 요청입니다'; end if;
  select * into v_product from public.products where id = p_product_id for update;
  if not found then raise exception '상품을 찾을 수 없습니다'; end if;
  select * into v_eval from private.pair_eval(v_product, v_request);
  if v_eval.reason is not null then raise exception '%', private.reason_text(v_eval.reason); end if;
  if exists (select 1 from public.matches where request_id = p_request_id and status in ('pending','reserved')) then
    raise exception '이 구매 요청은 이미 다른 상품과 매칭(또는 수락 대기) 중입니다';
  end if;
  insert into public.matches(product_id, request_id, buyer_id, seller_id, score, booked_price, status, accepted_at)
  values (v_product.id, v_request.id, v_request.buyer_id, v_product.seller_id, v_eval.score, v_eval.price, p_status,
          case when p_status = 'reserved' then now() end)
  returning id into v_id;
  update public.products set status = 'reserved' where id = v_product.id;   -- 수락 대기 중에도 다른 사람이 예약하지 못하게 잡아 둠
  return v_id;
end $$;
revoke all on function private.create_match_v2(uuid, uuid, text) from public, anon, authenticated;

-- 구매자가 예약 → 판매자 수락 대기
create or replace function private._reserve_match(p_product_id uuid, p_request_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다'; end if;
  if not exists (select 1 from public.buyer_requests where id = p_request_id and buyer_id = auth.uid()) then
    raise exception '본인의 구매 요청을 찾을 수 없습니다';
  end if;
  return private.create_match_v2(p_product_id, p_request_id, 'pending');
end $$;
revoke all on function private._reserve_match(uuid, uuid) from public, anon;
grant execute on function private._reserve_match(uuid, uuid) to authenticated;

-- 판매자가 구매자를 직접 선택 → 바로 예약 확정(판매자 동의 완료)
create or replace function private._select_buyer(p_product_id uuid, p_request_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다'; end if;
  if not exists (select 1 from public.products where id = p_product_id and seller_id = auth.uid()) then
    raise exception '본인의 판매글을 찾을 수 없습니다';
  end if;
  return private.create_match_v2(p_product_id, p_request_id, 'reserved');
end $$;
revoke all on function private._select_buyer(uuid, uuid) from public, anon;
grant execute on function private._select_buyer(uuid, uuid) to authenticated;

-- ---------- 3. 판매자 수락 / 거절 ----------
create or replace function private._respond_match(p_match_id uuid, p_accept boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_match public.matches%rowtype;
begin
  if v_user is null then raise exception '로그인이 필요합니다'; end if;
  select * into v_match from public.matches where id = p_match_id for update;
  if not found then raise exception '매칭을 찾을 수 없습니다'; end if;
  if v_match.seller_id <> v_user then raise exception '판매자만 수락하거나 거절할 수 있습니다'; end if;
  if v_match.status <> 'pending' then raise exception '수락 대기 중인 요청이 아닙니다'; end if;
  if p_accept then
    update public.matches set status = 'reserved', accepted_at = now() where id = v_match.id;
  else
    update public.matches set status = 'cancelled', cancelled_by = v_user, before_accept = true where id = v_match.id;
    update public.products set status = 'active' where id = v_match.product_id and status = 'reserved';
  end if;
  return v_match.id;
end $$;
revoke all on function private._respond_match(uuid, boolean) from public, anon;
grant execute on function private._respond_match(uuid, boolean) to authenticated;
create or replace function public.respond_match(p_match_id uuid, p_accept boolean)
returns uuid language sql security invoker set search_path = '' as $$ select private._respond_match(p_match_id, p_accept); $$;
revoke all on function public.respond_match(uuid, boolean) from public, anon;
grant execute on function public.respond_match(uuid, boolean) to authenticated;

-- ---------- 4. 취소 / 완료 / 노쇼 ----------
-- 완료: 판매자 '거래 완료' 또는 구매자 '구매 완료' (어느 쪽이 눌러도 거래 완료)
create or replace function private._change_match_status(p_match_id uuid, p_action text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_match public.matches%rowtype;
begin
  if v_user is null then raise exception '로그인이 필요합니다'; end if;
  select * into v_match from public.matches where id = p_match_id for update;
  if not found then raise exception '매칭을 찾을 수 없습니다'; end if;
  if v_user not in (v_match.buyer_id, v_match.seller_id) then raise exception '이 거래의 당사자가 아닙니다'; end if;
  if p_action = 'cancel' then
    if v_match.status not in ('pending','reserved') then raise exception '진행 중인 거래가 아닙니다'; end if;
    update public.matches set status = 'cancelled', cancelled_by = v_user, before_accept = (v_match.status = 'pending') where id = v_match.id;
    update public.products set status = 'active' where id = v_match.product_id and status = 'reserved';
  elsif p_action = 'complete' then
    if v_match.status <> 'reserved' then raise exception '판매자가 수락한 뒤에 완료할 수 있습니다'; end if;
    update public.matches set status = 'completed', completed_by = v_user where id = v_match.id;
    update public.products set status = 'sold' where id = v_match.product_id;
    update public.buyer_requests set status = 'closed' where id = v_match.request_id;
  elsif p_action = 'no_show' then
    if v_user <> v_match.seller_id then raise exception '판매자만 노쇼를 신고할 수 있습니다'; end if;
    if v_match.status <> 'reserved' then raise exception '예약 중인 거래만 노쇼로 신고할 수 있습니다'; end if;
    update public.matches set status = 'cancelled', no_show = true, cancelled_by = v_match.buyer_id where id = v_match.id;
    update public.products set status = 'active' where id = v_match.product_id and status = 'reserved';
  else
    raise exception '허용되지 않은 작업입니다';
  end if;
  return v_match.id;
end $$;
revoke all on function private._change_match_status(uuid, text) from public, anon;
grant execute on function private._change_match_status(uuid, text) to authenticated;

-- 구매 요청 닫기: 수락 대기 중이어도 막음
create or replace function private._close_request(p_request_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception '로그인이 필요합니다'; end if;
  perform 1 from public.buyer_requests where id = p_request_id and buyer_id = v_user for update;
  if not found then raise exception '본인의 구매 요청을 찾을 수 없습니다'; end if;
  if exists (select 1 from public.matches where request_id = p_request_id and status in ('pending','reserved')) then
    raise exception '진행 중인 거래가 있는 요청은 닫을 수 없습니다 (먼저 예약을 취소하세요)';
  end if;
  update public.buyer_requests set status = 'closed' where id = p_request_id;
  return p_request_id;
end $$;
revoke all on function private._close_request(uuid) from public, anon;
grant execute on function private._close_request(uuid) to authenticated;

-- 추천 TOP 3 · 기말 배정에서 수락 대기 중인 요청도 제외
create or replace function private._recommend_buyers(p_product_id uuid, p_limit integer default 3)
returns table(request_id uuid, nickname text, meetup_label text, max_budget integer, urgency smallint, quantity integer,
              completed_count integer, closed_count integer, distance_km double precision, overlap_minutes numeric,
              price integer, f_p numeric, f_d numeric, f_t numeric, f_r numeric, f_u numeric, score numeric)
language plpgsql stable security definer set search_path = '' as $$
declare v_product public.products%rowtype;
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다'; end if;
  select * into v_product from public.products where id = p_product_id and seller_id = auth.uid();
  if not found then raise exception '본인의 판매글을 찾을 수 없습니다'; end if;
  return query
    select r.id, coalesce(pr.nickname, '이웃'), r.meetup_label, r.max_budget, r.urgency, r.quantity,
           e.completed_count, e.closed_count, e.km, e.minutes, e.price, e.f_p, e.f_d, e.f_t, e.f_r, e.f_u, e.score
    from public.buyer_requests r
    cross join lateral private.pair_eval(v_product, r) e
    left join public.profiles pr on pr.id = r.buyer_id
    where r.status = 'open' and r.product_key = v_product.product_key and e.reason is null
      and not exists (select 1 from public.matches m where m.request_id = r.id and m.status in ('pending','reserved'))
    order by e.score desc, r.created_at
    limit greatest(1, least(p_limit, 20));
end $$;
revoke all on function private._recommend_buyers(uuid, integer) from public, anon;
grant execute on function private._recommend_buyers(uuid, integer) to authenticated;

create or replace function private._assignment_pairs()
returns table(
  product_id uuid, seller_id uuid, request_id uuid, buyer_id uuid,
  score_personal numeric, score_default numeric,
  f_p numeric, f_d numeric, f_t numeric, f_r numeric, f_u numeric,
  distance_km numeric, price integer, buyer_nickname text
)
language plpgsql stable security definer set search_path = '' as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception '로그인이 필요합니다'; end if;
  return query
  with ratings as (
    select r.seller_id, avg(r.rating)::numeric as avg_rating, count(*) as cnt
    from public.seller_reviews r group by r.seller_id
  ),
  open_requests as (
    select q.* from public.buyer_requests q
    where q.status = 'open'
      and q.available_until > q.available_from
      and q.max_budget > 0
      and not exists (select 1 from public.matches m where m.request_id = q.id and m.status in ('pending','reserved'))
  ),
  pairs as (
    select p.id as pid, p.seller_id as sid, q.id as rid, q.buyer_id as bid, q.priority, q.urgency,
      private.dynamic_price(p.original_price, p.min_price, p.created_at, p.expires_at) as cur_price,
      q.max_budget,
      greatest(0, extract(epoch from (least(p.available_until, q.available_until)
                                    - greatest(p.available_from, q.available_from, now()))) / 3600) as overlap_h,
      extract(epoch from (q.available_until - q.available_from)) / 3600 as buyer_window_h,
      6371 * 2 * asin(least(1.0, sqrt(greatest(0.0,
        power(sin(radians(p.latitude - q.latitude) / 2), 2)
        + cos(radians(q.latitude)) * cos(radians(p.latitude)) * power(sin(radians(p.longitude - q.longitude) / 2), 2))))) as km,
      coalesce(rt.avg_rating, 0) as avg_rating, coalesce(rt.cnt, 0) as cnt
    from public.products p
    join open_requests q on q.product_key = p.product_key               -- G: 상품 코드
    left join ratings rt on rt.seller_id = p.seller_id
    where p.seller_id <> q.buyer_id                                      -- G: 다른 계정
      and p.status = 'active' and p.expires_at > now()                   -- S: 판매 중 · 유통기한
      and p.expires_at > p.created_at
      and p.quantity >= q.quantity                                       -- 실제 예약 조건과 맞춤
  ),
  scored as (
    select x.*,
      greatest(0, least(1, 1 - 0.5 * x.cur_price::numeric / x.max_budget)) as fp,
      (1.5 / (1.5 + x.km))::numeric as fd,
      least(1, x.overlap_h / x.buyer_window_h)::numeric as ft,
      case when x.cnt > 0 then least(1, x.avg_rating / 5) else 0.5 end as fr,
      greatest(0, least(1, x.urgency::numeric / 5)) as fu
    from pairs x
    where x.cur_price <= x.max_budget                                    -- 예산
      and x.overlap_h > 0                                                -- H: 거래시간
  )
  select s.pid, s.sid, s.rid, s.bid,
    round(100 * (
        (array[0.30,0.25,0.20,0.15,0.10])[array_position(s.priority, 'P')] * s.fp
      + (array[0.30,0.25,0.20,0.15,0.10])[array_position(s.priority, 'D')] * s.fd
      + (array[0.30,0.25,0.20,0.15,0.10])[array_position(s.priority, 'T')] * s.ft
      + (array[0.30,0.25,0.20,0.15,0.10])[array_position(s.priority, 'R')] * s.fr
      + (array[0.30,0.25,0.20,0.15,0.10])[array_position(s.priority, 'U')] * s.fu), 2),
    round(100 * (0.30 * s.fp + 0.25 * s.fd + 0.20 * s.ft + 0.15 * s.fr + 0.10 * s.fu), 2),
    case when v_user in (s.sid, s.bid) then round(s.fp, 4) end,
    case when v_user in (s.sid, s.bid) then round(s.fd, 4) end,
    case when v_user in (s.sid, s.bid) then round(s.ft, 4) end,
    case when v_user in (s.sid, s.bid) then round(s.fr, 4) end,
    case when v_user in (s.sid, s.bid) then round(s.fu, 4) end,
    case when v_user in (s.sid, s.bid) then round(s.km::numeric, 3) end,
    case when v_user in (s.sid, s.bid) then s.cur_price end,
    case when v_user = s.sid then (select pr.nickname from public.profiles pr where pr.id = s.bid) end
  from scored s
  order by s.pid, s.rid;                                                 -- 모든 사용자가 같은 배정을 얻도록 순서 고정
end $$;
revoke all on function private._assignment_pairs() from public, anon;
grant execute on function private._assignment_pairs() to authenticated;

-- ---------- 5. 거래 채팅 ----------
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  sender_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists messages_match_idx on public.messages(match_id, created_at);

alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;
grant select, insert on public.messages to authenticated;

-- 그 거래의 판매자·구매자만 읽기
drop policy if exists "messages_participants_select" on public.messages;
create policy "messages_participants_select" on public.messages for select to authenticated
  using (exists (
    select 1 from public.matches m where m.id = messages.match_id
      and (select auth.uid()) in (m.buyer_id, m.seller_id)
  ));
-- 본인 이름으로만, 진행 중이거나 완료된 거래에만 쓰기 (취소된 거래는 읽기만)
drop policy if exists "messages_participants_insert" on public.messages;
create policy "messages_participants_insert" on public.messages for insert to authenticated
  with check (
    sender_id = (select auth.uid()) and exists (
      select 1 from public.matches m where m.id = messages.match_id
        and (select auth.uid()) in (m.buyer_id, m.seller_id)
        and m.status in ('pending','reserved','completed')
    )
  );

-- 실시간: 새 메시지와 거래 상태 변화(수락 알림)를 바로 받기 (RLS 가 그대로 적용됨)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages') then
      alter publication supabase_realtime add table public.messages;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'matches') then
      alter publication supabase_realtime add table public.matches;
    end if;
  end if;
end $$;

commit;
