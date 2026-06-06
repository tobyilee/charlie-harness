/**
 * 템플릿: wf-producer-verifier — 생성-검증(producer-verifier) 워크플로우 관용구
 *
 * v1 "생성-검증" 팀 패턴 → Workflow 코드화.
 * 핵심: pipeline(items, produce, verifyAdversarially) — 항목별 독립 진행(배리어 없음).
 *   - produce:   생성기(producer). 항목 1개를 산출. (역할: 생성 → 비용/품질 따라 sonnet|opus)
 *   - verifyAdversarially: perspective-diverse 회의론자 패널(스테이지 내부 parallel)을
 *                          돌려 verdict 스키마를 받고, FAIL이면 bounded retry로 재생성.
 *
 * 왜 producer를 그냥 신뢰하지 않는가(원칙 7 "검증은 구조다"):
 *   생성물은 "그럴듯하지만 틀린" 산출물의 생존율이 높다. 단일 self-check로는 동일 모델의
 *   확신 편향을 못 깬다. 그래서 서로 다른 관점(lens)을 강제한 N명 패널이 독립적으로 refute를
 *   시도하고, 다수결로 PASS/FAIL을 판정한다(majority-refute). 검증은 권고문이 아니라 코드다.
 *
 * 정본 형식(WORKFLOW-CONTRACT C1~C16 준수):
 *   - export const meta 는 순수 리터럴, 그 뒤는 톱레벨 본문(함수 래핑 금지).
 *   - agent/parallel/pipeline/phase/log/budget/args 는 앰비언트 글로벌(파라미터 destructure 금지).
 *   - agent/parallel/pipeline 결과는 반드시 await 후 사용.
 *
 * 채워넣기 가이드(TODO 표시):
 *   - PERSPECTIVES: 도메인에 맞는 검증 렌즈로 교체. 반드시 홀수(3·5·7) — 다수결 동률 회피.
 *   - MAX_ATTEMPTS: 재생성 상한(2~3). 무한 루프 금지 — counter로 bounded.
 *   - produce/verify 프롬프트와 스키마를 도메인 산출물에 맞게 교체.
 *
 * 금지 API 회피: Date.now()/Math.random()/argless new Date() 미사용.
 *   - 변형이 필요하면 항목 index와 attempt counter로 결정적 분기.
 *   - 타임스탬프가 필요하면 args.runStamp로 주입(스크립트 내부 시각 생성 금지) → resume 캐시 보존.
 */

// meta는 순수 리터럴이어야 한다(변수/함수/스프레드 금지). phases 제목은 본문 phase() 호출과 일치.
export const meta = {
  name: 'producer-verifier',
  description:
    '항목별로 산출물을 생성하고, perspective-diverse 회의론자 패널로 적대적 검증한 뒤 ' +
    'FAIL 항목만 bounded retry로 재생성하는 생성-검증 워크플로우.',
  phases: [
    { title: 'Produce', detail: '항목별 산출물 생성(생성기). pipeline 첫 스테이지, 배리어 없음.' },
    { title: 'Verify', detail: 'perspective-diverse 패널 다수결 refute + bounded 재생성 루프.' },
    { title: 'Report', detail: '통과/탈락/드롭 집계를 log()로 명시(무성 truncation 금지).' },
  ],
}

// ── 채워넣기: 검증 렌즈(perspective). 서로 다른 관점이어야 동일 모델 편향을 깬다. ──
// 반드시 홀수(다수결 동률 회피). 도메인에 맞게 교체.
const PERSPECTIVES = [
  { id: 'correctness', lens: '사실·논리 정확성. 검증 가능한 주장이 근거로 뒷받침되는가, 추론에 비약이 없는가.' },
  { id: 'completeness', lens: '요구사항 커버리지. 빠진 케이스·미충족 제약·암묵 가정이 있는가.' },
  { id: 'adversarial', lens: '반례·악용·엣지케이스. 이 산출물을 무너뜨릴 입력을 적극적으로 찾아라.' },
]

