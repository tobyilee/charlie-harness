/**
 * wf-supervisor.js — 감독자(Supervisor) / 동적 디스패치 워크플로우 템플릿
 * ====================================================================
 * v1 팀 패턴 "감독자"의 워크플로우 관용구: 중앙 에이전트가 work-list를 동적으로
 * 발견(discover)한 뒤, 발견된 항목 수만큼 pipeline을 돌려 각 항목을 처리한다.
 * 항목 개수가 런타임에 결정된다는 점이 fan-out(고정 차원)·pipeline(고정 입력)과
 * 다르다. budget.total로 처리 깊이(depth)를 동적 스케일링하고, 예산/캡으로
 * 드롭된 항목은 log()로 큰 소리로 노출한다(원칙 L2 — 무성 truncation 금지).
 *
 * 채워넣기 가이드 (TODO 표시 지점만 교체):
 *   1. meta.name / description / phases 제목 — phase() 호출과 1:1 일치 유지.
 *   2. DISCOVER_PROMPT — 무엇을 work-list로 발견할지(도메인 일감 정의).
 *   3. PROCESS_PROMPT / VERIFY_PROMPT — 항목 1개를 어떻게 처리·검증할지.
 *   4. 스키마(workListSchema / itemResultSchema / verdictSchema) — 도메인 필드.
 *   5. 모델 티어 — 역할 비용 프로파일에 맞게(아래 주석 참조).
 *
 * 강제 규약(정적 검증 대상):
 *   - meta는 순수 리터럴(변수/함수/스프레드 금지).
 *   - now()/random()/argless date 금지 → resume 캐시 무효화 방지.
 *     변형이 필요하면 인덱스(index) 또는 args.* 로 주입.
 *   - 기본은 pipeline(무배리어). parallel(배리어)은 cross-item 의존일 때만.
 *   - 모든 cross-agent 산출물은 schema 지정(문장 계약 금지).
 *   - 생성물에는 적대적 verify 단계 필수.
 *   - 드롭/캡은 log()로 명시.
 *   - budget.total 가드(미설정 시 remaining()은 Infinity).
 */

export const meta = {
  name: 'supervisor',
  description:
    '동적 work-list 발견 후 발견 항목 수만큼 항목별 독립 처리·적대적 검증을 수행하는 감독자 워크플로우. 항목 개수가 런타임에 결정되는 디스패치형 도메인에 사용.',
  phases: [
    { title: 'Discover', detail: '감독자 에이전트가 처리 대상 work-list를 동적으로 발견(schema: 항목 배열)' },
    { title: 'Dispatch', detail: '발견된 항목 수만큼 pipeline으로 항목별 처리(무배리어, budget로 깊이 스케일링)' },
    { title: 'Verify', detail: '각 항목 산출물에 대해 처리자와 분리된 단일 verifier가 적대적 검증(refuted 판정). 다수결 패널이 필요하면 wf-producer-verifier 참조' },
    { title: 'Synthesize', detail: '검증 통과 산출물 + 드롭 항목 보고를 단일 요약으로 합성' },
  ],
}

// ─── 스키마(계약). 도메인 필드를 채운다. 자유서술 필드는 description으로 두어 과적합 회피. ───

// 감독자가 발견하는 work-list: 항목 배열. 항목 식별자/우선순위는 결정적 처리를 위해 필수.
const workListSchema = {
  type: 'object',
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'title', 'priority'],
        properties: {
          id: { type: 'string', description: '항목 고유 식별자(결정적 정렬 키)' },
          title: { type: 'string', description: '처리 대상 일감 요약' },
          priority: { type: 'integer', description: '처리 우선순위(낮을수록 먼저). 예산 제약 시 상위만 처리' },
          context: { type: 'string', description: '처리에 필요한 컨텍스트(파일 경로/범위 등)' }, // TODO: 도메인화
        },
      },
    },
  },
}

// 항목 1개 처리 결과.
const itemResultSchema = {
  type: 'object',
  required: ['id', 'output', 'claims'],
  properties: {
    id: { type: 'string' },
    output: { type: 'string', description: '항목 처리 산출물(자유서술 — 구조만 강제, 내용은 자유)' },
    claims: {
      type: 'array',
      description: '검증 단계가 적대적으로 반박할 검증 가능 주장 목록',
      items: { type: 'string' },
    },
  },
}

