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
const prepare = (id, extra = {}) => rpc('prepare', { id, token, product: 'room', skus, prices:{ std:1100, prem:1496, pass:1903 }, ...extra });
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
  assert.equal((await state(id)).opened.length, 2);
});

test('HTTP checkout grants a premium room and verifies a restored pass before applying it', async () => {
  const { createIapServer } = await import('../../supabase/iap/server.mjs');
  const receipts = new Map();
  const owner = 'another-buyer';
  const server = createIapServer({
    skus, prices:{std:1100,prem:1496,pass:1903}, rpc,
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
    assert.equal(first.sku,'prem');
    assert.equal((await send('cancel',{intentId:first.intentId}))[0],200);
    const [,second]=await send('prepare',{id,token,product:'room'});
    assert.notEqual(second.intentId,first.intentId);
    receipts.set('premium-order',{sku:'prem',status:'PAYMENT_COMPLETED',statusDeterminedAt:new Date().toISOString()});
    assert.ok((await send('grant',{intentId:first.intentId,orderId:'premium-order'}))[0] >= 400);
    assert.deepEqual(await send('grant',{intentId:second.intentId,orderId:'premium-order'}),[200,{ok:true}]);
    assert.equal((await state(id)).unlocked,true);
    assert.equal(await sql("select sum(room_krw) from secret_five_private.daily_metrics where pack='pack4'"),'1496');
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

test('expired preparations release their buyer and an ad can remove the last payable card', async () => {
  await room('iaproom5');
  const purchaser = 'c'.repeat(64);
  const old = await prepare('iaproom5', {buyer:purchaser});
  await sql("update secret_five_private.iap_intents set ends_at=clock_timestamp() where id='" + old.intentId + "'");
  await room('iaproom6','pack2');
  assert.equal((await prepare('iaproom6',{buyer:purchaser})).sku,'std');
  const id='iaproom7';
  await room(id,'pack2',['yes','yes','yes','maybe','no']);
  await sql("select public.secret_five_ad('ad_reward'," + literal({id,token}) + ')','anon');
  await assert.rejects(prepare(id),/NO_LOCKED_MATCHES/);
});
