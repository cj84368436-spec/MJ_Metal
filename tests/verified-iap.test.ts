import { beforeAll, afterAll, it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

// 006의 실결제 RPC를 Docker 없이 확인한다. 서버(supabase/iap/server.mjs)가
// 넘기는 인자 모양 그대로 prepare → grant → 환불까지 돌린다.
const db = new PGlite();
const token = "a".repeat(43);
const guest = "b".repeat(43);
const buyer = "a".repeat(64);
const skus = { standard: "std", premium: "prem", pass: "pass" };
/** 콘솔 확정 판매가: 팩1~3 1,100원, 팩4 1,496원, 전 팩 패스 1,892원. */
const prices = { std: 1100, prem: 1496, pass: 1892 };

async function rpc(op: string, args: object, role = "service_role") {
  await db.exec("set role " + role);
  try {
    const { rows } = await db.query<{ v: any }>(
      "select public.secret_five_iap($1,$2::jsonb) as v",
      [op, JSON.stringify({ buyer, ...args })],
    );
    return rows[0].v;
  } catch (error) {
    return { error: (error as Error).message };
  }
}
async function game(op: string, args: object) {
  await db.exec("set role anon");
  const { rows } = await db.query<{ v: any }>(
    "select public.secret_five($1,$2::jsonb) as v",
    [op, JSON.stringify(args)],
  );
  return rows[0].v;
}
async function rows(sql: string) {
  await db.exec("reset role");
  return (await db.query(sql)).rows as Record<string, any>[];
}
async function room(id: string, pack: string) {
  const ids = [1, 2, 3, 4, 5].map((n) => `p${pack.at(-1)}-0${n}`);
  await game("create", { id, pack, host: token, guest, ids, answers: Array(5).fill("yes") });
  await game("answer", { id, token: guest, answers: Array(5).fill("yes") });
}

beforeAll(async () => {
  await db.exec("create role anon; create role authenticated; create role service_role;");
  for (const file of readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + file, "utf8"));
  // 실제 결제 서버는 test_purchases가 true면 준비를 거부하므로 출시 상태로 둔다.
  await db.exec("update secret_five_private.settings set test_purchases=false");
  await room("iaproom1", "pack4");
  await room("iaproom2", "pack2");
}, 30000);
afterAll(() => db.close());

it("팩4 결제는 standard SKU와 1,100원으로 기록하고 방을 두 좌석 모두 연다", async () => {
  const intent = await rpc("prepare", { id: "iaproom1", token, product: "room", skus, prices });
  expect(intent.sku).toBe("std");
  const receipt = {
    orderId: "order-room-1", sku: "std", product: "room",
    status: "PAYMENT_COMPLETED", paidAt: new Date().toISOString(),
  };
  expect(await rpc("grant", { intentId: intent.intentId, ...receipt })).toEqual({ ok: true });
  const state = await game("state", { id: "iaproom1", token });
  expect(state.unlocked).toBe(true);
  expect(state.opened).toHaveLength(5);
  expect((await game("state", { id: "iaproom1", token: guest })).opened).toEqual(state.opened);
  expect(await rows(
    "select pack, room_krw, pack_krw from secret_five_private.daily_metrics where pack='pack4'",
  )).toEqual([{ pack: "pack4", room_krw: 1100, pack_krw: 0 }]);
});

it("같은 주문을 다시 지급해도 집계가 두 번 늘지 않는다", async () => {
  const receipt = {
    orderId: "order-room-1", sku: "std", product: "room",
    status: "PAYMENT_COMPLETED", paidAt: new Date().toISOString(),
  };
  expect(await rpc("grant", receipt)).toEqual({ ok: true });
  expect(await rows(
    "select sum(room_krw) as room_krw from secret_five_private.daily_metrics",
  )).toEqual([{ room_krw: "1100" }]);
});

it("패스는 pass SKU로 주문하고, 이력 동기화로 지급한 뒤 방에 적용하고 환불로 회수한다", async () => {
  const intent = await rpc("prepare", { id: "iaproom2", token, product: "pack", skus, prices });
  expect(intent.sku).toBe("pass");
  const receipt = {
    orderId: "order-pass-1", sku: "pass", product: "pack",
    status: "PURCHASED", paidAt: new Date().toISOString(),
  };
  // 이미 구매 완료로 확정된 주문은 새 의도에 묶지 않는다(중복 지급 방지).
  expect(await rpc("grant", { intentId: intent.intentId, ...receipt }))
    .toEqual({ error: "UNBOUND_ORDER" });
  // 복원 경로(이력 동기화)로는 지급되고, 그 방에 적용할 수 있다.
  expect(await rpc("sync", receipt)).toEqual({ ok: true });
  expect(await rpc("passes", {})).toEqual(["order-pass-1"]);
  expect(await rpc("applyPass", { id: "iaproom2", token, orderId: "order-pass-1" }))
    .toEqual({ ok: true });
  expect((await game("state", { id: "iaproom2", token })).unlocked).toBe(true);
  // 환불되면 패스가 회수되고 그 패스로만 열린 방은 다시 잠긴다.
  expect(await rpc("sync", { ...receipt, status: "REFUNDED" })).toEqual({ ok: true });
  expect(await rpc("passes", {})).toEqual([]);
  expect((await game("state", { id: "iaproom2", token })).unlocked).toBe(false);
  expect((await game("state", { id: "iaproom1", token })).unlocked).toBe(true);
});

it("단건 결제를 환불하면 그 방만 다시 잠긴다", async () => {
  const receipt = {
    orderId: "order-room-1", sku: "std", product: "room",
    status: "PAYMENT_COMPLETED", paidAt: new Date().toISOString(),
  };
  expect(await rpc("sync", { ...receipt, status: "REFUNDED" })).toEqual({ ok: true });
  const state = await game("state", { id: "iaproom1", token });
  expect(state.unlocked).toBe(false);
  expect(state.opened).toHaveLength(1);
  expect(await rpc("grant", receipt)).toEqual({ error: "REFUNDED" });
});
