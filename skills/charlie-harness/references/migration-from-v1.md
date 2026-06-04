# 참조 · v1 프로즈 하네스 → v2 워크플로우 네이티브 마이그레이션

> 기존 `harness`(v1, 프로즈 오케스트레이터)로 구축한 도메인 하네스를 `charlie-harness`(v2, 워크플로우 네이티브)로 점진 이전하는 단계별 가이드. v1 산출물을 v2 대응물로 매핑하고, 산문 오케스트레이터를 `{domain}.js` 워크플로우로 변환하며, 산문 데이터 계약을 스키마로 추출하고, 트리거 스킬 + 매니페스트를 도입하는 절차를 다룬다. **v1과 v2는 공존 가능하다** — 빅뱅 재작성 금지.

## 목차 (ToC)

1. 언제 마이그레이션하는가 (그리고 언제 안 하는가)
2. v1 → v2 산출물 매핑 (한눈에)
3. 단계별 절차
   - 3.1 Audit — 기존 하네스 인벤토리
   - 3.2 산문 데이터 계약 → 스키마 추출
   - 3.3 산문 오케스트레이터 → `{domain}.js` 변환
   - 3.4 에이전트 `.md` 잔존·축소 (agentType 참조)
   - 3.5 두꺼운 오케스트레이터 스킬 → 얇은 트리거 스킬
   - 3.6 manifest.json (SSOT) 도입
   - 3.7 CLAUDE.md 포인터 재작성
4. 산문 패턴 → 워크플로우 관용구 디코더 링
5. 공존(compatibility) 전략 — v1·v2 동시 운용
6. 마이그레이션 체크리스트
7. 흔한 함정 (anti-patterns)

---

## 1. 언제 마이그레이션하는가 (그리고 언제 안 하는가)

마이그레이션은 비용이 든다. v1 하네스가 **다음 증상**을 보일 때만 이전한다. 증상이 없으면 v1을 그대로 둔다(원칙: 02-design §8 Non-goals — v1을 삭제하지 않는다).

| 마이그레이션 신호 | 대응 v1 한계 |
|------------------|-------------|
| 같은 도메인 하네스를 2회 빌드했더니 에이전트 수·단계가 달라짐 | L5 비결정 제어흐름 |
| 에이전트 간 산출물 shape이 자주 깨짐, "경계면 버그" 반복 | L1 프로즈 계약 무강제 |
| 팬아웃 5~7 에이전트 × opus = 토큰 폭증 | L3 블랭킷 opus |
| 8단계 중 7단계 성공해도 처음부터 재실행 | L7 전량 재실행 |
| "팀이 돈다"고 믿었는데 조용히 단일 에이전트 폴백 | L2 무성 degradation |

**마이그레이션하지 않는 경우:** 일회성 하네스, 토론(SendMessage 실시간 합의)이 본질인 하네스(02-design §8), 인간 인-더-루프 만족도 판단이 핵심인 하네스. 이런 단계는 v2에서도 `agent()` 멀티-퍼스펙티브 또는 하이브리드로만 근사되므로 강제 이전 이득이 작다.

---

## 2. v1 → v2 산출물 매핑 (한눈에)

| v1 산출물 | v2 대응물 | 변환 성격 | 비고 |
|----------|----------|----------|------|
| `.claude/agents/{role}.md` | `.claude/agents/{role}.md` (유지·축소) | **거의 유지** | `agentType`으로 워크플로우가 참조. 팀 통신 프로토콜 섹션은 제거(워크플로우가 조율) |
| 오케스트레이터 스킬 `SKILL.md` (산문) | `.claude/workflows/{domain}.js` (코드) | **완전 변환** | Phase·루프·조건·팬아웃을 JS로 컴파일 |
| 오케스트레이터 description (트리거) | `{domain}-harness/SKILL.md` (얇은 트리거 스킬) | **분리** | description만 이식, 본문은 `Workflow({name})` 호출 한 줄 |
| 산문 "데이터 shape" 계약 (예: eval_metadata.json, grading.json, 에이전트 I/O) | `.charlie/schemas/{name}.json` (JSON Schema) | **추출·형식화** | `agent({schema})` 인자로 주입 |
| "1회 재시도", "교차 비교하라" 권고 문장 | 워크플로우 `verify` 스테이지 (코드) | **코드화** | 적대적 검증 단계로 박음 |
| 역할 스킬 `{role}/SKILL.md` | `{role}/SKILL.md` (선택적 유지·축소) | **유지 가능** | 절차 스킬은 잔존. 단 오케스트레이션 로직은 빼서 워크플로우로 |
| CLAUDE.md 하네스 포인터 + 변경 이력 | CLAUDE.md 포인터 (워크플로우 가리킴) + 변경 이력 | **재작성** | 트리거 대상이 오케스트레이터 스킬 → 트리거 스킬/워크플로우 |
| (없음) | `.charlie/manifest.json` | **신규 도입** | SSOT — 에이전트·스킬·워크플로우·스키마 레지스트리 |

