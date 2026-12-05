// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// .env.local(VITE_DATA_MODE=shared)이 있는 작업 트리에서도 모의 저장소를 쓰도록
// 모듈이 읽히기 전에 환경 변수를 고정한다.
vi.hoisted(() => { vi.stubEnv("VITE_DATA_MODE", "mock"); });
import { Room } from "../src/Room";
import { packs } from "../src/domain";
import { createRoom, myRooms, setNickname, submitGuest, viewRoom } from "../src/mockStore";

const pack = packs[2];
const ids = pack.questions.slice(0, 5).map(q => q.id);
const yes = Array(5).fill("yes");
const go = vi.fn(), replay = vi.fn(), toast = vi.fn();
let id: string, token: string, view: HTMLElement, root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  id = createRoom(pack, ids, yes);
  token = viewRoom(id, null).guestToken;
  await setNickname(id, "보라");
  view = document.createElement("div");
  root = createRoot(view);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function render(guest: string | null) {
  await act(async () => root.render(<Room key={guest ?? "host"} id={id} guest={guest}
    step={null} go={go} replay={replay} toast={toast} />));
}
function click(label: string) {
  const button = Array.from(view.querySelectorAll("button")).find(b => b.textContent?.includes(label));
  expect(button, label).toBeDefined();
  return act(async () => button!.click());
}

it("distinguishes a copy, share request, guest open and submission on return visits", async () => {
  const share = vi.fn().mockRejectedValueOnce(new DOMException("cancel", "AbortError")).mockResolvedValue(undefined);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperties(navigator, {
    share: { configurable: true, value: share },
    clipboard: { configurable: true, value: { writeText } },
  });
  await render(null);
  await click("초대 링크 공유");
  expect(myRooms()[0].delivery).toBe("아직 보내지 않았어요");
  await click("링크 복사");
  expect(writeText.mock.calls[0][0]).toContain("?j=" + token);
  expect(view.querySelector(".room-wait")?.textContent).toBe("링크 복사함");
  expect(myRooms()[0].delivery).toBe("링크 복사함");
  await click("초대 링크 공유");
  const message = share.mock.calls.at(-1)![0].text;
  for (const privateText of ["보라", pack.title, ...pack.questions.map(q => q.question)])
    expect(message).not.toContain(privateText);
  expect(myRooms()[0].delivery).toBe("공유 요청함");
  await render(token);
  expect(view.textContent).toContain("둘 다 고른 카드만 열려요. 각자 고른 답은 따로 공개되지 않아요.");
  await click("첫 카드 답하기");
  expect(go).toHaveBeenCalledWith("/r/" + id + "?j=" + token + "&step=answer");
  expect(myRooms()[0].delivery).toBe("상대가 열었어요");
  await render(null);
  expect(view.querySelector(".room-wait")?.textContent).toBe("상대가 열었어요");
  await click("링크 복사");
  expect(myRooms()[0].delivery).toBe("상대가 열었어요");
  await submitGuest(id, token, yes);
  expect(myRooms()[0].delivery).toBe("답했어요");
});

it.each([false, true])("offers the correct zero-match replay for the guest seat %s", async guest => {
  await submitGuest(id, token, Array(5).fill("maybe"));
  await render(guest ? token : null);
  await click(guest ? "이번엔 내가 보내기" : "가벼운 질문으로 다시 보내기");
  const [nextPack, nextIds, referral] = replay.mock.calls[0];
  expect(nextPack).toBe(guest ? pack : packs[0]);
  expect(new Set(nextIds).size).toBe(5);
  expect(referral).toEqual(guest ? { room: id, guest: token } : undefined);
});

it.each([["이 방의 카드 4장 열기", "room"], ["전 팩 자유이용 패스", "pack"]])(
  "opens the selected offer from %s", async (label, product) => {
    await submitGuest(id, token, yes);
    await render(null);
    await click(label);
    expect(view.querySelector<HTMLInputElement>("dialog input:checked")?.value).toBe(product);
  },
);
