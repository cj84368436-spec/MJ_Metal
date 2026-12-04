// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Results } from "../src/Results";
import { Purchase } from "../src/Setup";
import { matchCards, packs } from "../src/domain";

const billing = vi.hoisted(() => ({ liveIap: true, billingConfigured: true, restoreIap: vi.fn() }));
const offer = vi.hoisted(() => ({ ownsPass: false, canBuyRoom: true, canBuyPass: true,
  roomLabel: "1,100원", passLabel: "1,892원" }));
vi.mock("../src/iap", () => billing);
vi.mock("../src/iapUi", async importOriginal => ({
  ...await importOriginal<typeof import("../src/iapUi")>(), useIapOffer: () => offer,
}));

const pack = packs[0];
let root: ReturnType<typeof createRoot>;
let view: HTMLElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("matchMedia", () => ({matches: true}));
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  offer.canBuyRoom = offer.canBuyPass = true;
  view = document.createElement("div");
  root = createRoot(view);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it.each([0, 1, 2, 3, 4, 5])("shows only the disclosed cards and eligible offers at %i matches", async hits => {
  const result = matchCards(pack.questions.slice(0,5),Array(5).fill("yes"),
    Array.from({length:5},(_,i)=>i<hits?"yes":"maybe"), false);
  await act(async () => root.render(<Results pack={pack} result={result} unlocked={false}
    ad="available" onNext={vi.fn()} onAdReward={vi.fn()} onPass={vi.fn()} again={vi.fn()} home={vi.fn()} />));
  expect(view.querySelectorAll(".room-open-card")).toHaveLength(Math.min(hits,1));
  expect(view.querySelector(".room-percent")?.textContent).toBe(hits <= 2 ? undefined : hits*20+"%");
  expect(view.querySelectorAll(".secret-back")).toHaveLength(hits > 0 && hits <= 2 ? 5-hits : 0);
  expect(view.querySelector(".room-reward") !== null).toBe(hits > 2);
  expect(!!view.querySelector(".room-next")).toBe(hits > 0);
  const resultCta = view.querySelector(".room-paywall button.cta");
  expect(resultCta?.textContent).toBe(hits > 1 ? `이 방의 카드 ${hits-1}장 열기 · ${offer.roomLabel}` : undefined);
  if (hits > 0) {
    const card = view.querySelector(".room-open-card")!;
    expect(card.compareDocumentPosition(view.querySelector(".room-save")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(view.querySelector(".room-paywall .ghost")?.textContent).toBe(hits > 1 ? "전 팩 자유이용 패스 · " + offer.passLabel : undefined);
  if (hits > 1) {
    const preview = view.querySelector(".room-open-card")!;
    expect(preview.compareDocumentPosition(resultCta!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});

it("keeps every paid CTA away when no card matched", async () => {
  const result = matchCards(pack.questions.slice(0,5), Array(5).fill("yes"),
    Array(5).fill("maybe"), false);
  await act(async () => root.render(<Results pack={pack} result={result} unlocked={false}
    ad="available" onNext={vi.fn()} onAdReward={vi.fn()} onPass={vi.fn()} again={vi.fn()} home={vi.fn()} />));
  expect(view.querySelector(".pass-offer")).toBeNull();
  expect(view.querySelector(".room-paywall")).toBeNull();
  expect(view.querySelector(".room-next")).toBeNull();
  expect(view.querySelector(".room-percent")).toBeNull();
  expect(view.querySelector(".room-save")).toBeNull();
  expect(view.querySelector("h2")?.textContent).toBe("이번 다섯 장에서 함께 열린 카드가 없어요");
});

it("opens with the room selected and lets the buyer retry a missing catalogue", async () => {
  offer.canBuyRoom = offer.canBuyPass = false;
  billing.restoreIap.mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<Purchase pack={pack} remaining={2} cancel={vi.fn()} confirm={vi.fn()} />));
  expect(view.querySelector<HTMLInputElement>("input:checked")?.value).toBe("room");
  expect(view.querySelector("button.cta")?.textContent).toBe("가격 확인 필요");
  const retry = [...view.querySelectorAll("button")].find(b => b.textContent === "가격 다시 불러오기");
  expect(retry?.disabled).toBe(false);
  await act(async () => retry!.click());
  expect(billing.restoreIap).toHaveBeenCalledOnce();
  expect(view.querySelector('[role="status"]')?.textContent).toContain("다시 시도해주세요");
});

it("keeps the room and pass prices supplied by the catalogue on their respective buttons", async () => {
  const result = matchCards(pack.questions.slice(0, 5), Array(5).fill("yes"), Array(5).fill("yes"), false);
  const saved = { ...offer };
  Object.assign(offer, { roomLabel: "₩1,100", passLabel: "₩1,892", canBuyRoom: false });
  try {
    await act(async () => root.render(<Results pack={pack} result={result} unlocked={false}
      onUnlock={vi.fn()} onPass={vi.fn()} again={vi.fn()} home={vi.fn()} />));
    const room = view.querySelector<HTMLButtonElement>(".room-paywall .cta")!;
    const pass = view.querySelector<HTMLButtonElement>(".room-paywall .ghost")!;
    expect(room.textContent).toContain(offer.roomLabel);
    expect(room.disabled).toBe(true);
    expect(pass.textContent).toContain(offer.passLabel);
    expect(pass.disabled).toBe(false);
  } finally {
    Object.assign(offer, saved);
  }
});