핵심: **에이전트 `.md`는 살아남고, 오케스트레이터 산문만 죽는다.** 가장 큰 작업은 오케스트레이터 스킬 본문을 `{domain}.js`로 옮기는 것이다.

---

## 3. 단계별 절차

빌더 워크플로우(`build-harness.js`)의 `Audit` phase가 기존 `.claude` 스캔 시 v1 잔재를 발견하면 "마이그레이션 분기"로 진입한다. 아래는 그 수동·반자동 절차다.

### 3.1 Audit — 기존 하네스 인벤토리

이전 전에 무엇이 있는지 확정한다. drift 자체가 v1 한계(L4)이므로, 인벤토리는 **파일 시스템을 진실로** 삼는다(오케스트레이터 산문의 로스터가 아니라).

1. `프로젝트/.claude/agents/*.md` 나열 → 역할·`agentType`(빌트인/커스텀)·필수 섹션 존재 확인.
2. `프로젝트/.claude/skills/*/SKILL.md` 나열 → 오케스트레이터 스킬과 역할 스킬 분류.
3. 오케스트레이터 스킬 본문에서 다음을 추출(다음 단계 입력):
   - Phase 목록·순서 → `meta.phases` 후보
   - 팬아웃/파이프라인/생성-검증 등 패턴 표기 → 워크플로우 관용구(§4)
   - "데이터 전달 프로토콜" 표의 파일명 컨벤션·I/O shape → 스키마 후보(§3.2)
   - "에러 핸들링" 권고("1회 재시도", "출처 병기") → verify 스테이지 사양
4. CLAUDE.md 변경 이력 → v2 CLAUDE.md로 **이력 보존**(퇴행 추적 끊지 않기).
5. 인벤토리를 사용자에게 요약 보고 후 이전 범위 확인.

### 3.2 산문 데이터 계약 → 스키마 추출

v1의 약점 L1(프로즈 계약 무강제)을 푸는 핵심 단계. 산문 속 "데이터 shape" 서술을 JSON Schema 객체로 추출하여 `agent(prompt, {schema})` 인자로 박는다 — 검증 레이어가 강제하고 불일치 시 모델이 자동 재시도한다.

**추출 규칙:**
- 산문 문장에서 필드·타입·필수 여부를 식별 → `properties` + `required`.
- v1 표준 스키마(02-design §5)에 매핑되면 라이브러리 재사용: `finding.schema.json`(리뷰/QA 발견 `{file,line,title,severity,evidence}`), `verdict.schema.json`(적대적 판정 `{claim,refuted,confidence,reason}`).
- **스키마 과적합 금지(R5):** 창의적 산출물은 자유서술 필드를 허용하고 구조에만 검증을 건다. 너무 엄격한 스키마는 산출물을 제약한다.

**변환 예 (산문 → 스키마):**

v1 산문:
> 각 분석가는 발견을 `{phase}_{agent}_findings.md`에 쓴다. 각 발견은 파일 경로, 라인, 제목, 심각도(critical/high/medium/low), 근거를 포함한다.

