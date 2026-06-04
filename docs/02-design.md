# 02 · Charlie-Harness 설계 · 개선안

> `harness`(v1, 프로즈 오케스트레이터) → `charlie-harness`(v2, 워크플로우 네이티브 메타 하네스) 재설계 문서. 이 문서는 빌드 SPEC(단일 진실 원천) 역할도 한다 — 생성 에이전트는 이 문서를 계약으로 따른다.

## 1. 핵심 패러다임 전환

```
v1:  도메인 → [에이전트 .md] + [스킬 SKILL.md] + [오케스트레이터 스킬(산문)]
                                                    └ 런타임에 모델이 해석 (비결정적)

v2:  도메인 → [에이전트 .md] + [스킬 SKILL.md] + [워크플로우 .js(결정적)]
                                                    + [스키마 .json(계약)]
                                                    + [얇은 트리거 스킬]
                                                    + [manifest.json(SSOT)]
                                                    └ Workflow 도구가 결정적으로 실행
```

**불변 원칙(v1에서 계승):**
1. 에이전트(누가) / 스킬(어떻게) 분리 유지.
2. Progressive disclosure(3-tier 컨텍스트).
3. 하네스는 진화하는 시스템 — 변경 이력·피드백 루프.
4. 적극적("pushy") 트리거 description.

**새 원칙(v2 도입):**
5. **오케스트레이션은 코드다** — 오케스트레이터 산문 스킬을 결정적 Workflow 스크립트로 컴파일.
6. **계약은 스키마다** — 에이전트 간 경계를 JSON Schema로 강제.
7. **검증은 구조다** — 적대적 검증을 워크플로우 단계로 코드화(권고 아님).
8. **모델 티어는 역할별** — 블랭킷 opus 폐기. 역할 비용 프로파일에 따라 haiku/sonnet/opus.
9. **단일 매니페스트** — 모든 산출물을 manifest.json이 등록(SSOT, drift 차단).
10. **큰 소리 실패** — 무성 폴백 금지. 미충족 의존성은 throw, 드롭은 log().

## 2. 생성되는 하네스의 산출물 구조

도메인 하네스 1개를 빌드하면 대상 프로젝트에 다음이 생성된다:

```
프로젝트/
├── .claude/
│   ├── agents/
│   │   └── {role}.md                 # 에이전트 페르소나 (agentType으로 워크플로우가 참조)
│   ├── skills/
│   │   ├── {role-skill}/SKILL.md      # 절차 스킬 (선택적, 역할 축소)
│   │   └── {domain}-harness/SKILL.md  # ★ 얇은 트리거 스킬 → Workflow({name}) 호출
│   └── workflows/
│       └── {domain}.js                # ★ 결정적 오케스트레이터 (산문 오케스트레이터 대체)
├── .charlie/
│   ├── manifest.json                  # ★ SSOT — 에이전트·스킬·워크플로우·스키마 레지스트리
│   └── schemas/{name}.json            # ★ 에이전트 간 산출물 계약
└── CLAUDE.md                          # 하네스 포인터 + 변경 이력
```

### 왜 얇은 트리거 스킬이 필요한가 (R2 완화)
워크플로우는 키워드로 자동 발동하지 않는다. 따라서 도메인마다 `{domain}-harness` 스킬을 생성하되, 그 본문은 최소화한다 — "이 도메인 요청이면 `Workflow({name: '{domain}'})`를 호출하라"는 지시 + 적극적 트리거 description + 후속 작업 키워드. 무거운 로직은 전부 워크플로우 스크립트에 있다.

## 3. 워크플로우 스크립트 구조 규약

생성되는 모든 `{domain}.js`는 다음을 지킨다:

```js
export const meta = {                      // 순수 리터럴 — 변수/함수/스프레드 금지
  name: '{domain}',
  description: '...',
  phases: [ { title: '...', detail: '...' }, ... ],  // phase() 호출과 제목 일치
}
// 본문: agent()/parallel()/pipeline()/phase()/log()/budget/args 사용
```

**강제 규약(정적 검증 대상):**
- `meta`는 순수 리터럴. `Date.now()`/`Math.random()`/argless `new Date()` 금지.
- **기본은 `pipeline()`.** 배리어(`parallel` 사이 단계)는 cross-item 의존(dedup/merge/early-exit/상호참조)일 때만.
- 모든 cross-agent 산출물은 `schema` 지정.
- 모델 티어 명시: 수집/추출=haiku·sonnet, 합성/검증/설계=opus (역할별, 블랭킷 금지).
- 적대적 검증 단계 필수: 생성물에 대해 verify 스테이지(다수결 refute 또는 perspective-diverse).
- 드롭/캡은 `log()`로 명시(무성 truncation 금지).
- `budget.total` 가드로 동적 스케일링(없으면 Infinity 주의).

## 4. 제공 템플릿 (templates/)

생성기는 도메인 패턴에 맞는 템플릿을 골라 채운다. v1의 6개 팀 패턴 → 워크플로우 관용구로 매핑:

