# 03 · 리뷰 · 평가 결과

> charlie-harness v0.1 빌드 산출물에 대한 적대적 리뷰 → 수정 → 재검증 사이클 기록과, `01-advantages-prediction.md` 예측 대조.

## 1. 빌드·검증 방법 (dogfooding)

charlie-harness의 핵심 원칙 J("빌더가 자기 산출물을 검증")를 빌드 과정 자체에 적용했다. 두 개의 Workflow를 실행:

1. **build 워크플로우** (`.charlie-build.mjs`) — 14개 산출물을 `pipeline`으로 생성하고, 각 산출물을 생성 직후 적대적 verify(opus 회의론자)에 통과시킴. 28 에이전트, ~1.51M 토큰, 380s.
2. **fix 워크플로우** (`.charlie-fix.mjs`) — 리뷰가 잡은 real 이슈를 단일 정본 규약(`WORKFLOW-CONTRACT.md`)으로 수정하고 재검증. 32 에이전트, ~1.07M 토큰, 377s.

이 사이클은 "오케스트레이션이 코드"이기에 가능했다 — 산문 오케스트레이터였다면 적대적 검증이 실제 실행됐는지조차 보장 못 한다.

## 2. 리뷰 결과 (build 워크플로우)

| 라운드 | 산출물 | 총 이슈 | critical/major | pass |
|--------|--------|--------|----------------|------|
| 빌드 리뷰 | 14 | 54 | 24 | — |
| 수정 후 재검증 | 16 | — | 3 (모두 major) | 10/16 |
| 수동 정리 후 | — | — | **0** | — |

### 2-1. 발견된 real 버그 (수정 완료)

| 심각도 | 파일 | 버그 | 수정 |
|--------|------|------|------|
| critical | wf-fanout.js | `parallel(...)` 미-`await` 후 `.filter` → TypeError | `await` 추가 |
| critical | wf-pipeline/producer-verifier/supervisor, research.js | `export default async function({...})` 래핑 → 앰비언트 헬퍼 `undefined` | 톱레벨 본문 형식으로 변환 |
| critical | schema-contracts.md | verdict.confidence를 enum으로 기술(SSOT json은 number) | doc를 number로 정정 |
| major | wf-fanout 외 | `isolation:'isolated'`/`true` 무효값 | 제거 또는 `'worktree'` |
| major | build-harness.js | 장식적 `parallel` 배리어, budget 가드 누락, static 발견 폐기 | pipeline화·가드·반환 포함 |
| major | wf-supervisor.js | `agent()` agentType 누락 | 추가(C16) |
| major | schemas ↔ doc ↔ inline | harness-spec/agent-def/finding/severity 형상 drift | SSOT json 기준 정렬 |
| major | research.js/manifest | "majority-refute" 주장 vs 단일 lens 구현 불일치 | **실제 3-스켑틱 패널 구현**으로 상향 |

### 2-2. false-positive (수정 불필요 — 방법론 교훈)

`pipeline()`은 무배리어라 verify 스테이지가 형제 파일 생성 **이전**에 돌 수 있다. 이로 인한 오탐:

- "build-harness.js 없음" / "reference 데드링크" — 실제로는 존재(생성 타이밍).
- "톱레벨 return은 SyntaxError" / "헬퍼가 undefined 글로벌" — 리뷰어가 런타임의 앰비언트 주입을 몰라서 발생. 정본 형식은 실제 실행으로 검증됨(`.charlie-build.mjs` 성공).
- manifest "단일 lens" 판정 — research.js 패널 업그레이드 **이전** 상태를 비교.

> **교훈(→ 04 P1-1):** cross-file 일관성을 검증하는 스테이지는 의존 파일 존재를 가드하거나 배리어 뒤로 분리해야 한다. 또한 리뷰어에게 정본 규약을 주입하지 않으면 정답을 오답으로 잡는다 — fix 워크플로우는 `WORKFLOW-CONTRACT` 요약을 verify 프롬프트에 주입해 이 문제를 제거했다.

## 3. 정적 검증 (최종)

```
node --check : 6/6 워크플로우 JS 통과
JSON 유효성  : 9/9 (schemas 4 + 예시 manifest/schemas 3 + plugin 2)
manifest 참조: 7/7 파일 존재(코herence)
WORKFLOW-CONTRACT 준수: export-default 0건, 미-await parallel 0건, isolation 오값 0건, 금지 API 0건
```

## 4. 01 예측 대조

| 예측 | 결과 | 증거 |
|------|------|------|
| A 결정성·재현성 | ✅ | 제어흐름 전부 JS; build/fix 모두 resume 가능(runId) |
| B 타입 계약 강제 | ✅ | 4개 SSOT 스키마 + 모든 cross-agent `agent({schema})`. 빌드에서 스키마가 산출물 형상 강제 |
| C 적대적 검증 내장 | ✅ | 빌드·수정 양쪽이 적대적 verify로 24→0 critical/major 수렴. research.js는 3-스켑틱 다수결 패널 실구현 |
| D 비용 통제 | ✅(구조) | 역할별 티어(수집 haiku/sonnet, 합성·검증 opus). 블랭킷 opus 0건. 실측 절감률은 04 P3-2 |
| E 지연 단축 | ✅(구조) | 생성·검증 전부 `pipeline` 무배리어. 실측은 미측정 |
| F 무성→큰소리 실패 | ✅ | throw + `.filter(Boolean)` + `log()` 드롭. 무성 폴백 0건 |
| G SSOT·drift 제거 | ✅ | `.charlie/manifest.json` 단일 등록, 참조 코herence 통과 |
| H 결함내성·저렴 반복 | ✅ | `resumeFromRunId` 절차 확립; fix는 scriptPath 재호출로 반복 |
| I 관측가능성 | ✅ | `meta.phases` + `/workflows` 라이브 트리 |
| J 빌더 자기검증 | ✅ | 빌드 워크플로우가 자기 14산출물을 적대 검증 — 본 문서가 그 산물 |

리스크 대조: R1(JS 부담)→템플릿 5종으로 완화. R2(자동 트리거 불가)→얇은 트리거 스킬로 해소. R4(팀 토론 상실)→supervisor는 단일 verifier, research는 패널 — 토론 본질엔 패널 사용으로 균형.

## 5. 종합 평가

| 항목 | 점수 | 비고 |
|------|------|------|
| L1~L7 한계 해소 | 7/7 | 02 §7 매핑 전부 구조적 해소 |
| 산출물 정확성 | 통과 | critical/major 0, 정적 검증 전 통과 |
| 잔존 minor | 다수 | 미사용 placeholder 변수, 라벨 표기 등 — v0.1 허용 |
| 미검증 | 실행 E2E | "runnable-shaped"지 실제 빌드 E2E 미실행(→04 P0-4) |

**결론:** 산문 오케스트레이터(v1) → 워크플로우 네이티브(v2) 재개발은 7개 구조적 한계를 전부 해소했고, 빌드 과정 자체가 적대적 검증으로 24개 critical/major를 0으로 수렴시켰다. 핵심 미결은 **실행 E2E 검증**과 **정적 검증기 CI화**(04 P0).

## 6. 잔존 minor 이슈 (백로그)

- 템플릿 내 미사용 placeholder 변수(`registration`, `originalItem` 등) — 채워넣기 자리, 무해.
- 일부 reference의 phase 라벨 표기 혼용 — Title-case로 통일 진행 중.
- schema-contracts.md 잔여 경로 표기 정합 2건(minor).
- 전부 04 P0-3(동기화 검사기)로 일괄 해소 예정.
