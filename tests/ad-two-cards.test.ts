// 007~010 스키마에서 두 장이 통한 방의 보상형 광고 동작을 실제 SQL로 확인한다.
// (tests/shared.test.ts는 001~005 업그레이드 경로 전용이라 v2 광고 규칙을 보지 않는다.)
import { beforeAll, afterAll, it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const migrations = [
  "001_rooms",
  "002_result_unlock",
  "003_pack_pass_metrics",
  "004_rewarded_ad",
  "005_preview_two_and_pass",
  "006_verified_iap",
  "007_v2_rooms",
  "008_share_mission",
  "009_share_daily_cap",
  "010_ad_second_card",
];
const db = new PGlite();
beforeAll(async () => {
  await db.exec("create role anon; create role authenticated; create role service_role;");
  for (const name of migrations)
    await db.exec(readFileSync(`supabase/migrations/${name}.sql`, "utf8"));
  await db.exec("set role anon");
}, 60000);
afterAll(() => db.close());

const token = (c: string) => c.repeat(43);
const ids = ["p2-01", "p2-02", "p2-03", "p2-04", "p2-05"];
async function call(op: string, args: object) {
  const { rows } = await db.query<{ value: any }>(
    "select public.secret_five($1,$2::jsonb) as value",
    [op, JSON.stringify(args)],
  );
  return rows[0].value;
}
async function callAd(op: string, args: object) {
  const { rows } = await db.query<{ value: any }>(
    "select public.secret_five_ad($1,$2::jsonb) as value",
    [op, JSON.stringify(args)],
  );
  return rows[0].value;
}
async function twoMatchedRoom(id: string, guest: string[]) {
  const room = {
    id,
    host: token("H"),
    guest: token("G"),
    pack: "pack2",
    ids,
    answers: ["yes", "yes", "yes", "yes", "yes"],
  };
  await call("create", room);
  await call("answer", { id, token: room.guest, answers: guest });
  return { id, host: room.host, guest: room.guest };
}

it("두 장이 통한 방은 광고로 두 번째 카드를 연다", async () => {
  const room = await twoMatchedRoom("ad2cards", ["yes", "yes", "no", "no", "no"]);
  const state = await call("state", { id: room.id, token: room.guest });
  expect(state.matched).toBe(2);
  expect(state.opened).toEqual([ids[0]]);
  expect(await callAd("ad_state", { id: room.id, token: room.guest })).toEqual({
    bonus: false,
    card: null,
  });
  expect(await callAd("ad_reward", { id: room.id, token: room.guest })).toEqual({
    bonus: true,
    card: ids[1],
  });
  // 방마다 한 번 — 다시 불러도 같은 카드만 알려 준다.
  expect(await callAd("ad_state", { id: room.id, token: room.host })).toEqual({
    bonus: true,
    card: ids[1],
  });
  expect(await callAd("ad_reward", { id: room.id, token: room.host })).toEqual({
    bonus: true,
    card: ids[1],
  });
});

it("한 장만 통한 방에는 광고로 열 카드가 없다", async () => {
  const room = await twoMatchedRoom("ad1card2", ["yes", "no", "no", "no", "no"]);
  await expect(
    callAd("ad_reward", { id: room.id, token: room.guest }),
  ).rejects.toThrow(/NO_LOCKED_MATCHES/);
  expect(await callAd("ad_state", { id: room.id, token: room.guest })).toEqual({
    bonus: false,
    card: null,
  });
});
