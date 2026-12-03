begin;
alter table secret_five_private.rooms
  add column shared_at timestamptz,
  add column guest_seen_at timestamptz,
  add column guest_answered_at timestamptz,
  add column legacy_ad boolean not null default false;
-- Preserve all three cards a participant already earned under version 1.
update secret_five_private.rooms set legacy_ad=true where ad_bonus;
create or replace function public.secret_five(op text, args jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog, secret_five_private, pg_temp as $$
declare
  r rooms%rowtype;
  rid text := args->>'id';
  p text := args->>'pack';
  seat bytea := sha256(convert_to(args->>'token','UTF8'));
  device_key bytea;
  purchase_proof bytea;
  guest_replay boolean;
  metric_day date := (now() at time zone 'UTC')::date;
  price integer;
  qs text[];
  answers text[];
  matches text[];
  nick text;
  is_host boolean;
  headers jsonb := coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
  who text := coalesce(nullif(trim(split_part(headers->>'x-forwarded-for',',',1)),''), 'local');
  bucket_start timestamptz := date_trunc('minute',now());
  hits integer;
begin
  if octet_length(args::text)>4096 then raise exception 'INVALID_INPUT'; end if;
  if op='create' then bucket_start:=date_trunc('hour',now()); end if;
  insert into limits as l values(sha256(convert_to(who||':'||coalesce(op,'')||coalesce(args->>'token',''),'UTF8')),bucket_start,1)
    on conflict(bucket,period) do update set hits=l.hits+1 returning l.hits into hits;
  if hits > (case when op='create' then 20 else 30 end) then raise exception 'TOO_MANY'; end if;

  if coalesce(rid,'') !~ '^[a-z0-9]{8}$' then raise exception 'INVALID_ID'; end if;
  if op in ('create','answer') then
    answers:=array(select jsonb_array_elements_text(args->'answers'));
    if cardinality(answers)<>5 or array_position(answers,null) is not null
      or not (answers <@ array['yes','maybe','no']) then raise exception 'INVALID_ANSWERS'; end if;
  end if;
  if (op='create' and args ? 'device') or op='test_pack_pass' then
    if jsonb_typeof(args->'device') is distinct from 'string'
      or args->>'device' !~ '^[A-Za-z0-9_-]{43}$' then raise exception 'INVALID_DEVICE'; end if;
    device_key:=sha256(convert_to(args->>'device','UTF8'));
  end if;
  if op='create' then
    if coalesce(p,'') !~ '^pack[1-4]$' or coalesce(args->>'host','') !~ '^[A-Za-z0-9_-]{43}$'
      or coalesce(args->>'guest','') !~ '^[A-Za-z0-9_-]{43}$' or args->>'host'=args->>'guest' then
      raise exception 'INVALID_ROOM';
    end if;
    qs:=array(select jsonb_array_elements_text(args->'ids'));
    if cardinality(qs)<>5 or (select count(distinct q) from unnest(qs) q)<>5
      or exists(select from unnest(qs) q where q !~ ('^p'||right(p,1)||'-(0[1-9]|1[0-5])$'))
      then raise exception 'INVALID_SELECTION'; end if;
    delete from rooms where created_at<now()-interval '7 days';
    delete from limits where limits.period<now()-interval '2 hours';
    guest_replay:=exists(
      select from rooms parent where parent.id=args->>'parent_id' and parent.id<>rid
        and parent.pack=p and parent.guest_answers is not null
        and parent.created_at>now()-interval '7 days'
        and parent.guest_hash=sha256(convert_to(args->>'parent_guest','UTF8'))
    );
    insert into rooms(id,pack,ids,host_hash,guest_hash,host_answers,unlocked,guest_replay)
      values(rid,p,qs,sha256(convert_to(args->>'host','UTF8')),sha256(convert_to(args->>'guest','UTF8')),answers,
        (device_key is not null and exists(select from all_passes where device_hash=device_key))
          or (p='pack2' and device_key is not null
            and exists(select from pack2_passes where device_hash=device_key)),
        guest_replay)
      on conflict do nothing;
    if not found and not exists(select from rooms where id=rid and host_hash=sha256(convert_to(args->>'host','UTF8'))) then
      raise exception 'ID_COLLISION';
    end if;
    return 'true';
  end if;

  if op in ('answer','nickname','test_unlock','test_pack_pass','redeal','shared') then
    select * into r from rooms where id=rid and seat in (host_hash,guest_hash) for update;
  else
    select * into r from rooms where id=rid and seat in (host_hash,guest_hash);
  end if;
  if not found then raise exception 'INVALID_LINK'; end if;
  if r.created_at<=now()-interval '7 days' then raise exception 'EXPIRED'; end if;
  is_host:=seat=r.host_hash;
  if op='shared' then
    if not is_host then raise exception 'WRONG_SEAT'; end if;
    update rooms set shared_at=now() where id=rid and shared_at is null;
    return 'true';
  elsif op='answer' then
    if is_host then raise exception 'WRONG_SEAT'; end if;
    update rooms set guest_answers=answers, guest_seen_at=coalesce(guest_seen_at,now()), guest_answered_at=now() where id=rid and guest_answers is null;
    if found then
      insert into daily_metrics as m(day,pack,completed_rooms,replay_completed_rooms)
        values(metric_day,r.pack,1,r.guest_replay::integer)
        on conflict(day,pack) do update set completed_rooms=m.completed_rooms+1,
          replay_completed_rooms=m.replay_completed_rooms+excluded.replay_completed_rooms;
    end if;
    return 'true';
  elsif op='nickname' then
    nick:=coalesce(args->>'nick','');
    if not is_host or (nick<>'' and (nick !~ '^[[:alnum:]가-힣]{2,6}$' or nick ~* '씨발|시발|병신|개새끼|fuck|shit')) then
      raise exception 'INVALID_NICK'; end if;
    update rooms set nick=coalesce(args->>'nick','') where id=rid;
    return 'true';
  elsif op='redeal' then
    if r.guest_answers is null then raise exception 'NO_RESULT'; end if;
    if r.redeal_ids is null then
      r.redeal_ids:=array(
        select q from (select 'p'||right(r.pack,1)||'-'||lpad(i::text,2,'0') as q
          from generate_series(1,15) i) pool
        where q<>all(r.ids) order by random() limit 5
      );
      update rooms set redeal_ids=r.redeal_ids where id=rid;
    end if;
    return to_jsonb(r.redeal_ids);
  elsif op is null or op not in ('state','test_unlock','test_pack_pass') then
    raise exception 'INVALID_ACTION';
  end if;

  if op='state' and not is_host and r.guest_seen_at is null then
    update rooms set guest_seen_at=coalesce(guest_seen_at,now()) where id=rid returning * into r;
  end if;
  if r.guest_answers is not null then
    select coalesce(array_agg(r.ids[i] order by i),'{}') into matches from generate_series(1,5) i
      where r.host_answers[i]='yes' and r.guest_answers[i]='yes';
  end if;
  if op in ('test_unlock','test_pack_pass') then
    if (select test_purchases from settings) is not true then raise exception 'TEST_PURCHASE_DISABLED'; end if;
    if args ? 'product' and (args->>'product') is distinct from
      (case when op='test_unlock' then 'room' else 'pack' end) then raise exception 'INVALID_PRODUCT'; end if;
    if r.guest_answers is null then raise exception 'NO_RESULT'; end if;
    if op='test_pack_pass' then
      purchase_proof:=sha256(seat||device_key);
      if r.pack_purchase_proof=purchase_proof then return 'true'; end if;

    end if;
    if op='test_unlock' and cardinality(matches)<=1+r.ad_bonus::integer+r.legacy_ad::integer then raise exception 'NO_LOCKED_MATCHES'; end if;
    if op='test_unlock' and r.unlocked then return 'true'; end if; -- Legacy room unlock retry.

    if op='test_pack_pass' then
      insert into all_passes(device_hash) values(device_key) on conflict do nothing;
      if found then
        insert into daily_metrics as m(day,pack,pack_purchases,pack_krw) values(metric_day,r.pack,1,1892)
          on conflict(day,pack) do update set pack_purchases=m.pack_purchases+1, pack_krw=m.pack_krw+excluded.pack_krw;
      end if;
    else
      price:=1100;
      insert into daily_metrics as m(day,pack,room_purchases,room_krw) values(metric_day,r.pack,1,price)
        on conflict(day,pack) do update set room_purchases=m.room_purchases+1, room_krw=m.room_krw+excluded.room_krw;
    end if;
    update rooms set unlocked=true, pack_purchase_proof=purchase_proof where id=rid;
    return 'true';
  end if;
  return jsonb_build_object('shared_at',r.shared_at,'guest_seen_at',r.guest_seen_at,'guest_answered_at',r.guest_answered_at,'pack',r.pack,'nick',r.nick,'created',extract(epoch from r.created_at)*1000,
    'ids',case when matches is null then r.ids end,'matched',cardinality(matches),
    'unlocked',r.unlocked,
    'opened',case when matches is null then null
      when r.unlocked then matches when r.legacy_ad then matches[1:2] else matches[1:1] end);
end;
$$;
revoke all on function public.secret_five(text,jsonb) from public;
grant execute on function public.secret_five(text,jsonb) to anon,authenticated;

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
    if locked<=1 then raise exception 'NO_LOCKED_MATCHES'; end if;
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
create or replace function public.secret_five_iap(op text, args jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog, secret_five_private, pg_temp as $$
declare
  b text := args->>'buyer';
  rid text := args->>'id';
  seat_hash bytea := sha256(convert_to(args->>'token','UTF8'));
  prod text := args->>'product';
  item text := args->>'sku';
  oid text := args->>'orderId';
  status text := args->>'status';
  r rooms%rowtype;
  i iap_intents%rowtype;
  o iap_orders%rowtype;
  t timestamptz;
  paid_at timestamptz;
  grant_access boolean := false;
  success constant jsonb := '{"ok":true}';
begin
  if b is null or b !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT'; end if;
  -- Serialize receipt reconciliation, checkout, pass application and refund
  -- per buyer. Room locks below also serialize the two seats/different buyers.
  perform pg_advisory_xact_lock(hashtextextended(b,0));
  if op='passes' then
    return (select coalesce(jsonb_agg(order_id order by order_id),'[]') from iap_orders
      where buyer=b and product='pack' and fulfilled and not refunded);
  end if;

  if op='cancel' then
    update iap_intents set pending=false, ends_at=least(ends_at,clock_timestamp())
      where id=(args->>'intentId')::uuid and buyer=b and pending;
    return success;
  end if;
  if op in ('prepare','applyPass') then
    select * into r from rooms where id=rid and seat_hash in (host_hash,guest_hash) for update;
    if not found then raise exception 'INVALID_LINK'; end if;
    t := clock_timestamp();
    if r.created_at + interval '7 days' <= t then raise exception 'EXPIRED'; end if;
  end if;

  if op='prepare' then
    if (select test_purchases from settings) then raise exception 'TEST_DATABASE'; end if;
    if prod is null or prod not in ('room','pack') then raise exception 'INVALID_INPUT'; end if;
    if r.unlocked and prod='room' then raise exception 'ALREADY_UNLOCKED'; end if;
    if r.guest_answers is null then raise exception 'NO_RESULT'; end if;
    if prod='room' and (select count(*) from generate_subscripts(r.ids,1) n
        where r.host_answers[n]='yes' and r.guest_answers[n]='yes') <= 1 + r.ad_bonus::integer + r.legacy_ad::integer then
      raise exception 'NO_LOCKED_MATCHES';
    end if;
    if exists(select from iap_orders where buyer=b and product='pack' and fulfilled and not refunded) then
      raise exception 'PASS_ALREADY_OWNED';
    end if;
    item := args->'skus'->>(case when prod='pack' then 'pass' else 'standard' end);
    select * into i from iap_intents where buyer=b and sku=item and pending;
    if found then
      if i.ends_at > t then raise exception 'INTENT_CONFLICT'; end if;
      update iap_intents set pending=false where id=i.id;
    end if;
    if exists(select from iap_intents where generation=r.iap_generation and pending and ends_at>t) then
      raise exception 'INTENT_CONFLICT';
    end if;
    insert into iap_intents(buyer,sku,product,room_id,generation,seat,amount_krw,starts_at,ends_at)
      values(b,item,prod,r.id,r.iap_generation,seat_hash,(args->'prices'->>item)::integer,t,least(t+interval '30 minutes',r.created_at+interval '7 days'))
      returning * into i;
    return jsonb_build_object('intentId',i.id,'sku',i.sku);

  elsif op='applyPass' then
    select * into o from iap_orders where order_id=oid and buyer=b and product='pack' and fulfilled and not refunded;
    if not found then raise exception 'PASS_REQUIRED'; end if;
    grant_access := true;

  elsif op in ('grant','sync') then
    if oid is null or item is null or prod is null or prod not in ('room','pack')
       or status is null or status not in ('PAYMENT_COMPLETED','PURCHASED','REFUNDED') then
      raise exception 'INVALID_RECEIPT';
    end if;
    select * into o from iap_orders where order_id=oid;
    if found and (o.buyer,o.sku,o.product) is distinct from (b,item,prod) then
      raise exception 'ORDER_CONFLICT';
    end if;
    if status='REFUNDED' then
      insert into iap_orders(order_id,buyer,sku,product,refunded,fulfilled) values(oid,b,item,prod,true,false)
        on conflict(order_id) do update set refunded=true where iap_orders.buyer=b and iap_orders.sku=item;
      if not found then raise exception 'ORDER_CONFLICT'; end if;
      for r in select rooms.* from rooms join iap_access a on a.generation=rooms.iap_generation
        where a.order_id=oid order by rooms.id for update of rooms
      loop
        delete from iap_access where generation=r.iap_generation and order_id=oid;
        if not exists(select from iap_access where generation=r.iap_generation) then
          update rooms set unlocked=false where id=r.id;
        end if;
      end loop;
      -- Commit the tombstone even when a grant caller needs an error response.
      return case when op='grant' then '{"error":"REFUNDED"}'::jsonb else success end;
    end if;
    if o.refunded then
      if op='grant' then raise exception 'REFUNDED'; end if;
      return success;
    end if;
    if op='grant' and args->>'intentId' is not null and o.order_id is not null
       and o.intent_id is distinct from (args->>'intentId')::uuid then raise exception 'UNBOUND_ORDER'; end if;
    if o.order_id is not null then
      if op='grant' and not o.fulfilled then raise exception 'UNBOUND_ORDER'; end if;
      return success;
    end if;

    if status='PAYMENT_COMPLETED' then
      paid_at := (args->>'paidAt')::timestamptz;
      if paid_at is null or not isfinite(paid_at) or paid_at > clock_timestamp() then
        raise exception 'INVALID_PAYMENT_TIME';
      end if;
      -- Use the payment event time, not the time a callback or retry arrived.
      -- A renewed intent can still recover an earlier non-overlapping window.
      select * into i from iap_intents p where p.buyer=b and p.sku=item and p.product=prod
        and (args->>'intentId' is null or p.id=(args->>'intentId')::uuid)
        and paid_at>=p.starts_at and paid_at<p.ends_at
        and not exists(select from iap_orders where intent_id=p.id);
    end if;
    if i.id is not null then
      select * into r from rooms where id=i.room_id and iap_generation=i.generation
        and i.seat in (host_hash,guest_hash) for update;
      if not found or r.created_at+interval '7 days'<=clock_timestamp() then raise exception 'EXPIRED'; end if;
      if r.unlocked and prod='room' then raise exception 'ALREADY_UNLOCKED'; end if;
      -- If another intent for this same destination was renewed during
      -- recovery, it cannot authorize a second fulfillment.
      update iap_intents set pending=false where generation=i.generation and buyer=b and sku=item and pending;
      grant_access := true;
    elsif op='grant' then
      raise exception 'UNBOUND_ORDER';
    elsif not (prod='pack' and status='PURCHASED') then
      -- History may arrive before grant. Leave unknown consumables unbound.
      return success;
    end if;
    insert into iap_orders(order_id,buyer,sku,product,intent_id,refunded,fulfilled)
      values(oid,b,item,prod,i.id,false,grant_access or (prod='pack' and status='PURCHASED'));
    if grant_access then
      insert into daily_metrics as m(day,pack,room_purchases,room_krw,pack_purchases,pack_krw)
        values((clock_timestamp() at time zone 'UTC')::date,r.pack,(prod='room')::integer,
          case when prod='room' then i.amount_krw else 0 end,
          (prod='pack')::integer,case when prod='pack' then i.amount_krw else 0 end)
        on conflict(day,pack) do update set room_purchases=m.room_purchases+excluded.room_purchases,
          room_krw=m.room_krw+excluded.room_krw,pack_purchases=m.pack_purchases+excluded.pack_purchases,
          pack_krw=m.pack_krw+excluded.pack_krw;
    end if;
  else
    raise exception 'INVALID_ACTION';
  end if;
  if grant_access and (not r.unlocked or exists(select from iap_access where generation=r.iap_generation)) then
    insert into iap_access(generation,order_id) values(r.iap_generation,oid) on conflict do nothing;
    update rooms set unlocked=true where id=r.id and not unlocked;
  end if;
  return success;
end;
$$;
revoke all on function public.secret_five_iap(text,jsonb) from public, anon, authenticated;
grant execute on function public.secret_five_iap(text,jsonb) to service_role;
create function public.secret_five_deliveries(op text, args jsonb) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,secret_five_private,pg_temp as $$
begin
  if op <> 'deliveries' or jsonb_typeof(args->'seats') is distinct from 'array'
     or jsonb_array_length(args->'seats') > 32 or octet_length(args::text)>8192 then
    raise exception 'INVALID_INPUT';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'shared_at',r.shared_at,
    'guest_seen_at',r.guest_seen_at,'guest_answered_at',r.guest_answered_at,'answered',r.guest_answers is not null)), '[]')
    from jsonb_to_recordset(args->'seats') as s(id text,token text) join rooms r
    on r.id=s.id and r.host_hash=sha256(convert_to(s.token,'UTF8')) where r.created_at>now()-interval '7 days');
end;
$$;
revoke all on function public.secret_five_deliveries(text,jsonb) from public;
grant execute on function public.secret_five_deliveries(text,jsonb) to anon,authenticated;
commit;
