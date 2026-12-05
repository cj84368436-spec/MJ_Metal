import { describe, expect, it } from "vitest";
import {
  packs,
  selectFive,
  validateFive,
  matchCards,
  roomPriceKrw,
  roomPrice,
  price,
  passPrice,
  isFree,
  previewCards,
  resultTitle,
  packAfter,
  checkoutProduct,
  Answer,
} from "../src/domain";

const pack = packs[0];
const five = pack.questions.slice(0, 5);
const yes: Answer[] = Array(5).fill("yes");
describe("질문 팩과 선택", () => {
  it("팩별로 15개의 고유 문항, 정확한 가격과 답 3개를 제공한다", () => {
    expect(packs.map((p) => p.price_krw)).toEqual([0, 1100, 1100, 1100]);
    expect(
      new Set(packs.flatMap((p) => p.questions.map((q) => q.id))).size,
    ).toBe(60);
    for (const p of packs) {
      expect(p.questions).toHaveLength(15);
      for (const q of p.questions)
        expect(q.options.map((o) => o.value)).toEqual(["yes", "maybe", "no"]);
    }
  });
  it("직접 선택은 같은 팩의 서로 다른 5장만 허용한다", () => {
    const ids = five.map((q) => q.id);
    expect(validateFive(pack, ids)).toBe(true);
    for (const invalid of [
      ids.slice(1),
      [...ids, ids[0]],
      [...ids.slice(1), ids[1]],
      [...ids.slice(1), "p2-01"],
    ]) {
      expect(validateFive(pack, invalid)).toBe(false);
    }
  });
  it("최근 세 판을 가능한 한 피하고 풀이 소진되면 오래된 판부터 다시 쓴다", () => {
    const rounds: string[][] = [];
    for (let i = 0; i < 3; i++) rounds.push(selectFive(pack, rounds));
    expect(new Set(rounds.flat()).size).toBe(15);
    expect(selectFive(pack, rounds).sort()).toEqual([...rounds[0]].sort());
  });
  it("다음 단계 팩은 4단계로 이어지고 마지막 팩 뒤에는 없다", () => {
    expect(packs.map(packAfter).map((p) => p?.id)).toEqual([
      "pack2",
      "pack3",
      "pack4",
      undefined,
    ]);
  });
});
describe("결과 공개와 잠금 해제", () => {
  it("YES × YES 이외의 여덟 조합은 양방향 모두 아무 카드도 열지 않는다", () => {
    const values: Answer[] = ["yes", "maybe", "no"];
    for (const a of values)
      for (const b of values) {
        if (a === "yes" && b === "yes") continue;
        const result = matchCards(
          five,
          Array(5).fill(a),
          Array(5).fill(b),
          true,
        );
        expect(result).toEqual({
          matched: 0,
          percent: 0,
          opened: [],
          locked: 0,
          sealed: 5,
        });
      }
  });
  it("잠금 해제 전에는 통한 카드 한 장까지, 해제 후에는 통한 카드 전부를 연다", () => {
    const guest: Answer[] = ["yes", "maybe", "yes", "yes", "no"];
    const preview = matchCards(five, yes, guest, false);
    expect(previewCards).toBe(1);
    expect(preview.matched).toBe(3);
    expect(preview.percent).toBe(60);
    expect(preview.opened.map((q) => q.id)).toEqual([five[0].id]);
    expect(preview.locked).toBe(2);
    expect(preview.sealed).toBe(2);
    expect(JSON.stringify(preview)).not.toContain(five[1].question);
    expect(JSON.stringify(preview)).not.toContain(five[3].question);
    const full = matchCards(five, yes, guest, true);
    expect(full.opened.map((q) => q.id)).toEqual([
      five[0].id,
      five[2].id,
      five[3].id,
    ]);
    expect(full.locked).toBe(0);
    expect(full.sealed).toBe(2);
  });
  it("두 장이 통하면 한 장이 잠기고 네 장이 통하면 세 장이 잠긴다", () => {
    const two = matchCards(five, yes, ["yes", "no", "yes", "no", "no"], false);
    expect(two.opened).toHaveLength(1);
    expect(two.locked).toBe(1);
    const four = matchCards(
      five,
      yes,
      ["yes", "yes", "yes", "yes", "no"],
      false,
    );
    expect(four.opened).toHaveLength(1);
    expect(four.locked).toBe(3);
  });
  it("미완료 응답으로 결과를 만들지 않는다", () => {
    expect(() => matchCards(five, yes, [], false)).toThrow();
  });
  it("보상형 광고로 통한 카드 한 장을 더 열고, 해제 뒤에는 영향이 없다", () => {
    const guest: Answer[] = ["yes", "maybe", "yes", "yes", "yes"];
    const bonus = matchCards(five, yes, guest, false, true);
    expect(bonus.opened.map((q) => q.id)).toEqual([
      five[0].id,
      five[2].id,
    ]);
    expect(bonus.locked).toBe(2);
    expect(bonus.adBonusId).toBe(five[2].id);
    expect(JSON.stringify(bonus)).not.toContain(five[4].question);
    const full = matchCards(five, yes, guest, true, true);
    expect(full.opened).toHaveLength(4);
    expect(full.locked).toBe(0);
    expect(full.adBonusId).toBeUndefined();
  });
  it("두 장이 통하면 광고로 두 번째 카드를 열고, 한 장뿐이면 열 카드가 없다", () => {
    const two = matchCards(
      five,
      yes,
      ["yes", "no", "yes", "no", "no"],
      false,
      true,
    );
    expect(two.opened.map((q) => q.id)).toEqual([five[0].id, five[2].id]);
    expect(two.locked).toBe(0);
    expect(two.adBonusId).toBe(five[2].id);
    const one = matchCards(
      five,
      yes,
      ["yes", "no", "no", "no", "no"],
      false,
      true,
    );
    expect(one.opened).toHaveLength(1);
    expect(one.locked).toBe(0);
    expect(one.adBonusId).toBeUndefined();
  });
});
describe("가격 구조", () => {
  it("무료 팩은 표시 가격이 0원이고, 남은 카드는 1,100원에 연다", () => {
    expect(packs.map(isFree)).toEqual([true, false, false, false]);
    expect(price(packs[0])).toBe("무료");
    expect(roomPriceKrw(packs[0])).toBe(1100);
    expect(roomPrice(packs[0])).toBe("1,100원");
    expect(roomPrice(packs[3])).toBe("1,100원");
  });
  it("팩4 단건 가격은 1,100원으로 콘솔 판매가와 같은 숫자를 쓴다", () => {
    expect(roomPriceKrw(packs[3])).toBe(1100);
    // 화면에는 세 자리 구분자가 붙여진다.
    expect(roomPrice(packs[3])).toBe("1,100원");
  });
  it("전 팩 패스는 1,892원이다", () => {
    expect(passPrice).toBe("1,892원");
  });
});
describe("결제창 상품 선택", () => {
  it("버튼에서 고른 상품을 그대로 결제 상품으로 쓴다", () => {
    expect(checkoutProduct("room", false)).toBe("room");
    expect(checkoutProduct("pack", false)).toBe("pack");
  });
  it("패스 보유자는 단건 결제로 내려가지 않고 패스 적용으로 고정한다", () => {
    expect(checkoutProduct("room", true)).toBe("pack");
    expect(checkoutProduct("pack", true)).toBe("pack");
  });
});
it("결과 제목은 상대의 마음을 추측하지 않는다", () => {
  expect(resultTitle(0)).toBe("이번 다섯 장에서 함께 열린 카드가 없어요");
  for (let n = 1; n <= 5; n++) expect(resultTitle(n)).toBe(`5장 중 ${n}장이 통했어요!`);
});
