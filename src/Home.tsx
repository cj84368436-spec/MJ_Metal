import { ArrowRight, Check } from "lucide-react";
import { useIapOffer } from "./iapUi";
import {
  Pack,
  packs,
  freeLead,
  freeTail,
} from "./domain";
import { asset } from "./paths";

export const available = packs.filter(
  (p) => p.id !== "pack4" || import.meta.env.VITE_AUDIENCE !== "teens",
);

const themeArt = ["heart", "theme-chat", "theme-sparks", "theme-heart"];
export function Home({
  selected,
  onSelect,
  start,
}: {
  selected: Pack;
  onSelect: (pack: Pack) => void;
  start: () => void;
}) {
  const { ownsPass: pass } = useIapOffer(selected);
  return (
    <section className="theme-screen">
      <h1 className="screen-title">
        <span className="title-rays">질문 팩 선택</span>
      </h1>
      <div className="pack-list" role="radiogroup" aria-label="질문 팩">
        {available.map((p, i) => {
          const checked = p.id === selected.id;
          return (
            <button
              key={p.id}
              className={"pack-row" + (checked ? " on" : "")}
              role="radio"
              aria-checked={checked}
              onClick={() => onSelect(p)}
            >
              <img
                className="theme-art"
                src={asset("sketch/" + themeArt[i] + ".png")}
                alt=""
              />
              <span className="pack-name">
                <b>
                  {p.title}
                  {i === 2 ? "…" : ""}
                </b>

              </span>

              <span className="radio-dot" aria-hidden="true">
                {checked && <Check size={15} strokeWidth={3} />}
              </span>
            </button>
          );
        })}
      </div>
      <div className="theme-bottom">
        <blockquote className="pack-sample" aria-live="polite"><span>질문 미리보기</span>{selected.questions[0].question}</blockquote>
        <p className="theme-note">
          <img src={asset("sketch/crown.png")} alt="" />
          {pass ? (
            <>
              패스로 <b>4개 팩 결과</b>를 다 열 수 있어요
            </>
          ) : (
            <>
              {freeLead} <b>{freeTail}</b>
            </>
          )}
        </p>
        <button className="cta" onClick={start}>
          이 팩으로 시작하기 <ArrowRight size={21} />
        </button>
      </div>
    </section>
  );
}

export function Cover({ start }: { start: () => void }) {
  return (
    <section className="cover" aria-label="우리 썸인가">
      <img
        src={asset("secret-five-cover.jpg")}
        width={720}
        height={1280}
        alt="우리 썸인가? 속마음 5장. 두 사람이 마주 보고 있어요."
      />
      <button
        className="cover-start"
        aria-label="시작하기 — 질문 팩 선택"
        onClick={start}
      />
    </section>
  );
}
