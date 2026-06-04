// research.js — 딥 리서치 도메인 결정적 오케스트레이터 (charlie-harness v2 생성물)
//
// 패러다임: 산문 오케스트레이터 대체. 제어흐름(fan-out/dedup/검증)이 JS로 표현되어
// 동일 args = 동일 구조(결정적). 비결정성은 agent() 내부 추론으로 국소화된다.
//
// 형식: WORKFLOW-CONTRACT 정본 형식. meta 순수 리터럴 + 톱레벨 본문.
//   agent/parallel/pipeline/phase/log 는 앰비언트 글로벌, 입력은 앰비언트 args, 예산은 budget.
//   export default async function 으로 본문을 감싸지 않는다(C2). 결과는 모두 await(C5).
//
// 금지 API 회피(C8): Date.now()/Math.random()/argless new Date() 미사용.
//   - skeptic perspective는 고정 패널(아래 SKEPTICS) — 무작위 아님, resume 안전.
//   - sub-query id는 인덱스 기반.
//   - 타임스탬프가 필요하면 args.runLabel로 주입(여기선 불필요).

// meta는 순수 리터럴 — 변수/함수/스프레드 금지. phases.title은 phase() 호출과 일치.
export const meta = {
  name: 'research',
  description: '주제를 sub-query로 fan-out 수집하고, opus로 합성하며, perspective-diverse 적대적 fact-check 패널(다수결 refute) 후 인용 보고서를 반환한다.',
  phases: [
    { title: 'Collect', detail: '저비용 researcher를 sub-query별로 병렬 fan-out, URL 기준 dedup' },
    { title: 'Synthesize', detail: 'opus synthesizer가 dedup된 소스 풀에서 인용 주장 보고서 합성' },
    { title: 'Verify', detail: 'perspective-diverse fact-checker 패널 3인이 각 주장을 적대적 검증, 다수결(>=2) refute 표면화' },
  ],
};

// perspective-diverse 패널 = 다수결 refute의 전제. 각 claim은 아래 3개 관점 전부로
// 독립 검증되고, 3인 중 >=2 가 refuted면 claim 실패(majority-refute). 무작위 아닌 고정 패널.
const SKEPTICS = [
  '출처 권위 의심: 1차/학술/공식 출처가 주장을 직접 지지하는가',
  '시점 최신성 의심: 발췌가 낡았거나 주장 시점과 어긋나지 않는가',
  '표본·일반화 의심: 일부 사례를 전체로 과잉 일반화하지 않는가',
];

const topic = args.topic;
const breadth = args.breadth || 5;
const maxSources = args.maxSourcesPerQuery || 6;

// ── Phase: Collect ───────────────────────────────────────────────
phase('Collect');

// 1) 주제를 sub-query로 분해. 추출 역할 → sonnet(블랭킷 opus 금지, C12).
const decomp = await agent(
  `리서치 주제를 서로 겹치지 않는 ${breadth}개의 sub-query로 분해하라. 주제: "${topic}"`,
  {
    label: 'decompose',
    phase: 'Collect',
    model: 'sonnet',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['subQueries'],
      properties: {
        subQueries: {
          type: 'array',
          minItems: 1,
          items: { type: 'string' },
        },
      },
    },
  }
);

// budget 가드(C15): 동적 fan-out 폭을 예산에 맞춰 캡. remaining()은 target 없으면 Infinity.
let subQueries = decomp.subQueries;
const capByBudget = Math.floor(budget.remaining() / 50000); // sub-query당 대략 예산
if (Number.isFinite(capByBudget) && subQueries.length > capByBudget && capByBudget > 0) {
  log(`budget 캡: sub-query ${subQueries.length} → ${capByBudget}개로 축소(나머지 드롭)`);
  subQueries = subQueries.slice(0, capByBudget);
}

