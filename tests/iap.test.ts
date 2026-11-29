// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { IAP } from "@apps-in-toss/web-framework";
import { packs } from "../src/domain";

type Purchase = Parameters<typeof IAP.createOneTimePurchaseOrder>[0];
const sdk = vi.hoisted(() => {
  const supported = <T extends (...args: any[]) => any>(fn: T) =>
    Object.assign(vi.fn(fn), { isSupported: () => true });
  return {
    User: { getAnonymousKey: supported(async () => ({ type: "HASH", hash: "stable-user" })) },
    IAP: {
      getProductItemList: supported(async () => ({ products: [
        { sku: "basic", type: "CONSUMABLE", displayAmount: "₩1,200" },
        { sku: "premium", type: "CONSUMABLE", displayAmount: "₩1,600" },
        { sku: "pass", type: "NON_CONSUMABLE", displayAmount: "₩2,100" },
      ] })),
      createOneTimePurchaseOrder: supported((_args: Purchase) => () => {}),
      getPendingOrders: supported(async (): ReturnType<typeof IAP.getPendingOrders> => ({ orders: [] })),
      completeProductGrant: supported(async (_args: { params: { orderId: string } }) => true),
      getCompletedOrRefundedOrders: supported(async (_args?: { key?: string }): ReturnType<typeof IAP.getCompletedOrRefundedOrders> =>
        ({ orders: [], hasNext: false })),
    },
  };
});
vi.mock("@apps-in-toss/web-framework", () => sdk);

