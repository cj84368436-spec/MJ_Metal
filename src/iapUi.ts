import { useSyncExternalStore } from "react";
import { type Pack, passPrice, roomPrice } from "./domain";
import { billingConfigured, iapSnapshot, passSku, roomSku, subscribeIap } from "./iap";
import { hasPass } from "./store";

export const priceUnavailable = "가격 확인 필요";

export function useIapOffer(pack: Pack) {
  const state = useSyncExternalStore(subscribeIap, iapSnapshot, iapSnapshot);
  if (!billingConfigured) return {
    ownsPass: hasPass(), roomLabel: roomPrice(pack), passLabel: passPrice,
    canBuyRoom: true, canBuyPass: true,
  };
  const room = state.prices[roomSku(pack)];
  const pass = state.prices[passSku];
  return {
    ownsPass: state.hasPass,
    roomLabel: room || priceUnavailable,
    passLabel: pass || priceUnavailable,
    canBuyRoom: state.ready && !!room,
    canBuyPass: state.ready && !!pass,
  };
}