// 2) sub-query별 researcher fan-out.
//    parallel() 배리어를 의도적으로 사용: 다음 단계(dedup)가 cross-item 의존(전체 URL
//    교차 비교로 중복 제거)이므로 모든 수집 결과를 한 곳에 모아야 한다. 이것이 barrier 정당화(C10).
const collectThunks = subQueries.map((sq, i) => async () =>
  agent(
    `sub-query를 web으로 수집하라(최대 ${maxSources}개 소스). sub-query: "${sq}"`,
    {
      label: `collect-${i}`,
      phase: 'Collect',
      model: 'haiku', // 수집/추출 = 최저 티어
      agentType: 'researcher',
      schema: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['url', 'title', 'excerpt', 'credibility'],
          properties: {
            url: { type: 'string' },
            title: { type: 'string' },
            publisher: { type: 'string' },
            excerpt: { type: 'string' },
            credibility: { type: 'string', enum: ['high', 'medium', 'low'] },
            publishedHint: { type: 'string' },
          },
        },
      },
    }
  )
);

// 실패 thunk는 null로 수렴 → filter(Boolean). 무성 폴백 없음(C14).
const collected = (await parallel(collectThunks)).filter(Boolean);
const failedCount = subQueries.length - collected.length;
if (failedCount > 0) {
  log(`수집 실패 sub-query ${failedCount}개(전체 ${subQueries.length}) — 해당 커버리지 공백`);
}

// dedup: cross-item URL 교차 비교(배리어가 필요한 이유). 첫 등장 우선, 드롭은 log().
const seen = new Set();
const sources = [];
let dropped = 0;
for (const batch of collected) {
  for (const s of batch) {
    if (seen.has(s.url)) {
      dropped++;
      continue;
    }
    seen.add(s.url);
    sources.push(s);
  }
}
if (dropped > 0) log(`dedup: 중복 소스 ${dropped}개 드롭(URL 기준)`);
log(`수집 완료: 고유 소스 ${sources.length}개`);

// ── Phase: Synthesize ────────────────────────────────────────────
phase('Synthesize');

// 단일 합성 호출 — 합성/추론 = opus(C12). dedup 풀 전체를 입력.
const synth = await agent(
  `다음 소스 풀로 "${topic}"에 대한 인용 기반 보고서를 합성하라. 모든 사실 주장에 출처를 귀속하고, 상충은 출처 병기로 보존하라.\n\nSOURCES:\n${JSON.stringify(sources)}`,
  {
    label: 'synthesize',
    phase: 'Synthesize',
    model: 'opus',
    agentType: 'synthesizer',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['claims', 'report'],
      properties: {
        report: { type: 'string' }, // 자유서술 — 스키마 과적합 회피
        claims: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'statement', 'sourceUrls', 'confidence'],
            properties: {
              id: { type: 'string' },
              statement: { type: 'string' },
              sourceUrls: { type: 'array', items: { type: 'string' }, minItems: 1 },
              // claim.confidence는 근거 강도 enum(claim.schema.json 계약). verdict.confidence(number)와 별개.
              confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
            },
          },
        },
      },
    },
  }
);

const claims = synth.claims;
if (claims.length === 0) {
  log('합성 결과 주장 0개 — 수집 부실 가능. 보고서만 반환.');
  return { topic, report: synth.report, claims: [], verdicts: [], refutedCount: 0 };
}

// ── Phase: Verify (적대적 검증 — perspective-diverse 패널, 다수결 refute) ──
phase('Verify');

