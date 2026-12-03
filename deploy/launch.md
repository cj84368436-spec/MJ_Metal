# 우리 썸인가 실결제 출시 절차

## 1. 콘솔에서 상품과 최종 가격 확정

[상품 등록 자료](../artifacts/iap-console.zip)에 상품 이미지 세 장과 입력용 CSV가 들어 있습니다. 콘솔에서 정산 정보와 인앱 결제 이용 상태를 확인한 뒤 상품을 등록합니다. 공급가는 10원 단위로 입력합니다. 아래 판매가는 부가세 10%를 적용한 등록안입니다.

| 상품 | 유형 | 기존 미리보기 | 공급가 제안 | 콘솔 예상 판매가 |
| --- | --- | ---: | ---: | ---: |
| 팩1~4 이번 방 열기 | 소모품 | 1100원 | 1000원 | 1100원 |
| 기존 팩4 주문 복원 전용 | 소모품 | 1500원 | 1360원 | 1496원 |
| 전 팩 자유이용 패스 | 비소모품 | 1900원 | 1720원 | 1892원 |

판매가는 공급가에 부가세 10%를 더한 금액이고, 공급가는 400원 이상 10원 단위만 입력할 수 있습니다. v2 신규 단건 결제는 네 팩 모두 표준 상품을 씁니다. 기존 팩4 상품 ID는 이전 주문 검증과 복원용으로 유지합니다. 콘솔에서 표준 상품 설명도 네 팩 공통으로 갱신합니다. 앱은 상품 세 개의 SKU를 각각 `VITE_IAP_SKU_ROOM_STANDARD`·`VITE_IAP_SKU_ROOM_PREMIUM`·`VITE_IAP_SKU_PASS`에 넣고, 검증 서버에는 같은 값을 `SKU_ROOM_STANDARD`·`SKU_ROOM_PREMIUM`·`SKU_PASS`와 `PRICE_ROOM_STANDARD_KRW=1100`·`PRICE_ROOM_PREMIUM_KRW=1496`·`PRICE_PASS_KRW=1892`로 넣습니다.

콘솔에서 자동 계산한 판매가와 실제 발급된 SKU 세 개를 기록합니다. 앱은 SDK의 `displayAmount`를 결과 화면과 결제 시트에 표시합니다. 할인과 플랫폼별 가격이 있으면 각 기기의 결제창에서도 확인합니다. 결제와 광고를 포함한 외부 안내 문구에는 확정 가격을 사용합니다.

