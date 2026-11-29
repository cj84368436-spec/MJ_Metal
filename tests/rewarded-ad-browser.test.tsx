// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { useRewardedAd } from "../src/useRewardedAd";

type View = ReturnType<typeof useRewardedAd>;
let root: ReturnType<typeof createRoot>;
let view: View;
const onReward = vi.fn();
const onFailure = vi.fn();

async function mountPreview(query: string) {
  history.replaceState(null, "", "/" + query);
  const { useRewardedAd } = await import("../src/useRewardedAd");
  function Preview() {
    view = useRewardedAd({ enabled: true, placementKey: "room", onReward, onFailure });
    return null;
  }
  await act(async () => root.render(<Preview />));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.stubEnv("VITE_IAP_MODE", "mock");
  vi.stubEnv("VITE_TOSS_REWARDED_AD_GROUP_ID", "");
  vi.clearAllMocks();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it.each([
  ["", "reward"],
  ["?ad=skip", "closed"],
  ["?ad=fail", "failed"],
])("keeps the browser preview timing and outcome for '%s'", async (query, outcome) => {
  await mountPreview(query);
  expect(view.status).toBe("ready");
  await act(async () => { view.show(); view.show(); });
  expect(view.status).toBe("loading");
  await advance(399);
  expect(view.status).toBe("loading");
  await advance(1);
  expect(view.status).toBe("watching");
  await advance(1199);
  expect(onReward).not.toHaveBeenCalled();
  expect(onFailure).not.toHaveBeenCalled();
  await advance(1);
  if (outcome === "reward") {
    expect(view.status).toBe("rewarded");
    expect(onReward).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
  } else {
    expect(view.status).toBe("ready");
    expect(onFailure.mock.calls).toEqual([[outcome]]);
    expect(onReward).not.toHaveBeenCalled();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it.each([0, 400])("cancels pending preview timers on unmount at %i ms", async elapsed => {
  await mountPreview("");
  await act(async () => view.show());
  await advance(elapsed);
  await act(async () => root.render(null));
  expect(vi.getTimerCount()).toBe(0);
  await advance(1600);
  expect(onReward).not.toHaveBeenCalled();
  expect(onFailure).not.toHaveBeenCalled();
});
