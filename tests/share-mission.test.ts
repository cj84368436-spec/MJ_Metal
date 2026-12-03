// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => {
  const grant = Object.assign(vi.fn(), { isSupported: vi.fn() });
  const key = Object.assign(vi.fn(), { isSupported: vi.fn() });
  return { Promotion: { grantReward: grant }, User: { getAnonymousKey: key } };
});
vi.mock("@apps-in-toss/web-framework", () => sdk);

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv("VITE_TOSS_PROMOTION_CODE", "sample-promotion");
  Object.defineProperty(window, "ReactNativeWebView", { configurable: true, value: {} });
  localStorage.clear();
  sdk.User.getAnonymousKey.isSupported.mockReturnValue(true);
  sdk.User.getAnonymousKey.mockResolvedValue({ type: "HASH", hash: "account-key" });
  sdk.Promotion.grantReward.isSupported.mockReturnValue(true);
  sdk.Promotion.grantReward.mockResolvedValue({ key: "receipt" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  Reflect.deleteProperty(window, "ReactNativeWebView");
});

it.each(["browser", "no code", "unsupported"])("skips an unavailable promotion (%s)", async mode => {
  if (mode === "browser") Reflect.deleteProperty(window, "ReactNativeWebView");
  if (mode === "no code") vi.stubEnv("VITE_TOSS_PROMOTION_CODE", "");
  if (mode === "unsupported") sdk.Promotion.grantReward.isSupported.mockReturnValue(false);
  const reserve = vi.fn();
  const { shareMissionAvailable, rewardCompletedShare } = await import("../src/bridge");
  expect(shareMissionAvailable()).toBe(false);
  expect(await rewardCompletedShare(reserve)).toBeUndefined();
  expect(reserve).not.toHaveBeenCalled();
  expect(sdk.Promotion.grantReward).not.toHaveBeenCalled();
});

it("calls the SDK once after a confirmed reservation and tolerates a lost payout acknowledgement", async () => {
  const { rewardCompletedShare } = await import("../src/bridge");
  const reserve = vi.fn().mockResolvedValue(true);
  sdk.Promotion.grantReward.mockRejectedValueOnce(new Error("offline"));
  expect(await rewardCompletedShare(reserve)).toContain("확인하지 못했어요");
  expect(await rewardCompletedShare(reserve)).toBeUndefined();
  expect(reserve).toHaveBeenCalledExactlyOnceWith("account-key");
  expect(sdk.Promotion.grantReward).toHaveBeenCalledExactlyOnceWith({ promotionCode: "sample-promotion", amount: 5 });
  localStorage.clear();
  reserve.mockResolvedValue(false);
  expect(await rewardCompletedShare(reserve)).toBeUndefined();
  expect(sdk.Promotion.grantReward).toHaveBeenCalledTimes(1);
});

it("announces a confirmed payout only for a successful SDK response", async () => {
  const { rewardCompletedShare } = await import("../src/bridge");
  expect(await rewardCompletedShare(async () => true)).toContain("5원을 받았어요");
});

it.each(["returned", "thrown"])("leaves the local claim unused on a %s provider rejection", async mode => {
  const grant = sdk.Promotion.grantReward;
  if (mode === "returned") grant.mockResolvedValueOnce({ errorCode: "REJECTED", message: "rejected" });
  else grant.mockRejectedValueOnce(Object.assign(new Error("rejected"), { code: "REJECTED" }));
  const reserve = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const { rewardCompletedShare } = await import("../src/bridge");
  expect(await rewardCompletedShare(reserve)).toContain("확인하지 못했어요");
  expect(localStorage.length).toBe(0);
  await rewardCompletedShare(reserve);
  expect(reserve).toHaveBeenCalledTimes(2);
  expect(grant).toHaveBeenCalledTimes(1);
});