// 재생성 상한(bounded). 동적 루프이지만 budget.total과 counter 양쪽으로 가드한다.
const MAX_ATTEMPTS = 3 // TODO: 도메인 비용에 따라 2~3 조정

// 홀수 패널 가드: PERSPECTIVES가 짝수면 마지막 1명을 다수결에서 제외(드롭)해 동률을 구조적으로 막는다.
// 드롭은 무성 처리 금지 — 카운트는 verify 단계에서 log()로 노출한다.
const PANEL_SIZE = PERSPECTIVES.length % 2 === 1 ? PERSPECTIVES.length : PERSPECTIVES.length - 1
const PANEL = PERSPECTIVES.slice(0, PANEL_SIZE)

/**
 * 생성기(producer) 1회 호출. attempt가 오를수록 직전 verdict 피드백을 prompt에 주입해 개선.
 * @param {object} item        - 처리 대상 항목
 * @param {number} index       - 항목 인덱스(결정적 변형용; random 대체)
 * @param {number} attempt     - 0-base 시도 횟수
 * @param {object|null} priorFeedback - 직전 패널이 남긴 거부 사유(없으면 null)
 */
function produceOnce(item, index, attempt, priorFeedback) {
  const feedbackBlock = priorFeedback
    ? `\n\n[직전 시도 거부 사유 — 반드시 교정]\n${priorFeedback}`
    : ''
  // 생성은 sonnet 기본(추론 강도 높은 도메인은 opus로 상향). 여기선 역할=생성 → sonnet.
  return agent(
    `다음 항목에 대한 산출물을 생성하라.\n항목: ${JSON.stringify(item)}\n인덱스: ${index}, 시도: ${attempt}${feedbackBlock}\n` +
      '근거를 명시하고, 검증 가능한 형태로 제시하라.',
    {
      label: `produce#${index}.${attempt}`,
      phase: 'Produce',
      model: 'sonnet', // 역할별 티어: 생성은 sonnet. 블랭킷 opus 금지.
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['artifact', 'claims'],
        properties: {
          artifact: { type: 'string', description: '산출물 본문(자유서술 허용 — 구조만 강제)' },
          claims: {
            type: 'array',
            description: '검증 대상 핵심 주장(패널이 refute를 시도)',
            items: { type: 'string' },
          },
        },
      },
    },
  )
}

/**
 * perspective-diverse 패널 1명의 적대적 판정. verdict 스키마 강제(권고 아님).
 * 패널 간 독립성: 각 회의론자는 서로의 결론을 못 본다(별도 agent 호출 = 컨텍스트 격리) →
 *   독립 refute 보장(majority-refute 유효). 이는 논리적 독립성이며, 파일 변경 격리(isolation)와는 무관.
 * 반환 스키마는 .charlie/schemas/verdict.schema.json(SSOT)과 일치한다.
 */
function refute(produced, item, persp, index) {
  return agent(
    `너는 회의론자다. 관점: "${persp.lens}"\n` +
      `대상 항목: ${JSON.stringify(item)}\n` +
      `검증할 산출물: ${produced.artifact}\n` +
      `핵심 주장: ${JSON.stringify(produced.claims)}\n` +
      '이 산출물을 무너뜨릴 근거를 적극적으로 찾아라. 무너뜨릴 수 없으면 정직하게 통과시켜라.',
    {
      label: `refute#${index}:${persp.id}`,
      phase: 'Verify',
      model: 'opus', // 역할별 티어: 검증/적대적 판정은 opus(가장 어려운 일).
      // isolation은 '병렬 파일 변경' 격리 전용(WORKFLOW-CONTRACT C9). 패널은 파일을 만지지 않으므로 미사용.
      // 판정 독립성은 별도 agent 호출의 컨텍스트 분리로 이미 보장된다.
      schema: {
        // verdict SSOT: { claim, refuted, confidence(number 0..1), reason }
        type: 'object',
        additionalProperties: false,
        required: ['claim', 'refuted', 'confidence', 'reason'],
        properties: {
          claim: { type: 'string', minLength: 1, description: '검증 대상 주장(생성물이 참이라 가정한 명제)' },
          refuted: { type: 'boolean', description: 'true=결함 발견(반박 성공)' },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          reason: { type: 'string', minLength: 1, description: 'refute 근거 또는 통과 사유' },
        },
      },
    },
  )
}