// 적대적 검증 판정(verdict.schema.json 정렬).
const verdictSchema = {
  type: 'object',
  required: ['id', 'refuted', 'confidence', 'reason'],
  properties: {
    id: { type: 'string' },
    refuted: { type: 'boolean', description: '주장이 반박되었는가(true=결함 발견)' },
    confidence: { type: 'number', description: '0~1 확신도' },
    reason: { type: 'string', description: '판정 근거(반박 또는 지지 사유)' },
  },
}

// ─── 프롬프트 템플릿(채워넣기). 도메인 지시를 구체화한다. ───
const DISCOVER_PROMPT = `이 도메인에서 처리해야 할 일감(work-list)을 빠짐없이 발견하라.
각 항목에 안정적 id, 요약 title, 처리 priority(낮을수록 먼저)를 부여하라.
TODO: 도메인 발견 규칙을 여기에 구체화(예: 변경된 파일/미해결 이슈/대상 모듈 열거).`

// PROCESS_PROMPT는 depth(예산 기반 처리 깊이)와 항목 컨텍스트를 주입해 동적으로 구성한다.
function processPrompt(item, depth) {
  return `다음 일감 항목을 처리하라.
[id] ${item.id}
[title] ${item.title}
[context] ${item.context ?? '(없음)'}
처리 깊이(depth)=${depth}. depth가 'shallow'면 핵심만, 'deep'면 철저히 분석·근거 제시하라.
검증 단계가 반박할 수 있도록, 검증 가능한 주장(claims)을 명시적으로 분리해 반환하라.
TODO: 도메인 처리 절차를 여기에 구체화.`
}

function verifyPrompt(result) {
  return `다음 항목 처리 산출물을 적대적으로 검증하라. 그럴듯하지만 틀린 주장을 적극적으로 반박하라.
[id] ${result.id}
[claims] ${JSON.stringify(result.claims)}
[output] ${result.output}
각 주장의 근거를 독립적으로 재확인하고, 하나라도 결함이 있으면 refuted=true로 판정하라.
TODO: 도메인 검증 기준(경계면 교차 비교 등)을 여기에 구체화.`
}

// ── 본문은 톱레벨 문(statement). export default async function 래핑 금지(C2).
//    agent/pipeline/phase/log/budget/args 는 앰비언트 글로벌(C3/C4) — 구조분해하지 않는다.

// ── Phase 1: Discover ── 감독자가 동적으로 work-list 발견.
// 합성/판단 역할이므로 opus(역할별 티어: 발견은 추론·정책 판단 포함).
phase('Discover')
const workList = await agent(DISCOVER_PROMPT, {
  agentType: 'supervisor', // C16: 정의된 에이전트로 매핑 → agentType 명시(누가=감독자)
  label: 'discover-work-list',
  phase: 'Discover',
  schema: workListSchema,
  model: 'opus', // 발견은 누락 없는 판단이 핵심 → 상위 티어
})

