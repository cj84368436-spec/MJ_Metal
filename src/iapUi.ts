import { useSyncExternalStore } from "react";
import { type Pack, passPrice, roomPrice } from "./domain";
import { billingConfigured, iapSnapshot, passSku, roomSku, subscribeIap } from "./iap";
import { hasPass } from "./store";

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
    roomLabel: room || "가격 확인 필요",
    passLabel: pass || "가격 확인 필요",
    canBuyRoom: state.ready && !!room,
    canBuyPass: state.ready && !!pass,
  };
}
