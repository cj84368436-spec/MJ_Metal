import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';

let server, url;
let receipt, calls;
const orderId = 'receipt-31', anonKey = 'anonymous-buyer';
const skus = { standard: 'std', premium: 'prem', pass: 'pass' };
const paid = { orderId, purchaserMatched: true, sku: 'std', reason: 'paid',
  status: 'PAYMENT_COMPLETED', statusDeterminedAt: '2026-11-29T00:12:34.567+09:00' };
before(async () => {
  const { createIapServer } = await import('../../supabase/iap/server.mjs');
  server = createIapServer({
    skus,
    getOrder: async (key, id) => {
      assert.equal(key, anonKey);
      assert.equal(id, orderId);
      return receipt;
    },
    rpc: async (op, args) => {
      calls.push({op,args});
      if (op === 'passes') return [orderId];
      return {ok:true};
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port + '/iap';
});
after(() => server?.close());
async function api(action, body = {}) {
  const res = await fetch(url, {method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({action,anonKey,...body})});
  return [res.status, await res.json()];
}
test('only matched official paid receipts can reach the grant RPC', async () => {
  for (const change of [{purchaserMatched:false},{purchaserMatched:'true'},{purchaserMatched:undefined},
    {orderId:'other'},{sku:'unconfigured'},{status:'ORDER_IN_PROGRESS'},{status:'ERROR'},
    {statusDeterminedAt:'bad-date'},{statusDeterminedAt:undefined}]) {
    calls = [];
    receipt = {resultType:'SUCCESS', success:{ ...paid, ...change }};
    assert.ok((await api('grant',{orderId}))[0] >= 400);
    assert.deepEqual(calls,[]);
  }
  for (const resultType of ['FAIL','INTERNAL_ERROR']) {
    calls = [];
    receipt = {resultType,success:paid,error:{errorCode:'4095'}};
    assert.ok((await api('grant',{orderId}))[0] >= 400);
    assert.deepEqual(calls,[]);
  }
  calls = [];
  receipt = { resultType:'SUCCESS',success:paid };
  assert.deepEqual(await api('grant',{orderId}), [200,{ok:true}]);
  assert.equal(calls[0].args.paidAt,paid.statusDeterminedAt);
  assert.equal(calls[0].args.product,'room');
  assert.match(calls[0].args.buyer,/^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(calls).includes(anonKey));
});
test('pass use rechecks the recorded order with Toss', async () => {
  calls = [];
  receipt = {resultType:'SUCCESS',success:{...paid,sku:'pass',status:'REFUNDED'}};
  assert.deepEqual(await api('entitlement'), [200,{hasPass:false}]);
  assert.ok((await api('applyPass',{id:'room0001',token:'t'.repeat(43)}))[0] >= 400);
  assert.ok(calls.some(c => c.op==='sync' && c.args.status==='REFUNDED'));
  assert.ok(!calls.some(c => c.op==='applyPass'));
  calls = [];
  receipt.success.status = 'PURCHASED';
  assert.deepEqual(await api('entitlement'), [200,{hasPass:true}]);
  assert.deepEqual(await api('applyPass',{id:'room0001',token:'t'.repeat(43)}), [200,{ok:true}]);
  assert.equal(calls.at(-1).args.orderId,orderId);
});
test('clients cannot pass verified fields or select the internal pass RPC', async () => {
  calls = [];
  for (const [op,args] of [['passes',{}],['grant',{orderId,status:'PURCHASED'}],
    ['prepare',{id:'room0001',token:'t'.repeat(43),product:'gold'}],['sync',{orderId,anonKey:'x\ny'}]]) {
    assert.equal((await api(op,args))[0],400);
  }
  assert.deepEqual(calls,[]);
});
