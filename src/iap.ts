import { IAP, User } from "@apps-in-toss/web-framework";
import type { Pack, Product } from "./domain";

const env = import.meta.env;
export const billingConfigured = env.VITE_IAP_MODE === "live";
export const liveIap = billingConfigured &&
  typeof window !== "undefined" && "ReactNativeWebView" in window;
const api = env.VITE_IAP_API_URL?.trim();
const skus = {
  standard: env.VITE_IAP_SKU_ROOM_STANDARD?.trim(),
  premium: env.VITE_IAP_SKU_ROOM_PREMIUM?.trim(),
  pass: env.VITE_IAP_SKU_PASS?.trim(),
};
const unavailable = () => new Error("결제를 이용할 수 없어요. 구매 내역 복원을 다시 시도해주세요.");
const unverified = () => new Error("구매를 확인하지 못했어요. 구매 내역 복원을 다시 시도해주세요.");
const cancelled = () => new DOMException("결제를 취소했어요.", "AbortError");

type Seat = { id: string; token: string; product: Product };
type Intent = { intentId: string; sku: string; orderId?: string };
type BillingBody = Partial<Seat> & { orderId?: string; intentId?: string };
type Action = "prepare" | "cancel" | "grant" | "entitlement" | "sync" | "applyPass";
type State = { prices: Record<string, string>; hasPass: boolean; ready: boolean };
const empty: State = { prices: {}, hasPass: false, ready: false };
let state = empty;
let account: string | undefined;
let restoring: Promise<void> | undefined;
let purchasing = false;
const listeners = new Set<() => void>();
export const iapSnapshot = () => state;
export function subscribeIap(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(update: Partial<State>) {
  state = { ...state, ...update };
  listeners.forEach(listener => listener());
}
export function roomSku(pack: Pack): string {
  return (pack.id === "pack4" ? skus.premium : skus.standard) ?? "";
}
export const passSku = skus.pass ?? "";

export function requireIapConfig() {
  if (!liveIap || !api || !/^https:\/\//i.test(api) ||
      !Object.values(skus).every(Boolean) || new Set(Object.values(skus)).size !== 3 ||
      env.VITE_DATA_MODE === "mock" || !env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY)
    throw unavailable();
}
async function identity() {
  requireIapConfig();
  if (!User.getAnonymousKey.isSupported()) throw unavailable();
  const key = await User.getAnonymousKey();
  if (key?.type !== "HASH" || !key.hash?.trim()) throw unavailable();
  if (account !== key.hash) {
    account = key.hash;
    publish(empty);
  }
  return key.hash;
}
async function post(action: Action, anonKey: string, body: BillingBody = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(api!, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, anonKey, ...body }),
      signal: controller.signal,
      redirect: "error",
    });
    const result = await response.json();
    if (!response.ok || !result || result.ok === false) {
      const code = result?.error;
      const message = code === "INTENT_CONFLICT"
        ? new Error("진행 중인 결제가 있어요. 구매 내역을 복원한 뒤 다시 시도해주세요.")
        : unverified();
      throw Object.assign(message, { code });
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}
async function grant(key: string, body: BillingBody) {
  if ((await post("grant", key, body)).ok !== true) throw unverified();
}
async function entitled(key: string) {
  const { hasPass } = await post("entitlement", key);
  if (typeof hasPass !== "boolean" || key !== account) throw unverified();
  publish({ hasPass });
  return hasPass;
}
async function applyPass(key: string, id: string, token: string) {
  if ((await post("applyPass", key, { id, token })).ok !== true)
    throw unverified();
}
export async function applyNewRoomPass(id: string, token: string) {
  const key = await identity();
  if (await entitled(key)) await applyPass(key, id, token);
}

// Separate keys keep updates to different orders independent. Old preview
// data and the journals of other users/environments are never entitlement.
function prefix(key: string) {
  return "secret-five.iap.v1." + encodeURIComponent(api!) + "." + encodeURIComponent(key) + "/";
}
function save(key: string, intent: Intent) {
  localStorage.setItem(prefix(key) + intent.intentId, JSON.stringify(intent));
}
function forget(key: string, intent: Intent) {
  localStorage.removeItem(prefix(key) + intent.intentId);
}
function journal(key: string): Intent[] {
  const scope = prefix(key);
  return Object.keys(localStorage).filter(k => k.startsWith(scope)).map(k => {
    const intent = JSON.parse(localStorage.getItem(k)!);
    if (!intent?.sku || !intent.intentId ||
        scope + intent.intentId !== k) throw unverified();
    return intent;
  });
}
function grantBody(intent: Intent, orderId: string) {
  return { intentId: intent.intentId, orderId };
}

