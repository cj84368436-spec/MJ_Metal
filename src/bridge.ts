import { appRoute, browserPath, invitationFromLaunch } from "./paths";
import {
  closeView,
  Promotion,
  User,
  generateHapticFeedback,
  getSafeAreaInsets,
  getSchemeUri,
  Share,
  graniteEvent,
  loadFullScreenAd,
  SafeArea,
  showFullScreenAd,
} from "@apps-in-toss/web-framework";
export const native = "ReactNativeWebView" in window;
export const reduced = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;
export function buzz(
  type: Parameters<typeof generateHapticFeedback>[0]["type"] = "tickWeak",
) {
  if (!native) return;
  try {
    void generateHapticFeedback({ type }).catch(() => {});
  } catch {
    /* Optional device feedback. */
  }
}
export function installBridge(back: () => void) {
  if (!native) return () => {};
  const releases: (() => void)[] = [];
  const apply = (insets: ReturnType<typeof getSafeAreaInsets>) => {
    for (const [edge, value] of Object.entries(insets ?? {})) {
      if (Number.isFinite(value))
        document.documentElement.style.setProperty(
          "--safe-" + edge,
          value + "px",
        );
    }
  };
  try {
    apply(getSafeAreaInsets());
    releases.push(SafeArea.subscribe({ onEvent: apply }));
  } catch {
    /* CSS env fallback. */
  }
  try {
    releases.push(
      graniteEvent.addEventListener("backEvent", { onEvent: back }),
    );
  } catch {
    /* Browser history remains available. */
  }
  return () => releases.forEach((fn) => fn());
}
export function initialPath() {
  if (!native) return;
  const route = appRoute(location.pathname, location.search);
  try {
    return invitationFromLaunch(route, getSchemeUri());
  } catch {
    return invitationFromLaunch(route);
  }
}
export function leave() {
  if (native) void closeView().catch(() => {});
}
export async function shareText(message: string) {
  if (native) await Share.sendMessage({ message });
  else if (navigator.share) await navigator.share({ text: message });
  else return false;
  return true;
}

const testGroup = "ait-ad-test-rewarded-id";
const configuredGroup = import.meta.env.VITE_TOSS_REWARDED_AD_GROUP_ID?.trim();
const liveAds = import.meta.env.VITE_IAP_MODE === "live";
export const adGroupId = liveAds
  ? configuredGroup && !configuredGroup.startsWith("ait-ad-test-") ? configuredGroup : ""
  : configuredGroup || testGroup;
export const testAd = adGroupId === testGroup;
export type AdOutcome = "reward" | "closed" | "failed";
export type AdPhase = "loading" | "watching";

export function adsAvailable() {
  if (!native) return !liveAds;
  try {
    return !!adGroupId && loadFullScreenAd.isSupported() && showFullScreenAd.isSupported();
  } catch {
    return false;
  }
}

// Each SDK subscription owns one deadline and one unsubscribe. The SDK can
// deliver its terminal event before registration returns the unsubscribe.
function adOperation<T>(
  signal: AbortSignal | undefined,
  failure: T,
  start: (
    finish: (result: T) => void,
    after: (ms: number, callback: () => void) => void,
  ) => void | (() => void),
): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: number | undefined;
    let unsubscribe: void | (() => void);
    function release() {
      try {
        unsubscribe?.();
      } catch {
        // Some SDK hosts have already removed the listener.
      }
    }
    function finish(result: T) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      release();
      resolve(result);
    }
    function abort() {
      finish(failure);
    }
    function after(ms: number, callback: () => void) {
      if (settled) return;
      clearTimeout(timer);
      timer = window.setTimeout(callback, ms);
    }
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      unsubscribe = start(finish, after);
      if (settled) release();
    } catch {
      abort();
    }
  });
}

export function preloadRewardedAd(signal: AbortSignal): Promise<boolean> {
  if (!native) return Promise.resolve(!signal.aborted);
  if (!adsAvailable()) return Promise.resolve(false);
  return adOperation(signal, false, (finish, after) => {
    after(15_000, () => finish(false));
    return loadFullScreenAd({
      options: { adGroupId },
      onEvent: (event) => {
        if (event.type === "loaded") finish(true);
      },
      onError: () => finish(false),
    });
  });
}

/** Native callers consume a successful preload. The preview simulates the same phases. */
export function showRewardedAd(
  phase?: (p: AdPhase) => void,
  signal?: AbortSignal,
): Promise<AdOutcome> {
  if (!adsAvailable()) return Promise.resolve("failed");
  return adOperation<AdOutcome>(signal, "failed", (finish, after) => {
    if (!native) {
      const mode = new URLSearchParams(location.search).get("ad");
      after(400, () => {
        phase?.("watching");
        after(1200, () => finish(mode === "fail" ? "failed" : mode === "skip" ? "closed" : "reward"));
      });
      return;
    }
    phase?.("watching");
    after(120_000, () => finish("failed"));
    let dismissed = false;
    return showFullScreenAd({
      options: { adGroupId },
      onEvent: (event) => {
        if (event.type === "userEarnedReward") finish("reward");
        else if (event.type === "failedToShow") finish("failed");
        else if (event.type === "dismissed" && !dismissed) {
          // Some hosts deliver the earned event immediately after dismissal.
          dismissed = true;
          after(250, () => finish("closed"));
        }
      },
      onError: () => finish("failed"),
    });
  });
}

export async function inviteURL(route: string, shared: boolean) {
  if (native && shared) {
    const scheme = "intoss://secret-five" + route;
    try {
      const image = document.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content;
      return await Share.createLink({ path: scheme, ogImageUrl: image });
    } catch {
      return scheme;
    }
  }
  return location.origin + browserPath(route);
}

const promotionCode = import.meta.env.VITE_TOSS_PROMOTION_CODE?.trim();
export function shareMissionAvailable() {
  try {
    return !!promotionCode && native && Promotion.grantReward.isSupported() && User.getAnonymousKey.isSupported();
  } catch {
    return false;
  }
}

export async function rewardCompletedShare(reserve: (key: string) => Promise<boolean>) {
  if (!shareMissionAvailable()) return;
  try {
    const user = await User.getAnonymousKey();
    if (user?.type !== "HASH" || !user.hash) return;
    const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const cache = "secret-five.share-mission." + user.hash;
    if (localStorage.getItem(cache) === day || !(await reserve(user.hash))) return;
    let reward;
    try {
      reward = await Promotion.grantReward({ promotionCode: promotionCode!, amount: 5 });
    } catch (error) {
      // A lost acknowledgement can follow a successful payout. The SDK reports
      // provider rejections with a specific code and ambiguous failures as UNKNOWN_ERROR.
      const code = (error as { code?: string } | null)?.code;
      if (!code || code === "UNKNOWN_ERROR") localStorage.setItem(cache, day);
      throw error;
    }
    if (!reward?.key) return "오늘의 미션 지급을 확인하지 못했어요";
    localStorage.setItem(cache, day);
    return "카드를 보내고 5원을 받았어요";
  } catch {
    return "미션 지급을 확인하지 못했어요";
  }
}
