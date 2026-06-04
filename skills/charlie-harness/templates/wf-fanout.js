// =============================================================================
// 템플릿: wf-fanout.js  ·  팬아웃/팬인 (parallel 배리어 + dedup/merge + 합성 + 적대적 검증)
// -----------------------------------------------------------------------------
// v1 팀 패턴 "팬아웃/팬인"의 워크플로우 관용구. 다수의 전문 수집기(specialist
// collector)를 동시에 던지고(barrier), 모든 결과를 한곳에서 dedup/merge한 뒤,
// opus 1회로 합성하고, 합성물을 적대적으로 검증한다.
//
// 채워넣기 방식: {{...}} 자리표시자만 도메인에 맞게 교체하라. 구조는 건드리지 말 것.
//
// 왜 이 템플릿에서만 parallel() 배리어를 쓰는가 (기본은 pipeline):
//   수집기들의 산출물은 서로 독립적으로 흐를 수 없다 — dedup/merge가 "모든"
//   수집기 결과를 동시에 봐야 중복 제거·상충 병합·커버리지 누락 판정이 가능하다.
//   즉 cross-item 의존(전역 집계)이 존재하므로 parallel() 배리어가 정당하다.
//   pipeline()은 항목 간 독립 진행을 전제하므로 여기서는 부적합하다.
// =============================================================================

export const meta = {
  name: '{{domain}}-fanout',
  description: '{{도메인}} 팬아웃 수집 → dedup/merge → opus 합성 → 적대적 검증.',
  phases: [
    { title: 'Fan-out', detail: 'N개 전문 수집기를 동시 스폰(cheaper tier), 배리어 수렴.' },
    { title: 'Merge', detail: '전 수집기 결과 전역 dedup/merge, 드롭 커버리지 log.' },
    { title: 'Synthesize', detail: '병합 결과를 opus 1회로 합성.' },
    { title: 'Verify', detail: '합성물에 대한 perspective-diverse 적대적 검증.' },
  ],
}

// ── 도메인 설정 (자리표시자) ───────────────────────────────────────────────
// 각 수집기는 한 전문 영역(perspective/source)을 맡는다. agentType은 대상
// 프로젝트 .claude/agents/{name}.md 와 manifest.json에 등록된 역할이어야 한다.
const COLLECTORS = [
  { key: 'src-a', agentType: '{{collector-a}}', focus: '{{영역 A 수집 지시}}' },
  { key: 'src-b', agentType: '{{collector-b}}', focus: '{{영역 B 수집 지시}}' },
  { key: 'src-c', agentType: '{{collector-c}}', focus: '{{영역 C 수집 지시}}' },
  // … 필요 시 추가. budget.total 설정 시 동적 캡(아래) 적용됨.
]

// 적대적 검증 패널: perspective-diverse refuter. 서로 다른 각도로 합성물을 반박.
const REFUTERS = [
  { key: 'r-completeness', lens: '커버리지 누락·드롭된 수집 영역을 찾아 반박' },
  { key: 'r-consistency', lens: '내부 모순·상충 병합 오류를 찾아 반박' },
  { key: 'r-evidence', lens: '근거 없는 주장·과잉 일반화를 찾아 반박' },
]

// ── 스키마 (cross-agent 계약) ──────────────────────────────────────────────
// 수집기 산출물: 항목 배열. 자유서술 필드(note)는 허용, 구조만 강제(R5 완화).
const collectionSchema = {
  type: 'object',
  required: ['source', 'items'],
  properties: {
    source: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'title'],
        properties: {
          id: { type: 'string', description: '전역 dedup 키' },
          title: { type: 'string' },
          evidence: { type: 'string' },
          note: { type: 'string', description: '자유서술 허용' },
        },
      },
    },
  },
}

