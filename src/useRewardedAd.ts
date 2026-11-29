import { useLayoutEffect, useRef, useState } from "react";
import { adsAvailable, native, preloadRewardedAd, showRewardedAd, type AdOutcome } from "./bridge";

type Status = "disabled" | "loading" | "ready" | "watching" | "rewarded" | "failed";

type Options = {
  enabled: boolean;
  placementKey: string;
  onReward: () => void;
  onFailure: (reason: Exclude<AdOutcome, "reward">) => void;
};

type View = { status: Status; show: () => void };
const disabled: View = { status: "disabled", show: () => {} };

export function useRewardedAd({ enabled, placementKey, onReward, onFailure }: Options): View {
  const callbacks = useRef({ onReward, onFailure });
  const [view, setView] = useState(disabled);
  useLayoutEffect(() => {
    callbacks.current = { onReward, onFailure };
  }, [onReward, onFailure]);

  useLayoutEffect(() => {
    if (!enabled || !adsAvailable()) {
      setView(disabled);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let ready = false;

    function update(status: Status) {
      ready = status === "ready";
      setView({ status, show });
    }

    async function prepare() {
      if (!native) {
        update("ready");
        return;
      }
      update("loading");
      // Let StrictMode replay or a same-commit navigation cancel before requesting inventory.
      await Promise.resolve();
      if (signal.aborted) return;
      const loaded = await preloadRewardedAd(signal);
      if (signal.aborted) return;
      update(loaded ? "ready" : "failed");
      if (!loaded) callbacks.current.onFailure("failed");
    }

    function show() {
      if (signal.aborted || !ready) return;
      update(native ? "watching" : "loading");
      void showRewardedAd(() => update("watching"), signal).then(outcome => {
        if (signal.aborted) return;
        if (outcome === "reward") {
          update("rewarded");
          callbacks.current.onReward();
        } else {
          update("failed");
          callbacks.current.onFailure(outcome);
          // One replacement for a consumed ad. A failed preload stays failed.
          if (!signal.aborted) void prepare();
        }
      });
    }

    void prepare();
    return () => controller.abort();
  }, [enabled, placementKey]);

  return view;
}