| v1 팀 패턴 | v2 워크플로우 관용구 | 템플릿 파일 |
|-----------|---------------------|-----------|
| 팬아웃/팬인 | `parallel()` 배리어 + dedup + 합성 | `wf-fanout.js` |
| 파이프라인 | `pipeline(items, ...stages)` | `wf-pipeline.js` |
| 생성-검증 | `pipeline(items, generate, verify)` 적대적 | `wf-producer-verifier.js` |
| 전문가 풀 | 조건 분기 `agent({agentType})` 선택 | (pipeline 변형) |
| 감독자 | 동적 work-list + `pipeline` over discovered items | `wf-supervisor.js` |
| 계층 위임 | `workflow()` 인라인 서브스텝(1단계 중첩) | (fanout 변형) |

추가 품질 템플릿: loop-until-dry, judge-panel, multi-modal sweep, completeness critic — `references/verification-patterns.md`에 코드 스니펫.

## 5. 스키마 라이브러리 (schemas/)

v1의 산문 데이터 계약(eval_metadata.json, grading.json, timing.json, 에이전트 I/O shape)을 JSON Schema로 표준화. 빌드 산출물 검증용 메타 스키마:

- `harness-spec.schema.json` — 빌드 입력(도메인 분석 결과): roles[], data_flow, execution_pattern, model_tiers.
- `agent-def.schema.json` — 에이전트 정의 frontmatter + 섹션 존재.
- `finding.schema.json` — 리뷰/QA 발견: {file, line, title, severity, evidence}.
- `verdict.schema.json` — 적대적 검증 판정: {claim, refuted, confidence, reason}.

## 6. 빌더 자체가 워크플로우다 (dogfooding)

`charlie-harness` 메타 스킬은 호출 시 빌드 워크플로우 `build-harness.js`를 실행한다. 빌드 워크플로우 단계:

```
phase('Audit')    → 기존 .charlie/manifest.json·.claude 스캔 (신규/확장/유지보수 분기)
phase('Analyze')  → 도메인 분해: roles, data_flow, execution_pattern, model_tiers (schema)
phase('Design')   → judge-panel: N개 아키텍처 후보 → 점수 → 최적 선택 (schema)
phase('Generate') → parallel: 에이전트.md / 워크플로우.js / 스키마 / 트리거 스킬 / manifest 동시 생성
phase('Verify')   → pipeline: 각 산출물 정적 검증 + 적대적 리뷰 → 발견 verify
phase('Register') → manifest.json·CLAUDE.md 갱신, 변경 이력 기록
```

이로써 빌더가 자기 산출물에 스키마 강제·적대적 검증을 적용한다(원칙 J).

## 7. v1 대비 개선 매핑 (한계 → 해소)

| v1 한계 | v2 해소 | 산출물 |
|--------|---------|-------|
| L1 프로즈 계약 무강제 | JSON Schema + `agent({schema})` | schemas/, 워크플로우 스키마 인자 |
| L2 무성 degradation | throw + `.filter(Boolean)` + log() 드롭 명시 | 워크플로우 규약 §3 |
| L3 블랭킷 opus | 역할별 모델 티어 | model_tiers, agent({model}) |
| L4 오케스트레이터 drift | manifest.json SSOT | .charlie/manifest.json |
| L5 비결정 제어흐름 | JS pipeline/parallel | {domain}.js |
| L6 검증 권고 | 적대적 verify 단계 코드화 | wf-producer-verifier.js, verification-patterns.md |
| L7 전량 재실행 | resumeFromRunId 저널 | 빌드 가이드에 resume 절차 |

추가 개선:
- 설치 명령 오류(v1 RED) → README 단일 정본 + 검증 스니펫.
- "Phase" 용어 과부하 → 빌더 phase는 meta.phases로 명시, 생성 하네스 phase와 네임스페이스 분리.

## 8. 비범위 (Non-goals)

- 팀의 실시간 SendMessage 토론을 완전 대체하지 않는다 — 토론 본질 단계는 멀티-퍼스펙티브 `agent()` 또는 하이브리드 권고.
- v1을 삭제하지 않는다 — `migration-guide.md`로 점진 이전 경로 제공.
- 인간 피드백 루프(만족도 판단)는 여전히 인간 인-더-루프(스키마로 대체 불가).

## 9. 디렉토리 산출물 (charlie-harness 프로젝트 자체)

```
charlie-harness/
├── docs/                              # 01~04 설계·예측·리뷰·향후과제
├── skills/charlie-harness/
│   ├── SKILL.md                       # 메타 스킬 (빌드 워크플로우 트리거 + 워크플로우)
│   ├── references/
│   │   ├── workflow-orchestration-patterns.md
│   │   ├── schema-contracts.md
│   │   ├── verification-patterns.md
│   │   ├── agent-and-skill-design.md  # v1 핵심 계승 (압축)
│   │   └── migration-from-v1.md
│   ├── templates/                     # wf-*.js 워크플로우 템플릿 + build-harness.js
│   └── schemas/                       # *.schema.json
├── examples/research-harness/         # end-to-end 예시 생성 하네스
├── .claude-plugin/{plugin.json, marketplace.json}
├── CLAUDE.md
└── README.md
```
