begin;

-- Room IDs can be recycled after the seven-day cleanup. Keep the generation
-- and seat on each intent even when the original room has been deleted.
alter table secret_five_private.rooms
  add column iap_generation uuid not null default gen_random_uuid() unique;

create table secret_five_private.iap_intents (
  id uuid primary key default gen_random_uuid(),
  buyer text not null,
  sku text not null,
  product text not null check (product in ('room','pack')),
  room_id text not null,
  generation uuid not null,
  seat bytea not null,
  amount_krw integer not null check (amount_krw > 0),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  pending boolean not null default true
);
create unique index iap_pending_buyer on secret_five_private.iap_intents(buyer,sku) where pending;
create index iap_pending_room on secret_five_private.iap_intents(generation) where pending;

create table secret_five_private.iap_orders (
  order_id text primary key,
  buyer text not null,
  sku text not null,
  product text not null check (product in ('room','pack')),
  intent_id uuid unique references secret_five_private.iap_intents,
  refunded boolean not null,
  fulfilled boolean not null
);
create index iap_live_pass on secret_five_private.iap_orders(buyer)
  where product='pack' and fulfilled and not refunded;

-- Only verified sources that opened a room are tracked. Legacy/mock unlocks
-- are independent. Multiple verified sources can coexist until all refund.
create table secret_five_private.iap_access (
  generation uuid references secret_five_private.rooms(iap_generation) on delete cascade,
  order_id text references secret_five_private.iap_orders,
  primary key (generation,order_id)
);
create index iap_access_order on secret_five_private.iap_access(order_id);
revoke all on secret_five_private.iap_intents, secret_five_private.iap_orders,
  secret_five_private.iap_access from public, anon, authenticated;

create function public.secret_five_iap(op text, args jsonb) returns jsonb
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
    if r.unlocked then raise exception 'ALREADY_UNLOCKED'; end if;
    if r.guest_answers is null then raise exception 'NO_RESULT'; end if;
    if (select count(*) from generate_subscripts(r.ids,1) n
        where r.host_answers[n]='yes' and r.guest_answers[n]='yes') <= 2 + r.ad_bonus::integer then
      raise exception 'NO_LOCKED_MATCHES';
    end if;
    if exists(select from iap_orders where buyer=b and product='pack' and fulfilled and not refunded) then
      raise exception 'PASS_ALREADY_OWNED';
    end if;
    item := args->'skus'->>(case when prod='pack' then 'pass' when r.pack='pack4' then 'premium' else 'standard' end);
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
      if r.unlocked then raise exception 'ALREADY_UNLOCKED'; end if;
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
commit;
