import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Agent, request } from 'node:https';
import { pathToFileURL } from 'node:url';

const orderStatusUrl = 'https://apps-in-toss-api.toss.im/api-partner/v1/apps-in-toss/order/get-order-status';
const fields = new Map([
  ['prepare', ['id', 'token', 'product']],
  ['grant', ['orderId']],
  ['cancel', ['intentId']],
  ['applyPass', ['id', 'token']],
  ['entitlement', []],
  ['sync', ['orderId']],
]);

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function checkInput(input) {
  const required = fields.get(input?.action);
  if (!required || !opaque(input.anonKey) ||
      Object.keys(input).some(key => !['action', 'anonKey', ...required].includes(key) && !(input.action === 'grant' && key === 'intentId')) ||
      required.some(key => typeof input[key] !== 'string')) {
    throw new ApiError(400, 'INVALID_INPUT');
  }
  if (('intentId' in input && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(input.intentId)) ||
      ('id' in input && !/^[a-z0-9]{8}$/.test(input.id)) ||
      ('token' in input && !/^[A-Za-z0-9_-]{43}$/.test(input.token)) ||
      ('product' in input && !['room', 'pack'].includes(input.product)) ||
      ('orderId' in input && !opaque(input.orderId))) {
    throw new ApiError(400, 'INVALID_INPUT');
  }
}

// Both identifiers are opaque strings. The buyer key must survive transport
// in an HTTP header without trimming or normalization.
function opaque(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[^!-~]/.test(value);
}

function verifiedReceipt(envelope, orderId, skus) {
  if (envelope?.resultType !== 'SUCCESS') throw new ApiError(503, 'VERIFICATION_UNAVAILABLE');
  const receipt = envelope.success;
  if (receipt?.orderId !== orderId) throw new ApiError(502, 'INVALID_RECEIPT');
  if (['ERROR', 'ORDER_IN_PROGRESS'].includes(receipt.status)) throw new ApiError(503, 'ORDER_PENDING');
  if (receipt.purchaserMatched !== true) throw new ApiError(403, 'PURCHASER_MISMATCH');
  if (![skus.standard, skus.premium, skus.pass].includes(receipt.sku)) throw new ApiError(409, 'SKU_MISMATCH');
  if (!['PAYMENT_COMPLETED', 'PURCHASED', 'REFUNDED'].includes(receipt.status)) {
    throw new ApiError(409, 'ORDER_NOT_PAID');
  }
  const paidAt = receipt.statusDeterminedAt;
  // Only the payment state's timestamp denotes payment. Preserve fractional
  // precision and time zone for the PostgreSQL comparison.
  if (receipt.status === 'PAYMENT_COMPLETED' &&
      (typeof paidAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(paidAt) ||
       !Number.isFinite(Date.parse(paidAt)))) {
    throw new ApiError(502, 'INVALID_PAYMENT_TIME');
  }
  return {orderId, sku: receipt.sku, product: receipt.sku === skus.pass ? 'pack' : 'room',
    status: receipt.status, paidAt};
}

async function handle(input, { skus, prices, rpc, getOrder }) {
  checkInput(input);
  const { action, anonKey, orderId, id, token, product } = input;
  const buyer = createHash('sha256').update(anonKey).digest('hex');
  const verify = async oid => verifiedReceipt(await getOrder(anonKey, oid), oid, skus);
  if (action === 'prepare') return rpc(action, { buyer, id, token, product, skus, prices });
  if (action === 'cancel') return rpc(action, { buyer, intentId: input.intentId });
  if (action === 'grant' || action === 'sync') {
    const result = await rpc(action, { buyer, intentId: input.intentId, ...await verify(orderId) });
    if (result?.error === 'REFUNDED') throw new ApiError(409, 'REFUNDED');
    return result;
  }
  // Recheck the ledger's candidate order with the provider on every use.
  // A client that omits its refund history cannot continue to spend the pass.
  for (const candidate of await rpc('passes', { buyer })) {
    const receipt = await verify(candidate);
    if (receipt.product !== 'pack') throw new ApiError(409, 'SKU_MISMATCH');
    await rpc('sync', { buyer, ...receipt });
    if (receipt.status === 'REFUNDED') continue;
    if (action === 'applyPass') return rpc(action, { buyer, id, token, orderId: candidate });
    // A verified refund may have committed while the network lookup ran.
    if ((await rpc('passes', { buyer })).includes(candidate)) return { hasPass: true };
  }
  if (action === 'applyPass') throw new ApiError(403, 'PASS_REQUIRED');
  return { hasPass: false };
}

