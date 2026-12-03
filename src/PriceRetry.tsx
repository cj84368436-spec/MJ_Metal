import { useState } from "react";
import { liveIap, restoreIap } from "./iap";

export function PriceRetry() {
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  if (!liveIap) return <p>토스 앱에서 가격을 확인할 수 있어요.</p>;
  async function retry() {
    setLoading(true);
    setMessage("");
    try {
      await restoreIap();
    } catch {
      setMessage("가격을 확인하지 못했어요. 다시 시도해주세요.");
    } finally {
      setLoading(false);
    }
  }
  return <>
    <button className="ghost" disabled={loading} onClick={retry}>
      {loading ? "가격 확인 중…" : "가격 다시 불러오기"}
    </button>
    {message && <p role="status">{message}</p>}
  </>;
}
