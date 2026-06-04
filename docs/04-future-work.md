# 04 · 추가 작업 목표 (Future Work)

> charlie-harness v0.1 이후의 작업 백로그. 우선순위 P0(필수)~P3(탐색)로 분류.

## P0 · 정확성·신뢰 (다음 릴리스 전 필수)

| # | 항목 | 근거 | 완료 기준 |
|---|------|------|----------|
| P0-1 | **정적 검증기 스크립트** `scripts/validate-workflow.mjs` | 적대적 리뷰가 잡은 형식 위반(await 누락, export-default 래핑, isolation 오값, 금지 API)을 사람이 아닌 CI가 잡아야 함 | WORKFLOW-CONTRACT C1~C16을 grep/AST로 검사, 위반 시 비0 종료 |
| P0-2 | **생성 워크플로우 dry-run 하네스** | "runnable-shaped"와 "실제 실행"은 다름. 생성된 `{domain}.js`를 mock agent로 1회 드라이런 | mock `agent()`가 스키마 충족 더미 반환, 전 phase 통과 |
| P0-3 | **스키마 ↔ 문서 ↔ 인라인 동기화 검사** | 초기 빌드에서 schema-contracts.md가 SSOT json과 drift | 단일 검사기가 4개 json을 정본으로 doc/인라인 비교 |
| P0-4 | **빌드 워크플로우 자기적용 E2E 테스트** | build-harness.js가 실제로 작은 도메인 하네스를 생성하는지 미검증 | "todo CLI" 같은 장난감 도메인으로 풀 빌드→검증 |

## P1 · 견고성

| # | 항목 | 근거 |
|---|------|------|
| P1-1 | **파이프라인 타이밍 false-positive 방지** | 빌드 리뷰에서 형제 파일 미생성 시점에 verify가 돌아 "파일 없음" 오탐. verify 스테이지에 의존 파일 존재 가드 또는 배리어 분리 |
| P1-2 | **resume 레시피 문서화** | `resumeFromRunId`로 부분 재빌드하는 표준 절차를 migration/README에 명시 |
| P1-3 | **budget 정책 프리셋** | quick/standard/thorough 3단 프리셋 → `budget.total` 자동 매핑 |
| P1-4 | **에러 분류 표준화** | 생성 하네스의 throw vs log(drop) vs null 수렴 가이드라인 코드화 |

## P2 · 사용성·생태계

| # | 항목 | 근거 |
|---|------|------|
| P2-1 | **하네스 갤러리** | research 외 추가 예시(코드리뷰, 마이그레이션, 리서치, 콘텐츠) end-to-end |
| P2-2 | **manifest 기반 `/harness-status` 스킬** | SSOT manifest를 읽어 drift·고아 파일·미등록 워크플로우 보고 |
| P2-3 | **v1→v2 자동 마이그레이터 워크플로우** | 기존 산문 오케스트레이터 스킬을 입력받아 `{domain}.js` 초안 생성 |
| P2-4 | **트리거 정확도 eval** | 생성 트리거 스킬의 should/should-not 트리거 자동 평가 (v1 skill-testing-guide 계승) |

## P3 · 탐색

| # | 항목 | 근거 |
|---|------|------|
| P3-1 | **하이브리드 모드** | 토론 본질 단계는 실시간 팀(SendMessage), 그 외 워크플로우 — 한 하네스 내 혼합 |
| P3-2 | **비용·지연 실측 벤치마크** | 01 문서의 정량 가설(토큰 30~60%↓, 배리어 대비 유휴 2/3↓)을 실측 대조 |
| P3-3 | **워크플로우 합성 품질 judge-panel 튜닝** | Design phase의 아키텍처 후보 점수화 기준 보정 |
| P3-4 | **다국어 트리거 description** | 한/영/일 트리거 키워드 동시 지원 |

## 알려진 제약 (설계상 의도 — 해소 대상 아님)

- 워크플로우는 키워드 자동 트리거 불가 → 얇은 트리거 스킬 필수(구조적).
- 실시간 팀 토론(SendMessage)은 결정적 워크플로우로 완전 대체 불가 → 하이브리드로만.
- 인간 만족도 판단은 스키마로 대체 불가 → 인간 인-더-루프 유지.
- ultracode opt-in 없으면 빌드 워크플로우 실행 부적합(토큰 규모).

## 메트릭 (성공 측정 지표)

1. 생성 `{domain}.js`의 WORKFLOW-CONTRACT 준수율 (목표 100%, 정적 검증기 기준)
2. 빌드 1회당 critical/major 잔존 이슈 수 (목표 0)
3. 스키마 강제로 차단된 경계 불일치 수 (vs v1 산문 계약)
4. 동등 품질 대비 토큰 절감률 (목표 ≥30%)
5. resume 재빌드 캐시 히트율 (목표 변경분 외 100%)
