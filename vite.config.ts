import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  if (command === "build" && (mode === "release" || env.VITE_IAP_MODE === "live")) {
    if (env.VITE_IAP_MODE !== "live" || env.VITE_DATA_MODE !== "shared") {
      throw new Error("출시 빌드에는 VITE_IAP_MODE=live와 VITE_DATA_MODE=shared가 필요해요.");
    }
    for (const key of ["VITE_IAP_API_URL", "VITE_SUPABASE_URL"]) {
      if (!env[key] || new URL(env[key]).protocol !== "https:") {
        throw new Error(key + "에 운영 HTTPS 주소를 설정해주세요.");
      }
    }
    if (!env.VITE_SUPABASE_ANON_KEY) throw new Error("Supabase 공개 키가 필요해요.");
    const skus = [
      env.VITE_IAP_SKU_ROOM_STANDARD,
      env.VITE_IAP_SKU_ROOM_PREMIUM,
      env.VITE_IAP_SKU_PASS,
    ];
    if (skus.some((sku) => !sku?.trim()) || new Set(skus.map(s => s?.trim())).size !== skus.length) {
      throw new Error("콘솔에서 발급한 서로 다른 세 상품 ID가 필요해요.");
    }
    if (env.VITE_TOSS_REWARDED_AD_GROUP_ID?.trim().startsWith("ait-ad-test-")) {
      throw new Error("출시 빌드의 보상형 광고에는 운영 그룹 ID를 사용해주세요.");
    }
  }
  return {
    plugins: [react()],
    server: { allowedHosts: ["terminal.local"] },
  };
});