// 합성 산출물.
const synthesisSchema = {
  type: 'object',
  required: ['summary', 'sections', 'coverage'],
  properties: {
    summary: { type: 'string' },
    sections: {
      type: 'array',
      items: {
        type: 'object',
        required: ['heading', 'body'],
        properties: {
          heading: { type: 'string' },
          body: { type: 'string' },
          sourceIds: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    coverage: {
      type: 'object',
      required: ['merged', 'dropped'],
      properties: {
        merged: { type: 'integer' },
        dropped: { type: 'integer' },
      },
    },
  },
}

// 적대적 판정. verdict.schema.json 계열과 정합.
const verdictSchema = {
  type: 'object',
  required: ['claim', 'refuted', 'confidence', 'reason'],
  properties: {
    claim: { type: 'string' },
    refuted: { type: 'boolean' },
    confidence: { type: 'number', description: '0..1' },
    reason: { type: 'string' },
  },
}

// =============================================================================
// 본문
// =============================================================================

// ── Phase: Fan-out ─────────────────────────────────────────────────────────
phase('Fan-out')

// budget.total 미설정 시 remaining()은 Infinity → 전수 실행. 설정 시 동적 캡.
// 수집기당 대략 1 에이전트 예산을 가정해 캡을 산정(보수적).
const perCollectorCost = 1
const cap = Number.isFinite(budget.total)
  ? Math.max(1, Math.floor(budget.remaining() / perCollectorCost))
  : COLLECTORS.length

const active = COLLECTORS.slice(0, cap)
if (active.length < COLLECTORS.length) {
  // 무성 truncation 금지 — 드롭된 수집기를 명시적으로 가시화.
  log(`budget 캡: 수집기 ${COLLECTORS.length}개 중 ${active.length}개만 실행. ` +
    `드롭: ${COLLECTORS.slice(active.length).map((c) => c.key).join(', ')}`)
}

// parallel() = 동시 실행 + 배리어. 실패 thunk는 null로 수렴 → filter(Boolean).
// 수집은 추출 성격이므로 cheaper tier(haiku/sonnet) — 블랭킷 opus 금지(L3/원칙 8).
const collected = (await parallel(
  active.map((c) => () =>
    agent(
      `너는 ${c.agentType} 수집기다. 다음 영역을 빠짐없이 수집하라:\n${c.focus}\n` +
      `각 항목에 전역 dedup용 안정적 id를 부여하라(동일 사실은 동일 id).`,
      {
        label: `collect:${c.key}`,
        phase: 'Fan-out',
        schema: collectionSchema,
        model: 'haiku', // 추출/수집 = cheaper tier. 영역이 복잡하면 'sonnet'로 상향.
        agentType: c.agentType,
      },
    ),
  ),
)).filter(Boolean)

// 실패한 수집기(null 수렴)를 가시화.
const failedCount = active.length - collected.length
if (failedCount > 0) {
  log(`수집기 실패 ${failedCount}개 (parallel null 수렴). 가용 결과만으로 병합 진행.`)
}
if (collected.length === 0) {
  // 큰 소리 실패(L2): 무성 단일 에이전트 폴백 없이 즉시 throw.
  throw new Error('모든 수집기 실패 — 병합할 입력이 없음. 의존성/예산 확인 필요.')
}

// ── Phase: Merge ───────────────────────────────────────────────────────────
// [BARRIER 정당화] dedup/merge는 cross-item 의존이다 — "모든" 수집기 결과를
// 동시에 봐야 전역 중복 제거·상충 병합이 가능. 위 parallel() 배리어 직후에만
// 성립한다. pipeline이었다면 전역 집계 불가.
phase('Merge')

// 코드로 1차 dedup (id 기준). 모델 호출 전 결정적 축소로 비용·비결정성 절감.
const seen = new Set()
const mergedItems = []
let rawCount = 0
for (let i = 0; i < collected.length; i++) {
  const batch = collected[i]
  const items = (batch && batch.items) || []
  for (let j = 0; j < items.length; j++) {
    rawCount++
    const it = items[j]
    if (!it || seen.has(it.id)) continue
    seen.add(it.id)
    mergedItems.push({ ...it, source: batch.source })
  }
}
const droppedDup = rawCount - mergedItems.length
log(`merge: raw=${rawCount} → unique=${mergedItems.length} (중복 드롭 ${droppedDup}).`)

// ── Phase: Synthesize ──────────────────────────────────────────────────────
phase('Synthesize')

// 합성은 추론 성격 → opus(원칙 8: 합성/검증/설계만 opus).
const synthesis = await agent(
  `다음 병합 항목들을 하나의 일관된 산출물로 합성하라. ` +
  `각 섹션에 근거 id(sourceIds)를 부착하라. ` +
  `coverage.merged=${mergedItems.length}, coverage.dropped=${droppedDup}로 보고하라.\n\n` +
  `[병합 항목]\n${JSON.stringify(mergedItems, null, 2)}`,
  {
    label: 'synthesize',
    phase: 'Synthesize',
    schema: synthesisSchema,
    model: 'opus',
  },
)

// ── Phase: Verify ──────────────────────────────────────────────────────────
// 적대적 검증은 권고가 아니라 코드(L6/원칙 7). perspective-diverse 패널이
// 합성물을 서로 다른 lens로 반박 → 다수결로 생존 여부 판정.
phase('Verify')

const verdicts = (await parallel(
  REFUTERS.map((r) => () =>
    agent(
      `너는 적대적 검증자다. 관점: ${r.lens}.\n` +
      `아래 합성물의 핵심 주장을 적극적으로 반박하라. ` +
      `결함이 있으면 refuted=true, 견고하면 refuted=false로 판정하라.\n\n` +
      `[합성물]\n${JSON.stringify(synthesis, null, 2)}`,
      {
        label: `refute:${r.key}`,
        phase: 'Verify',
        schema: verdictSchema,
        model: 'opus', // 검증 = opus(원칙 8).
      },
    ),
  ),
)).filter(Boolean)

// 다수결 refute 집계. 검증자 과반이 반박하면 합성물 불합격으로 가시화.
const refutedCount = verdicts.filter((v) => v && v.refuted).length
const majorityRefuted = refutedCount > verdicts.length / 2
log(`verify: refuters=${verdicts.length}, refuted=${refutedCount}, ` +
  `majorityRefuted=${majorityRefuted}.`)

if (verdicts.length === 0) {
  // 검증자 전멸 = 무검증 통과 금지. 큰 소리 실패.
  throw new Error('적대적 검증자 전원 실패 — 검증 없는 통과 불가.')
}

// 결과 반환: 합성물 + 검증 판정을 함께 노출(다운스트림이 합격 여부 판단).
return {
  synthesis,
  verification: {
    verdicts,
    refutedCount,
    majorityRefuted,
    passed: !majorityRefuted,
  },
}
