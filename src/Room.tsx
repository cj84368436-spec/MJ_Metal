import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  ChevronRight,
  Clock3,
  Link as LinkIcon,
} from "lucide-react";
import { Answer, Pack, Product, Referral, packAfter, selectFive } from "./domain";
import {
  setNickname,
  recordShare,
  reserveShareReward,
  submitGuest,
  unlockRoom,
  shared,
  redeal,
  claimAdBonus,
  recent,
} from "./store";
import { buzz, shareText, inviteURL, shareMissionAvailable, rewardCompletedShare } from "./bridge";
import { CardStack } from "./CardStack";
import { useRoom } from "./useRoom";
import { asset } from "./paths";
import { Results } from "./Results";
import { Purchase } from "./Setup";
import { available } from "./Home";

type Props = {
  id: string;
  guest: string | null;
  step: string | null;
  go: (url: string, replace?: boolean) => void;
  replay: (p: Pack, ids: string[], referral?: Referral) => void;
  toast: (msg: string) => void;
};
export function Room({ id, guest, step, go, replay, toast }: Props) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const shareLock = useRef(false);
  const [sharedHere, setSharedHere] = useState(false);
  const [fallback, setFallback] = useState(false);
  const shareDetails = useRef<HTMLDetailsElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  function revealLink() {
    setFallback(true);
    if (shareDetails.current) shareDetails.current.open = true;
    linkInput.current?.focus();
  }
  const [nick, setNick] = useState<string | null>(null);
  const [replayBusy, setReplayBusy] = useState(false);
  const [purchase, setPurchase] = useState<Product | null>(null);
  const key = "guest-draft." + id + "." + guest;
  const [answers, setAnswers] = useState<Answer[]>(() =>
    JSON.parse(sessionStorage.getItem(key) ?? "[]"),
  );
  const [switchOpen, setSwitchOpen] = useState(false);
  const { data, problem, refresh } = useRoom(id, guest);
  const [queued, setQueued] = useState(
    () => sessionStorage.getItem(key + ".send") === "1",
  );
  useEffect(() => {
    if (!queued || !guest) return;
    let alive = true,
      timer = 0,
      running = false;
    let attempts = 0;
    async function send() {
      if (!alive || running) return;
      running = true;
      setBusy(true);
      try {
        const saved = JSON.parse(
          sessionStorage.getItem(key) ?? "[]",
        ) as Answer[];
        await submitGuest(id, guest!, saved);
        sessionStorage.removeItem(key + ".send");
        sessionStorage.removeItem(key);
        if (alive) {
          setQueued(false);
          go("/r/" + id + "?j=" + guest, true);
          refresh();
        }
      } catch (e) {
        if (!alive) return;
        if (e instanceof TypeError && ++attempts < 3)
          timer = window.setTimeout(send, 2000);
        else {
          setBusy(false);
          buzz("error");
          setError(
            e instanceof TypeError
              ? "답은 저장됐어요. 연결되면 다시 보내요."
              : (e as Error).message,
          );
        }
      } finally {
        running = false;
      }
    }
    const online = () => {
      clearTimeout(timer);
      attempts = 0;
      void send();
    };
    void send();
    addEventListener("online", online);
    return () => {
      alive = false;
      clearTimeout(timer);
      removeEventListener("online", online);
    };
  }, [queued, key, guest, id, go, refresh]);
  const base = "/r/" + id;
  const invite = base + "?j=" + encodeURIComponent(data?.guestToken ?? "");
  const [link, setLink] = useState("");
  useEffect(() => {
    if (!data) return;
    let alive = true;
    void inviteURL(guest ? base : invite, shared)
      .then((url) => {
        if (alive) setLink(url);
      })
      .catch(() => {
        if (alive) setError("초대 링크를 만들지 못했어요. 다시 열어주세요.");
      });
    return () => {
      alive = false;
    };
  }, [base, invite, guest, !!data]);
  if (problem)
    return (
      <section className="flow panel">
        <h1>카드를 열 수 없어요</h1>
        <p>{problem}</p>
        <button className="ghost" onClick={refresh}>
          다시 확인하기
        </button>
        <button className="cta" onClick={() => go("/")}>
          새 카드 만들기
        </button>
      </section>
    );
  if (!data)
    return (
      <section className="flow" aria-label="카드 확인 중" aria-busy="true">
        {[1, 2, 3].map((n) => (
          <div className="skeleton" key={n} />
        ))}
      </section>
    );
  if (data.pack.id === "pack4" && import.meta.env.VITE_AUDIENCE === "teens")
    return (
      <section className="flow panel">
        <h1>이 팩을 이용할 수 없어요</h1>
        <button onClick={() => go("/")}>홈으로</button>
      </section>
    );
  const { pack } = data;
  const nextUp = packAfter(pack);
  // 10대용 빌드에서는 마지막 팩을 권하지 않는다.
  const nextPack = nextUp && available.includes(nextUp) ? nextUp : undefined;
  const href = link;
  const nickname = (nick ?? data.nick).trim();
  const sharedOnce = sharedHere || data.delivery !== "아직 안 보냄";
  function afterShare(copy: boolean) {
    setSharedHere(true);
    toast(copy ? "초대 링크를 복사했어요" : "카드를 공유했어요");
    // Billing and promotion availability never delay sharing.
    void recordShare(id).then(() => {
      refresh();
      if (shared) return rewardCompletedShare(key => reserveShareReward(id, key));
    }).then(message => { if (message) toast(message); }).catch(() => {
      toast("링크는 준비됐어요. 전송 상태는 연결 후 확인해주세요.");
    });
  }
  async function saveShareNickname() {
    if (data && nickname !== data.nick) await setNickname(id, nickname);
  }
  async function sendInvitation(copy: boolean) {
    if (!href || guest || shareLock.current || !data) return;
    shareLock.current = true;
    setSending(true);
    setError("");
    try {
      await saveShareNickname();
      if (copy) await navigator.clipboard.writeText(href);
      else if (!(await shareText((nickname ? nickname + "님이" : "누군가") + " 질문 카드 다섯 장을 보냈어요.\n둘 다 좋으면 열려요 · 1분이면 끝나요\n" + href))) {
        revealLink();
        return;
      }
      afterShare(copy);
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        setError((e as {code?: string})?.code === "INVALID_NICK" || String(e).includes("닉네임")
          ? "닉네임은 글자나 숫자 2~6자로 적어주세요." : "공유할 수 없어요. 초대 링크를 이용해주세요.");
        revealLink();
      }
    } finally {
      shareLock.current = false;
      setSending(false);
    }
  }
  async function notifyHost() {
    try {
      const message = "다섯 장에 답했어요. 함께 고른 카드를 확인해요.\n" + href;
      if (!href) { toast("결과 링크를 준비하고 있어요"); return; }
      if (!(await shareText(message))) {
        await navigator.clipboard.writeText(message);
        toast("보낸 사람에게 전할 결과 링크를 복사했어요");
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast("결과 링크를 공유하지 못했어요");
    }
  }
  const here = guest ? invite : base;
  const next = (s: string) => here + (guest ? "&" : "?") + "step=" + s;
  const change = (values: Answer[]) => {
    sessionStorage.setItem(key, JSON.stringify(values));
    setAnswers(values);
  };
  const switcher = !shared && (
    <aside className="mock-panel">
      <button
        className="text-btn"
        aria-expanded={switchOpen}
        onClick={() => setSwitchOpen(!switchOpen)}
      >
        <ArrowLeftRight size={16} />
        모의 테스트 · {guest ? "받는 사람" : "보낸 사람"}
      </button>
      {switchOpen && (
        <>
          <button className="ghost" onClick={() => go(guest ? base : invite)}>
            {guest ? "보낸 사람으로 보기" : "받는 사람으로 보기"}{" "}
            <ArrowRight size={16} />
          </button>
        </>
      )}
    </aside>
  );
  if (data.result) {
    return (
      <>
        <Results
          pack={pack}
          result={data.result}
          unlocked={data.unlocked}
          guest={!!guest}
          ad={data.ad}
          toast={toast}
          onNotifyHost={guest ? notifyHost : undefined}
          onUnlock={() => setPurchase("pack")}
          onPass={() => setPurchase("pack")}
          onNext={
            nextPack
              ? async () => {
                  if (replayBusy) return;
                  setReplayBusy(true);
                  try {
                    replay(
                      nextPack,
                      selectFive(nextPack, recent(nextPack)),
                      guest ? { room: id, guest } : undefined,
                    );
                  } catch (e) {
                    setError((e as Error).message);
                    setReplayBusy(false);
                  }
                }
              : undefined
          }
          nextTitle={guest ? "" : nextPack?.title}
          onAdReward={async () => {
            await claimAdBonus(id, guest);
            refresh();
          }}
          replayBusy={replayBusy}
          again={async () => {
            if (replayBusy) return;
            setReplayBusy(true);
            setError("");
            try {
              const ids = await redeal(id, guest, pack);
              replay(pack, ids, guest ? { room: id, guest } : undefined);
            } catch (e) {
              setError((e as Error).message);
              setReplayBusy(false);
            }
          }}
          home={() => go("/")}
        />
        {purchase && (
          <Purchase
            pack={pack}
            initial={purchase}
            cancel={() => setPurchase(null)}
            remaining={data.result.locked}
            confirm={async (product, applyOnly, signal) => {
              try {
                await unlockRoom(id, guest, product, pack, applyOnly, signal);
                if (signal.aborted) return;
              } catch (e) {
                if ((e as { code?: string }).code === "ALREADY_UNLOCKED") {
                  setPurchase(null);
                  refresh();
                  toast("이미 이 방의 결과가 열렸어요");
                  return;
                }
                throw e;
              }

              refresh();
              setPurchase(null);
              toast(
                product === "pack"
                  ? "전 팩 패스를 적용했어요"
                  : "이번 방의 결과를 열었어요",
              );
            }}
          />
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {switcher}
      </>
    );
  }
  return (
    <>
      {guest ? (
        step === "answer" ? (
          <CardStack
            guest
            questions={data.questions}
            answers={answers}
            change={change}
            busy={busy}
            finish={() => {
              if (busy) return;
              setError("");
              setBusy(true);
              sessionStorage.setItem(key + ".send", "1");
              if (queued) {
                window.dispatchEvent(new Event("online"));
              } else setQueued(true);
            }}
          />
        ) : (
          <section className="room-sketch room-received">
            <h1 className="screen-title">받은 카드</h1>
            <img
              className="room-envelope"
              src={asset("sketch/envelope.png")}
              alt=""
            />
            <div className="paper-sheet room-letter">
              <span>속마음 5장</span>
              <h2>
                {data.nick ? data.nick + "님이" : "누군가"} 카드 5장을 보냈어요
              </h2>
              <p>다섯 장에 답하면 둘 다 좋다고 한 카드만 열려요.</p>
              <blockquote>{data.questions[2]?.question}</blockquote>
            </div>
            <button className="cta" onClick={() => go(next("answer"))}>
              나도 답할래
              <ArrowRight size={18} />
            </button>
          </section>
        )
      ) : (
        <section className="room-sketch room-share">
          <h1 className="screen-title">공유하기</h1>
          <img
            className="room-envelope"
            src={asset("sketch/envelope.png")}
            alt=""
          />
          <h2 className="room-ready">
            <span className="highlighter">카드 5장이 준비됐어요!</span>
          </h2>
          <label className="sender-nick">보내는 이름 <span>(선택)</span>
            <input value={nick ?? data.nick} maxLength={6} autoComplete="nickname" placeholder="누군가"
              onChange={event => setNick(event.target.value)} />
          </label>
          {shared && shareMissionAvailable() && <span className="mission-badge">하루 한 번 · 카드 보내고 5원 받기</span>}
          <div className="room-share-actions">
            <button
              className="choice-row room-share-action"
              disabled={!href || sending}
              onClick={() => void sendInvitation(false)}
            >
              <img src={asset("sketch/talk.png")} alt="" />
              카톡으로 보내기
              <ChevronRight className="row-chevron" aria-hidden="true" />
            </button>
            <button
              className="choice-row room-share-action"
              disabled={!href || sending}
              onClick={() => void sendInvitation(true)}
            >
              <LinkIcon className="room-link-icon" aria-hidden="true" />
              링크 복사
              <ChevronRight className="row-chevron" aria-hidden="true" />
            </button>
          </div>
          <div className="room-wait" role="status">
            {sharedOnce && <span className="delivery-badge">{data.delivery === "열람함" ? "열람함" : "보냄"}</span>}
            <h3><Clock3 aria-hidden="true" />{sharedOnce ? "상대 답변을 기다리는 중이에요" : "아직 보내지 않았어요"}</h3>
          </div>
          <p className="link-expiry">이 링크는 7일간 유효해요 · 다른 사람에게 보내지 마세요</p>
          <details className="room-share-details sent-preview">
            <summary>내가 보낸 5장</summary>
            <ol>{data.questions.map(q => <li key={q.id}>{q.question}</li>)}</ol>
          </details>
          <details className="room-share-details" ref={shareDetails}>
            <summary>초대 링크 보기</summary>
            <label className="link-input">
              {shared ? "초대 링크" : "모의 초대 링크"}
              <input
                ref={linkInput}
                value={href}
                readOnly
                onCopy={event => {
                  if (!href || !event.nativeEvent.isTrusted || !event.clipboardData) return;
                  event.clipboardData.setData("text/plain", href);
                  event.preventDefault();
                  // ClipboardEvent data must be written during the trusted event.
                  void saveShareNickname().then(() => afterShare(true)).catch(() => {
                    setError("링크를 복사했지만 이름을 저장하지 못했어요. 이름을 확인하고 다시 복사해주세요.");
                  });
                }}
                onFocus={(e) => e.target.select()}
              />
            </label>
            {fallback && (
              <small role="status">위 링크를 선택해 직접 복사해주세요.</small>
            )}
            <button className="text-btn" onClick={() => go("/library")}>내 카드함</button>
            {switcher}
          </details>
        </section>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {guest && switcher}
    </>
  );
}