v2 스키마 (`finding.schema.json` 재사용):
```json
{
  "type": "object",
  "properties": {
    "findings": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "file": { "type": "string" },
          "line": { "type": "integer" },
          "title": { "type": "string" },
          "severity": { "enum": ["critical", "high", "medium", "low"] },
          "evidence": { "type": "string" }
        },
        "required": ["file", "title", "severity", "evidence"]
      }
    }
  },
  "required": ["findings"]
}
```
워크플로우에서: `agent(prompt, { schema: findingSchema, model: 'sonnet', label: 'analyze' })` — 파싱 불필요, 검증된 객체 반환.

### 3.3 산문 오케스트레이터 → `{domain}.js` 변환

가장 큰 단계. v1 오케스트레이터 스킬 본문(Phase 구조 + 데이터 흐름 + 에러 핸들링)을 결정적 JS로 컴파일한다.

**변환 절차:**

1. **`meta` 리터럴 작성.** v1 Phase 목록을 `meta.phases`로 옮긴다. 반드시 **순수 리터럴**(변수·함수·스프레드 금지). `meta.phases`의 title은 본문 `phase()` 호출과 **정확히 일치**해야 한다.
2. **제어 흐름 식별.** v1 산문의 "순차/병렬/조건/루프"를 §4 디코더 링으로 워크플로우 관용구에 매핑. **기본은 `pipeline(items, ...stages)`** — 단계 간 배리어 없음. `parallel()`은 genuine cross-item 의존(dedup/merge/early-exit/상호참조)일 때만, 코멘트로 정당화.
3. **각 에이전트 호출을 `agent()`로.** 모든 cross-agent 산출물은 `{schema}` 지정(§3.2). 모델 티어는 **역할별**: 수집/추출/포맷 → `'haiku'`/`'sonnet'`, 합성/검증/설계 → `'opus'`. 세션 모델 상속이 기본이며, 더 싼 티어가 명확히 맞을 때만 명시. **블랭킷 opus 금지**(v1 L3 정면 해소).
4. **검증을 코드로.** v1의 "교차 비교하라"·"1회 재시도" 권고를 `verify` 스테이지로 코드화 — 다수결 refute 또는 perspective-diverse. 모든 생성물에 필수.
5. **드롭/캡을 `log()`로.** v1의 "누락 명시" 권고를 `log()` 호출로. 무성 truncation 금지.
6. **금지 API 회피.** `Date.now()`/`Math.random()`/argless `new Date()` 금지(resume 깨짐). 타임스탬프는 args 주입 또는 인덱스 기반 변형.
7. **동적 루프는 `budget.total` 가드.** target 미설정 시 `remaining()`은 Infinity이므로 무한 팬아웃 위험. `budget.total` 존재 시에만 깊이 확장.

**산문 vs 워크플로우 골격 대조:**

v1 (산문 오케스트레이터, 발췌):
> Phase 2: 5개 차원을 병렬 수집(서브 에이전트). Phase 3: 각 수집 결과를 검증(1회 재시도). Phase 4: 통합 보고서 합성.

v2 (`{domain}.js`, 골격):
```js
export const meta = {                       // 순수 리터럴 — 변수/호출/스프레드 금지
  name: 'review',
  description: 'N차원 리뷰 + 적대적 검증 + 합성',
  phases: [
    { title: 'Collect',   detail: '차원별 독립 수집' },
    { title: 'Verify',    detail: '발견 적대적 검증' },
    { title: 'Synthesize', detail: '통합 보고서 합성' },
  ],
}

export default async function ({ agent, pipeline, phase, log, budget, args }) {
  const dimensions = args.dimensions; // 입력 주입 (now()/random() 금지)

  // DEFAULT pipeline: 차원별 독립 진행, 단계 간 배리어 없음 (v1 Phase 배리어 제거 → 지연 단축)
  const reviewed = await pipeline(
    dimensions,
    // stage 1 — Collect (수집 역할: 저렴 티어)
    (prev, dim, i) => {
      phase('Collect');
      return agent(`차원 ${dim} 수집`, { schema: findingSchema, model: 'sonnet', label: `collect-${i}` });
    },
    // stage 2 — Verify (적대적: perspective-diverse, opus)
    (collected, dim, i) => {
      phase('Verify');
      return agent(`다음 발견을 반증하라: ${JSON.stringify(collected)}`,
        { schema: verdictSchema, model: 'opus', label: `verify-${i}` });
    },
  );

  // dedup/merge는 cross-item 의존 → 여기서만 배리어 정당(합성 1회)
  phase('Synthesize');
  const survived = reviewed.filter(Boolean);              // 스킵은 null → 가시화
  if (survived.length < dimensions.length) {
    log(`dropped ${dimensions.length - survived.length} dimensions`); // 무성 truncation 금지
  }
  return agent(`검증 통과 발견을 통합 보고서로 합성: ${JSON.stringify(survived)}`,
    { schema: reportSchema, model: 'opus', label: 'synthesize', phase: 'Synthesize' });
}
```
주의: 위 골격은 `wf-producer-verifier.js`/`wf-pipeline.js` 템플릿의 채워넣기 형태와 동일하다. 상세 관용구는 `references/workflow-orchestration-patterns.md`, 검증 변형은 `references/verification-patterns.md` 참조.

