# Schema Contracts — 에이전트 경계를 JSON Schema로

> 이 reference는 v1의 **산문 데이터 계약(prose contract)**을 v2의 **JSON Schema 계약**으로 교체하는 방법을 다룬다. 핵심 명제: 에이전트 사이의 경계는 "문장"이 아니라 "스키마"여야 한다(원칙 6, L1 해소). `agent(prompt, {schema})`가 검증 레이어에서 shape를 강제하고 불일치 시 모델이 자동 재시도하므로, 산출물 형식이 결정적이 된다.

## 목차

1. [왜 경계가 스키마가 되는가 (L1)](#1-왜-경계가-스키마가-되는가-l1)
2. [`agent({schema})`의 강제·재시도 메커니즘](#2-agentschema의-강제재시도-메커니즘)
3. [스키마 설계 원칙](#3-스키마-설계-원칙)
4. [표준 메타 스키마 4종](#4-표준-메타-스키마-4종)
5. [Before(프로즈) / After(스키마) 예시](#5-beforeprose--afterschema-예시)
6. [QA 경계면 교차 비교 → 스키마 diff](#6-qa-경계면-교차-비교--스키마-diff)
7. [파이프라인을 통한 스키마 연결](#7-파이프라인을-통한-스키마-연결)
8. [안티패턴 (스키마 과적합, R5)](#8-안티패턴-스키마-과적합-r5)

---

## 1. 왜 경계가 스키마가 되는가 (L1)

v1에서 에이전트 간 산출물 계약은 전부 "LLM이 읽는 문장"으로만 존재했다. 파일 shape, who/how 분리, 모델 정책 — 모두 마크다운 산문이었고 스키마·린터·CI가 없었다. 결과: 버전 drift 3회, 산출물 형식 비결정적(L1).

v2는 경계를 **데이터**로 만든다. 차이는 구조적이다:

| 측면 | v1 프로즈 계약 | v2 스키마 계약 |
|------|---------------|---------------|
| 표현 | 마크다운 문장 ("출력은 file, line, severity를 포함") | JSON Schema 객체 |
| 강제 | 없음 (모델이 매번 재해석) | `agent({schema})` 검증 레이어 |
| 불일치 처리 | 다음 에이전트가 파싱 실패 또는 추측 | 모델 자동 재시도 |
| 파싱 | 호출자가 정규식/문자열 처리 | 불필요 — 검증된 객체 반환 |
| drift 추적 | 불가 | 스키마 버전이 SSOT(`.charlie/schemas/`) |
| 기계 검증 | 불가 | QA 경계면 비교가 스키마 diff로 부분 자동화 |

**원칙:** 한 에이전트의 출력이 다른 에이전트(또는 합성 스테이지)의 입력이 되는 모든 지점은 cross-agent 경계다. 그 경계는 반드시 `schema`를 가진다. 같은 에이전트 내부 자유서술(추론 과정)은 스키마 대상이 아니다 — 경계만 계약한다.

---

## 2. `agent({schema})`의 강제·재시도 메커니즘

`agent(prompt, {schema})`에 JSON Schema 객체를 넘기면:

1. 모델이 산출물을 생성한다.
2. Workflow 런타임이 산출물을 스키마로 검증한다.
3. **검증 통과** → 파싱된 객체를 반환(`JSON.parse` 불필요).
4. **검증 실패** → 모델에게 위반 내용을 피드백하고 자동 재시도. 호출 코드는 재시도를 인지하지 않는다.

따라서 호출부는 항상 valid 객체를 받는다고 가정하고 작성한다:

```js
const finding = await agent(
  `이 diff에서 정합성 버그를 찾아라:\n${diff}`,
  { label: 'find-bug', phase: 'Verify', model: 'opus', schema: FINDING_SCHEMA }
)
// finding.severity 는 enum 중 하나임이 보장됨 — 방어 코드 불필요
if (finding.severity === 'critical') log(`critical: ${finding.title}`)
```

**스키마가 보장하는 것:** 구조(필수 필드 존재, 타입, enum 범위). **보장하지 않는 것:** 내용의 진위. severity가 enum이라고 그 판정이 옳다는 뜻은 아니다. 진위는 §6의 적대적 verify 스테이지(`verdict.schema`)가 담당한다. 스키마는 구조 계약, verify는 내용 계약 — 둘은 직교한다.

---

## 3. 스키마 설계 원칙

| 원칙 | 내용 |
|------|------|
| **경계만 계약** | cross-agent 출력만 스키마. 내부 추론은 자유. |
| **필수와 자유의 분리** | 다운스트림이 분기에 쓰는 필드(severity는 `enum`, refuted는 `boolean`, confidence는 0~1 `number`)는 `required`. 인간이 읽을 서술(reason, evidence)은 자유 `string`(R5 완화). |
| **enum으로 분기 고정** | 제어 흐름이 의존하는 범주형 값(severity 등)은 enum. 모델이 "major-ish" 같은 변형 문자열을 못 만들게. 단 confidence처럼 연속 척도는 `number`(0~1)로. |
| **얕게 유지** | 2~3 depth 이내. 깊은 중첩은 재시도율을 높이고 over-fit 위험. |
| **배열엔 항목 스키마** | `items`로 항목 shape 고정. 빈 배열 허용 여부를 `minItems`로 명시. |
| **`additionalProperties: false`는 선별 적용** | 엄격 검증이 필요한 메타 산출물(agent-def 등)에만. 창의적 산출물엔 자유 필드 허용. |
| **스키마는 `.charlie/schemas/{name}.json`에 등록** | manifest.json이 참조. SSOT(L4). 워크플로우는 import해서 `agent({schema})`에 전달. |

---

## 4. 표준 메타 스키마 4종

빌드 산출물 검증용 표준 스키마. v1의 산문 데이터 계약(eval_metadata.json, grading.json, 에이전트 I/O shape)을 대체한다. 전체 파일은 `schemas/`에 두고 워크플로우에서 import한다.

### 4.1 `harness-spec.schema.json` — 빌드 입력(도메인 분석 결과)

```json
{
  "type": "object",
  "required": ["domain", "roles", "execution_pattern"],
  "additionalProperties": false,
  "properties": {
    "domain": { "type": "string" },
    "roles": {
      "type": "array", "minItems": 1,
      "items": {
        "type": "object",
        "required": ["name", "responsibility", "model_tier", "agent_type"],
        "properties": {
          "name": { "type": "string" },
          "responsibility": { "type": "string" },
          "model_tier": { "enum": ["haiku", "sonnet", "opus"] },
          "agent_type": { "type": "string" }
        }
      }
    },
    "data_flow": { "type": "string" },
    "execution_pattern": {
      "enum": ["fanout", "pipeline", "producer-verifier", "supervisor", "hierarchical", "expert-pool"]
    },
    "schemas_needed": { "type": "array", "items": { "type": "string" } }
  }
}
```

> 모델 티어는 역할별(`roles[].model_tier`)로만 존재한다. 별도 `model_tiers` 맵은 없다 — 단일 진실 원천을 역할 항목에 둬 drift를 막는다. `agent_type`은 워크플로우 `agent({agentType})` 참조의 SSOT다.

### 4.2 `agent-def.schema.json` — 에이전트 정의 frontmatter + 섹션 존재

```json
{
  "type": "object",
  "required": ["name", "description", "required_sections"],
  "additionalProperties": false,
  "properties": {
    "name": { "type": "string", "pattern": "^[a-z0-9][a-z0-9-]*$" },
    "description": { "type": "string" },
    "model": { "enum": ["haiku", "sonnet", "opus"] },
    "agent_type": { "type": "string" },
    "required_sections": {
      "type": "array", "minItems": 1,
      "items": { "type": "string" }
    }
  }
}
```

> `required_sections`는 **문자열 배열**(반드시 존재해야 할 섹션 제목 목록)이지, 섹션→boolean 맵이 아니다. 정적 검증이 이 제목들의 본문 내 존재를 강제한다. 모델 티어 필드명은 `model`(agent-def) — 역할 스펙의 `model_tier`와 구분.

### 4.3 `finding.schema.json` — 리뷰/QA 발견

```json
{
  "type": "object",
  "required": ["file", "title", "severity", "evidence"],
  "properties": {
    "file": { "type": "string" },
    "line": { "type": "integer" },
    "title": { "type": "string" },
    "severity": { "enum": ["critical", "major", "minor", "nit"] },
    "evidence": { "type": "string" },
    "fix": { "type": "string" }
  }
}
```

> 필수: `file`, `title`, `severity`, `evidence`. 선택: `line`, `fix`. severity enum = `critical | major | minor | nit`.

### 4.4 `verdict.schema.json` — 적대적 검증 판정

```json
{
  "type": "object",
  "required": ["claim", "refuted", "confidence", "reason"],
  "properties": {
    "claim": { "type": "string" },
    "refuted": { "type": "boolean" },
    "confidence": { "type": "number", "minimum": 0, "maximum": 1 },
    "reason": { "type": "string" }
  }
}
```

`refuted`(boolean)와 `confidence`(0~1 number)는 제어 흐름이 의존하므로 required + 고정 타입. `confidence`는 enum이 아니라 연속 신뢰도 척도로, 다수결 가중치 및 임계값 게이팅에 쓰인다. `reason`은 자유 서술. 이 셋의 조합으로 다수결 refute(§6, verification-patterns.md)를 코드로 집계한다.

---

## 5. Before(prose) / After(schema) 예시

같은 리뷰 경계를 v1 산문과 v2 스키마로 비교한다.

### Before — v1 프로즈 계약 (강제력 없음)

> 리뷰어 에이전트는 발견된 버그를 보고한다. 각 버그는 파일 경로, 가능하면 라인 번호, 한 줄 제목, 심각도(critical/major/minor/nit 중 하나), 그리고 근거를 포함해야 한다. 출력은 마크다운 목록으로 작성한다.

문제: 심각도를 "꽤 심각함"으로 쓰거나, 라인을 누락하거나, 마크다운 형식이 매번 달라진다. 다음 에이전트는 이 산문을 정규식으로 파싱해야 하고, 실패하면 추측한다 → 비결정.

### After — v2 스키마 계약 (검증 레이어 강제)

```js
const FINDING_SCHEMA = {
  type: 'object',
  required: ['file', 'title', 'severity', 'evidence'],
  properties: {
    file: { type: 'string' },
    line: { type: 'integer' },        // optional
    title: { type: 'string' },
    severity: { enum: ['critical', 'major', 'minor', 'nit'] },
    evidence: { type: 'string' },
    fix: { type: 'string' },          // optional
  },
}

// pipeline 기본 — 항목(파일)별 독립 진행, 단계 간 배리어 없음.
// 스테이지 콜백은 (prevResult, originalItem, index)를 받는다.
const findings = await pipeline(
  changedFiles,
  (_prev, file, i) => agent(
    `이 파일의 정합성 버그를 찾아라: ${file}`,
    { label: `review-${i}`, phase: 'Verify', model: 'opus', schema: FINDING_SCHEMA }
  )
)
// findings의 각 항목은 검증된 finding 객체. 파싱 불필요. severity는 enum 보장.
const blockers = findings.filter(f => f.severity === 'critical' || f.severity === 'major')
log(`총 ${findings.length}건, 차단급 ${blockers.length}건`)
```

차이: 산출물 shape가 코드로 강제되고, severity 분기가 안전하며, 다음 스테이지가 추측 없이 객체를 받는다.

---

## 6. QA 경계면 교차 비교 → 스키마 diff

v1 QA의 핵심은 "존재 확인"이 아니라 **"경계면 교차 비교"**였다 — 예: API 응답 shape와 프론트 훅이 기대하는 shape를 동시에 읽고 대조. v1에선 이게 산문 권고("동시에 읽고 비교하라")였고 실제 비교가 수행되는지 보장이 없었다(L6).

v2는 두 경계의 shape를 각각 **스키마로 추출**한 뒤, 그 diff를 **코드로** 계산해 부분 기계화한다.

```js
const SHAPE_SCHEMA = {
  type: 'object',
  required: ['fields'],
  properties: {
    fields: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'type'],
        properties: { name: { type: 'string' }, type: { type: 'string' } },
      },
    },
  },
}

// 추출은 결정적·저비용 작업 → sonnet 티어 (블랭킷 opus 금지, L3)
const [producer, consumer] = await parallel([
  () => agent(`이 API 응답이 내보내는 필드 shape을 추출하라:\n${apiCode}`,
    { label: 'producer-shape', phase: 'Verify', model: 'sonnet', schema: SHAPE_SCHEMA }),
  () => agent(`이 프론트 훅이 기대하는 필드 shape을 추출하라:\n${hookCode}`,
    { label: 'consumer-shape', phase: 'Verify', model: 'sonnet', schema: SHAPE_SCHEMA }),
])
// parallel은 배리어: 두 shape를 모두 모은 뒤 diff해야 하므로 cross-item 의존 → 배리어 정당.
// 실패 thunk는 null로 수렴.
if (!producer || !consumer) {
  log('shape 추출 실패 — 경계면 비교 건너뜀(드롭 명시)')
} else {
  const pNames = new Set(producer.fields.map(f => f.name))
  const cNames = new Set(consumer.fields.map(f => f.name))
  const missing = consumer.fields.filter(f => !pNames.has(f.name))   // consumer가 기대하나 producer가 안 줌
  const extra = producer.fields.filter(f => !cNames.has(f.name))     // producer가 주나 consumer가 무시
  const typeMismatch = consumer.fields.filter(cf => {
    const pf = producer.fields.find(p => p.name === cf.name)
    return pf && pf.type !== cf.type
  })
  for (const m of missing) log(`경계면 누락: consumer가 '${m.name}'(${m.type})를 기대하나 producer 미제공`)
  for (const t of typeMismatch) log(`타입 불일치: '${t.name}'`)
}
```

스키마 diff가 잡는 것: **구조적 불일치**(필드 누락/잉여/타입 불일치). 이건 결정적이고 기계화 가능하다. 스키마 diff가 못 잡는 것: 의미적 버그(필드는 맞는데 단위가 cents vs dollars). 의미 검증은 §2처럼 verify 에이전트(`verdict.schema`)가 보완한다.

---

## 7. 파이프라인을 통한 스키마 연결

스키마는 스테이지 간 타입 계약 역할을 한다. `pipeline`의 각 스테이지가 다음 스테이지의 입력 shape를 스키마로 보장하므로, 스테이지 사이에 추측이 끼지 않는다.

```js
// 스테이지 콜백 시그니처: (prevResult, originalItem, index)
// prevResult는 직전 스테이지의 검증된 객체 — 다음 스테이지가 .필드로 안전 접근
const reports = await pipeline(
  targets,
  (_p, t, i) => agent(`수집: ${t}`,
    { label: `collect-${i}`, model: 'haiku', schema: COLLECT_SCHEMA }),     // 수집=haiku
  (collected, t, i) => agent(`발견 추출:\n${JSON.stringify(collected)}`,
    { label: `extract-${i}`, model: 'sonnet', schema: FINDING_SCHEMA }),     // 추출=sonnet
  (finding, t, i) => agent(`이 발견을 반증하라:\n${JSON.stringify(finding)}`,
    { label: `refute-${i}`, model: 'opus', schema: VERDICT_SCHEMA }),        // 검증=opus
)
```

각 화살표(스테이지 경계)가 스키마 계약이다. `pipeline`이 기본인 이유: 항목별 독립 진행 → 배리어 없음 → 벽시계는 가장 느린 단일 체인(E. 지연 단축). cross-item 의존(dedup/merge/early-exit)이 있을 때만 §6처럼 `parallel` 배리어를 쓰고 그 이유를 주석으로 남긴다.

---

## 8. 안티패턴 (스키마 과적합, R5)

| 안티패턴 | 증상 | 교정 |
|----------|------|------|
| **과엄격 스키마** | 모든 필드 required + `additionalProperties: false`로 창의 산출물 압박 → 재시도 폭증 | 서술 필드는 자유 `string`, 구조만 강제 |
| **깊은 중첩** | 4+ depth로 모델이 valid 생성 실패 반복 | 평탄화. 중첩 대신 별도 스키마로 분리 |
| **enum 남용** | 자유 서술이어야 할 reason을 enum으로 고정 → 정보 손실 | 제어 분기 값만 enum. reason은 string |
| **스키마 미등록** | 워크플로우에 인라인만 존재, `.charlie/schemas/` 없음 → drift(L4) | manifest.json 등록, import 사용 |
| **검증=내용 진위 착각** | 스키마 통과를 "올바름"으로 오인 | 스키마=구조, verify(`verdict`)=내용. 둘 다 필요 |
| **무성 검증 실패 무시** | 추출 실패 결과를 조용히 버림 | `log()`로 드롭 명시(L2). 무성 truncation 금지 |

스키마는 **구조의 결정성**을 주지, **내용의 정확성**을 주지 않는다. 정확성은 항상 적대적 verify 스테이지(`verification-patterns.md`)와 짝을 이룬다. 두 계층을 혼동하면 "그럴듯하지만 틀린" 산출물이 스키마를 통과해 생존한다.

---

## 참고

- 적대적 검증 패턴(다수결 refute, perspective-diverse, loop-until-dry): `verification-patterns.md`
- 워크플로우 관용구(pipeline/parallel/fanout): `workflow-orchestration-patterns.md`
- 표준 스키마 전체 파일: `../schemas/`
- SSOT 매니페스트 등록: `.charlie/manifest.json`
