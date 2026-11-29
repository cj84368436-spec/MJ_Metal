// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { loadFullScreenAd, showFullScreenAd } from "@apps-in-toss/web-framework";
import { adsAvailable } from "../src/bridge";
import * as hooks from "../src/useRewardedAd";

type Load = Parameters<typeof loadFullScreenAd>[0];
type Show = Parameters<typeof showFullScreenAd>[0];
const sdk = vi.hoisted(() => {
  Object.defineProperty(window, "ReactNativeWebView", { configurable: true, value: {} });
  return {
    loadFullScreenAd: Object.assign(vi.fn<(args: Load) => () => void>(), { isSupported: vi.fn() }),
    showFullScreenAd: Object.assign(vi.fn<(args: Show) => () => void>(), { isSupported: vi.fn() }),
  };
});
vi.mock("@apps-in-toss/web-framework", () => sdk);

const load = sdk.loadFullScreenAd;
const show = sdk.showFullScreenAd;
const reward = { type: "userEarnedReward", data: { unitType: "card", unitAmount: 1 } } as const;
const onReward = vi.fn();
const onFailure = vi.fn();
const releaseLoad = vi.fn();
const releaseShow = vi.fn();
let root: ReturnType<typeof createRoot>;
let view: ReturnType<typeof hooks.useRewardedAd>;
type Options = Parameters<typeof hooks.useRewardedAd>[0];

function Probe(options: Options) {
  view = hooks.useRewardedAd(options);
  return null;
}
async function render(overrides: Partial<Options> = {}) {
  await act(async () => root.render(<StrictMode><Probe enabled placementKey="room-a" onReward={onReward} onFailure={onFailure} {...overrides} /></StrictMode>));
}
async function loaded() {
  await act(async () => load.mock.lastCall![0].onEvent({ type: "loaded" }));
}
async function click() {
  await act(async () => { view.show(); view.show(); });
}
const flushTime = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.resetAllMocks();
  load.isSupported.mockReturnValue(true);
  show.isSupported.mockReturnValue(true);
  load.mockReturnValue(releaseLoad);
  show.mockReturnValue(releaseShow);
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("preloads once per eligible placement and consumes readiness on the first tap", async () => {
  await render({ enabled: false });
  expect(view.status).toBe("disabled");
  expect(load).not.toHaveBeenCalled();
  await render();
  await click();
  expect(view.status).toBe("loading");
  expect(load).toHaveBeenCalledTimes(1);
  expect(show).not.toHaveBeenCalled();
  const registration = load.mock.lastCall![0];
  await loaded();
  expect(view.status).toBe("ready");
  expect(releaseLoad).toHaveBeenCalledTimes(1);
  const latestReward = vi.fn();
  await render({ onReward: latestReward });
  await click();
  expect(load).toHaveBeenCalledTimes(1);
  expect(show).toHaveBeenCalledTimes(1);
  expect(show.mock.lastCall![0].options).toEqual(registration.options);
  expect(view.status).toBe("watching");
  const ad = show.mock.lastCall![0];
  await act(async () => {
    registration.onError(new Error());
    ad.onEvent({ type: "dismissed" });
    ad.onEvent(reward);
    ad.onEvent(reward);
    ad.onError(new Error());
  });
  await flushTime(120_000);
  await click();
  expect(view.status).toBe("rewarded");
  expect(latestReward).toHaveBeenCalledTimes(1);
  expect(onReward).not.toHaveBeenCalled();
  expect(onFailure).not.toHaveBeenCalled();
  expect(releaseShow).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["key", "disable", "unmount"] as const)("invalidates pending shows on %s", async change => {
  await render();
  await loaded();
  const oldShow = view.show;
  await click();
  const ad = show.mock.lastCall![0];
  await act(async () => ad.onEvent({ type: "dismissed" }));
  if (change === "unmount") await act(async () => root.render(null));
  else await render(change === "key" ? { placementKey: "room-b" } : { enabled: false });
  await act(async () => { oldShow(); ad.onEvent(reward); ad.onError(new Error()); });
  expect(onFailure).not.toHaveBeenCalled();
  expect(onReward).not.toHaveBeenCalled();
  expect(releaseShow).toHaveBeenCalledTimes(1);
  expect(show).toHaveBeenCalledTimes(1);
  if (change === "key") expect(view.status).toBe("loading");
  else expect(vi.getTimerCount()).toBe(0);
});

it("ignores a late load from a previous placement", async () => {
  await render();
  const previous = load.mock.lastCall![0];
  await render({ placementKey: "room-b" });
  await act(async () => { previous.onEvent({ type: "loaded" }); previous.onError(new Error()); });
  await click();
  expect(view.status).toBe("loading");
  expect(show).not.toHaveBeenCalled();
  expect(releaseLoad).toHaveBeenCalledTimes(1);
  expect(onFailure).not.toHaveBeenCalled();
});

it("fails a stalled preload once and never retries in a loop or on tap", async () => {
  await render();
  const ad = load.mock.lastCall![0];
  await flushTime(15_000);
  await loaded();
  await act(async () => ad.onError(new Error()));
  await click();
  expect(view.status).toBe("failed");
  expect(onFailure.mock.calls).toEqual([["failed"]]);
  expect(load).toHaveBeenCalledTimes(1);
  expect(releaseLoad).toHaveBeenCalledTimes(1);
  expect(show).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["timeout", "failedToShow", "error", "dismissed"] as const)("settles %s once and ignores a late reward", async terminal => {
  await render();
  await loaded();
  await click();
  const ad = show.mock.lastCall![0];
  if (terminal === "timeout") await flushTime(120_000);
  else if (terminal === "error") await act(async () => ad.onError(new Error()));
  else await act(async () => ad.onEvent({ type: terminal }));
  if (terminal === "dismissed") await flushTime(250);
  await act(async () => ad.onEvent(reward));
  expect(onFailure.mock.calls).toEqual([[terminal === "dismissed" ? "closed" : "failed"]]);
  expect(onReward).not.toHaveBeenCalled();
  expect(releaseShow).toHaveBeenCalledTimes(1);
  if (terminal === "dismissed") {
    expect(view.status).toBe("loading");
    await loaded();
    expect(view.status).toBe("ready");
  }
});

it("releases subscriptions returned after synchronous SDK callbacks", async () => {
  load.mockImplementation(args => { args.onEvent({ type: "loaded" }); return releaseLoad; });
  show.mockImplementation(args => { args.onEvent(reward); return releaseShow; });
  await render();
  await click();
  expect(onReward).toHaveBeenCalledTimes(1);
  expect(releaseLoad).toHaveBeenCalledTimes(1);
  expect(releaseShow).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("skips preload on an unsupported host", async () => {
  show.isSupported.mockReturnValue(false);
  await render();
  expect(adsAvailable()).toBe(false);
  expect(view.status).toBe("disabled");
  expect(load).not.toHaveBeenCalled();
});

it.each([
  ["live", "", false],
  ["live", "  ait-ad-test-rewarded-id  ", false],
  ["live", "   ", false],
  ["live", "group-123", true],
  ["mock", "", true],
] as const)("native group gate for mode %s and group '%s'", async (mode, group, available) => {
  vi.stubEnv("VITE_IAP_MODE", mode);
  vi.stubEnv("VITE_TOSS_REWARDED_AD_GROUP_ID", group);
  vi.resetModules();
  const bridge = await import("../src/bridge");
  expect(bridge.adsAvailable()).toBe(available);
});