[앱인토스 인앱 결제 안내](https://developers-apps-in-toss.toss.im/guide/monetization/in-app-payment)

## 2. 운영 DB와 검증 서버 준비

공유 방 테스트 DB와 분리한 운영 Supabase에서 001~005 적용 여부를 확인한 뒤 [006 마이그레이션](../supabase/migrations/006_verified_iap.sql)을 적용한 뒤 007_v2_rooms.sql과 008_share_mission.sql을 순서대로 적용합니다. 운영 DB에서 아래 설정이 false인지 확인합니다. true인 동안 검증 서버는 결제 준비를 거부합니다.

```sql
select test_purchases from secret_five_private.settings;
```

Node 22 이상 서버에 다음 값을 환경변수 또는 비밀 저장소로 주입합니다. 서비스 역할 키와 mTLS 키 파일은 이 서버에서만 사용합니다.

| 서버 변수 | 값 |
| --- | --- |
| `TOSS_MTLS_CERT_FILE` 및 `TOSS_MTLS_KEY_FILE` | 이 미니앱의 주문 조회용 인증서와 개인 키 경로 |
| `SUPABASE_URL` 및 `SUPABASE_SERVICE_ROLE_KEY` | 운영 프로젝트 HTTPS 주소와 서버 전용 키 |
| `SKU_ROOM_STANDARD` 및 `SKU_ROOM_PREMIUM` 및 `SKU_PASS` | 콘솔에서 발급한 세 상품 ID |
| `PRICE_ROOM_STANDARD_KRW` 및 `PRICE_ROOM_PREMIUM_KRW` 및 `PRICE_PASS_KRW` | 위 상품의 확정 원화 가격을 정수로 입력(1100·1496·1892) |
| `PORT` | 서버 수신 포트. 기본값 3000 |

`node supabase/iap/server.mjs`로 시작하고 HTTPS 프록시에서 `POST /iap`와 `OPTIONS /iap`를 전달합니다. 주문 조회는 토스에 mTLS로 연결합니다. 운영 프록시에서 요청률을 제한하고 요청 본문의 익명 키와 방 토큰을 로그에서 제외합니다.

구매 준비 시점의 설정 가격을 집계에 기록합니다. 할인과 수수료 및 환불을 반영한 정산 금액은 콘솔 정산 내역에서 확인합니다. 환불은 앱 복원과 패스 사용 시 검증합니다. 앱을 열기 전에도 반영해야 하는 환불은 운영 대사가 필요합니다. 결제 시간과 방을 연결할 수 없는 주문은 지급을 보류합니다. 지원 담당자가 콘솔에서 주문 번호와 지급 상태를 대조합니다.

## 3. 출시 후보 빌드

프로젝트 루트의 `.env.release.local`에 공개 가능한 값만 설정합니다.

```dotenv
VITE_IAP_MODE=live
VITE_DATA_MODE=shared
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
VITE_IAP_API_URL=
VITE_IAP_SKU_ROOM_STANDARD=
VITE_IAP_SKU_ROOM_PREMIUM=
VITE_IAP_SKU_PASS=
VITE_TOSS_REWARDED_AD_GROUP_ID=
VITE_TOSS_PROMOTION_CODE=
```

`VITE_IAP_API_URL`에는 검증 서버의 HTTPS 주소와 `/iap` 경로를 함께 넣습니다. 운영 광고 그룹 ID가 비어 있으면 출시 빌드에서 광고 버튼이 숨겨집니다. 광고 보상은 SDK 완료 이벤트와 방별 1회 RPC로 지급됩니다. 서버 측 광고 영수증 검증은 별도 작업입니다.

```sh
npm ci
npm test
npm run test:server
npm run build:release
```

서버 테스트는 Docker의 격리된 PostgreSQL 17을 사용합니다. 출시 후보 파일은 루트의 `secret-five.ait`입니다. 저장소의 `artifacts/secret-five.ait`는 공유 방과 모의 결제를 확인하는 테스트 번들입니다. GitHub Pages는 동일 브라우저 저장소에서 역할을 바꾸는 데모입니다.

## 4. 앱인토스 실기기 인수 확인

- 앱인토스 콘솔에서 테스트 버전 QR로 진입합니다. 서로 다른 두 기기로 카톡 초대를 보내고 받은 사람이 가입한 방에서 답한 뒤 두 화면의 공개 카드가 일치하는지 확인합니다. QR 초대는 테스트 버전과 방 경로 및 게스트 키가 같은 링크에 있는지 확인합니다.
- 모든 결과에 전 팩 패스가 보이는지 확인합니다. 첫 한 장은 무료이며 3~5장이 통했을 때만 보상형 광고로 한 장을 더 열 수 있습니다. 한쪽만 고른 카드의 질문과 응답 방향은 비공개여야 합니다.
- 팩1과 팩4에서 결과 가격과 결제 시트 가격을 네이티브 결제창과 비교합니다. 구매자 승인을 받은 기기에서 단건 결제 후 같은 방이 양쪽 모두 열리는지 확인합니다. 취소하면 지급 기록이 생기지 않아야 합니다.
- 패스 구매 후 새 방과 다른 사람이 초대한 방에서 추가 청구 없이 적용되는지 확인합니다. 지급 도중 앱 종료 후 다시 열거나 카드함에서 구매 내역을 복원합니다. 중복 지급과 중복 집계가 없는지 확인합니다.
- 테스트 주문의 환불이 확정된 후 구매 내역을 복원합니다. 다른 유효한 이용권이 없는 방이 다시 잠기는지 확인합니다. 되돌릴 수 없는 실제 결제는 담당자가 승인한 주문으로 진행합니다.
- 운영 광고 그룹으로 광고를 끝까지 본 경우에만 카드 한 장이 열리는지 확인합니다. 중간 종료와 재진입도 확인합니다.
- 콘솔의 고객 문의 연락처와 환불 안내 및 개인정보 처리방침을 실제 운영 정보와 일치시킨 뒤 검수를 요청합니다.

[앱인토스 출시 안내](https://developers-apps-in-toss.toss.im/guide/operation/toss)

5원 미션은 발급된 프로모션 코드와 공유 방 서버를 사용하는 지원 토스 앱에서 동작합니다. 콘솔의 5원 지급액과 사용자별 일일 한도를 확인합니다. 서버가 한국 시간으로 계정과 방 기준으로 하루 한 번을 예약한 뒤 SDK를 호출합니다. 응답이 끊긴 지급 건은 중복 지급을 막기 위해 자동 재지급하지 않습니다.