### 3.4 에이전트 `.md` 잔존·축소 (agentType 참조)

에이전트 정의는 **유지**한다(원칙: 에이전트=누가 / 스킬·워크플로우=어떻게 분리 계승). 단 다음을 축소·제거:

- **제거:** `## 팀 통신 프로토콜` 섹션 — SendMessage/TaskCreate 기반 자체 조율은 워크플로우(`pipeline`/`parallel`)가 결정적으로 대체. 토론 본질 단계만 예외(멀티-퍼스펙티브 `agent()`).
- **제거:** 산문 오케스트레이션 지시(누가 누구에게 데이터 넘김) — 워크플로우 스테이지가 소유.
- **유지:** 핵심 역할, 작업 원칙, 에러 핸들링, 페르소나.
- **연결:** 워크플로우의 `agent(prompt, { agentType: '{role}' })`가 이 `.md`를 참조. 빌트인 타입이라도 정의 파일은 유지.

### 3.5 두꺼운 오케스트레이터 스킬 → 얇은 트리거 스킬

워크플로우는 키워드로 자동 발동하지 않는다(R2). 따라서 v1 오케스트레이터 스킬을 **얇은 트리거 스킬** `{domain}-harness/SKILL.md`로 대체한다. 본문은 최소화 — "이 도메인 요청이면 `Workflow({name: '{domain}'})`를 호출하라" + 적극적("pushy") 트리거 description + 후속 작업 키워드. 무거운 로직은 전부 `{domain}.js`에 있다.

이식 대상:
- v1 오케스트레이터의 description(트리거 표현, 후속 키워드 "다시 실행/재실행/업데이트/수정/보완")을 트리거 스킬 description으로 그대로 이전.
- 본문은 `Workflow({name, args})` 호출 + 인자 매핑(사용자 요청 → args)만.

### 3.6 manifest.json (SSOT) 도입

v1엔 없던 신규 산출물. v1 L4(오케스트레이터 drift) 정면 해소. `.charlie/manifest.json`이 에이전트·스킬·워크플로우·스키마를 단일 등록한다. 워크플로우 스크립트가 이 매니페스트를 참조 → 별도 로스터 중복 제거.

- Audit(§3.1) 인벤토리 결과를 매니페스트 엔트리로 직렬화.
- 이후 모든 추가/변경은 매니페스트를 통해서만 등록 → 산문 로스터와의 drift 구조적 차단.
- 스키마는 `harness-spec.schema.json`로 빌드 입력(roles, data_flow, execution_pattern, model_tiers)을 검증.

### 3.7 CLAUDE.md 포인터 재작성

v1 CLAUDE.md는 오케스트레이터 스킬을 트리거 대상으로 가리켰다. v2는 **트리거 스킬/워크플로우**를 가리키도록 재작성하되, **변경 이력 테이블은 보존**한다(퇴행 추적 연속성).

- 트리거 규칙: "{도메인} 작업 → `{domain}-harness` 스킬(→ `Workflow({name})`)".
- 변경 이력에 마이그레이션 항목 추가: 날짜·"v1→v2 워크플로우 이전"·대상·사유.
- CLAUDE.md에 넣지 않는 것(v1 계승): 에이전트/스킬 목록(매니페스트가 소유), 디렉토리 구조.

