import { describe, expect, it } from "vitest";
import { invitationFromLaunch } from "../src/paths";

const room = "/r/abc123de";
const guest = "G".repeat(43);
const invitation = room + "?j=" + guest;
const qr = room + "?_deploymentId=test&queryParams=" + encodeURIComponent(JSON.stringify({ j: guest }));

describe("토스 초대 링크 진입", () => {
  it("정식 공유 링크와 콘솔 QR 모두 같은 게스트 좌석을 연다", () => {
    expect(invitationFromLaunch("/", "intoss://secret-five" + invitation)).toBe(invitation);
    expect(invitationFromLaunch("/?_deploymentId=test", "intoss-private://secret-five" + qr)).toBe(invitation);
    expect(invitationFromLaunch(qr)).toBe(invitation);
    expect(invitationFromLaunch("/", "intoss://secret-five" + room)).toBe(room);
  });
  it("이미 작성 중인 방과 다른 방의 링크를 섞지 않는다", () => {
    for (const path of [invitation, "/?step=answer", "/library", "/r/other001"]) {
      expect(invitationFromLaunch(path, "intoss://secret-five" + invitation)).toBeUndefined();
    }
  });
  it("잘못된 스킴이나 초대 인수는 무시한다", () => {
    expect(invitationFromLaunch("/", "intoss://other" + invitation)).toBeUndefined();
    expect(invitationFromLaunch(room + "?queryParams=%7B")).toBeUndefined();
    expect(invitationFromLaunch(room + "?queryParams=null")).toBeUndefined();
    expect(invitationFromLaunch("/", "intoss://secret-five" + room + "?j=x")).toBeUndefined();
  });
});
