begin;
-- Keep reservations across room expiry. A lost SDK acknowledgement must not pay twice.
create table secret_five_private.share_missions (
  room_generation uuid not null,
  buyer bytea not null,
  reward_day date not null,
  primary key (buyer, reward_day),
  unique (room_generation, reward_day)
);
revoke all on secret_five_private.share_missions from public, anon, authenticated;

create function public.reserve_secret_five_share(op text, args jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,secret_five_private,pg_temp as $$
declare
  k text := args->>'userKey';
  generation uuid;
  day_kst date := (now() at time zone 'Asia/Seoul')::date;
begin
  if op <> 'reserve_share' or k is null or length(k) not between 1 and 512 then raise exception 'INVALID_INPUT'; end if;
  select iap_generation into generation from rooms where id=args->>'id' and host_hash=sha256(convert_to(args->>'token','UTF8'))
      and shared_at is not null and cardinality(host_answers)=5 and created_at>now()-interval '7 days';
  if not found then
    raise exception 'INVALID_LINK';
  end if;
  insert into share_missions values(generation,sha256(convert_to(k,'UTF8')),day_kst) on conflict do nothing;
  return jsonb_build_object('reserved',found,'day',day_kst);
end;
$$;
revoke all on function public.reserve_secret_five_share(text,jsonb) from public;
grant execute on function public.reserve_secret_five_share(text,jsonb) to anon,authenticated;
commit;
