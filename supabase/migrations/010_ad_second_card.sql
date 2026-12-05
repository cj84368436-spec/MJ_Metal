-- 010: 두 장이 통한 방에서도 보상형 광고로 두 번째 카드를 열 수 있게 한다.
--
-- 기획: 첫 카드 한 장은 무료, 두 번째 카드는 보상형 광고, 3장 이상 통한 방만 결제.
-- 007의 `secret_five_ad`는 잠긴 카드가 2장 이상일 때만 보상을 허용해서, 두 장이 통한
-- 방(무료 1장 + 잠김 1장)에서는 광고 버튼이 떠도 `ad_reward`가 NO_LOCKED_MATCHES로
-- 거절됐다. 잠긴 카드가 한 장이라도 있으면 광고로 열 수 있도록 조건만 넓힌다.
-- 좌석 검증·7일 만료·레이트리밋·방마다 1회·레거시 카드 위치는 007 그대로 둔다.
--
-- 되돌리려면 007_v2_rooms.sql의 `secret_five_ad` 정의를 다시 실행하면 된다.

create or replace function public.secret_five_ad(op text, args jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog, secret_five_private, pg_temp as $$
declare
  r rooms%rowtype;
  rid text := args->>'id';
  seat bytea := sha256(convert_to(args->>'token','UTF8'));
  matches text[];
  locked integer;
  headers jsonb := coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
  who text := coalesce(nullif(trim(split_part(headers->>'x-forwarded-for',',',1)),''), 'local');
  bucket_start timestamptz := date_trunc('minute',now());
  hits integer;
begin
  if octet_length(args::text)>4096 then raise exception 'INVALID_INPUT'; end if;
  if op is null or op not in ('ad_state','ad_reward') then raise exception 'INVALID_ACTION'; end if;
  insert into limits as l values(sha256(convert_to(who||':'||op||coalesce(args->>'token',''),'UTF8')),bucket_start,1)
    on conflict(bucket,period) do update set hits=l.hits+1 returning l.hits into hits;
  if hits > 30 then raise exception 'TOO_MANY'; end if;

  if coalesce(rid,'') !~ '^[a-z0-9]{8}$' then raise exception 'INVALID_ID'; end if;
  select * into r from rooms where id=rid for update;
  if not found or seat is null or seat not in (r.host_hash,r.guest_hash) then raise exception 'INVALID_LINK'; end if;
  if r.created_at<=now()-interval '7 days' then raise exception 'EXPIRED'; end if;

  if r.guest_answers is not null then
    select coalesce(array_agg(r.ids[i] order by i),'{}') into matches from generate_series(1,5) i
      where r.host_answers[i]='yes' and r.guest_answers[i]='yes';
  end if;
  locked:=case when r.unlocked then 0
    else greatest(cardinality(coalesce(matches,'{}'))-1,0) end;

  if op='ad_reward' then
    if r.guest_answers is null then raise exception 'NO_RESULT'; end if;
    if locked<1 then raise exception 'NO_LOCKED_MATCHES'; end if;
    update rooms set ad_bonus=true where id=rid and ad_bonus=false;
    r.ad_bonus:=true;
  end if;

  return jsonb_build_object(
    'bonus',r.ad_bonus,
    'card',case when locked>0 and r.ad_bonus then matches[2+r.legacy_ad::integer] else null end);
end;
$$;
revoke all on function public.secret_five_ad(text,jsonb) from public;
grant execute on function public.secret_five_ad(text,jsonb) to anon,authenticated;
