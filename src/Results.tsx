import { useEffect, useRef, useState } from "react";
import { ArrowRight, Download, LockKeyhole, Play } from "lucide-react";
import { AdState, Pack, passName, resultTitle, Result } from "./domain";
import { saveBase64Data } from "@apps-in-toss/web-framework";
import { PriceRetry } from "./PriceRetry";
import { billingConfigured } from "./iap";
import { useIapOffer } from "./iapUi";
import { useRewardedAd } from "./useRewardedAd";
import { buzz, native, reduced } from "./bridge";
import { asset } from "./paths";
import "./room-sketch.css";

function usePercent(target: number) {
  const element = useRef<HTMLElement>(null);
  const [value, setValue] = useState(() => (reduced() ? target : 0));
  useEffect(() => {
    if (reduced() || target === 0) {
      setValue(target);
      return;
    }
    let frame = 0;
    function start() {
      const startTime = performance.now();
      function tick(now: number) {
        const progress = Math.min(Math.max(0, now - startTime) / 780, 1);
        setValue(Math.round(target * (1 - (1 - progress) ** 3)));
        if (progress < 1) frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
    }
    setValue(0);
    // On short screens the reading can first become visible after a scroll.
    const observer =
      typeof IntersectionObserver !== "undefined" && element.current
        ? new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting) return;
            observer?.disconnect();
            start();
          })
        : null;
    if (observer && element.current) observer.observe(element.current);
    else start();
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [target]);
  return { element, value };
}
async function exportImage(result: Result) {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const c = canvas.getContext("2d");
  if (!c) throw new Error();
  c.fillStyle = "#F7F3EC";
  c.fillRect(0, 0, 1080, 1350);
  c.fillStyle = "#FFFCF6";
  c.beginPath();
  c.roundRect(44, 44, 992, 1262, 36);
  c.fill();
  c.strokeStyle = "#E6DED2";
  c.lineWidth = 2;
  c.stroke();
  c.fillStyle = "#1B1917";
  c.font = "600 40px sans-serif";
  c.fillText("우리 썸인가", 100, 150);
  c.fillStyle = "#B4493A";
  c.font = "600 108px sans-serif";
  c.fillText(result.matched + " / 5", 96, 320);
  c.fillStyle = "#1B1917";
  c.font = "500 42px sans-serif";
  c.fillText(resultTitle(result.matched), 98, 404);
  c.fillStyle = "#B4493A";
  c.font = "500 34px sans-serif";
  c.fillText("우리 썸인가 · 함께 고른 카드만 담았어요", 98, 1220);
  c.fillStyle = "#7A7268";
  c.font = "400 30px sans-serif";
  let y = 560;
  for (const q of result.opened) {
    let row = "";
    for (const char of q.question) {
      if (c.measureText(row + char).width > 860) {
        c.fillText(row, 100, y);
        row = "";
        y += 46;
      }
      row += char;
    }
    c.fillText(row, 100, y);
    y += 84;
  }
  if (native && saveBase64Data.isSupported()) {
    await saveBase64Data({ data: canvas.toDataURL("image/png").split(",")[1], fileName: "우리-썸인가.png", mimeType: "image/png" });
    return "결과 이미지를 저장했어요";
  }
  const blob = await new Promise<Blob | null>((res) =>
    canvas.toBlob(res, "image/png"),
  );
  if (!blob) throw new Error();
  const file = new File([blob], "우리-썸인가.png", { type: "image/png" });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] });
    return "결과 이미지를 공유했어요";
  } else {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return "결과 이미지 다운로드를 시작했어요";
  }
}
type Props = {
  pack: Pack;
  result: Result;
  unlocked: boolean;
  demo?: boolean;
  guest?: boolean;
  ad?: AdState;
  toast?: (message: string) => void;
  onNotifyHost?: () => void;
  onUnlock?: () => void;
  onPass?: () => void;
  onAdReward?: () => void | Promise<void>;
  /** 다음 단계 팩을 바로 보낼 때. 마지막 팩이면 없다. */
  onNext?: () => void;
  /** 다음 단계 팩 이름. 받는 사람에게는 숨긴다. */
  nextTitle?: string;
  again: () => void;
  replayBusy?: boolean;
  home: () => void;
};
export function Results({
  pack,
  result,
  unlocked,
  demo,
  guest,
  ad = "none",
  toast,
  onNotifyHost,
  onUnlock,
  onPass,
  onAdReward,
  onNext,
  nextTitle,
  again,
  replayBusy = false,
  home,
}: Props) {
  const ratio = usePercent(result.percent);
  const { ownsPass, roomLabel: spend, passLabel, canBuyRoom, canBuyPass } = useIapOffer(pack);
  const [initiallyOpen] = useState(
    () => new Set(result.opened.map((q) => q.id)),
  );
  const [adError, setAdError] = useState("");
  useEffect(() => {
    buzz("success");
  }, []);
  const full = unlocked || result.locked === 0;
  const [claimPending, setClaimPending] = useState(false);
  const [claimRetry, setClaimRetry] = useState(false);
  async function claimReward() {
    setClaimPending(true);
    setAdError("");
    try {
      await onAdReward?.();
      setClaimRetry(false);
      buzz("success");
    } catch {
      setClaimRetry(true);
      setAdError("카드를 열지 못했어요. 보상 받기를 다시 눌러주세요.");
    } finally {
      setClaimPending(false);
    }
  }
  const { status: phase, show } = useRewardedAd({
    enabled: !demo && result.locked > 1 && !full && !ownsPass && ad === "available" && !!onAdReward,
    placementKey: pack.id,
    onReward: claimReward,
    onFailure: outcome => setAdError(outcome === "closed"
      ? "광고를 끝까지 봐야 카드가 열려요. 다시 볼 수 있어요."
      : "광고를 불러오지 못했어요. 잠시 뒤 다시 시도해주세요."),
  });
  const watching = phase === "watching" || claimPending;
  if (result.matched === 0) return (
    <section className="room-sketch room-result">
      <h1 className="screen-title">결과 보기</h1>
      <div className="paper-sheet room-result-summary">
        <h2>{resultTitle(0)}</h2>
      </div>
      <button className="cta" disabled={replayBusy} onClick={again}>
        {guest ? "이번엔 내가 보내기" : "가벼운 질문으로 다시 보내기"} <ArrowRight size={18} />
      </button>
    </section>
  );
  return (
    <section className="room-sketch room-result">
      <h1 className="screen-title">{demo ? "예시 결과 보기" : "결과 보기"}</h1>
      {guest && onNotifyHost && <button className="choice-row notify-host" onClick={onNotifyHost}>
        보낸 사람에게 결과 알려주기 <ArrowRight size={18} />
      </button>}
      {!guest && !demo && <span className="delivery-badge">답했어요</span>}
      <img
        className="room-result-pair"
        src={asset("sketch/couple-duo.webp")}
        width={720}
        height={462}
        alt=""
      />
      <div className="paper-sheet room-result-summary">
        <h2>{resultTitle(result.matched)}</h2>
        {result.matched > 2 && <><p>겹친 비율</p>
        <div className="room-ratio">
          <i className="room-rays" aria-hidden="true" />
          <strong
            ref={ratio.element}
            className="room-percent"
            aria-label={result.percent + "%"}
          >
            {ratio.value}%
          </strong>
          <i className="room-rays" aria-hidden="true" />
        </div>
        </>}
        <div
          className="room-result-count"
          role="img"
          aria-label={`전체 5장 중 겹친 카드 ${result.matched}장 · 겹치지 않은 카드 ${result.sealed}장`}
        >
          {Array.from({ length: 5 }, (_, i) => result.matched <= 2 && i >= result.matched ? (
            <span className="secret-back" key={i} aria-hidden="true">♡</span>
          ) : (
            <img
              key={i}
              src={
                i < result.matched
                  ? asset("sketch/card-hit.png")
                  : asset("sketch/card-miss.png")
              }
              alt=""
            />
          ))}
        </div>
      </div>

      {result.opened.map((q) => (
        <article
          className="paper-sheet room-open-card"
          data-revealed={initiallyOpen.has(q.id) ? undefined : true}
          key={q.id}
        >
          <span className="room-card-label">
            <img src={asset("sketch/heart.png")} alt="" />
            {q.id === result.adBonusId ? "광고로 연 카드" : "함께 열린 카드"}
          </span>
          <h2>{q.question}</h2>
          <p className="match">{q.matchMessage}</p>
          {full && (
            <div className="follow">
              <span>이어질 한마디</span>
              <p>{q.followUp}</p>
            </div>
          )}
        </article>
      ))}

      {!full && result.opened.length > 0 && (
        <section className="paper-sheet room-paywall">
          <LockKeyhole className="room-lock" aria-hidden="true" />
          <h2>나머지 {result.locked}장도 통했어요</h2>
          {demo ? (
            <small>예시라서 결제 없이 보여드려요.</small>
          ) : (
            <>
              {ownsPass && onPass ? (
                  <button className="cta" onClick={onPass}>
                    {passName}로 이 방 열기
                  </button>
              ) : (
                <>
                  <strong className="pay-together">한 명만 결제하면 이 방은 둘 다 열려요</strong>
                  <button className="cta" disabled={!canBuyRoom || watching} onClick={onUnlock}>
                    이 방의 카드 {result.locked}장 열기 · {spend}
                  </button>
                  <button className="ghost" disabled={!canBuyPass || watching} onClick={onPass}>
                    {passName} · {passLabel}
                  </button>
                  {billingConfigured && (!canBuyRoom || !canBuyPass) && <PriceRetry />}
                </>
              )}
              {phase !== "disabled" && (
                <>
                  <button
                    className="choice-row room-reward"
                    disabled={claimPending || (!claimRetry && phase !== "ready")}
                    onClick={() => { setAdError(""); if (claimRetry) void claimReward(); else show(); }}
                  >
                    {!watching && <Play size={15} />}
                    {claimRetry ? "보상 받기" : phase === "rewarded" ? "보상 확인 중…" : phase === "failed" ? "광고 준비 실패" : phase === "loading"
                      ? "광고 준비 중…"
                      : phase === "watching"
                        ? "광고 보는 중…"
                        : "광고 보고 1장 무료로 더 열기"}
                  </button>
                  {adError && (
                    <small className="ad-note ad-error" role="alert">
                      {adError}
                    </small>
                  )}
                </>
              )}
              {ad === "used" && (
                <small className="ad-note">
                  광고로 이 방의 카드 1장을 열었어요.
                </small>
              )}
            </>
          )}
        </section>
      )}

      {!demo && pack.id !== "pack4" && (
        <button
          className="cta room-save"
          onClick={async () => {
            try {
              toast?.(await exportImage(result));
            } catch (e) {
              if ((e as Error).name !== "AbortError")
                toast?.("이미지를 저장할 수 없어요. 다시 시도해주세요.");
            }
          }}
        >
          <Download size={21} />
          결과 이미지 저장
        </button>
      )}
      {!demo && result.matched > 0 && onNext && (
        <section className="room-next">
          <h2>{nextTitle ? "다음 팩 · " + nextTitle : "다음 단계 팩"}</h2>

          <button className="cta" disabled={replayBusy} onClick={onNext}>
            {replayBusy
              ? "새 카드 고르는 중…"
              : nextTitle
                ? `〈${nextTitle}〉 질문 카드 보기`
                : "다음 팩 질문 카드 보기"}
            <ArrowRight size={18} />
          </button>
        </section>
      )}

      <div className="actions">
        {demo ? (
          <button className="cta" onClick={again}>
            이제 진짜로 보내기
            <ArrowRight size={18} />
          </button>
        ) : (
          <>
            <button className="ghost" disabled={replayBusy} onClick={again}>
              {replayBusy
                ? "새 카드 고르는 중…"
                : guest
                  ? "이번엔 내가 새 5장 보내기"
                  : "같은 팩으로 새 5장"}
            </button>
            <button className="text-btn" onClick={home}>
              다른 팩 보기
            </button>
          </>
        )}
      </div>
    </section>
  );
}
