# Verification Patterns — 적대적 검증을 코드로

> 이 문서는 charlie-harness가 생성하는 모든 워크플로우에 박아 넣는 **적대적 검증(adversarial verification) 스켈레톤** 모음이다. v1의 "1회 재시도하라", "교차 비교하라" 같은 산문 권고(L6)를 **실행 가능한 Workflow 단계**로 치환한다. 모든 스니펫은 복붙 후 채워넣기(fill-in) 방식으로 쓴다.
>
> 핵심 명제: **검증은 권고가 아니라 구조다.** 생성기(producer)가 있으면 그 옆에 항상 검증기(verifier)가 코드로 붙는다. 검증 결과는 산문 후기가 아니라 `verdict.schema.json` 객체다.

## 목차 (ToC)

1. [공통 규약 — verdict 스키마와 모델 티어](#1-공통-규약--verdict-스키마와-모델-티어)
2. [패턴 1: majority-refute (N 회의론자 다수결)](#2-패턴-1-majority-refute-n-회의론자-다수결)
3. [패턴 2: perspective-diverse verify (다중 렌즈)](#3-패턴-2-perspective-diverse-verify-다중-렌즈)
4. [패턴 3: loop-until-dry (수렴까지 반복)](#4-패턴-3-loop-until-dry-수렴까지-반복)
5. [패턴 4: judge-panel (후보 채점 패널)](#5-패턴-4-judge-panel-후보-채점-패널)
6. [패턴 5: multi-modal sweep (이종 검증기 스윕)](#6-패턴-5-multi-modal-sweep-이종-검증기-스윕)
7. [패턴 6: completeness critic (커버리지 비평가)](#7-패턴-6-completeness-critic-커버리지-비평가)
8. [dedup-vs-seen 수렴 gotcha](#8-dedup-vs-seen-수렴-gotcha)
9. [선택 매트릭스](#9-선택-매트릭스)

---

## 1. 공통 규약 — verdict 스키마와 모델 티어

모든 검증 단계의 출력은 `agent(prompt, {schema})`로 강제된 **verdict 객체**다. 산문 반환 금지 — 파싱 불가·집계 불가이기 때문.

```js
// .charlie/schemas/verdict.schema.json 와 동일 shape
const verdictSchema = {
  type: 'object',
  required: ['claim', 'refuted', 'confidence', 'reason'],
  properties: {
    claim:      { type: 'string' },                         // 검증 대상 주장(요약)
    refuted:    { type: 'boolean' },                         // ★ default 해석은 "반증됨=true"
    confidence: { type: 'number', minimum: 0, maximum: 1 },  // 회의론자의 확신도
    reason:     { type: 'string' },                          // 반증/지지 근거(자유서술 허용)
  },
}
```

**티어 규칙(역할별, 블랭킷 opus 금지 — L3):**

| 단계 역할 | 모델 | 근거 |
|----------|------|------|
| 후보/항목 **수집·추출** | `haiku` / `sonnet` | 형식 작업, 추론 깊이 불필요 |
| 회의론자 **반증(refute)** | `opus` | 그럴듯한 오류를 잡으려면 깊은 추론 필요 |
| **합성·심판(judge)** | `opus` | 트레이드오프 판단·최종 판정 |
| verdict **집계·포맷** | (코드) | 모델 아님 — JS reduce/filter |

> `model`을 생략하면 세션 모델을 상속한다. 명백히 싼 티어가 맞을 때만 명시하라. 집계는 모델이 아니라 **JS 코드**로 한다(결정성 확보).

**default refuted=true 컨벤션:** 회의론자가 명확한 지지 근거를 대지 못하면 `refuted=true`로 수렴시킨다. "의심스러우면 통과"가 아니라 "의심스러우면 반증"이 안전 방향이다. 프롬프트에 명시: *"근거가 불충분하면 refuted=true로 판정하라."*

---

## 2. 패턴 1: majority-refute (N 회의론자 다수결)

**언제:** 단일 생성물(주장/요약/설계 결정 1건)의 생존 여부를 다수결로 결정. 그럴듯하지만 틀린 산출물의 생존율을 낮춘다.

**구조:** N명의 독립 회의론자를 `parallel()`로 띄워(배리어) 각자 verdict를 내고, **JS 코드로 다수결 집계**. parallel은 cross-item 의존(N개 verdict를 모아 한 판정으로 merge)이므로 배리어가 정당하다.

```js
// claim: 검증 대상 문자열, N: 회의론자 수(예산 가드 하)
async function majorityRefute(claim, N, budget) {
  // 예산 가드: budget.total 미설정이면 remaining()은 Infinity → 가드는 budget.total && remaining() 형태.
  // 예산 있고 N명 띄울 여유가 없으면 정적 상한(5)로 캡. 예산 없으면 N 그대로.
  const PER_SKEPTIC = 30000
  const cap = budget.total && budget.remaining() > N * PER_SKEPTIC ? N : Math.min(N, 5)
  if (cap < N) log(`skeptic count capped ${N}→${cap} by budget`)  // 무성 truncation 금지

  // 배리어 정당: N개 독립 verdict를 한 다수결로 merge (cross-item)
  const verdicts = await parallel(
    Array.from({ length: cap }, (_, i) => () =>
      agent(
        `당신은 회의론자 #${i + 1}. 다음 주장을 반증하라. 명백한 지지 근거가 없으면 refuted=true.\n\n주장: ${claim}`,
        {
          label: `skeptic-${i + 1}`,         // index-based 변형 — now()/random() 금지
          phase: 'Verify',
          schema: verdictSchema,
          model: 'opus',                      // 반증은 깊은 추론
          // isolation은 'worktree' 한 값만 유효(C9). 회의론자는 파일을 변경하지 않고 verdict만 반환하므로
          // 격리 불필요 → 생략. 컨텍스트 독립성은 별개 agent() 호출로 이미 보장된다.
        },
      ),
    ),
  )

  const valid = verdicts.filter(Boolean)      // 실패 thunk는 null → 가시적으로 제거
  if (valid.length < cap) log(`${cap - valid.length} skeptic(s) failed → dropped`)

  const refutedCount = valid.filter((v) => v.refuted).length
  const survived = refutedCount < valid.length / 2   // 과반이 반증 못하면 생존
  return { claim, survived, refutedCount, total: valid.length, verdicts: valid }
}
```

**짝수 동률 주의:** N이 짝수면 `refutedCount === valid.length/2`에서 동률. 위 코드는 `<`이므로 동률 시 **반증 측 승(보수적)**. 관대하게 하려면 `<=`로 바꾸되 주석으로 명시하라.

---

## 3. 패턴 2: perspective-diverse verify (다중 렌즈)

**언제:** 단일 다수결보다 **검증 축이 다양**해야 할 때(보안/성능/정합성/엣지케이스를 각기 다른 렌즈로). 동일 프롬프트 N복제가 아니라 **렌즈별 1명**.

**구조:** 렌즈는 cross-item 의존이 아니라 항목별 독립 검증이므로 **`pipeline()` 기본** — 렌즈 간 배리어 없이 가장 느린 렌즈만 벽시계에 기여.

```js
const LENSES = [
  { id: 'correctness', prompt: '정확성/논리 오류 관점에서 반증하라' },
  { id: 'security',    prompt: '보안 취약·신뢰 경계 관점에서 반증하라' },
  { id: 'edgecase',    prompt: '경계조건·빈입력·동시성 관점에서 반증하라' },
  { id: 'consistency', prompt: '경계면 shape 불일치 관점에서 반증하라' },
]

// pipeline 기본: 렌즈별 독립 진행, 배리어 없음 (perspective는 cross-item 아님)
// stage 콜백 시그니처: (prevResult, originalItem, index)
const lensVerdicts = await pipeline(
  LENSES,
  (_, lens, i) =>
    agent(
      `${lens.prompt}\n\n대상:\n${artifact}`,
      {
        label: `lens-${lens.id}`,    // id 기반 라벨 — 인덱스 변형, 금지 API 없음
        phase: 'Verify',
        schema: verdictSchema,
        model: 'opus',               // 렌즈별 반증 = 추론 헤비
      },
    ),
)

const blocking = lensVerdicts.filter(Boolean).filter((v) => v.refuted && v.confidence >= 0.6)
if (blocking.length) log(`blocking refutations: ${blocking.map((b) => b.claim).join('; ')}`)
```

> 렌즈는 도메인에서 고른다. 코드 도메인 → correctness/security/edgecase; 문서 도메인 → factuality/completeness/coherence/citation. 자유서술 `reason` 필드로 렌즈별 뉘앙스를 보존(스키마 과적합 회피 — R5).

---

## 4. 패턴 3: loop-until-dry (수렴까지 반복)

**언제:** 발견(finding)이 더 안 나올 때까지 반복(추가 결함 탐색, 미발견 케이스 수집). "마를 때까지" = 새 항목이 0이 되거나 예산 소진.

**구조:** 동적 깊이 루프 → **반드시 `budget.total` 가드**. `remaining()`은 target 미설정 시 Infinity이므로 무한루프 위험. 인덱스 기반 round 변형(시각 API 금지).

```js
async function loopUntilDry(target, budget) {
  const seen = new Set()        // 정규화 키 기반 dedup (§8 gotcha 참조)
  const allFindings = []
  const MAX_ROUNDS = 6          // 정적 상한 — Infinity 예산 대비 backstop
  let round = 0

  const PER_ROUND = 40000      // 라운드당 추정 비용 — 남은 예산이 이보다 적으면 중단
  while (round < MAX_ROUNDS) {
    // 예산 가드: budget.total 미설정이면 remaining()은 Infinity → 가드는 budget.total && remaining() 형태.
    if (budget.total && budget.remaining() < PER_ROUND) {
      log(`loop-until-dry: budget exhausted (remaining < ${PER_ROUND}) → stop at round ${round}`)
      break
    }

    const found = await agent(
      `라운드 ${round + 1}. 다음 대상에서 ${target.kind}를 찾되, 이미 발견된 것은 제외:\n` +
        `[이미 발견: ${[...seen].join(', ') || '(없음)'}]\n\n${target.body}`,
      {
        label: `dry-round-${round}`,   // round 인덱스 변형 — now()/random() 금지
        phase: 'Verify',
        schema: {
          type: 'object',
          required: ['findings'],
          properties: {
            findings: { type: 'array', items: { type: 'object',
              required: ['key', 'title'], properties: {
                key:   { type: 'string' },   // 정규화 가능한 안정 키
                title: { type: 'string' },
              } } },
          },
        },
        model: 'opus',
      },
    )

    // ★ dedup은 "이번 라운드 신규"가 아니라 "seen 대비 신규"로 판정 (§8)
    const fresh = (found?.findings ?? []).filter((f) => !seen.has(normKey(f.key)))
    if (fresh.length === 0) { log(`converged: no new findings at round ${round}`); break }

    fresh.forEach((f) => { seen.add(normKey(f.key)); allFindings.push(f) })
    round++
  }

  if (round === MAX_ROUNDS) log(`loop hit MAX_ROUNDS=${MAX_ROUNDS} — may be undersampled`)
  return allFindings
}

// 정규화: 대소문자/공백/구두점 차이로 인한 가짜-신규 방지 (§8)
function normKey(s) {
  return String(s).toLowerCase().replace(/\s+/g, ' ').replace(/[^\w ]/g, '').trim()
}
```

---

## 5. 패턴 4: judge-panel (후보 채점 패널)

**언제:** 여러 후보(설계안/요약/구현 변형) 중 최적 1개 선택. 빌더 자체의 `phase('Design')`이 이 패턴을 쓴다(02-design §6).

**구조:** 각 심판이 모든 후보를 채점(배리어로 모은 뒤 집계). 심판은 cross-item으로 점수를 비교/순위화하므로 `parallel()` 배리어 정당. 최종 선택은 **JS 집계**(결정성).

```js
const scoreSchema = {
  type: 'object',
  required: ['scores'],
  properties: {
    scores: { type: 'array', items: {
      type: 'object',
      required: ['candidateId', 'score', 'rationale'],
      properties: {
        candidateId: { type: 'string' },
        score:       { type: 'number', minimum: 0, maximum: 10 },
        rationale:   { type: 'string' },
      } } },
  },
}

async function judgePanel(candidates, judges) {
  // 배리어 정당: 각 심판이 전체 후보셋을 보고 상대 채점 (cross-item 비교)
  const ballots = await parallel(
    judges.map((j, i) => () =>
      agent(
        `당신은 심판 '${j.name}'. 기준: ${j.criterion}\n후보들:\n` +
          candidates.map((c) => `[${c.id}] ${c.summary}`).join('\n'),
        { label: `judge-${j.name}`, phase: 'Design', schema: scoreSchema, model: 'opus' },
      ),
    ),
  )

  // JS 집계 — 모델 아님(재현성). 실패 ballot은 null → filter
  const valid = ballots.filter(Boolean)
  if (valid.length < judges.length) log(`${judges.length - valid.length} judge(s) failed`)

  const tally = new Map(candidates.map((c) => [c.id, []]))
  valid.forEach((b) => b.scores.forEach((s) => tally.get(s.candidateId)?.push(s.score)))

  const ranked = candidates
    .map((c) => {
      const xs = tally.get(c.id)
      const mean = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0
      return { id: c.id, mean, votes: xs.length }
    })
    .sort((a, b) => b.mean - a.mean)

  log(`judge-panel winner=${ranked[0].id} mean=${ranked[0].mean.toFixed(2)}`)
  return { winner: ranked[0], ranking: ranked }
}
```

> judge-panel은 generator 검증의 한 형태다 — 후보를 만든 generator와 **다른 컨텍스트**의 심판이 채점해야 한다(자기 승인 금지, 02-design 원칙 J / user-instructions의 separate-lane 규칙).

---

## 6. 패턴 5: multi-modal sweep (이종 검증기 스윕)

**언제:** 한 산출물을 **성질이 다른 검증기들**로 동시 점검 — LLM 추론 + 결정적 코드 검사(정적 린트/스키마 validate/grep)를 섞는다. 빌더 `phase('Verify')`의 정적 검증 + 적대적 리뷰 조합이 이 패턴.

**구조:** 검증기마다 모달리티가 달라 비용·티어가 제각각 → `pipeline()` 기본(이종 검증기는 cross-item 아님). 코드 검사 스테이지는 `agent()` 없이 순수 JS.

```js
// 검증기 정의: 'code'는 결정적 JS, 'llm'은 agent() 호출
const CHECKS = [
  { id: 'schema',   kind: 'code', run: (a) => validateAgainstSchema(a) },      // 결정적
  { id: 'forbidden',kind: 'code', run: (a) => scanForbiddenApis(a) },          // now()/random() 등
  { id: 'adversary',kind: 'llm',  lens: '논리·가정 결함을 반증하라' },          // 추론
]

// pipeline 기본: 검증기 독립 진행, 배리어 없음
const results = await pipeline(
  CHECKS,
  async (_, check, i) => {
    if (check.kind === 'code') {
      // 결정적 검사 — 모델 호출 없음(재현성·무료)
      const issues = check.run(artifact)
      return { id: check.id, kind: 'code', refuted: issues.length > 0, issues }
    }
    // llm 검사 — verdict 스키마 강제
    const v = await agent(`${check.lens}\n\n대상:\n${artifact}`, {
      label: `check-${check.id}`, phase: 'Verify', schema: verdictSchema,
      model: 'opus',
    })
    return { id: check.id, kind: 'llm', ...v }
  },
)

const failed = results.filter(Boolean).filter((r) => r.refuted)
if (failed.length) log(`multi-modal sweep failures: ${failed.map((f) => f.id).join(', ')}`)
```

> 결정적 코드 검사(schema validate, 금지 API scan)를 **먼저** 두면 싸고 확실한 실패를 LLM 비용 없이 거른다. LLM 검증기는 코드가 못 잡는 의미적 결함 전담.

---

## 7. 패턴 6: completeness critic (커버리지 비평가)

**언제:** 생성물이 **빠뜨린 것**을 찾는다. majority-refute가 "있는 것이 틀렸나"를 본다면, completeness critic은 "있어야 할 것이 없나"를 본다. v1 QA의 "경계면 교차 비교"의 워크플로우 판.

**구조:** 산출물 + 원래 요구(spec/inputs)를 함께 주고 누락을 열거. 누락 발견은 loop-until-dry와 결합 가능. 단일 critic이면 `agent()` 1회.

```js
const gapSchema = {
  type: 'object',
  required: ['gaps', 'coverageEstimate'],
  properties: {
    coverageEstimate: { type: 'number', minimum: 0, maximum: 1 },
    gaps: { type: 'array', items: {
      type: 'object',
      required: ['expected', 'present', 'severity'],
      properties: {
        expected: { type: 'string' },                              // 있어야 할 것
        present:  { type: 'boolean' },                             // 실제 존재?
        severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
      } } },
  },
}

async function completenessCritic(spec, artifact) {
  const v = await agent(
    `요구 명세 대비 산출물의 누락을 모두 열거하라. 추측 금지, spec에 명시된 항목만.\n\n` +
      `=== 명세 ===\n${spec}\n\n=== 산출물 ===\n${artifact}`,
    { label: 'completeness', phase: 'Verify', schema: gapSchema, model: 'opus' },
  )

  const blockers = v.gaps.filter((g) => !g.present && g.severity === 'blocker')
  // 캡/드롭 가시화 — 무성 truncation 금지
  if (v.coverageEstimate < 0.8) log(`coverage ${(v.coverageEstimate * 100) | 0}% < 80% threshold`)
  if (blockers.length) log(`blocker gaps: ${blockers.map((b) => b.expected).join('; ')}`)
  return { ...v, blockers }
}
```

> completeness critic은 generator와 **반드시 다른 에이전트/컨텍스트**여야 한다 — 같은 컨텍스트는 자기가 빠뜨린 걸 똑같이 못 본다. spec을 명시적으로 재주입하는 것이 핵심(generator가 본 것보다 spec을 더 충실히 대조).

---

## 8. dedup-vs-seen 수렴 gotcha

loop-until-dry와 fan-out merge에서 **가장 흔한 버그**. 정확히 짚는다.

**증상:** 루프가 영원히 안 마르거나(무한 새 발견), 반대로 1라운드 만에 가짜 수렴.

**원인 1 — "이번 라운드 신규" vs "전체 seen 대비 신규" 혼동.**
수렴 판정은 **누적 `seen` 집합 대비** 신규가 0인지로 해야 한다. "이번 라운드에서 새로 나온 것"만 보면, 라운드마다 같은 항목을 다른 표현으로 재발견하며 영원히 "신규"가 잡힌다.

```js
// ✗ 버그: 라운드 내부만 비교 → 이전 라운드와 중복돼도 신규로 셈
const fresh = found.findings.filter((f, i, arr) => arr.findIndex(x => x.key === f.key) === i)

// ✓ 정답: 누적 seen 대비 비교
const fresh = found.findings.filter((f) => !seen.has(normKey(f.key)))
```

**원인 2 — 키 정규화 누락.** `"Null pointer"` vs `"null pointer"` vs `"Null  pointer."`가 다른 키로 잡히면 `seen`이 무력화돼 수렴 불가. 반드시 `normKey()`로 소문자·공백·구두점 정규화 후 비교(§4 참조).

**원인 3 — early-exit를 `parallel()` 배리어 안에서 기대.** `parallel()`은 모든 thunk가 끝나야 반환되는 배리어다. "충분히 찾으면 멈춤"은 parallel 안에서 불가능 — **순차 루프(loop-until-dry)** 또는 라운드 단위 parallel + 라운드 간 seen 검사로 구현해야 한다.

**원인 4 — 정규화 키가 너무 공격적.** 반대로 `normKey`가 의미 차이까지 뭉개면(예: 파일경로 제거) **서로 다른 진짜 발견이 하나로 합쳐져** 조용히 유실된다. 합쳐서 드롭한 수는 `log()`로 노출하라.

```js
const merged = dedupBySeen(items)
if (merged.length < items.length) log(`dedup collapsed ${items.length - merged.length} item(s)`)
```

**규칙 요약:** ① 수렴은 누적 seen 대비, ② 키는 정규화하되 과하지 않게, ③ early-exit는 순차 루프, ④ 합쳐서 줄어든 수는 항상 `log()`.

---

## 9. 선택 매트릭스

| 검증 목적 | 패턴 | 구조 | 배리어? |
|----------|------|------|---------|
| 단일 주장 생존 판정 | majority-refute | `parallel` N 회의론자 + JS 다수결 | 예(verdict merge) |
| 다축 결함 탐지 | perspective-diverse | `pipeline` 렌즈별 독립 | 아니오 |
| 결함 소진 수집 | loop-until-dry | 순차 while + budget 가드 + seen | 순차 |
| 후보 중 최적 선택 | judge-panel | `parallel` 심판 + JS 집계 | 예(상대 채점) |
| 이종 검증 동시 | multi-modal sweep | `pipeline` code+llm 혼합 | 아니오 |
| 누락 탐지 | completeness critic | `agent` 1회(+loop 결합) | - |

**공통 불변식:**
- 모든 verdict는 `schema`로 강제(산문 금지).
- 집계는 **JS 코드**(모델 아님) → 재현성.
- 실패 thunk는 `null` → `.filter(Boolean)` + `log()`로 드롭 가시화.
- 동적 루프/fan-out은 `budget.total && budget.remaining() > N` 가드(미설정 시 `remaining()`은 Infinity).
- generator ≠ verifier 컨텍스트(자기 승인 금지).
- 시각/난수 API(`now()`/`random()`/argless date ctor) 금지 → 인덱스/round 변형으로 라벨링.
