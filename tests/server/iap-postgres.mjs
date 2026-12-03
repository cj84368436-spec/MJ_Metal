import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test, before, after } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const docker = promisify(execFile);
const container = 'secret-five-iap-test-' + randomUUID();
async function sql(statement, role = 'postgres') {
  const child = execFile('docker', ['exec', '-i', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres']);
  let out = '', err = '';
  child.stdout.on('data', b => out += b);
  child.stderr.on('data', b => err += b);
  child.stdin.end('set role ' + role + ';\n' + statement);
  const [status] = await once(child, 'close');
  if (status !== 0) throw Error(err);
  return out.trim();
}
before(async () => {
  await docker('docker', ['run', '--rm', '-d', '--name', container, '--network', 'none',
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17-alpine']);
  for (let i = 0; i < 100; i++) {
    try {
      // The entrypoint initially runs a temporary server without a TCP listener.
      await docker('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
      break;
    } catch { await delay(150); }
  }
  await sql('create role anon; create role authenticated; create role service_role;');
  for (const file of (await readdir('supabase/migrations')).filter(f => f.endsWith('.sql')).sort()) {
    await sql(await readFile('supabase/migrations/' + file, 'utf8'));
  }
});
after(async () => { await docker('docker', ['rm', '-f', container]); });
const literal = value => "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
const token = 'a'.repeat(43), guest = 'b'.repeat(43);
const buyer = 'a'.repeat(64);
const skus = { standard: 'std', premium: 'prem', pass: 'pass' };
async function rpc(op, args, role = 'service_role') {
  return JSON.parse(await sql("select public.secret_five_iap('" + op + "'," + literal({ buyer, ...args }) + ')', role));
}
async function game(op, args) {
  return JSON.parse(await sql("select public.secret_five('" + op + "'," + literal(args) + ')', 'anon'));
}
async function room(id, pack = 'pack1', answers = Array(5).fill('yes')) {
  await game('create', { id, pack, host: token, guest, ids: [1,2,3,4,5].map(n => 'p' + pack.at(-1) + '-0' + n), answers });
  await game('answer', { id, token: guest, answers });
}
const prepare = (id, extra = {}) => rpc('prepare', { id, token, product: 'room', skus, prices:{ std:1100, prem:1496, pass:1892 }, ...extra });
const receipt = (orderId, extra = {}) => ({ orderId, status: 'PAYMENT_COMPLETED', paidAt: new Date().toISOString(), sku: 'std', product: 'room', ...extra });
const state = id => game('state', { id, token });

test('browser roles cannot invoke the privileged RPC', async () => {
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(rpc('passes', {}, role), /permission denied/);
  }
});
test('concurrent preparations and recoveries consume exactly one bound order', async () => {
  const id = 'iaproom1';
  await room(id);
  await room('iaproom2');
  const attempts = await Promise.allSettled([prepare(id), prepare(id)]);
  const first = attempts.find(a => a.status === 'fulfilled').value;
  assert.match(first.intentId, /^[0-9a-f-]{36}$/);
  assert.match(String(attempts.find(a => a.status === 'rejected').reason), /INTENT_CONFLICT/);
  await assert.rejects(prepare('iaproom2'), /INTENT_CONFLICT/);
  await assert.rejects(prepare(id, { buyer: 'b'.repeat(64), token: guest }), /INTENT_CONFLICT/);
  const paid = receipt('single');
  assert.deepEqual(await Promise.all([rpc('grant', paid), rpc('grant', paid)]), [{ok:true},{ok:true}]);
  assert.equal((await state(id)).opened.length, 5);
  const next = await prepare('iaproom2');
  assert.notEqual(next.intentId, first.intentId);
  await rpc('grant', paid);
  assert.equal((await state('iaproom2')).unlocked, false);
  await rpc('sync', { ...paid, status: 'REFUNDED' });
  await assert.rejects(rpc('grant', paid), /REFUNDED/);
  assert.equal((await state(id)).opened.length, 1);
});

test('HTTP checkout charges the standard SKU for pack4 and verifies a restored pass before applying it', async () => {
  const { createIapServer } = await import('../../supabase/iap/server.mjs');
  const receipts = new Map();
  const owner = 'another-buyer';
  const server = createIapServer({
    skus, prices:{std:1100,prem:1496,pass:1892}, rpc,
    getOrder: async (key,orderId) => ({resultType:'SUCCESS', success:{
      orderId, purchaserMatched:key===owner, ...receipts.get(orderId)
    }})
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  async function send(action,args={}) {
    const response = await fetch('http://127.0.0.1:'+server.address().port+'/iap', { method:'POST',
      headers:{'content-type':'application/json'}, body:JSON.stringify({action,anonKey:owner,...args}) });
    return [response.status,await response.json()];
  }
  try {
    const id='iaproom3';
    await room(id,'pack4');
    const [,first]=await send('prepare',{id,token,product:'room'});
    assert.equal(first.sku,'std');
    assert.equal((await send('cancel',{intentId:first.intentId}))[0],200);
    const [,second]=await send('prepare',{id,token,product:'room'});
    assert.notEqual(second.intentId,first.intentId);
    receipts.set('premium-order',{sku:'std',status:'PAYMENT_COMPLETED',statusDeterminedAt:new Date().toISOString()});
    assert.ok((await send('grant',{intentId:first.intentId,orderId:'premium-order'}))[0] >= 400);
    assert.deepEqual(await send('grant',{intentId:second.intentId,orderId:'premium-order'}),[200,{ok:true}]);
    assert.equal((await state(id)).unlocked,true);
    assert.equal(await sql("select sum(room_krw) from secret_five_private.daily_metrics where pack='pack4'"),'1100');
    receipts.set('held-pass',{sku:'pass',status:'PURCHASED'});
    await send('sync',{orderId:'held-pass'});
    assert.deepEqual(await send('entitlement'),[200,{hasPass:true}]);
    await room('iaproom4');
    assert.deepEqual(await send('applyPass',{id:'iaproom4',token}),[200,{ok:true}]);
    assert.equal((await state('iaproom4')).unlocked,true);
    receipts.get('held-pass').status='REFUNDED';
    assert.deepEqual(await send('entitlement'),[200,{hasPass:false}]);
    assert.equal((await state('iaproom4')).unlocked,false);
    assert.equal((await state(id)).unlocked,true);
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});

test('expired preparations release their buyer and an ad leaves a payable card', async () => {
  await room('iaproom5');
  const purchaser = 'c'.repeat(64);
  const old = await prepare('iaproom5', {buyer:purchaser});
  await sql("update secret_five_private.iap_intents set ends_at=clock_timestamp() where id='" + old.intentId + "'");
  await room('iaproom6','pack2');
  assert.equal((await prepare('iaproom6',{buyer:purchaser})).sku,'std');
  const id='iaproom7';
  await room(id,'pack2',['yes','yes','yes','maybe','no']);
  await sql("select public.secret_five_ad('ad_reward'," + literal({id,token}) + ')','anon');
  assert.equal((await prepare(id,{buyer:'f'.repeat(64)})).sku,'std');
});

test('delivery timestamps reflect the guest seat and daily share reservations cannot double pay', async () => {
  const id = 'v2sent01';
  const ids = [1,2,3,4,5].map(i => 'p1-0' + i);
  const create = { id, pack:'pack1', host:token, guest, ids, answers:Array(5).fill('yes') };
  await game('create', create);
  const reserve = (roomId, seat) => sql("select public.reserve_secret_five_share('reserve_share',"
    + literal({id:roomId,token:seat,userKey:'user-a'}) + ')','anon').then(JSON.parse);
  const library = seat => sql("select public.secret_five_deliveries('deliveries',"
    + literal({seats:[{id,token:seat}]}) + ')','anon').then(JSON.parse);
  const fresh = await state(id);
  assert.equal(fresh.shared_at,null);
  assert.equal(fresh.guest_seen_at,null);
  await assert.rejects(reserve(id,token), /INVALID_LINK/);
  await assert.rejects(game('shared',{id,token:guest}), /WRONG_SEAT/);
  await game('shared',{id,token});
  assert.ok((await state(id)).shared_at);
  assert.equal((await state(id)).guest_seen_at,null);
  const opened = await game('state',{id,token:guest});
  assert.ok(opened.guest_seen_at);
  assert.equal((await game('state',{id,token:guest})).guest_seen_at,opened.guest_seen_at);
  assert.deepEqual(await library(guest),[]);
  assert.equal((await library(token))[0].answered,false);
  await game('answer',{id,token:guest,answers:Array(5).fill('no')});
  const [done] = await library(token);
  assert.ok(done.guest_answered_at);
  assert.equal(done.answered,true);
  assert.equal(done.guest_seen_at,opened.guest_seen_at);
  await assert.rejects(reserve(id,guest),/INVALID_LINK/);
  const secondId = 'v2sent02';
  await game('create',{...create,id:secondId});
  await game('shared',{id:secondId,token});
  const claims = await Promise.all([reserve(id,token),reserve(secondId,token)]);
  assert.equal(claims.filter(x => x.reserved).length,1);
  assert.equal((await reserve(id,token)).reserved,false);
  const passIntent = await prepare(id,{product:'pack',buyer:'9'.repeat(64)});
  assert.equal(passIntent.sku,'pass');
});