// 결정적 정렬: priority asc, 동률은 id 사전순. now()/random() 미사용으로 resume 안전.
const discovered = [...workList.items].sort(
  (a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
)

if (discovered.length === 0) {
  log('SUPERVISOR: 발견된 work-list 항목 없음 — 처리 단계 생략.')
  return { processed: [], dropped: [], summary: '처리 대상 없음' }
}

// ── 예산 기반 동적 캡/깊이 스케일링 ──
// budget.total 미설정 시 Infinity → 항목당 비용 추정으로 캡 산정(C15 가드).
// 인덱스/예산만 사용(시계·난수 없음) → 동일 args 재실행 시 동일 캡(resume 캐시 유지).
const total = Number.isFinite(budget.total) ? budget.total : Infinity
const PER_ITEM_COST = Number(args.perItemCost ?? 50000) // 채워넣기: 도메인 항목당 평균 토큰
const budgetCap = Number.isFinite(total) ? Math.max(1, Math.floor(total / PER_ITEM_COST)) : Infinity
// 명시적 상한(args.maxItems)과 예산 캡 중 작은 값을 적용. 둘 다 미설정이면 전량 처리.
const hardCap = Number(args.maxItems ?? Infinity)
const cap = Math.min(discovered.length, budgetCap, hardCap)

const selected = discovered.slice(0, cap)
const dropped = discovered.slice(cap)

// 드롭된 항목은 무성 truncation 금지 — log()로 큰 소리 노출(원칙 L2 / C14).
if (dropped.length > 0) {
  log(
    `SUPERVISOR: ${discovered.length}개 중 ${selected.length}개만 처리(예산/캡 제약). ` +
      `드롭 ${dropped.length}개 → [${dropped.map((d) => d.id).join(', ')}]`,
  )
}

// 처리 깊이는 budget.total로 ONCE 산정(루프·항목별 budget.remaining() 호출 금지).
// 처리 예정 항목 수(cap)만큼의 추정 비용에 2배 여유가 있으면 'deep', 아니면 'shallow'.
// total/cap/PER_ITEM_COST는 모두 디스패치 전에 고정 → 모든 항목이 동일 depth(결정적·resume-safe).
const projectedCost = Number.isFinite(cap) ? cap * PER_ITEM_COST : Infinity
const depth = !Number.isFinite(total) || total >= projectedCost * 2 ? 'deep' : 'shallow'

// ── Phase 2~3: Dispatch + Verify ──
// 기본값 pipeline(무배리어): 항목별 독립 다단계 실행. 항목 A의 verify가 항목 B의
// process와 겹쳐 진행 → 벽시계 = 가장 느린 단일 체인. 항목 간 의존이 없으므로
// parallel(배리어) 불필요(C10). dedup/merge가 필요한 도메인만 wf-fanout 관용구로 전환.
// pipeline 스테이지 콜백 시그니처: (prevResult, originalItem, index).
phase('Dispatch')
const verified = await pipeline(
  selected,

  // stage 1: 처리(Dispatch). 추출/처리 역할 — 합성보다 저렴한 sonnet.
  async (_prev, item, index) => {
    const result = await agent(processPrompt(item, depth), {
      agentType: 'processor', // C16: 항목 처리 에이전트(누가=처리자)
      label: `process-${item.id}-${index}`,
      phase: 'Dispatch',
      schema: itemResultSchema,
      model: 'sonnet', // 항목 처리는 중간 티어(블랭킷 opus 금지)
    })
    return result
  },

  // stage 2: 적대적 검증(Verify). 검증은 상위 티어 opus(refute 정확도가 품질 직결).
  async (result, item, index) => {
    phase('Verify') // pipeline 내 단계 전환 표시(meta.phases와 일치)
    const verdict = await agent(verifyPrompt(result), {
      agentType: 'verifier', // C16: 적대적 검증 에이전트(처리자와 분리 → 확증 편향 차단)
      label: `verify-${item.id}-${index}`,
      phase: 'Verify',
      schema: verdictSchema,
      model: 'opus', // 적대적 검증 = 합성/검증 티어
    })
    // 반박된 항목은 폐기하지 않고 출처 병기(상충 데이터 보존 원칙).
    return { item, result, verdict }
  },
)

// pipeline은 실패 항목을 null로 수렴시키지 않지만(throw 전파), 방어적으로 Boolean 필터.
const outcomes = verified.filter(Boolean)
const passed = outcomes.filter((o) => !o.verdict.refuted)
const refuted = outcomes.filter((o) => o.verdict.refuted)

if (refuted.length > 0) {
  log(
    `SUPERVISOR: 검증 반박 ${refuted.length}개 → [${refuted
      .map((o) => `${o.item.id}(conf ${o.verdict.confidence})`)
      .join(', ')}] (산출물 보존, 보고서에 출처 병기)`,
  )
}

// ── Phase 4: Synthesize ── 통과 산출물 + 드롭/반박 보고를 단일 요약으로 합성.
phase('Synthesize')
const summarySchema = {
  type: 'object',
  required: ['summary', 'processedCount', 'droppedCount', 'refutedCount'],
  properties: {
    summary: { type: 'string', description: '검증 통과 산출물의 통합 요약' },
    processedCount: { type: 'integer' },
    droppedCount: { type: 'integer' },
    refutedCount: { type: 'integer' },
  },
}
const synthesis = await agent(
  `검증을 통과한 항목 산출물을 통합 요약하라. 반박/드롭 항목은 한계로 명시하라.
[통과] ${JSON.stringify(passed.map((o) => ({ id: o.item.id, output: o.result.output })))}
[반박] ${JSON.stringify(refuted.map((o) => ({ id: o.item.id, reason: o.verdict.reason })))}
[드롭] ${JSON.stringify(dropped.map((d) => d.id))}`,
  {
    agentType: 'synthesizer', // C16: 합성 에이전트(누가=합성자)
    label: 'synthesize',
    phase: 'Synthesize',
    schema: summarySchema,
    model: 'opus', // 합성 = 상위 티어
  },
)

return {
  ...synthesis,
  processed: passed.map((o) => ({ id: o.item.id, output: o.result.output })),
  refuted: refuted.map((o) => ({ id: o.item.id, verdict: o.verdict })),
  dropped: dropped.map((d) => ({ id: d.id, title: d.title })),
}