/**
 * 적대적 검증 스테이지 + bounded 재생성 루프.
 * pipeline 스테이지 콜백 시그니처: (prevResult, originalItem, index).
 *   prevResult = produceOnce()의 첫 산출물.
 * 스테이지 내부에서 parallel(panel)로 perspective-diverse 패널을 동시에 돌린다
 *   — 이 parallel은 "다수결 집계"라는 cross-perspective 의존 때문에 정당한 배리어다
 *     (개별 판정을 모두 모아야 PASS/FAIL 결정 가능 → WORKFLOW-CONTRACT C10).
 */
async function verifyAdversarially(produced, item, index) {
  let current = produced
  let priorFeedback = null

  // 동적 루프: counter(MAX_ATTEMPTS)와 budget.total 양쪽 가드.
  // remaining()은 target 미설정 시 Infinity이므로, budget.total 존재 여부로 가드.
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const budgetExhausted = budget.total && budget.remaining() <= 0
    if (budgetExhausted) {
      // 예산 소진 → 통과가 아니다. 마지막 산출물은 '미검증'으로 명시하고 드롭을 log()로 노출.
      log(
        `[budget] item#${index} attempt#${attempt}: 예산 소진 — 재생성 중단. ` +
          `마지막 산출물은 미검증(unverified) 상태로 표시, 통과로 집계하지 않음.`,
      )
      return {
        item,
        index,
        artifact: current.artifact,
        status: 'budget_capped', // ≠ verified. 보고 단계에서 통과 집계 제외.
        verified: false,
        attempts: attempt,
        lastFeedback: priorFeedback,
        panel: [],
      }
    }

    // 패널 동시 실행(배리어): 모든 관점의 독립 판정을 모아야 다수결이 성립한다.
    // PANEL(홀수 보장)만 돌린다 → 구조적으로 동률 불가.
    const verdicts = await parallel(
      PANEL.map((persp) => () => refute(current, item, persp, index)),
    )
    // 실패 thunk는 null로 수렴 → 가시화 위해 필터 + 드롭 로그.
    const valid = verdicts.filter(Boolean)
    const dropped = verdicts.length - valid.length
    if (dropped > 0) {
      log(`[panel] item#${index} attempt#${attempt}: 패널 ${dropped}명 실패(null) — 다수결에서 제외`)
    }

    const refutedCount = valid.filter((v) => v.refuted).length
    const passedCount = valid.length - refutedCount
    // majority-refute: 과반이 반박하면 FAIL.
    //   - 패널이 전멸하면(valid=0) 보수적으로 FAIL.
    //   - 드롭아웃으로 valid가 짝수가 되어 동률이 나올 수 있다 → 동률은 명시적으로 FAIL로 처리
    //     (passedCount > refutedCount 이 strict이므로 tie는 자동 FAIL). 안전 게이트.
    const tie = valid.length > 0 && passedCount === refutedCount
    if (tie) {
      log(`[verify] item#${index} attempt#${attempt}: 패널 동률(${passedCount}=${refutedCount}) — 안전상 FAIL 처리`)
    }
    const passed = valid.length > 0 && passedCount > refutedCount

    if (passed) {
      return {
        item,
        index,
        artifact: current.artifact,
        status: 'verified',
        verified: true,
        attempts: attempt + 1,
        panel: valid,
      }
    }

    // FAIL: 다음 시도에 줄 피드백 누적(반박 사유 묶음).
    priorFeedback = valid
      .filter((v) => v.refuted)
      .map((v) => `- ${v.reason} (confidence=${v.confidence})`)
      .join('\n')
    log(`[verify] item#${index} attempt#${attempt} FAIL (refuted=${refutedCount}/${valid.length}) — 재생성 시도`)

    // 마지막 시도였으면 더 재생성하지 않고 루프 종료(아래에서 failed 반환).
    if (attempt + 1 < MAX_ATTEMPTS) {
      current = await produceOnce(item, index, attempt + 1, priorFeedback)
    }
  }

  // MAX_ATTEMPTS 소진했는데도 미통과 → 큰 소리 실패(무성 폴백 금지). 드롭을 명시.
  log(`[verify] item#${index}: ${MAX_ATTEMPTS}회 시도 모두 검증 실패 — 미검증 산출물로 표시(드롭 후보)`)
  return {
    item,
    index,
    artifact: current.artifact,
    status: 'unverified',
    verified: false,
    attempts: MAX_ATTEMPTS,
    lastFeedback: priorFeedback,
    panel: [],
  }
}