// pipeline 기본 사용(C10) — claim별 독립 검증, 단계 간 배리어 없음.
// 각 claim에 대해 SKEPTICS 3인을 모두 돌려 verdict 3건을 받고, >=2 refuted면 claim 실패.
// 단일 회전 lens가 아니라 진짜 perspective-diverse 패널이다(C13: majority-refute 실구현).
const verdicts = await pipeline(
  claims,
  // stage 1: 3인 skeptic 패널을 claim마다 병렬 fan-out. 검증 = opus. 패널은 고정(무작위 아님).
  //   내부 parallel() 배리어: 이 claim의 다수결 집계를 위해 3개 verdict가 모두 필요(cross-item 의존) → 정당화(C10).
  async (claim) => {
    const panel = await parallel(
      SKEPTICS.map((perspective, p) => async () =>
        agent(
          `다음 주장을 "${perspective}" 관점에서 적대적으로 검증하라. 반증을 우선 가정하라.\n\nCLAIM: ${JSON.stringify(claim)}`,
          {
            label: `verify-${claim.id}-s${p}`,
            phase: 'Verify',
            model: 'opus',
            agentType: 'fact-checker',
            // verdict 스키마는 정본 verdict.schema.json 형태 — confidence는 NUMBER(0..1).
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['claim', 'refuted', 'confidence', 'reason'],
              properties: {
                claim: { type: 'string', minLength: 1 },
                refuted: { type: 'boolean' },
                confidence: { type: 'number', minimum: 0, maximum: 1 },
                reason: { type: 'string', minLength: 1 },
                counterSourceUrl: { type: 'string' },
              },
            },
          }
        )
      )
    );

    // skeptic 실패는 null → filter. 패널 일부 실패 시 커버리지 공백 표면화(C14).
    const panelVerdicts = panel.filter(Boolean);
    const skepticFails = SKEPTICS.length - panelVerdicts.length;
    if (skepticFails > 0) {
      log(`claim ${claim.id}: skeptic ${skepticFails}/${SKEPTICS.length}명 실패 — 다수결 모집단 축소`);
    }
    return { claim, panelVerdicts };
  },
  // stage 2: 다수결 집계. SKEPTICS 3인 중 refuted >=2 면 claim 실패(majority-refute).
  async (stage1) => {
    const { claim, panelVerdicts } = stage1;
    const refuteVotes = panelVerdicts.filter((v) => v.refuted === true).length;
    const total = panelVerdicts.length;
    // 다수결 기준: 3인 패널에서 >=2 refute. 패널이 축소되면 과반(> total/2) 기준으로 자연 보정.
    const majorityRefuted = refuteVotes >= 2 && refuteVotes > total / 2;
    return {
      claim,
      verdicts: panelVerdicts,
      refuteVotes,
      panelSize: total,
      flagged: majorityRefuted,
    };
  }
);

const refutedCount = verdicts.filter((v) => v.flagged).length;
if (refutedCount > 0) {
  log(`적대적 검증(다수결): ${refutedCount}/${verdicts.length}개 주장 refuted(패널 >=2) — 보고서에서 플래그·약화 필요`);
}
// 저신뢰 표면화: 패널 평균 신뢰도가 낮은(<0.4) 판정을 노출(confidence는 number).
const lowConf = verdicts.filter((v) => {
  if (v.panelSize === 0) return false;
  const avg = v.verdicts.reduce((sum, x) => sum + x.confidence, 0) / v.panelSize;
  return avg < 0.4;
}).length;
if (lowConf > 0) log(`저신뢰 패널 판정 ${lowConf}개(평균 confidence < 0.4) — 표면화`);

// refuted 주장을 보고서에 플래그로 부착(삭제 아닌 약화 — 상충 보존 원칙).
const flags = verdicts
  .filter((v) => v.flagged)
  .map((v) => {
    const reasons = v.verdicts
      .filter((x) => x.refuted === true)
      .map((x) => x.reason)
      .join(' / ');
    return `- [REFUTED ${v.refuteVotes}/${v.panelSize}] ${v.claim.statement} — 사유: ${reasons}`;
  })
  .join('\n');
const finalReport = flags
  ? `${synth.report}\n\n---\n## 적대적 검증 플래그(다수결 refuted)\n${flags}`
  : synth.report;

return {
  topic,
  report: finalReport,
  claims,
  verdicts,
  refutedCount,
};