async function readJson(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new ApiError(413, 'BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createIapServer(deps) {
  return createServer({ requestTimeout: 15_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Content-Type', 'application/json');
    try {
      if (req.url !== '/iap') throw new ApiError(404, 'NOT_FOUND');
      if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
      if (req.method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED');
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
        throw new ApiError(415, 'JSON_REQUIRED');
      }
      let input;
      try { input = await readJson(req, 4096); }
      catch (e) { throw e instanceof ApiError ? e : new ApiError(400, 'INVALID_INPUT'); }
      res.end(JSON.stringify(await handle(input, deps)));
    } catch (e) {
      const known = e instanceof ApiError;
      res.writeHead(known ? e.status : 503).end(JSON.stringify({error: known ? e.message : 'SERVICE_UNAVAILABLE'}));
    }
  });
}

export function tossClient(agent, url = orderStatusUrl) {
  return (anonKey, orderId) => new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', agent, signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', 'x-anon-key': anonKey } }, async res => {
      try {
        if (res.statusCode !== 200) {
          res.resume();
          throw new Error('upstream HTTP failure');
        }
        resolve(await readJson(res, 64 * 1024));
      } catch { reject(new ApiError(503, 'VERIFICATION_UNAVAILABLE')); }
    });
    req.on('error', () => reject(new ApiError(503, 'VERIFICATION_UNAVAILABLE')));
    req.end(JSON.stringify({orderId}));
  });
}

const databaseErrors = new Map([
  ['INVALID_LINK', 403], ['EXPIRED', 410], ['NO_RESULT', 409], ['NO_LOCKED_MATCHES', 409],
  ['ALREADY_UNLOCKED', 409], ['PASS_ALREADY_OWNED', 409], ['INTENT_CONFLICT', 409],
  ['UNBOUND_ORDER', 409], ['ORDER_CONFLICT', 409], ['REFUNDED', 409], ['INVALID_PAYMENT_TIME', 409],
  ['PASS_REQUIRED', 403],
]);
export function supabaseRpc(baseUrl, key) {
  const url = new URL('/rest/v1/rpc/secret_five_iap', baseUrl);
  if (url.protocol !== 'https:') throw new Error('SUPABASE_URL requires HTTPS');
  return async (op, args) => {
    const res = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({op, args}) });
    const body = await res.json();
    if (res.ok) return body;
    if (body.code === 'P0001' && databaseErrors.has(body.message)) {
      throw new ApiError(databaseErrors.get(body.message), body.message);
    }
    throw new ApiError(503, 'DATABASE_UNAVAILABLE');
  };
}

export function configuredService(env) {
  const required = name => {
    if (!env[name]?.trim()) throw new Error('Missing ' + name);
    return env[name];
  };
  const skus = { standard: required('SKU_ROOM_STANDARD'), premium: required('SKU_ROOM_PREMIUM'),
    pass: required('SKU_PASS') };
  if (new Set(Object.values(skus)).size !== 3) throw new Error('The three SKUs must be distinct');
  const prices = {};
  for (const [sku, name] of [[skus.standard, 'PRICE_ROOM_STANDARD_KRW'], [skus.premium, 'PRICE_ROOM_PREMIUM_KRW'], [skus.pass, 'PRICE_PASS_KRW']]) {
    const value = Number(required(name));
    if (!Number.isSafeInteger(value) || value <= 0 || value > 2147483647) throw new Error('Invalid ' + name);
    prices[sku] = value;
  }
  const agent = new Agent({ cert: readFileSync(required('TOSS_MTLS_CERT_FILE')),
    key: readFileSync(required('TOSS_MTLS_KEY_FILE')), minVersion: 'TLSv1.2', rejectUnauthorized: true,
    keepAlive: true, maxSockets: 32 });
  return createIapServer({ skus, prices, getOrder: tossClient(agent),
    rpc: supabaseRpc(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY')) });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  configuredService(process.env).listen(Number(process.env.PORT || 3000));
}
