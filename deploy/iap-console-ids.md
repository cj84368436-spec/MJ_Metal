# 인앱 결제·광고 콘솔 발급 ID (2026-12-01 12:5x 등록)

앱인토스 콘솔 워크스페이스 `킹촌`(36427) / 앱 `우리 썸인가`(`secret-five`, appName `secret-five`).
화면 표시값 그대로 기록.

| 순서 | 상품명 | 유형 | 공급가 | 판매가(콘솔 계산) | 상품 ID |
| --- | --- | --- | ---: | ---: | --- |
| 1 | 전 팩 자유이용 패스 | 비소모품 | 1,720원 | 1,892원 | `ait.0000108885.bbabcbfa.cc949b3a52.6097274051` |
| 2 | 팩4(썸 끝내기) 방 열기 | 소모품 | 1,360원 | 1,496원 | `ait.0000108885.d4475367.141e57c243.6097230111` |
| 3 | 팩1~3 이번 방 열기 | 소모품 | 1,000원 | 1,100원 | `ait.0000108885.de54eab3.c0973c6fb7.6097185260` |

- 세 상품 모두 `노출 중`(2026-12-01부터 노출 시작)으로 등록했다.
- 이미지: 팩1~3 `artifacts/iap-pack2-1024.png`(라벨 없음), 팩4 `artifacts/iap-pack4-labeled-1024.png`, 패스 `artifacts/iap-pass-labeled-1024.png` — 1024×1024, 모두 반려 없이 업로드됨.

## env 매핑

```dotenv
VITE_IAP_SKU_ROOM_STANDARD=ait.0000108885.de54eab3.c0973c6fb7.6097185260
VITE_IAP_SKU_ROOM_PREMIUM=ait.0000108885.d4475367.141e57c243.6097230111
VITE_IAP_SKU_PASS=ait.0000108885.bbabcbfa.cc949b3a52.6097274051
PRICE_ROOM_STANDARD_KRW=1100
PRICE_ROOM_PREMIUM_KRW=1496
PRICE_PASS_KRW=1892
```

검증 서버의 `SKU_ROOM_STANDARD`·`SKU_ROOM_PREMIUM`·`SKU_PASS`에도 같은 값을 넣는다.

## 인앱 광고 (보상형)

- 광고 그룹: `결과 카드 한 장 열기` (리워드 / 보상 단위 `카드` 1개, 2026-12-01 12:56 생성)
- 그룹 URL의 groupId: `ait.v2.live.8ddc816173254ac5`
- 콘솔에서는 "구글의 광고 시스템에 반영된 후 알려드릴게요"로 표시되어 **광고 그룹 ID가 아직 화면에 확정 표기되지 않음**. 반영 후 `VITE_TOSS_REWARDED_AD_GROUP_ID`에 넣기 전에 콘솔에서 그룹 ID를 다시 확인할 것.
- 상태 컬럼: 구글 반영 중(생성 직후). 광고 노출 0회.

## 테스트 빌드

- 최신: 버전 `20261201-5`, deploymentId `01a22ffd-b163-7930-aec6-d011efa6edc4`, 상태 `검토 필요`(심사 제출 안 함). 결과 멘트 6단계 교체·다음 팩 유도 문구/동선 수정본(커밋 `492895e`).
  - 테스트 QR: `artifacts/secret-five-test-qr-v5.png` — `intoss-private://secret-five?_deploymentId=01a22ffd-b163-7930-aec6-d011efa6edc4&host=appsInTossHost` (OpenCV로 디코딩 확인).
  - `검토 요청하기`로 앱 정보 화면에 들어가 확인: 상세 설명 가격 `1,496원`·`1,892원` 유지, 앱 로고 URL(`static.toss.im/appsintoss/36427/live-managed-v1-0472b3b5-…png`)이 새 로고 `artifacts/secret-five-logo-600-v2.png`와 바이트 단위로 동일. 두 단계 모두 `임시저장`만 하고 체크박스·최종 제출은 하지 않았다(검토 요청하기 버튼 비활성 상태).
- 이전: 버전 `20261201-2`, deploymentId `01a22fb5-f0af-7295-82c7-868c33dd5561`, 테스트 QR `artifacts/secret-five-test-qr-v2.png`.
- 주의: 이 `.ait`는 `VITE_IAP_MODE`가 비어 있는 모의 결제 번들이다(빌드 산출물의 env 객체가 `{VITE_DATA_MODE:"shared"}`). 실제 토스 결제창을 띄우려면 출시 env로 다시 빌드해야 한다.
