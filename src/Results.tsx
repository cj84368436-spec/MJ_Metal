import { useEffect, useRef, useState } from "react";
import { ArrowRight, Download, LockKeyhole, Play } from "lucide-react";
import { AdState, Pack, passName, reading, Result } from "./domain";
import { billingConfigured, liveIap } from "./iap";
import { useIapOffer } from "./iapUi";
import { useRewardedAd } from "./useRewardedAd";
import { buzz, reduced } from "./bridge";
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
  c.fillText("5장 중 " + result.matched + "장이 통했어요", 98, 404);
  c.fillStyle = "#B4493A";
  c.font = "500 34px sans-serif";
  c.fillText("호감 확률 " + reading(result.matched).chance + "%", 98, 462);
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
  const blob = await new Promise<Blob | null>((res) =>
    canvas.toBlob(res, "image/png"),
  );
  if (!blob) throw new Error();
  const file = new File([blob], "우리-썸인가.png", { type: "image/png" });
  if (navigator.canShare?.({ files: [file] }))
    await navigator.share({ files: [file] });
  else {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}
type Props = {
  pack: Pack;
  result: Result;
  unlocked: boolean;
  demo?: boolean;
  guest?: boolean;
  ad?: AdState;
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
  const analysis = reading(result.matched);
  const chance = usePercent(analysis.chance);
  // 패스를 산 기기는 단건으로 돈을 다시 내지 않는다. 이 방은 보유한 패스로 연다.
  const { ownsPass, roomLabel: spend, passLabel, canBuyRoom, canBuyPass } = useIapOffer(pack);
  const [initiallyOpen] = useState(
    () => new Set(result.opened.map((q) => q.id)),
  );
  const [error, setError] = useState("");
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
    enabled: !demo && !full && !ownsPass && ad === "available" && !!onAdReward,
    placementKey: pack.id,
    onReward: claimReward,
    onFailure: outcome => setAdError(outcome === "closed"
      ? "광고를 끝까지 봐야 카드가 열려요. 다시 볼 수 있어요."
      : "광고를 불러오지 못했어요. 잠시 뒤 다시 시도해주세요."),
  });
  const watching = phase === "watching" || claimPending;
  return (
    <section className="room-sketch room-result">
      <h1 className="screen-title">{demo ? "예시 결과 보기" : "결과 보기"}</h1>
      <img
        className="room-result-pair"
        src={asset("sketch/couple-duo.webp")}
        width={720}
        height={462}
        alt=""
      />
      <div className="paper-sheet room-result-summary">
        <h2>
          {result.matched ? (
            <>
              5장 중 <em>{result.matched}장</em>이 통했어요!
            </>
          ) : (
            "이번엔 겹친 카드가 없어요"
          )}
        </h2>
        <p>겹친 비율</p>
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
        <div
          className="room-result-count"
          role="img"
          aria-label={`전체 5장 중 겹친 카드 ${result.matched}장 · 겹치지 않은 카드 ${result.sealed}장`}
        >
          {Array.from({ length: 5 }, (_, i) => (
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

      <section
        className={"paper-sheet room-reading " + analysis.next}
        aria-label="속마음 분석"
      >
        <span className="room-reading-label">
          <img src={asset("sketch/heart.png")} alt="" />
          속마음 분석
        </span>
        <h2>{analysis.headline}</h2>
        <div className="room-chance">
          <span>호감 확률</span>
          <strong
            ref={chance.element}
            aria-label={`호감 확률 ${analysis.chance}퍼센트`}
          >
            {chance.value}%
          </strong>
          <div className="room-chance-track" aria-hidden="true">
            <i style={{ transform: `scaleX(${chance.value / 100})` }} />
          </div>
        </div>
        <p>{analysis.body}</p>
        {onNext && (
          <p className="room-next-hint">
            {nextTitle
              ? `〈${nextTitle}〉팩에서는 더 깊은 질문이 있어요 🤭`
              : "다음 팩에서는 더 깊은 질문이 있어요 🤭"}
          </p>
        )}
        <small>
          함께 고른 카드 수로 계산한 놀이용 수치예요.
        </small>
      </section>

      {!demo && pack.id !== "pack4" && (
        <button
          className="cta room-save"
          onClick={async () => {
            try {
              await exportImage(result);
            } catch (e) {
              if ((e as Error).name !== "AbortError")
                setError("이미지를 저장할 수 없어요. 다시 시도해주세요.");
            }
          }}
        >
          <Download size={21} />
          결과 이미지 저장
        </button>
      )}
      {error && <p role="alert">{error}</p>}

      <div className="room-result-context">
        <strong>{guest ? "받은 카드 · 속마음 5장" : pack.title}</strong>
        {!result.matched ? (
          <p>서로 뭘 골랐는지는 알 수 없어요. 그것도 비밀이에요.</p>
        ) : (
          full && <p>카드마다 한마디까지 열렸어요.</p>
        )}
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

      {result.locked > 0 && (
        <section className="paper-sheet room-paywall">
          <LockKeyhole className="room-lock" aria-hidden="true" />
          <h2>나머지 {result.locked}장도 통했어요</h2>
          <p>
            둘 다 좋다고 한 카드예요. 카드마다 이어질 한마디까지 한 번에 열려요.
          </p>
          {demo ? (
            <small>예시라서 결제 없이 보여드려요.</small>
          ) : (
            <>
              {ownsPass && onPass ? (
                <>
                  <button className="cta" onClick={onPass}>
                    {passName}로 이 방 열기
                  </button>
                  <small className="pass-note">
                    이미 산 패스를 쓰는 거라 추가 결제는 없어요. 앞으로
                    만드는 네 팩 결과도 그대로 열려요.
                  </small>
                </>
              ) : (
                <>
                  <button className="cta" disabled={!canBuyRoom || watching} onClick={onUnlock}>
                    나머지 {result.locked}장 열기 · {spend}
                  </button>
                  {billingConfigured && !canBuyRoom && !canBuyPass && (
                    <small className="pass-note">{liveIap ? "가격을 확인할 수 없으면 내 카드함에서 구매 내역을 복원해주세요." : "토스 앱에서 구매할 수 있어요."}</small>
                  )}
                  {onPass && (
                    <button className="text-btn room-pass" disabled={!canBuyPass || watching} onClick={onPass}>
                      {passLabel} {passName}로 4개 팩 다 열기
                    </button>
                  )}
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
                  <small className="ad-note">
                    광고를 끝까지 보면 이 방의 통한 카드 1장이 바로 열려요.
                    방마다 한 번이에요.
                  </small>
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

      {result.sealed > 0 && (
        <p className="sealed">
          아쉽게 엇갈린 질문 {result.sealed}장 · 누가 뭘 골랐는지는 알 수
          없어요.
        </p>
      )}

      {!demo && onNext && (
        <section className="room-next">
          <h2>{nextTitle ? "다음 팩 · " + nextTitle : "다음 단계 팩"}</h2>
          <p>다음 팩 질문 카드도 바로 확인하고 이어서 보내볼 수 있어요.</p>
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
            <small className="center-note">
              방금 답한 다섯 장은 빼고 골라요.
            </small>
            <button className="text-btn" onClick={home}>
              다른 팩 보기
            </button>
          </>
        )}
      </div>
    </section>
  );
}