---

## 4. 산문 패턴 → 워크플로우 관용구 디코더 링

v1 산문에서 자주 쓰던 표현을 v2 코드로 기계적으로 번역하는 표.

| v1 산문 표현 | v2 워크플로우 관용구 | 주의 |
|-------------|---------------------|------|
| "순차 의존 작업 / 파이프라인" | `pipeline(items, ...stages)` | **기본값.** 단계 간 배리어 없음 |
| "병렬 독립 수집(팬아웃)" 후 단순 진행 | `pipeline`의 stage 1 (배리어 불필요) | 합산이 cross-item 아니면 `parallel` 불필요 |
| "팬아웃/팬인" + dedup/merge | `parallel(thunks)` + 합성 1회 | 배리어 정당: cross-item 의존. 코멘트로 명시 |
| "생성 후 품질 검수(생성-검증)" | `pipeline(items, generate, verify)` | verify는 적대적(다수결/perspective-diverse) |
| "각 모듈 완성 직후 점진 QA" | `pipeline` 내 stage로 verify 인라인 | 전량 후 1회 검증 금지(v1 incremental QA 계승) |
| "감독자가 동적 분배" | discovered items에 대한 `pipeline` | work-list 동적 → `budget.total` 가드 |
| "상위→하위 재귀 위임(계층)" | `workflow(name, args)` 인라인 서브스텝 | 1단계 중첩만 |
| "전문가 풀에서 상황별 선택" | 조건 분기로 `agent({agentType})` 선택 | pipeline 변형 |
| "1회 재시도 후 진행" | `schema` 자동 재시도 + `.filter(Boolean)` | 스킵 null 가시화 |
| "교차 비교하라" | `verdict` 스키마 verify 스테이지 | 코드, 권고 아님 |
| "누락은 보고서에 명시" | `log(dropped ...)` | 무성 truncation 금지 |
| "모든 에이전트 model: opus" | **삭제.** 역할별 티어로 분화 | 수집=haiku/sonnet, 합성/검증=opus |

---

## 5. 공존(compatibility) 전략 — v1·v2 동시 운용

**v1과 v2는 같은 프로젝트에서 공존할 수 있다.** 빅뱅 재작성은 금지하고 도메인 단위로 점진 이전한다.

| 공존 측면 | 설명 |
|----------|------|
| **디렉토리 비충돌** | v1 산출물(`.claude/agents/`, `.claude/skills/`)과 v2 신규(`.claude/workflows/`, `.charlie/`)는 경로가 겹치지 않는다. 에이전트 `.md`는 양쪽이 공유. |
| **도메인별 이전** | 프로젝트에 A·B 두 도메인 하네스가 있으면, A만 v2로 이전하고 B는 v1 산문 오케스트레이터로 둔다. 각 도메인은 독립. |
| **트리거 격리** | v1 오케스트레이터 스킬과 v2 트리거 스킬은 description으로 분리 트리거. 이전한 도메인은 v1 오케스트레이터 스킬을 비활성/삭제하여 **이중 트리거 방지**(near-miss 충돌 검증 필수). |
| **에이전트 재사용** | v2 워크플로우의 `agent({agentType})`와 v1 팀의 멤버가 **같은 `.md`를 공유** 가능. 단 v1이 참조하던 "팀 통신 프로토콜" 섹션을 제거하면 v1 팀 모드가 영향받으므로, 공유 에이전트는 해당 섹션을 마지막에 제거(B 도메인까지 이전 후). |
| **점진 롤백** | v2 워크플로우가 문제면 해당 도메인의 트리거 스킬을 끄고 v1 오케스트레이터 스킬을 재활성 — 에이전트 `.md`가 보존되므로 즉시 가능. |
| **매니페스트 부분 등록** | manifest.json은 이전된 도메인만 등록. 미이전 도메인은 v1 방식 유지(매니페스트 누락이 에러 아님). |

