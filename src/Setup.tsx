import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronRight, X } from "lucide-react";
import {
  Pack,
  checkoutProduct,
  packNote,
  freePreviewText,
  selectFive,
  Product,
  passName,
} from "./domain";
import { liveIap } from "./iap";
import { useIapOffer } from "./iapUi";
import { recent } from "./store";
import { asset } from "./paths";
import { buzz, reduced } from "./bridge";

export function Setup({
  pack,
  start,
}: {
  pack: Pack;
  start: (ids: string[]) => void;
}) {
  const offer = useIapOffer(pack);
  const [manual, setManual] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  return (
    <section className="flow setup">
      <h1 className="screen-title">
        <span className="title-rays">카드 고르기</span>
      </h1>
      {!manual ? (
        <>
          <img
            className="couple-setup"
            src={asset("sketch/couple-setup.png")}
            alt=""
          />
          <div className="paper-sheet setup-paper">
            <h2>
              <span className="highlighter">오늘의 다섯 장</span>
            </h2>
            <p>
              총 {pack.questions.length}장 중에서{" "}
              <span className="setup-lead-rest">
                오늘 묻고 싶은 다섯 장만 골라요!
              </span>
            </p>
            <div className="setup-choices">
              <button
                className="choice-row"
                onClick={() => start(selectFive(pack, recent(pack)))}
              >
                <img src={asset("sketch/dice.png")} alt="" />
                랜덤으로 5장 뽑기
                <ChevronRight className="row-chevron" />
              </button>
              <button className="choice-row" onClick={() => setManual(true)}>
                <img src={asset("sketch/cards.png")} alt="" />
                <span>
                  직접 고르기 <small>({pack.questions.length}장 보기)</small>
                </span>
                <ChevronRight className="row-chevron" />
              </button>
            </div>
          </div>
          <small className="setup-meta">
            {pack.title} · {offer.ownsPass ? packNote(pack, true) : freePreviewText + " · 나머지 " + offer.roomLabel}
          </small>
          {pack.id === "pack4" && (
            <p className="notice small">
              늦은 밤 단둘일 때 꺼내기 어려운 질문만 담았어요.
            </p>
          )}
        </>
      ) : (
        <>
          <div className="manual-head">
            <h2>직접 다섯 장을 골라요</h2>
            <b>{ids.length} / 5</b>
          </div>
          <div className="manual">
            {pack.questions.map((q) => {
              const on = ids.includes(q.id);
              return (
                <label
                  key={q.id}
                  className={
                    "pick" +
                    (on ? " on" : "") +
                    (!on && ids.length === 5 ? " muted" : "")
                  }
                >
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!on && ids.length === 5}
                    onChange={(e) =>
                      setIds(
                        e.target.checked
                          ? [...ids, q.id]
                          : ids.filter((id) => id !== q.id),
                      )
                    }
                  />
                  <span className="pick-box">{on && <Check size={14} />}</span>
                  <span>{q.question}</span>
                </label>
              );
            })}
          </div>
          <div className="dock">
            <button
              className="cta"
              disabled={ids.length !== 5}
              onClick={() => start(ids)}
            >
              {ids.length === 5
                ? "5장 골랐어요 · 답하러 가기"
                : 5 - ids.length + "장 더 고르면 시작할 수 있어요"}
              <ArrowRight size={18} />
            </button>
          </div>
        </>
      )}
    </section>
  );
}
export function Purchase({
  pack,
  remaining,
  initial = "room",
  cancel,
  confirm,
}: {
  pack: Pack;
  remaining: number;
  initial?: Product;
  cancel: () => void;
  confirm: (product: Product, applyOnly: boolean, signal: AbortSignal) => Promise<void>;
}) {
  const [selection, setProduct] = useState<Product>(initial);
  // 패스를 가진 기기는 이미 네 팩 결과를 열 수 있어서 단건 결제 대상이 아니다.
  // 버튼에서 고른 상품을 그대로 따르되, 패스 보유자는 패스 적용으로 고정한다.
  const { ownsPass, roomLabel, passLabel, canBuyPass, canBuyRoom } = useIapOffer(pack);
  const controller = useRef<AbortController>();
  const product = checkoutProduct(selection, ownsPass);
  const passOnly = product === "pack";
  const ref = useRef<HTMLDialogElement>(null),
    timer = useRef(0),
    closing = useRef(false),
    granting = useRef(false);
  const [state, setState] = useState<"ready" | "paying" | "closing">("ready");
  const [error, setError] = useState("");
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    buzz("tap");
    return () => {
      controller.current?.abort();
      clearTimeout(timer.current);
      d.close();
    };
  }, []);
  function dismiss() {
    if (closing.current || granting.current) return;
    closing.current = true;
    clearTimeout(timer.current);
    setState("closing");
    buzz();
    timer.current = window.setTimeout(cancel, reduced() ? 0 : 320);
  }
  const canConfirm = ownsPass || (passOnly ? canBuyPass : canBuyRoom);
  function purchase() {
    if (state !== "ready" || !canConfirm || granting.current) return;
    setState("paying");
    setError("");
    const run = async () => {
        const attempt = new AbortController();
        controller.current = attempt;
        granting.current = true;
        try {
          await confirm(product, ownsPass, attempt.signal);
          buzz("success");
        } catch (e) {
          granting.current = false;
          if (attempt.signal.aborted) return;
          if ((e as Error).name === "AbortError") { cancel(); return; }
          setError(
            (e as Error).message || "결과를 열 수 없어요. 다시 시도해주세요.",
          );
          setState("ready");
          buzz("error");
        }
    };
    if (liveIap) void run();
    else timer.current = window.setTimeout(run, ownsPass ? (reduced() ? 0 : 320) : 1800);
  }
  return (
    <dialog
      ref={ref}
      aria-labelledby="purchase-title"
      className={state === "closing" ? "closing" : ""}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <div className="handle" />
      <div className="sheet-head">
        <span className="eyebrow">{ownsPass ? "보유한 패스" : liveIap ? "인앱 결제" : "모의 결제"}</span>
        <button
          aria-label="닫기"
          className="icon-btn"
          onClick={dismiss}
          data-feedback="custom"
        >
          <X />
        </button>
      </div>
      <h1 id="purchase-title">
        {passOnly
          ? passName + "로 열기"
          : "통한 카드 " + remaining + "장 더 열기"}
      </h1>
      <p>
        {passOnly
          ? "이 방도 같이 열리고 앞으로 만드는 네 팩 결과도 모두 열려요."
          : "둘 다 좋다고 한 카드와 이어질 한마디를 두 사람 모두 볼 수 있어요."}
      </p>
      {ownsPass ? (
        <p className="sheet-price">이미 보유한 패스 · 추가 결제 없음</p>
      ) : (
        <fieldset className="offers" disabled={state !== "ready"}>
          <legend>이용 범위 선택</legend>
          {(["room", "pack"] as const).map((value) => (
            <label
              key={value}
              className={product === value ? "offer active" : "offer"}
            >
              <input
                type="radio"
                name="product"
                value={value}
                disabled={value === "room" ? !canBuyRoom : !canBuyPass}
                checked={product === value}
                onChange={() => setProduct(value)}
              />
              <span>
                <b>{value === "room" ? "이번 방만 열기" : passName}</b>
                <small>
                  {value === "room"
                    ? "지금 함께 답한 방 하나 · 남은 " +
                      remaining +
                      "장"
                    : "앞으로 만드는 4개 팩 결과 전부"}
                </small>
              </span>
              <strong>{value === "room" ? roomLabel : passLabel}</strong>
            </label>
          ))}
        </fieldset>
      )}
      <p className="notice small">
        서로 다른 카드는 끝까지 비밀로 남아요. 상대의 답도 보이지 않아요.
      </p>
      <button className="cta" disabled={state !== "ready" || !canConfirm} onClick={purchase}>
        {state === "paying"
          ? "여는 중…"
          : error
            ? "다시 시도"
            : passOnly
              ? ownsPass
                ? "보유한 패스로 열기"
                : passLabel + "으로 열기"
              : roomLabel + "으로 열기"}
      </button>
      <small className="sheet-note">
        {ownsPass
          ? "보유한 패스가 적용돼요 · 실제 청구 금액 0원"
          : liveIap ? "결제 금액은 토스 결제창에서 확인할 수 있어요." : "모의 결제 · 실제 청구 금액 0원"}
      </small>
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
