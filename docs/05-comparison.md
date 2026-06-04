# 05 · 기존 harness(v1) vs charlie-harness(v2) 비교

> v1 = `opensource/harness` (프로즈 오케스트레이터 기반 메타 하네스)
> v2 = `charlie-harness` (Workflow 네이티브 메타 하네스)

## 1. 한눈에 보는 비교

| 축 | v1 harness | v2 charlie-harness |
|----|-----------|-------------------|
| **오케스트레이션 표현** | 산문 마크다운 오케스트레이터 스킬 | 결정적 JavaScript Workflow 스크립트 `{domain}.js` |
| **실행 주체** | 런타임에 메인 모델이 산문을 해석 | Workflow 런타임이 `agent()/pipeline()/parallel()` 결정적 실행 |
| **에이전트 간 계약** | 산문 "데이터 shape" 설명 | JSON Schema + `agent({schema})` 검증·자동 재시도 |
| **검증** | "1회 재시도/교차비교하라" 권고 문장 | 적대적 verify 단계가 코드로 박힘(다수결 refute, perspective-diverse) |
| **모델 정책** | 블랭킷 `model: opus` 강제 | 역할별 티어 (haiku/sonnet 수집·추출, opus 합성·검증) |
| **조율 메커니즘** | `TeamCreate`+`SendMessage`+`TaskCreate` (팀 자체조율) | `pipeline()`/`parallel()` 결정적 제어흐름 + 스키마 핸드오프 |
| **단일 진실 원천(SSOT)** | 없음 — 오케스트레이터가 별도 로스터 유지 → drift | `.charlie/manifest.json` 단일 레지스트리 |
| **실패 처리** | 무성 단일 에이전트 폴백 / 전량 재실행 | throw(큰 소리 실패) + `null` 가시화 + `resumeFromRunId` 저널 재개 |
| **재현성** | 매 실행마다 모델 판단으로 구조 흔들림 | 동일 입력 → 동일 오케스트레이션 구조(100% 캐시 히트) |
| **비용 통제** | 토큰 절약 철학과 모순(opus 강제) | `budget.total` 기반 동적 스케일링 + 티어 다운시프트 |
| **지연(latency)** | Phase별 배리어 동기화 | `pipeline()` 무배리어 — 항목별 독립 진행 |
| **관측 가능성** | 불투명(모델이 뭘 하는지 모름) | `/workflows` 라이브 트리 + `meta.phases` |
| **트리거** | 오케스트레이터 스킬 description 키워드 | 얇은 트리거 스킬 → `Workflow({name})` (워크플로우는 자동 발동 불가) |
| **빌더 자체** | 산문 메타 스킬(Phase 0~7) | 빌드 워크플로우 `build-harness.js` (자기 산출물에 스키마·검증 적용, dogfooding) |
| **진화/유지보수** | 변경 이력 테이블 + 피드백 라우팅(수동) | 변경 이력 유지 + manifest diff + resume로 저렴한 반복 |

## 2. 생성 산출물 비교

| 산출물 | v1 | v2 |
|-------|----|----|
| 에이전트 정의 | `.claude/agents/{name}.md` | `.claude/agents/{name}.md` (계승 — 이제 `agent({agentType})`로 참조) |
| 절차 스킬 | `.claude/skills/{name}/SKILL.md` | `.claude/skills/{name}/SKILL.md` (역할 축소 — 선택적) |
| 오케스트레이터 | `.claude/skills/{domain}-orchestrator/SKILL.md` (산문) | `.claude/workflows/{domain}.js` (코드) + 얇은 `{domain}-harness` 트리거 스킬 |
| 계약 | (없음 — 산문 내 설명) | `.charlie/schemas/*.json` |
| 레지스트리 | (없음) | `.charlie/manifest.json` |
| 포인터 | `CLAUDE.md` (트리거 + 변경 이력) | `CLAUDE.md` (동일) |

## 3. v1 한계 → v2 해소 매핑

| ID | v1 한계 | v2 해소 메커니즘 |
|----|--------|----------------|
| L1 | 프로즈 계약 무강제 | JSON Schema + `agent({schema})` 검증 레이어 |
| L2 | 무성 degradation(4/6 패턴 조용히 폴백) | throw + `.filter(Boolean)` + `log()` 드롭 명시 |
| L3 | 블랭킷 opus(비용 폭증) | 역할별 모델 티어 |
| L4 | 오케스트레이터 로스터 drift | `manifest.json` SSOT |
| L5 | 비결정 제어흐름 | JS `pipeline`/`parallel` 결정적 구조 |
| L6 | 검증이 권고일 뿐 | 적대적 verify 단계 코드화 |
| L7 | 중간 실패 시 전량 재실행 | `resumeFromRunId` 저널 재개 |
| — | 설치 명령 오류(README drift) | 단일 정본 README + 검증 스니펫 |
| — | "Phase" 용어 과부하 | 빌더 phase는 `meta.phases`로 네임스페이스 분리 |

## 4. 계승하는 v1 강점 (버리지 않음)

| v1 강점 | v2 반영 |
|--------|--------|
| 에이전트(누가)/스킬(어떻게) 분리 | 유지 — 에이전트는 `agentType`, 스킬은 절차 |
| Progressive disclosure 3-tier | 유지 — SKILL.md <500줄, references/ 조건부 로드 |
| Phase 선택 감사 매트릭스 | 빌드 워크플로우 Audit 단계로 흡수 |
| 피드백→라우팅 테이블 | 진화 가이드에 유지 |
| QA 경계면 교차 검증 | 스키마 diff + 적대적 verify로 부분 기계화 |
| 정직한 제약 노출 | 유지 — `02-design.md` §8 비범위 명시 |

## 5. 트레이드오프 (v2가 무조건 우월하진 않음)

| 항목 | v1 우위 | v2 우위 |
|------|--------|--------|
| 진입장벽 | ✅ 산문이 읽기 쉬움 | JS 작성 부담(템플릿으로 완화) |
| 실시간 팀 토론 | ✅ SendMessage 즉석 토론 | 멀티-퍼스펙티브 `agent()`로 대체 |
| 자동 트리거 | ✅ 스킬 키워드로 바로 발동 | 트리거 스킬 1겹 필요 |
| 결정성·검증·비용·재현 | | ✅ 전 항목 우위 |
| 결함 내성 | | ✅ resume |

> 결론: 토론이 본질인 소수 단계는 하이브리드(v1식 팀 또는 멀티-퍼스펙티브 agent) 권고. 그 외 전 영역에서 v2가 구조적으로 우월.
