// templates/wf-pipeline.js
// ─────────────────────────────────────────────────────────────────────────────
// 템플릿: 파이프라인 (pipeline) — v1 "파이프라인 패턴" → v2 워크플로우 관용구
//
// 언제 쓰는가: 항목(item)마다 동일한 순차 다단계 변환(추출 → 합성 → 검증)을
//   적용하되, 항목 간 상호 의존이 없을 때. 예) 파일별 분석, 차원별 리뷰,
//   엔티티별 정규화. cross-item 의존(dedup/merge/early-exit)이 있으면
//   wf-fanout.js(parallel 배리어)를 써라 — 여기서는 의도적으로 배리어가 없다.
//
// 왜 pipeline인가 (L5/E 해소): pipeline(items, ...stages)는 단계 사이에
//   배리어가 없다. item A의 verify가 item B의 extract와 겹쳐 진행되어,
//   벽시계 = 가장 느린 단일 체인. "Phase별 전 항목 동기화"의 유휴를 제거한다.
//
// 채워넣기(fill-in) 지점은 <<...>> 로 표기. 도메인에 맞게 교체하라.
// ─────────────────────────────────────────────────────────────────────────────

// meta: 순수 리터럴 — 변수/함수 호출/스프레드 금지. phases[].title 은
// 본문 phase() 호출과 1:1로 일치해야 한다(정적 검증 대상).
export const meta = {
  name: '<<domain>>-pipeline',
  description:
    '항목별 독립 다단계 파이프라인(추출 → 합성 → 검증). 단계 간 배리어 없이 항목별로 독립 진행하며, 마지막 verify 단계가 합성 결과를 적대적으로 반증한다.',
  phases: [
    { title: 'Extract', detail: '항목별 1차 추출(저비용 티어). 구조화 산출물 스키마 강제.' },
    { title: 'Synthesize', detail: '추출 결과 + 원본을 받아 합성/판단(고비용 티어).' },
    { title: 'Verify', detail: '합성 결과를 회의론자가 반증. 다수결 refute로 생존율 판정.' },
  ],
}

// ── 스키마(계약): 모든 cross-agent 산출물은 schema 로 경계를 강제한다(L1 해소).
//    자유서술 필드(notes)는 허용하되 검증은 구조에만 건다(R5 완화).

const extractSchema = {
  type: 'object',
  required: ['itemId', 'facts', 'coverage'],
  properties: {
    itemId: { type: 'string' },
    facts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['claim', 'source'],
        properties: {
          claim: { type: 'string' },
          source: { type: 'string' },
          notes: { type: 'string' }, // 자유서술 허용
        },
      },
    },
    coverage: { type: 'number' }, // 0..1 — 추출이 항목을 얼마나 덮었는지(자기보고)
  },
}

const synthSchema = {
  type: 'object',
  required: ['itemId', 'conclusion', 'rationale', 'usedFactCount'],
  properties: {
    itemId: { type: 'string' },
    conclusion: { type: 'string' },
    rationale: { type: 'string' },
    usedFactCount: { type: 'integer' },
  },
}

// verdict: 적대적 검증 판정 계약(.charlie/schemas/verdict.schema.json 과 정렬).
//   정본 shape = { claim, refuted, confidence(NUMBER 0..1), reason }. itemId 가 아니라
//   claim 으로 검증 대상을 식별한다(스키마 SSOT 일치).
const verdictSchema = {
  type: 'object',
  required: ['claim', 'refuted', 'confidence', 'reason'],
  properties: {
    claim: { type: 'string' }, // 검증 대상 주장(=합성 결론)
    refuted: { type: 'boolean' }, // true = 합성 결론이 반증됨
    confidence: { type: 'number', minimum: 0, maximum: 1 }, // 0..1 (enum 아님)
    reason: { type: 'string' },
  },
}

// ── 진입점. 본문은 톱레벨 문(statement)이다 — export default async function 으로
//    감싸지 않는다(런타임이 래핑). agent/pipeline/phase/log/budget/args 는 앰비언트
//    글로벌이므로 파라미터에서 구조분해하지 않는다(C2/C3).
//    args 로 입력 주입(타임스탬프/시드도 args 로 — argless new Date()/now()/random()
//    금지: resume 캐시를 깨뜨린다. 변형이 필요하면 index 사용).
const items = Array.isArray(args?.items) ? args.items : []
if (items.length === 0) {
  throw new Error('pipeline: args.items 가 비었다. 처리할 항목이 없다(무성 통과 금지).') // 큰 소리 실패(L2)
}

// 동적 캡: budget.total 이 설정된 경우에만 가드한다. 미설정 시 remaining()은
// Infinity 이므로 그 값으로 슬라이스하면 안 된다 — 전량 처리한다(C15).
const hasBudget = Number.isFinite(budget?.total)
// 단순 정적 캡 예시: 항목당 대략 3 에이전트(extract/synth/verify) 가정.
const perItemCost = 3
const cap = hasBudget ? Math.max(1, Math.floor(budget.total / perItemCost)) : items.length
const planned = items.slice(0, cap)