async function recoverPending(key: string) {
  const { orders } = await IAP.getPendingOrders();
  const intents = journal(key);
  let failed = false;
  for (const order of orders) {
    if (!Object.values(skus).includes(order.sku)) continue;
    try {
      const intent = intents.find(i => i.orderId === order.orderId && i.sku === order.sku);
      // With no local intent (e.g. reinstall), only the server can correlate it.
      await grant(key, intent ? grantBody(intent, order.orderId) : { orderId: order.orderId });
      if (await IAP.completeProductGrant({ params: { orderId: order.orderId } }) !== true)
        throw unverified();
      if (intent) forget(key, intent);
    } catch {
      failed = true;
    }
  }
  if (failed) throw unverified();
}
async function syncHistory(key: string) {
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let failed = false;
  do {
    const page = await IAP.getCompletedOrRefundedOrders(cursor ? { key: cursor } : undefined);
    for (const { orderId, sku } of page.orders) {
      if (!Object.values(skus).includes(sku)) continue;
      try {
        await post("sync", key, { orderId });
        const intent = journal(key).find(i => i.orderId === orderId);
        if (intent) forget(key, intent);
      } catch {
        failed = true;
      }
    }
    if (!page.hasNext) break;
    if (!page.nextKey || cursors.has(page.nextKey)) throw unverified();
    cursor = page.nextKey;
    cursors.add(cursor);
  } while (true);
  if (failed) throw unverified();
}
async function loadCatalog() {
  const { products } = await IAP.getProductItemList();
  const prices: Record<string, string> = {};
  for (const item of products) {
    if (Object.values(skus).includes(item.sku) &&
        item.type === (item.sku === passSku ? "NON_CONSUMABLE" : "CONSUMABLE") && item.displayAmount?.trim())
      prices[item.sku] = item.displayAmount;
  }
  publish({ prices });
}
async function restore() {
  publish(empty);
  const key = await identity();
  await loadCatalog();
  let pendingFailed = false;
  try { await recoverPending(key); } catch { pendingFailed = true; }
  await syncHistory(key);
  if (pendingFailed) throw unverified();
  await entitled(key);
  if (!IAP.createOneTimePurchaseOrder.isSupported() || !IAP.completeProductGrant.isSupported())
    throw unavailable();
  publish({ ready: true });
}
export function restoreIap() {
  if (!liveIap) return Promise.resolve();
  if (!restoring) restoring = restore().finally(() => { restoring = undefined; });
  return restoring;
}

function openOrder(key: string, intent: Intent, signal?: AbortSignal) {
  let release: (() => void) | undefined;
  let abort: () => void;
  let timer: ReturnType<typeof setTimeout>;
  let finished = false;
  let verified: string | undefined;
  return new Promise<void>((resolve, reject) => {
    const fail = (error: unknown) => {
      finished = true;
      reject(error);
    };
    abort = () => fail(cancelled());
    timer = setTimeout(() => fail(unverified()), 5 * 60_000);
    signal?.addEventListener("abort", abort, { once: true });
    signal?.throwIfAborted();
    release = IAP.createOneTimePurchaseOrder({
      options: {
        sku: intent.sku,
        processProductGrant: async ({ orderId }) => {
          if (finished || !orderId || (intent.orderId && intent.orderId !== orderId)) return false;
          try {
            intent.orderId = orderId;
            save(key, intent);
            await grant(key, grantBody(intent, orderId));
            verified = orderId;
            return true;
          } catch {
            fail(unverified());
            return false;
          }
        },
      },
      onEvent: event => {
        if (finished) return;
        if (event.type !== "success" || !verified || verified !== event.data.orderId) {
          fail(unverified());
          return;
        }
        finished = true;
        try {
          forget(key, intent);
          resolve();
        } catch (error) {
          reject(error);
        }
      },
      onError: error => {
        if (finished) return;
        const e = error as { code?: string; message?: string } | null;
        if ([e?.code, e?.message, error].includes("USER_CANCELED") && !intent.orderId) {
          finished = true;
          void post("cancel", key, { intentId: intent.intentId }).then(() => {
            forget(key, intent);
            fail(cancelled());
          }).catch(() => fail(unverified()));
        } else fail(unverified());
      },
    });
  }).finally(() => {
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    release?.();
  });
}
export async function checkoutIap({
  id, token, product, pack, applyOnly = false, signal,
}: Seat & { pack: Pack; applyOnly?: boolean; signal?: AbortSignal }) {
  if (purchasing) throw new Error("이미 결제를 확인하고 있어요.");
  purchasing = true;
  try {
    const key = await identity();
    if (!state.ready) await restoreIap();
    if (account !== key) throw unavailable();
    const held = await entitled(key);
    signal?.throwIfAborted();
    if (held) return await applyPass(key, id, token);
    if (applyOnly) throw unverified();
    const sku = product === "pack" ? passSku : roomSku(pack);
    if (!state.prices[sku]) throw unavailable();
    const seat = { id, token, product };
    const { intentId, sku: verifiedSku } = await post("prepare", key, seat);
    if (typeof intentId !== "string" || !intentId.trim()) throw unverified();
    if (verifiedSku !== sku || signal?.aborted) {
      await post("cancel", key, { intentId });
      if (signal?.aborted) throw cancelled();
      throw unverified();
    }
    const intent: Intent = { intentId, sku };
    try {
      save(key, intent);
    } catch {
      await post("cancel", key, { intentId });
      throw unavailable();
    }
    await openOrder(key, intent, signal).catch(error => {
      if (error?.name !== "AbortError" || intent.orderId) publish({ ready: false });
      throw error;
    });
    if (product === "pack") {
      // Grant is committed. An offline entitlement refresh must not offer a second charge.
      try { await entitled(key); } catch { publish({ ready: false }); }
    }
  } finally {
    purchasing = false;
  }
}

export function startIap() {
  if (!liveIap) return () => {};
  const refresh = () => {
    if (!document.hidden && !purchasing) void restoreIap().catch(() => {});
  };
  refresh();
  window.addEventListener("online", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    window.removeEventListener("online", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}