// ── 톱레벨 본문(WORKFLOW-CONTRACT C2): 함수 래핑 금지. 입력은 앰비언트 args. ──
// args.items     - 처리할 항목들(필수).
// args.runStamp  - 외부에서 주입한 타임스탬프(스크립트 내부 시각 생성 금지).
const items = Array.isArray(args.items) ? args.items : []
const runStamp = args.runStamp || 'run'

if (items.length === 0) {
  log('[input] items가 비었음 — 처리할 대상 없음')
  return { runStamp, total: 0, verified: [], unverified: [], capped: [] }
}

phase('Produce')
phase('Verify')

// ★ 기본은 pipeline: 항목 간 배리어 없음 → 빠른 항목의 검증이 느린 항목의 생성과 겹쳐 진행.
//   각 item: produce(첫 산출) → verifyAdversarially(패널 + bounded 재생성).
//   pipeline 스테이지 콜백 인자: (prevResult, originalItem, index).
const results = await pipeline(
  items,
  // 스테이지 1(첫 스테이지): 콜백 시그니처는 모든 스테이지 공통 (prevResult, originalItem, index).
  //   첫 스테이지의 prevResult=원본 item. 가운데 originalItem 자리를 받지 않으면(2-인자)
  //   index 자리에 item 객체가 바인딩돼 라벨/프롬프트 인덱스가 깨진다 → 3-인자로 받는다.
  (item, _originalItem, index) => produceOnce(item, index, 0, null),
  // 스테이지 2: 적대적 검증 + 재생성 루프. 시그니처 (prevResult, originalItem, index).
  //   prevResult=첫 산출물, originalItem=원본 항목, index=항목 인덱스(드롭/오인 바인딩 방지).
  (produced, item, index) => verifyAdversarially(produced, item, index),
)

phase('Report')
const clean = results.filter(Boolean)
const droppedItems = results.length - clean.length
if (droppedItems > 0) {
  log(`[pipeline] 항목 ${droppedItems}개가 파이프라인에서 실패(null) — 결과에서 누락`)
}

const verified = clean.filter((r) => r.status === 'verified')
const unverified = clean.filter((r) => r.status === 'unverified')
const capped = clean.filter((r) => r.status === 'budget_capped')

// 커버리지 집계를 항상 명시(무성 truncation 금지). capped/unverified는 '통과'가 아님을 분명히 한다.
log(
  `[report] runStamp=${runStamp} | total=${items.length} ` +
    `verified=${verified.length} unverified=${unverified.length} budget_capped=${capped.length} dropped=${droppedItems} ` +
    `(unverified+budget_capped는 미검증 — 통과 아님)`,
)

return { runStamp, total: items.length, verified, unverified, capped }
