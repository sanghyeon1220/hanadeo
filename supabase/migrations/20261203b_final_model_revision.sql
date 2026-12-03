-- 하나더 마이그레이션 2026-12-03 (b) — 기말 할당 모형 수정본 반영
-- 점수표 함수 private._assignment_pairs() 를 수정본 문서대로 바꿉니다.
--   1) 거래 가능시간 겹침 ℓ_ij = max(0, min(c_i^S, c_j^B) − max(a_i^S, a_j^B))  (매칭 시각으로 자르지 않음)
--   2) 거래 가능 여부 A_ij 는 G·S·예산·H 네 조건만 확인 (수량 조건 제외)
--   3) 입력값 검증: e_i−r_i>0, c_i^S−a_i^S>0, v_j>0, c_j^B−a_j^B>0 을 못 지키면 제외
-- 먼저 20261203_accept_chat.sql 이 적용되어 있어야 합니다.
-- SQL Editor 에서 이 파일 하나만 실행하세요. 여러 번 실행해도 안전합니다.

begin;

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
                                    - greatest(p.available_from, q.available_from))) / 3600) as overlap_h,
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
      and p.available_until > p.available_from                           -- 검증: 판매자 가능시간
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

commit;