const endpoint = "https://billing.example/iap";
const request = { id: "room0001", token: "guest-token", product: "room" as const, pack: packs[3] };
let owns = false;
let grantOk = true;
let calls: Record<string, any>[] = [];
let rpc: Record<string, any>[] = [];
let purchase: Purchase;
const cleanup = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("VITE_DATA_MODE", "shared");
  vi.stubEnv("VITE_SUPABASE_URL", "https://rooms.example");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public");
  vi.stubEnv("VITE_IAP_MODE", "live");
  vi.stubEnv("VITE_IAP_API_URL", endpoint);
  vi.stubEnv("VITE_IAP_SKU_ROOM_STANDARD", "basic");
  vi.stubEnv("VITE_IAP_SKU_ROOM_PREMIUM", "premium");
  vi.stubEnv("VITE_IAP_SKU_PASS", "pass");
  Object.defineProperty(window, "ReactNativeWebView", { configurable: true, value: {} });
  localStorage.clear();
  sessionStorage.clear();
  owns = false;
  grantOk = true;
  calls = [];
  rpc = [];
  sdk.IAP.createOneTimePurchaseOrder.mockImplementation((args) => {
    purchase = args;
    return cleanup;
  });
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    const body = JSON.parse(init.body);
    let result: unknown = true;
    if (url === endpoint) {
      calls.push(body);
      switch (body.action) {
        case "prepare": result = { intentId: "intent-1", sku: "premium" }; break;
        case "grant": result = { ok: grantOk }; break;
        case "entitlement": result = { hasPass: owns }; break;
        case "applyPass": result = { ok: owns }; break;
        case "cancel":
        case "sync": result = { ok: true }; break;
        default: throw new Error("unexpected API action");
      }
    } else rpc.push(body);
    return { ok: true, json: async () => result };
  }));
});
afterEach(() => {
  Reflect.deleteProperty(window, "ReactNativeWebView");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("native live ignores existing trial passes even with missing billing config", async () => {
  vi.stubEnv("VITE_IAP_SKU_PASS", "");
  localStorage.setItem("secret-five.shared.https://rooms.example.trial-pass.all", "true");
  const store = await import("../src/store");
  expect(store.hasPass()).toBe(false);
  await expect(store.unlockRoom(request.id, request.token, "pack")).rejects.toThrow();
  expect(rpc).toEqual([]);
  expect(sdk.IAP.createOneTimePurchaseOrder).not.toHaveBeenCalled();
});

it("persists the prepared room before checkout and grants only the callback order", async () => {
  const { checkoutIap } = await import("../src/iap");
  const result = checkoutIap(request);
  await vi.waitFor(() => expect(sdk.IAP.createOneTimePurchaseOrder).toHaveBeenCalledOnce());
  expect(calls).toContainEqual({ action: "prepare", anonKey: "stable-user", id: request.id, token: request.token, product: "room" });
  expect(JSON.stringify(localStorage)).toContain("intent-1");
  expect(purchase.options.sku).toBe("premium");
  await expect(checkoutIap(request)).rejects.toThrow();
  expect(await purchase.options.processProductGrant({ orderId: "paid" })).toBe(true);
  expect(calls).toContainEqual({ action: "grant", anonKey: "stable-user", intentId: "intent-1", orderId: "paid" });
  await purchase.onEvent({ type: "success", data: { orderId: "paid" } as never });
  await result;
  expect(cleanup).toHaveBeenCalledOnce();
  expect(JSON.stringify(localStorage)).not.toContain("intent-1");
});

it("recovers the exact failed grant after restart and acknowledges only a verified order", async () => {
  const { checkoutIap } = await import("../src/iap");
  grantOk = false;
  const failed = expect(checkoutIap(request)).rejects.toThrow();
  await vi.waitFor(() => expect(sdk.IAP.createOneTimePurchaseOrder).toHaveBeenCalledOnce());
  expect(await purchase.options.processProductGrant({ orderId: "pending" })).toBe(false);
  await failed;
  expect(cleanup).toHaveBeenCalledOnce();
  vi.resetModules();
  const { restoreIap } = await import("../src/iap");
  const pending = { orders: [{ sku: "premium", orderId: "pending", paymentCompletedDate: new Date().toISOString() }] };
  sdk.IAP.getPendingOrders.mockResolvedValueOnce(pending);
  await expect(restoreIap()).rejects.toThrow();
  expect(sdk.IAP.completeProductGrant).not.toHaveBeenCalled();
  grantOk = true;
  sdk.IAP.getPendingOrders.mockResolvedValueOnce(pending);
  await restoreIap();
  expect(calls.at(-1)?.anonKey).toBe("stable-user");
  expect(calls.filter(x => x.action === "grant").at(-1)).toEqual({
    action: "grant", anonKey: "stable-user", orderId: "pending", intentId: "intent-1",
  });
  expect(sdk.IAP.completeProductGrant).toHaveBeenCalledExactlyOnceWith({ params: { orderId: "pending" } });
  expect(JSON.stringify(localStorage)).not.toContain("intent-1");
});

it("syncs every page of history including refunds before publishing the server entitlement", async () => {
  owns = true;
  const iap = await import("../src/iap");
  await iap.restoreIap();
  expect((await import("../src/store")).hasPass()).toBe(true);
  sdk.IAP.getCompletedOrRefundedOrders
    .mockResolvedValueOnce({ hasNext: true, nextKey: "cursor", orders: [{ orderId: "old", sku: "pass", status: "COMPLETED", date: "" }] })
    .mockResolvedValueOnce({ hasNext: false, orders: [{ orderId: "refund", sku: "pass", status: "REFUNDED", date: "" }] });
  owns = false;
  await iap.restoreIap();
  expect(calls.filter(x => x.action === "sync").map(x => x.orderId)).toEqual(["old", "refund"]);
  expect(calls.at(-1)?.action).toBe("entitlement");
  expect((await import("../src/store")).hasPass()).toBe(false);
});

it("creates a shared room for a pass holder without sending the trial device", async () => {
  owns = true;
  const store = await import("../src/store");
  const id = await store.createRoom(packs[0], packs[0].questions.slice(0,5).map(q=>q.id), Array(5).fill("yes"), "attempt");
  expect(rpc.map(x => x.op)).toEqual(["create"]);
  expect(rpc[0].args).not.toHaveProperty("device");
  expect(calls).toContainEqual({ action: "applyPass", anonKey: "stable-user", id, token: rpc[0].args.host });
  expect(sdk.IAP.createOneTimePurchaseOrder).not.toHaveBeenCalled();
});

it("blocks browser trial checkout against the live database", async () => {
  Reflect.deleteProperty(window, "ReactNativeWebView");
  const store = await import("../src/store");
  await expect(store.unlockRoom(request.id, request.token, "room")).rejects.toThrow("토스 앱");
  expect(rpc).toEqual([]);
  expect(calls).toEqual([]);
});

it("releases a prepared checkout when the native payment sheet reports cancellation", async () => {
  const { checkoutIap } = await import("../src/iap");
  const payment = expect(checkoutIap(request)).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(sdk.IAP.createOneTimePurchaseOrder).toHaveBeenCalledOnce());
  purchase.onError({ code: "USER_CANCELED" });
  await payment;
  expect(calls.at(-1)).toEqual({ action: "cancel", anonKey: "stable-user", intentId: "intent-1" });
  expect(JSON.stringify(localStorage)).not.toContain("intent-1");
});

it("stops before charging when the server prepared a different SKU", async () => {
  const { checkoutIap } = await import("../src/iap");
  await expect(checkoutIap({ ...request, pack: packs[0] })).rejects.toThrow();
  expect(calls.at(-1)?.action).toBe("cancel");
  expect(sdk.IAP.createOneTimePurchaseOrder).not.toHaveBeenCalled();
});