// 드롭/캡은 반드시 log()로 표면화한다(무성 truncation 금지 — L2/F/C14).
if (planned.length < items.length) {
  log(
    `예산 캡: ${items.length}개 중 ${planned.length}개만 처리. ${items.length -
      planned.length}개 드롭(budget.total=${budget.total}).`,
  )
}

// ── Phase: Extract → Synthesize → Verify. phase() 호출은 meta.phases[].title 과
//    1:1 정확히 일치한다(C7). pipeline 의 각 stage 는 해당 phase 라벨을 단다.
phase('Extract')
phase('Synthesize')
phase('Verify')

// ── pipeline: 항목별 독립 다단계. 단계 사이 배리어 없음(기본값/C10).
//    stage 콜백 시그니처: (prevResult, originalItem, index).
//    Stage 1 의 prevResult 는 원본 item 자체다(앞선 단계가 없으므로).
const results = await pipeline(
  planned,

  // Stage 1 — Extract: 수집/추출 역할 → 저비용 티어(haiku). 블랭킷 opus 금지(L3/D).
  // 첫 stage 의 1번째 인자(prev)가 곧 원본 item 이다.
  (item, originalItem, index) =>
    agent(
      `다음 항목에서 검증 가능한 사실만 추출하라. 추측 금지, 각 사실에 source 명기.\n` +
        `itemId=${item.id ?? `item-${index}`}\n<<항목 본문 또는 참조>>:\n${item.content ?? ''}`,
      {
        label: `extract:${item.id ?? index}`,
        phase: 'Extract',
        schema: extractSchema,
        model: 'haiku',
        agentType: '<<extractor-agent>>', // .charlie/manifest.json 에 등록된 agentType
      },
    ),

  // Stage 2 — Synthesize: 합성/판단 역할 → 고비용 티어(opus).
  // prevResult(=extract 산출물)와 originalItem(원본)을 함께 받아 결론을 만든다.
  (prev, originalItem, index) => {
    // 저커버리지 추출은 표면화(드롭은 아니지만 신뢰도 경고).
    if (typeof prev?.coverage === 'number' && prev.coverage < 0.5) {
      log(`낮은 추출 커버리지: itemId=${prev.itemId} coverage=${prev.coverage} (index=${index})`)
    }
    return agent(
      `아래 추출 사실과 원본을 근거로 결론을 합성하라. 사실에 없는 주장은 금지.\n` +
        `itemId=${prev.itemId}\nfacts=${JSON.stringify(prev.facts)}\n` +
        `원본 참조: ${originalItem.content ?? '(없음)'}`,
      {
        label: `synth:${prev.itemId}`,
        phase: 'Synthesize',
        schema: synthSchema,
        model: 'opus',
        agentType: '<<synthesizer-agent>>',
      },
    )
  },

  // Stage 3 — Verify(적대적): 모든 생성물에 반증 단계를 코드로 박는다(L6/C/C13).
  // 검증/판정 역할 → 고비용 티어(opus). 생성자와 다른 페르소나(회의론자)로
  // perspective-diverse 하게 반증한다. verdict.claim 에 검증 대상(=합성 결론)을 담는다.
  // 더 강한 보증이 필요하면 references/verification-patterns.md 의
  // judge-panel(다수결 N명)로 확장.
  (synth, originalItem, index) =>
    agent(
      `너는 적대적 회의론자다. 아래 결론을 반증하라. 근거가 결론을 지지하지 못하거나\n` +
        `과대주장/논리비약이 있으면 refuted=true. 사소한 흠집으로 반증하지 말 것.\n` +
        `claim(검증 대상)=${synth.conclusion}\nrationale=${synth.rationale}\n` +
        `원본 참조: ${originalItem.content ?? '(없음)'}`,
      {
        label: `verify:${synth.itemId}`,
        phase: 'Verify',
        schema: verdictSchema,
        model: 'opus',
        agentType: '<<verifier-agent>>',
        // 생성 맥락과 격리. isolation 은 'worktree' 한 값만 유효(C9). 단, verify 는
        // 병렬 파일 변경이 없으므로 컨텍스트 격리는 별도 agentType/프롬프트로 달성하고
        // worktree 격리는 생략한다(파일 변경이 있을 때만 켠다).
      },
    ),
)

// ── 집계: pipeline 은 항목별 최종 stage(verify) 산출물 배열을 반환한다.
//    실패 항목은 null 일 수 있으므로 filter(Boolean)로 가시화한다.
const verdicts = results.filter(Boolean)
const dropped = results.length - verdicts.length
if (dropped > 0) {
  log(`파이프라인 실패 항목: ${dropped}개(null 수렴). 결과에서 제외.`)
}

const refuted = verdicts.filter((v) => v.refuted)
if (refuted.length > 0) {
  log(`반증된 결론 ${refuted.length}/${verdicts.length}개 — 재작업 후보(상세는 verdict.reason).`)
}

// survived = 반증되지 않은 결론. 호출자(트리거 스킬)가 최종 산출물로 사용.
const survived = verdicts.filter((v) => !v.refuted)
return {
  total: items.length,
  processed: planned.length,
  survived: survived.length,
  refuted: refuted.map((v) => ({ claim: v.claim, reason: v.reason, confidence: v.confidence })),
  verdicts,
}
