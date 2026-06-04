# Workflow Orchestration Patterns — v1 팀 패턴 → Workflow 관용구 매핑

> **정본 형식은 [`WORKFLOW-CONTRACT.md`](./WORKFLOW-CONTRACT.md)가 SSOT다 — 이 문서의 모든 코드 골격은 그 규약(C1~C16: 톱레벨 본문, 앰비언트 글로벌, `await`, `export default` 금지)을 그대로 따른다.**
>
> v1 `harness`의 6개 팀 패턴(파이프라인·팬아웃/팬인·전문가 풀·생성-검증·감독자·계층 위임)을 결정적 Workflow 관용구로 재작성하는 레퍼런스. 생성기는 도메인 분석 결과(`harness-spec`)의 `execution_pattern`을 키로 이 문서의 스켈레톤을 골라 채운다.

## 목차 (ToC)

1. [공통 규약 — 모든 스켈레톤이 지키는 것](#1-공통-규약--모든-스켈레톤이-지키는-것)
2. [배리어 vs 파이프라인 결정 규칙](#2-배리어-vs-파이프라인-결정-규칙)
3. [P1 · 파이프라인 → `pipeline(items, ...stages)`](#3-p1--파이프라인--pipelineitems-stages)
4. [P2 · 팬아웃/팬인 → `parallel()` + dedup + 합성](#4-p2--팬아웃팬인--parallel--dedup--합성)
5. [P3 · 생성-검증 → `pipeline(items, generate, verify)` 적대적](#5-p3--생성-검증--pipelineitems-generate-verify-적대적)
6. [P4 · 전문가 풀 → 조건 분기 `agent({agentType})`](#6-p4--전문가-풀--조건-분기-agentagenttype)
7. [P5 · 감독자 → 동적 work-list `pipeline`](#7-p5--감독자--동적-work-list-pipeline)
8. [P6 · 계층 위임 → `workflow()` 인라인 서브스텝](#8-p6--계층-위임--workflow-인라인-서브스텝)
9. [모델 티어 치트시트 (역할별)](#9-모델-티어-치트시트-역할별)
10. [Barrier smell test — 배리어가 정당화되지 않는 신호](#10-barrier-smell-test--배리어가-정당화되지-않는-신호)

---

## 1. 공통 규약 — 모든 스켈레톤이 지키는 것

아래 스켈레톤을 채울 때 예외 없이 지킨다 (정적 검증 대상):

- `export const meta = { name, description, phases }` **순수 리터럴**로 시작. 변수/함수호출/스프레드 금지. `meta.phases[].title`은 본문 `phase()` 호출과 1:1 일치.
- `meta` 다음은 **톱레벨 본문**(statement). `export default async function (...)`로 감싸지 않는다 — 런타임이 본문을 async 컨텍스트로 래핑한다. `agent`·`parallel`·`pipeline`·`phase`·`log`·`workflow`는 **앰비언트 글로벌**(파라미터에서 구조분해 금지). 입력은 앰비언트 `args`, 예산은 앰비언트 `budget`. 톱레벨 `return` 허용. `agent()/parallel()/pipeline()/workflow()` 결과는 반드시 `await` 후 사용. (정본: `WORKFLOW-CONTRACT.md` C1~C6.)
- `phase('X')`는 **루프 진입 전 1회씩** 선언한다 — `pipeline` 스테이지 콜백이나 항목별 루프 안에서 호출하지 않는다.
- 금지 API: 벽시계 시각 호출, 난수 호출, 인자 없는 날짜 생성자 — resume 캐시를 깨뜨린다. 변형이 필요하면 `index` 기반 또는 `args`로 주입.
- **기본은 `pipeline()`.** `parallel()`(배리어)는 cross-item 의존(dedup/merge/early-exit/상호참조)일 때만. 배리어를 쓰면 그 위에 `// barrier: <이유>` 주석을 단다.
- 모든 cross-agent 산출물은 `agent(prompt, {schema})` — `schema`는 JSON Schema 객체 → 검증된 객체 반환(파싱 불필요, 불일치 시 자동 재시도).
- 모델 티어는 **역할별**. 수집/추출/포맷=`'haiku'`/`'sonnet'`, 합성/검증/설계=`'opus'`. `model` 생략 시 세션 모델 상속 — 더 싼 티어가 명백할 때만 명시. 블랭킷 opus 금지.
- 모든 생성물(producer 출력)에는 **적대적 verify 스테이지**(다수결 refute 또는 perspective-diverse)가 코드로 붙는다. 검증은 산문 권고가 아니라 단계다.
- 드롭/캡은 `log()`로 명시. 무성 truncation 금지.
- 동적 루프는 `budget.total` 가드. `remaining()`은 target 미설정 시 `Infinity`이므로 `budget.total`로 분기.
- 앰비언트 `agent(prompt, opts)` 옵션: `{label, phase, schema, model, agentType, isolation}`. 정의된 에이전트로 매핑되는 호출은 `agentType` 명시. `isolation`은 `'worktree'` 한 값만 유효(병렬 파일 변경 시에만). 앰비언트 `parallel(thunks)`는 배리어 — 실패 thunk는 `null` 수렴 → `.filter(Boolean)`. `pipeline` 스테이지 콜백은 `(prevResult, originalItem, index)`를 받는다.

---

## 2. 배리어 vs 파이프라인 결정 규칙

핵심 질문 **하나**로 결정한다: **"항목 B의 처리가 항목 A의 결과를 봐야 하는가?"**

| 답 | 관용구 | 이유 |
|----|--------|------|
| 아니오 (항목들이 서로 독립) | `pipeline(items, ...stages)` | 단계 간 배리어 없음 → 벽시계 = 가장 느린 단일 체인. 차원 A의 verify가 차원 B의 review와 겹쳐 진행. |
| 예 (cross-item 의존) | `parallel(thunks)` 배리어 후 merge 단계 | dedup/merge/early-exit/상호참조는 모든 항목이 모여야 가능. |

**규칙:** 의심되면 `pipeline`. 배리어는 "전부 모여야만 다음을 할 수 있다"가 **증명**될 때만. cross-item 의존이 없는데 `parallel`을 쓰면 가장 느린 항목이 빠른 항목을 인질로 잡아 유휴 시간이 생긴다 (5차원 리뷰에서 가장 느린 차원이 가장 빠른 차원의 3배면 배리어 대비 유휴 ~2/3 발생).

---

## 3. P1 · 파이프라인 → `pipeline(items, ...stages)`

**언제:** 항목별 순차 의존 단계(추출 → 변환 → 포맷)가 있고, 항목들끼리는 독립. v1 "순차 의존 작업"의 정석 매핑. **기본 패턴 — 도메인이 명백히 다른 패턴을 요구하지 않으면 여기서 시작.**

**배리어 결정:** 배리어 없음. 항목 i의 stage2는 항목 i의 stage1만 의존, 항목 j와 무관 → `pipeline`이 정확히 이 형태.

```js
export const meta = {
  name: 'doc-pipeline',
  description: '문서 항목별 추출→변환→검증 파이프라인',
  phases: [
    { title: 'Extract', detail: '항목별 구조화 추출' },
    { title: 'Transform', detail: '추출물 정규화/변환' },
    { title: 'Verify', detail: '변환 결과 적대적 검증' },
  ],
}

// 톱레벨 본문 — export default 래핑 금지. agent/pipeline/phase/log·args 는 앰비언트 글로벌.
const items = args.items
if (!items?.length) throw new Error('args.items 필수 — 무성 폴백 금지')

const extractSchema = {
  type: 'object',
  required: ['id', 'fields'],
  properties: { id: { type: 'string' }, fields: { type: 'object' } },
}
const verdictSchema = {
  type: 'object',
  required: ['claim', 'refuted', 'confidence', 'reason'],
  properties: {
    claim: { type: 'string' },
    refuted: { type: 'boolean' },
    confidence: { type: 'number' }, // 0..1
    reason: { type: 'string' },
  },
}

// phase()는 루프 진입 전 1회씩 선언. 스테이지 콜백 안에서 호출하지 않는다.
phase('Extract')
phase('Transform')
phase('Verify')

// pipeline 기본: 단계 간 배리어 없음. 스테이지 콜백은 (prevResult, originalItem, index).
const results = await pipeline(
  items,
  (item, _orig, index) =>
    // 추출 = 저비용 → haiku
    agent(`다음을 구조화 추출(idx ${index}):\n${item.text}`, {
      label: `extract-${index}`, phase: 'Extract', model: 'haiku',
      schema: extractSchema,
    }),
  (extracted) =>
    // 변환/포맷 = 저비용 → sonnet
    agent(`다음 fields를 표준형으로 변환:\n${JSON.stringify(extracted.fields)}`, {
      label: `transform-${extracted.id}`, phase: 'Transform', model: 'sonnet',
      schema: extractSchema,
    }),
  async (transformed) => {
    // 적대적 검증 = 고비용 추론 → opus. producer 출력은 반드시 verify.
    const v = await agent(
      `이 변환 산출물을 반증하라. 틀린 필드를 찾고 refuted를 판정:\n${JSON.stringify(transformed)}`,
      { label: `verify-${transformed.id}`, phase: 'Verify', model: 'opus', schema: verdictSchema },
    )
    if (v.refuted) log(`REFUTED ${transformed.id}: ${v.reason} (conf ${v.confidence})`)
    return { transformed, verdict: v }
  },
)

const refuted = results.filter((r) => r.verdict.refuted)
if (refuted.length) log(`검증 실패 ${refuted.length}/${results.length}건 — 보고서에 누락 명시`)
return results
```

**모델 티어:** Extract=haiku, Transform=sonnet, Verify=opus. 단계마다 비용 프로파일이 다르다는 점이 pipeline의 장점.

---

## 4. P2 · 팬아웃/팬인 → `parallel()` + dedup + 합성

**언제:** 독립 워커 N명이 같은 질문을 서로 다른 각도/소스로 공격하고, 결과를 **합쳐서** 중복 제거·종합해야 할 때(병렬 수집 → 통합). v1 "병렬 독립 작업".

**배리어 결정:** **배리어 정당화됨.** dedup·merge·합성은 모든 워커 출력이 모여야 가능(cross-item 의존). 따라서 fan-out 단계는 `parallel()`, 그 뒤 단일 합성 단계.

```js
export const meta = {
  name: 'fanout-synth',
  description: '다각도 병렬 수집 → dedup → 합성 → 적대적 검증',
  phases: [
    { title: 'Fanout', detail: 'N개 관점 병렬 수집' },
    { title: 'Synthesize', detail: 'dedup 후 단일 합성' },
    { title: 'Verify', detail: '합성물 perspective-diverse 검증' },
  ],
}

// 톱레벨 본문 — agent/parallel/phase/log·args·budget 는 앰비언트 글로벌.
const question = args.question
if (!question) throw new Error('args.question 필수')

// fleet 크기: 정적 스케일. budget.total 설정 시 그에 맞춰 캡(remaining()은 target 없으면 Infinity).
const angles = ['역사/배경', '반대 근거', '정량 데이터', '엣지 케이스', '실패 사례']
const cap = budget.total ? Math.min(angles.length, Math.max(2, Math.floor(budget.total / 50000))) : angles.length
if (cap < angles.length) log(`예산 캡: ${angles.length}→${cap} 관점만 실행 (드롭: ${angles.slice(cap).join(', ')})`)

const findingSchema = {
  type: 'object',
  required: ['angle', 'claims'],
  properties: {
    angle: { type: 'string' },
    claims: { type: 'array', items: { type: 'string' } },
  },
}

phase('Fanout')
// barrier: dedup/합성은 모든 관점이 모여야 함 → parallel 정당. 실패 thunk는 null → filter(Boolean).
const collected = (
  await parallel(
    angles.slice(0, cap).map((angle, i) => () =>
      agent(`'${question}'를 '${angle}' 관점에서 조사. 핵심 주장만:`, {
        label: `fanout-${i}`, phase: 'Fanout', model: 'haiku', schema: findingSchema,
      }),
    ),
  )
).filter(Boolean)
if (collected.length < cap) log(`수집 실패 ${cap - collected.length}건 — null 드롭`)

phase('Synthesize')
// 합성 = 고비용 추론 → opus. dedup은 합성 프롬프트 내에서 수행(중복 주장 병합).
const synthSchema = {
  type: 'object',
  required: ['summary', 'merged_claims'],
  properties: {
    summary: { type: 'string' },
    merged_claims: { type: 'array', items: { type: 'string' } },
  },
}
const synthesis = await agent(
  `다음 ${collected.length}개 관점 결과를 중복 제거(dedup)하고 종합:\n${JSON.stringify(collected)}`,
  { label: 'synth', phase: 'Synthesize', model: 'opus', schema: synthSchema },
)

phase('Verify')
// 적대적: perspective-diverse 회의론자가 합성물을 반증. verdict는 정본 스키마(claim/refuted/confidence/reason).
const verdictSchema = {
  type: 'object',
  required: ['claim', 'refuted', 'confidence', 'reason'],
  properties: {
    claim: { type: 'string' },
    refuted: { type: 'boolean' },
    confidence: { type: 'number' }, // 0..1
    reason: { type: 'string' },
  },
}
const verdict = await agent(
  `회의론자로서 이 합성물의 근거 약한 주장을 claim으로 잡아 반증하라:\n${JSON.stringify(synthesis)}`,
  { label: 'verify', phase: 'Verify', model: 'opus', schema: verdictSchema },
)
if (verdict.refuted) log(`합성물 REFUTED [${verdict.claim}]: ${verdict.reason} (conf ${verdict.confidence})`)
return { synthesis, verdict }
```

**모델 티어:** Fanout(수집)=haiku, Synthesize(합성)=opus, Verify(검증)=opus.

---

## 5. P3 · 생성-검증 → `pipeline(items, generate, verify)` 적대적

**언제:** 항목별로 산출물을 **생성**하고 곧바로 **품질 검수**해야 할 때. v1 "생성 후 품질 검수". 이 패턴은 §1의 "모든 producer 출력에 verify" 규약을 가장 직접적으로 구현한다.

**배리어 결정:** 배리어 없음. 항목 i의 verify는 항목 i의 generate만 의존 → `pipeline`. 항목 간 비교가 필요하면 P2로 승격.

```js
export const meta = {
  name: 'producer-verifier',
  description: '항목별 생성 → 다수결 적대적 검증 파이프라인',
  phases: [
    { title: 'Generate', detail: '항목별 산출물 생성' },
    { title: 'Verify', detail: 'N명 회의론자 다수결 refute' },
  ],
}

// 톱레벨 본문 — agent/parallel/pipeline/phase/log·args 는 앰비언트 글로벌.
const items = args.items
if (!items?.length) throw new Error('args.items 필수')

const draftSchema = {
  type: 'object',
  required: ['id', 'content'],
  properties: { id: { type: 'string' }, content: { type: 'string' } },
}
const verdictSchema = {
  type: 'object',
  required: ['claim', 'refuted', 'confidence', 'reason'],
  properties: {
    claim: { type: 'string' },
    refuted: { type: 'boolean' },
    confidence: { type: 'number' }, // 0..1
    reason: { type: 'string' },
  },
}

// 3명 회의론자 렌즈 고정 — 다수결 기준 분모. phase()는 루프 진입 전 1회씩.
const lenses = ['사실 정확성', '내부 일관성', '요구 충족 누락']
phase('Generate')
phase('Verify')

return pipeline(
  items,
  (item, _orig, index) =>
    // 생성 = 도메인 난이도에 따라 sonnet 기본(창의/설계면 opus).
    agent(`다음 요구로 산출물 생성(idx ${index}):\n${item.spec}`, {
      label: `gen-${index}`, phase: 'Generate', model: 'sonnet', schema: draftSchema,
    }),
  async (draft) => {
    // 다수결 refute: 회의론자 3명 병렬. perspective-diverse 프롬프트로 편향 분산.
    // barrier(parallel): 단일 draft에 대한 3 판정을 모아 다수결 집계해야 함 → cross-judge merge.
    const verdicts = (
      await parallel(
        lenses.map((lens, j) => () =>
          agent(`'${lens}' 관점에서 이 산출물을 claim으로 잡아 반증하라:\n${draft.content}`, {
            label: `verify-${draft.id}-${j}`, phase: 'Verify', model: 'opus', schema: verdictSchema,
          }),
        ),
      )
    ).filter(Boolean)

    // majority-refute: 3명 중 >=2명이 refute하면 실패. 분모는 고정 lenses.length(누락 판정은 비-refute로 보수적 처리).
    const refutedCount = verdicts.filter((v) => v.refuted).length
    const majorityRefuted = refutedCount >= Math.floor(lenses.length / 2) + 1
    if (verdicts.length < lenses.length) log(`판정 ${lenses.length - verdicts.length}건 누락 — 비-refute로 집계(보수적)`)
    if (majorityRefuted) {
      log(`MAJORITY REFUTE ${draft.id}: ${refutedCount}/${lenses.length} — ${verdicts.map((v) => v.reason).join(' | ')}`)
    }
    return { draft, verdicts, majorityRefuted }
  },
)
```

**모델 티어:** Generate=sonnet(또는 설계성 산출물이면 opus), Verify(판정)=opus. **검증은 항상 생성과 같거나 높은 티어** — 약한 검증자는 그럴듯한 오류를 통과시킨다.

---

## 6. P4 · 전문가 풀 → 조건 분기 `agent({agentType})`

**언제:** 항목 종류에 따라 **서로 다른 전문가**를 골라 호출(보안 이슈→보안 에이전트, 성능 이슈→성능 에이전트). v1 "상황별 선택 호출". pipeline 변형 — 라우팅 로직을 stage1에 둔다.

**배리어 결정:** 배리어 없음. 각 항목이 독립적으로 자기 전문가에게 라우팅 → `pipeline`. `agentType`만 항목별로 달라진다.

```js
export const meta = {
  name: 'expert-pool',
  description: '항목 분류 → 전문가 라우팅 → 적대적 검증',
  phases: [
    { title: 'Route', detail: '항목 분류 후 전문가 선택' },
    { title: 'Handle', detail: '선택된 agentType이 처리' },
    { title: 'Verify', detail: '처리 결과 검증' },
  ],
}

// 톱레벨 본문 — agent/pipeline/phase/log·args 는 앰비언트 글로벌.
const items = args.items
if (!items?.length) throw new Error('args.items 필수')

// SSOT: agentType은 생성 하니스의 .charlie/manifest.json 에 등록된 .claude/agents/*.md 와 일치해야 함.
const ROUTING = { security: 'security-reviewer', perf: 'perf-analyst', data: 'data-modeler' }
const classSchema = {
  type: 'object',
  required: ['kind'],
  properties: { kind: { type: 'string', enum: Object.keys(ROUTING) } },
}
const outSchema = {
  type: 'object',
  required: ['id', 'analysis'],
  properties: { id: { type: 'string' }, analysis: { type: 'string' } },
}
const verdictSchema = {
  type: 'object',
  required: ['claim', 'refuted', 'confidence', 'reason'],
  properties: {
    claim: { type: 'string' },
    refuted: { type: 'boolean' },
    confidence: { type: 'number' }, // 0..1
    reason: { type: 'string' },
  },
}

// phase()는 루프 진입 전 1회씩.
phase('Route')
phase('Handle')
phase('Verify')

return (
  await pipeline(
    items,
    (item, _orig, index) =>
      // 분류 = 저비용 → haiku.
      agent(`이 항목을 분류(${Object.keys(ROUTING).join('/')}):\n${item.text}`, {
        label: `route-${index}`, phase: 'Route', model: 'haiku', schema: classSchema,
      }).then((c) => ({ ...c, item })),
    (routed) => {
      const agentType = ROUTING[routed.kind]
      if (!agentType) {
        log(`라우팅 실패: 미지원 kind '${routed.kind}' — 드롭`)
        return null // 무성 폴백 금지: 명시 드롭
      }
      // 전문가 호출: agentType으로 .claude/agents 페르소나 선택. 모델은 역할 페르소나 기본 상속.
      return agent(`이 항목을 전문 분석:\n${routed.item.text}`, {
        label: `handle-${agentType}`, phase: 'Handle', agentType, schema: outSchema,
      })
    },
    async (out) => {
      if (!out) return null
      const v = await agent(`이 전문 분석을 claim으로 잡아 반증하라:\n${JSON.stringify(out)}`, {
        label: `verify-${out.id}`, phase: 'Verify', model: 'opus', schema: verdictSchema,
      })
      if (v.refuted) log(`REFUTED ${out.id} [${v.claim}]: ${v.reason} (conf ${v.confidence})`)
      return { out, verdict: v }
    },
  )
).filter(Boolean)
```

**모델 티어:** Route(분류)=haiku, Handle=전문가 `agentType` 페르소나 상속(역할이 결정), Verify=opus.

---

## 7. P5 · 감독자 → 동적 work-list `pipeline`

**언제:** 처리할 항목이 **사전에 고정되지 않고** 탐색으로 발견될 때(파일 트리 스캔 → 발견된 모듈마다 처리). v1 "중앙 에이전트가 상태 관리 및 동적 분배". 감독자 단계가 work-list를 만들고, 그 위로 `pipeline`.

**배리어 결정:** discovery는 단일 감독자 단계(배리어 아님, 그냥 선행 단계). 그 산출 리스트로 `pipeline` — 발견 항목들끼리 독립이면 배리어 없음. 항목 간 dedup이 필요하면 discovery 직후 1회 merge.

```js
export const meta = {
  name: 'supervisor',
  description: '동적 work-list 발견 → 항목별 처리 → 검증',
  phases: [
    { title: 'Discover', detail: '감독자가 work-list 탐색 생성' },
    { title: 'Process', detail: '발견 항목별 처리' },
    { title: 'Verify', detail: '처리 결과 적대적 검증' },
  ],
}

// 톱레벨 본문 — agent/pipeline/phase/log·args·budget 는 앰비언트 글로벌.
phase('Discover')
const workSchema = {
  type: 'object',
  required: ['tasks'],
  properties: {
    tasks: { type: 'array', items: { type: 'object', required: ['id', 'target'], properties: { id: { type: 'string' }, target: { type: 'string' } } } },
  },
}
// 감독자 = 계획/판단 → opus. 동적 발견이므로 산출 수가 가변.
const work = await agent(`'${args.scope}' 범위를 스캔해 처리할 작업 목록 생성:`, {
  label: 'supervisor', phase: 'Discover', model: 'opus', schema: workSchema,
})

// 동적 루프 가드: budget.total 있으면 항목당 추정 비용으로 캡. 없으면 전량(Infinity 주의).
let tasks = work.tasks
if (budget.total) {
  const perTask = 40000
  const maxTasks = Math.max(1, Math.floor(budget.total / perTask))
  if (tasks.length > maxTasks) {
    log(`예산 캡: 발견 ${tasks.length}개 중 ${maxTasks}개만 처리 (드롭 ${tasks.length - maxTasks}개)`)
    tasks = tasks.slice(0, maxTasks)
  }
}
if (!tasks.length) throw new Error('발견된 작업 없음 — 범위 확인 필요')

const outSchema = { type: 'object', required: ['id', 'result'], properties: { id: { type: 'string' }, result: { type: 'string' } } }
const verdictSchema = {
  type: 'object',
  required: ['claim', 'refuted', 'confidence', 'reason'],
  properties: {
    claim: { type: 'string' },
    refuted: { type: 'boolean' },
    confidence: { type: 'number' }, // 0..1
    reason: { type: 'string' },
  },
}

// phase()는 루프 진입 전 1회씩. 발견 항목 독립 → pipeline(배리어 없음).
phase('Process')
phase('Verify')

return pipeline(
  tasks,
  (task, _orig, index) =>
    agent(`작업 처리(idx ${index}): ${task.target}`, {
      label: `process-${task.id}`, phase: 'Process', model: 'sonnet', schema: outSchema,
    }),
  async (out) => {
    const v = await agent(`이 처리 결과를 claim으로 잡아 반증하라:\n${JSON.stringify(out)}`, {
      label: `verify-${out.id}`, phase: 'Verify', model: 'opus', schema: verdictSchema,
    })
    if (v.refuted) log(`REFUTED ${out.id} [${v.claim}]: ${v.reason} (conf ${v.confidence})`)
    return { out, verdict: v }
  },
)
```

**모델 티어:** Discover(감독자 계획)=opus, Process(실행)=sonnet, Verify=opus.

---

## 8. P6 · 계층 위임 → `workflow()` 인라인 서브스텝

**언제:** 상위 오케스트레이터가 하위 워크플로우 **전체**를 한 서브스텝으로 호출할 때(예: 빌더가 도메인별 fanout 워크플로우를 인라인 실행). v1 "상위 에이전트가 하위에 재귀적 위임". `workflow(name, args)`로 1단계 중첩 — fanout 변형으로 구현.

**배리어 결정:** 상위가 여러 하위 워크플로우를 **병렬**로 부르고 결과를 합치면 그 지점은 `parallel`(배리어, cross-subworkflow merge). 하위 워크플로우들이 독립적이고 합칠 필요 없으면 `pipeline`. 중첩은 1단계만 — 하위 워크플로우 안에서 또 `workflow()`를 부르지 않는다.

```js
export const meta = {
  name: 'hierarchical',
  description: '상위 계획 → 하위 워크플로우 위임 → 결과 종합/검증',
  phases: [
    { title: 'Plan', detail: '상위가 서브도메인 분할' },
    { title: 'Delegate', detail: '서브도메인별 하위 워크플로우 호출' },
    { title: 'Aggregate', detail: '하위 결과 종합 + 적대적 검증' },
  ],
}

// 톱레벨 본문 — agent/workflow/parallel/phase/log·args 는 앰비언트 글로벌.
phase('Plan')
const planSchema = {
  type: 'object',
  required: ['subdomains'],
  properties: { subdomains: { type: 'array', items: { type: 'string' } } },
}
// 상위 계획 = 분해/판단 → opus.
const plan = await agent(`'${args.goal}'를 독립 서브도메인으로 분할:`, {
  label: 'plan', phase: 'Plan', model: 'opus', schema: planSchema,
})
if (!plan.subdomains.length) throw new Error('서브도메인 분할 실패')

phase('Delegate')
// barrier: 하위 워크플로우 결과를 Aggregate에서 종합해야 함 → parallel 정당(cross-subworkflow merge).
// 1단계 중첩: 하위 'fanout-synth'를 인라인 서브스텝으로 호출. 하위는 다시 workflow()를 부르지 않음.
const subResults = (
  await parallel(
    plan.subdomains.map((sd) => () =>
      workflow('fanout-synth', { question: `${args.goal} — ${sd}` }),
    ),
  )
).filter(Boolean)
if (subResults.length < plan.subdomains.length) {
  log(`하위 워크플로우 실패 ${plan.subdomains.length - subResults.length}건 — null 드롭`)
}

phase('Aggregate')
const aggSchema = {
  type: 'object',
  required: ['report', 'verdict'],
  properties: {
    report: { type: 'string' },
    verdict: {
      type: 'object',
      required: ['claim', 'refuted', 'confidence', 'reason'],
      properties: {
        claim: { type: 'string' },
        refuted: { type: 'boolean' },
        confidence: { type: 'number' }, // 0..1
        reason: { type: 'string' },
      },
    },
  },
}
// 종합 + 적대적 검증 = opus. 종합물 자체도 producer 출력이므로 검증 동봉.
return agent(
  `다음 하위 결과들을 종합하고, 종합물을 스스로 claim으로 반증해 verdict에 기록:\n${JSON.stringify(subResults)}`,
  { label: 'aggregate', phase: 'Aggregate', model: 'opus', schema: aggSchema },
)
```

**모델 티어:** Plan(분해)=opus, Delegate=하위 워크플로우의 자체 티어, Aggregate(종합+검증)=opus.

---

## 9. 모델 티어 치트시트 (역할별)

| 역할 군 | 티어 | 근거 |
|--------|------|------|
| 수집/검색/스캔 (fanout, discover) | `haiku` | 폭이 많고 깊이 낮음. 다운시프트로 토큰 30~60% 절감. |
| 추출/변환/포맷/분류 (extract, transform, route) | `haiku`~`sonnet` | 구조화 작업, 스키마가 품질을 보강. |
| 생성/초안 (generate) | `sonnet` (창의/설계면 `opus`) | 난이도 의존. 설계성이면 승격. |
| 합성/종합 (synthesize, aggregate) | `opus` | cross-item 추론, 모순 해소. |
| 검증/판정 (verify, judge) | `opus` | 검증자는 생성자와 같거나 높은 티어 — 약한 검증은 오류 통과. |
| 계획/감독 (plan, supervisor) | `opus` | 분해·동적 분배 판단. |

규칙: `model` 생략 = 세션 모델 상속. **더 싼 티어가 명백할 때만 명시**(불필요한 다운시프트로 품질 깨지 않게). 블랭킷 opus는 금지 — 비용 폭증.

---

## 10. Barrier smell test — 배리어가 정당화되지 않는 신호

`parallel()`(배리어)를 썼는데 아래 중 하나라도 해당하면 **`pipeline`으로 바꾼다**:

- [ ] 배리어 뒤 단계가 모인 결과를 **개별적으로만** 순회한다(`results.map(r => process(r))`처럼 cross-item 참조 없음) → 항목 독립. pipeline으로 충분.
- [ ] dedup/merge/early-exit/상호비교 중 **무엇도 안 한다** → 모을 이유 없음.
- [ ] 항목별 처리 시간 편차가 크다(가장 느림 ≫ 가장 빠름) → 배리어가 빠른 항목을 인질로 잡아 유휴 발생.
- [ ] `// barrier:` 주석에 "전부 모여야 하는 이유"를 한 줄로 못 쓴다 → 정당화 실패.
- [ ] 다음 단계가 그냥 "전부 끝나길 기다린 뒤 각각 검증"이다 → 검증은 항목별로 pipeline 안에서 하면 됨.

**정당한 배리어의 예(이건 유지):** 합성(P2 fanout 후), 다수결 집계(P3 verify의 단일 draft에 대한 cross-judge merge), 하위 워크플로우 종합(P6 aggregate). 공통점: **모든 입력이 있어야만 출력이 정의된다.**