**이중 트리거 방지가 공존의 핵심 리스크다.** 한 도메인을 이전하면 반드시 v1 오케스트레이터 스킬 description을 비활성화하여, 같은 요청에 v1·v2가 동시 발동하지 않게 한다. 트리거 검증(should-trigger / should-NOT-trigger, near-miss)으로 확인.

---

## 6. 마이그레이션 체크리스트

도메인 1개 이전 완료 시 확인:

- [ ] **Audit 완료** — 파일 시스템 기준 인벤토리 작성(산문 로스터 아님), 사용자에게 보고·범위 확인
- [ ] **스키마 추출** — 산문 데이터 shape → `.charlie/schemas/*.json`, 라이브러리(`finding`/`verdict`) 재사용 검토, 과적합 회피(자유서술 허용)
- [ ] **워크플로우 변환** — 오케스트레이터 산문 → `.claude/workflows/{domain}.js`
  - [ ] `meta`가 순수 리터럴, `meta.phases` title이 `phase()` 호출과 일치
  - [ ] **기본 `pipeline`**, `parallel` 배리어는 cross-item 의존일 때만(코멘트 정당화)
  - [ ] 모든 cross-agent 산출물에 `{schema}`
  - [ ] 모델 티어 역할별(수집=haiku/sonnet, 합성/검증=opus), **블랭킷 opus 제거**
  - [ ] 모든 생성물에 적대적 verify 스테이지(다수결/perspective-diverse)
  - [ ] 드롭/캡 `log()`로 명시, 스킵 `.filter(Boolean)` 가시화
  - [ ] `Date.now()`/`Math.random()`/argless `new Date()` 없음, 타임스탬프 args/인덱스
  - [ ] 동적 루프 `budget.total` 가드(remaining() Infinity 주의)
- [ ] **에이전트 `.md` 축소** — 팀 통신 프로토콜·산문 오케스트레이션 제거, 역할/원칙/페르소나 유지, `agentType` 연결
- [ ] **얇은 트리거 스킬** — `{domain}-harness/SKILL.md`, 본문은 `Workflow({name})` 호출, description 적극적+후속 키워드 이식
- [ ] **manifest.json** — `.charlie/manifest.json`에 에이전트·스킬·워크플로우·스키마 등록(SSOT)
- [ ] **CLAUDE.md 재작성** — 포인터를 트리거 스킬/워크플로우로, **변경 이력 보존** + 마이그레이션 항목 추가
- [ ] **이중 트리거 방지** — v1 오케스트레이터 스킬 비활성화, near-miss 트리거 검증
- [ ] **공존 무결성** — 미이전 도메인 v1 동작 유지, 공유 에이전트 `.md` 미파손
- [ ] **resume 검증** — 동일 스크립트+args 재실행 시 캐시 히트(저널 기반 재개) 확인

---

## 7. 흔한 함정 (anti-patterns)

| 함정 | 왜 나쁜가 | 올바른 방향 |
|------|----------|-----------|
| **산문을 그대로 한 거대 `agent()` prompt로 이식** | 비결정성 그대로(L5 미해소). 워크플로우 이득 없음 | 제어 흐름을 JS pipeline/parallel로 분해 |
| **모든 스테이지를 `parallel()`로** | 불필요한 배리어 → 지연 증가(E 이득 상실) | 기본 `pipeline`, 배리어는 cross-item 의존만 |
| **블랭킷 `model: 'opus'` 유지** | v1 L3 그대로. 토큰 폭증 | 역할별 티어. 세션 모델 상속 기본, 싼 티어만 명시 |
| **verify를 산문 코멘트로만** | v1 L6 그대로. 검증 미보장 | verify 스테이지를 코드로(스키마 verdict) |
| **v1 오케스트레이터 스킬 방치** | 이중 트리거, 사용자 혼란 | 이전 즉시 비활성화 |
| **스키마 과도 엄격** | 창의적 산출물 제약(R5) | 자유서술 필드 허용, 구조에만 검증 |
| **`Date.now()`로 타임스탬프** | resume 깨짐(R6) | args 주입 또는 인덱스 기반 |
| **에이전트 `.md` 삭제** | 공존·롤백 불가, 재사용 손실 | `.md` 유지·축소만 |
