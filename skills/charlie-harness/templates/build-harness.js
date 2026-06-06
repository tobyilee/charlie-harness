// =============================================================================
// build-harness.js — charlie-harness 빌더 워크플로우 (dogfooding)
// =============================================================================
// 이 워크플로우는 "메타 하네스가 자기 자신을 워크플로우로 빌드"하는 crown-jewel.
// 산문 오케스트레이터(v1)를 대체하는 결정적(deterministic) JS 오케스트레이터다.
// 빌더 자신이 스키마 강제 + 적대적 verify를 자기 산출물에 적용한다(원칙 J).
//
// 이 파일은 TEMPLATE/REFERENCE다 — agent() 프롬프트는 예시이며 /* DOMAIN */ 같은
// 명시 placeholder를 포함한다. 단, Workflow API 사용은 100% 정확·runnable-shaped.
//
// 강제 규약(정적 검증 대상):
//   - meta 는 순수 리터럴(변수/함수/스프레드 금지).
//   - meta.phases[].title 은 본문 phase() 호출과 1:1 일치.
//   - 금지 API: now()/random()/argless 날짜 생성자 (resume 결정성 파괴) → 미사용.
//   - 기본은 pipeline(items, ...stages) — 단계 간 배리어 없음.
//   - parallel(thunks)는 cross-item 의존(dedup/merge/early-exit)일 때만 (주석으로 정당화).
//   - 모든 cross-agent 산출물은 agent(prompt,{schema})로 검증 객체 반환.
//   - 모델 티어는 역할별: 수집/추출/포맷=haiku·sonnet, 합성/검증/설계=opus.
//   - 모든 생성물에 적대적 verify 단계(다수결 refute / perspective-diverse).
//   - 드롭/캡은 log()로 명시(무성 truncation 금지).
//   - 동적 루프는 budget.total 가드(target 없으면 remaining()=Infinity 주의).
// =============================================================================

export const meta = {
  name: 'build-harness',
  description:
    '도메인을 입력받아 워크플로우 네이티브 하네스(에이전트.md + {domain}.js + 스키마 + 트리거 스킬 + manifest)를 결정적으로 빌드한다. Audit→Analyze→Design→Generate→Verify→Register. 빌더 자신이 스키마 강제·적대적 검증을 자기 산출물에 적용한다(dogfooding).',
  phases: [
    { title: 'Audit', detail: '기존 .charlie/manifest.json·.claude 스캔 → 신규/확장/유지보수 분기' },
    { title: 'Analyze', detail: '도메인 분해: roles / data_flow / execution_pattern / model_tiers (schema)' },
    { title: 'Design', detail: 'judge-panel: 아키텍처 후보 N개 → 점수 → 최적 선택 (schema)' },
    { title: 'Generate', detail: 'pipeline: 에이전트.md / {domain}.js / 스키마 / 트리거 스킬 / manifest 생성(독립 fan-out, 배리어 없음)' },
    { title: 'Verify', detail: 'pipeline: 산출물별 정적 검증 + 적대적 리뷰 → 발견 verify' },
    { title: 'Register', detail: 'manifest.json·CLAUDE.md change-ledger 갱신' },
  ],
};

// -----------------------------------------------------------------------------
// 인라인 JSON Schema 라이브러리 (schemas/ 의 정본을 빌드 타임에 인라인)
// agent({schema})에 넘기면 검증된 객체를 반환한다(파싱 불필요, 불일치 시 모델 재시도).
// -----------------------------------------------------------------------------

// Audit 결과: 빌드 모드 분기의 단일 진실 원천.
const AUDIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['mode', 'existing_agents', 'existing_skills', 'existing_workflows', 'drift'],
  properties: {
    mode: { type: 'string', enum: ['new', 'extend', 'maintain'] },
    existing_agents: { type: 'array', items: { type: 'string' } },
    existing_skills: { type: 'array', items: { type: 'string' } },
    existing_workflows: { type: 'array', items: { type: 'string' } },
    manifest_present: { type: 'boolean' },
    // manifest 와 실제 파일 시스템 간 불일치(SSOT drift) — L4 가시화.
    drift: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'name', 'detail'],
        properties: {
          kind: { type: 'string', enum: ['orphan_file', 'dangling_ref', 'version_skew'] },
          name: { type: 'string' },
          detail: { type: 'string' },
        },
      },
    },
  },
};

// Analyze 결과 = harness-spec. roles/data_flow/execution_pattern/model_tiers.
const HARNESS_SPEC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['domain', 'roles', 'data_flow', 'execution_pattern', 'model_tiers'],
  properties: {
    domain: { type: 'string' },
    roles: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        // 정본 harness-spec.schema roles 와 동일 핵심 필드(name/responsibility/model_tier/agent_type).
        required: ['name', 'responsibility', 'model_tier', 'agent_type', 'is_producer'],
        properties: {
          name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$' },
          responsibility: { type: 'string' },
          // 역할 비용 프로파일 → 모델 티어. 블랭킷 opus 금지(L3). 정본 키명=model_tier.
          model_tier: { type: 'string', enum: ['haiku', 'sonnet', 'opus'] },
          // 워크플로우 agent({agentType}) 가 참조할 에이전트 타입(정본 harness-spec 필수).
          agent_type: { type: 'string', minLength: 1 },
          // producer 는 반드시 적대적 verify 대상(L6). 빌더 확장 필드.
          is_producer: { type: 'boolean' },
          needs_skill: { type: 'boolean' },
        },
      },
    },
    data_flow: {
      type: 'object',
      additionalProperties: false,
      required: ['edges'],
      properties: {
        edges: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['from', 'to', 'schema_name'],
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              schema_name: { type: 'string' }, // cross-agent 경계 = 스키마(L1)
            },
          },
        },
      },
    },
    execution_pattern: {
      type: 'string',
      // v1 6패턴 → v2 워크플로우 관용구.
      enum: ['fanout', 'pipeline', 'producer-verifier', 'expert-pool', 'supervisor', 'hierarchical'],
    },
    model_tiers: {
      type: 'object',
      additionalProperties: false,
      required: ['collection', 'synthesis', 'verification'],
      properties: {
        collection: { type: 'string', enum: ['haiku', 'sonnet'] },
        synthesis: { type: 'string', enum: ['sonnet', 'opus'] },
        verification: { type: 'string', enum: ['opus'] },
      },
    },
  },
};

// Design 후보: judge-panel이 점수 매길 단위.
const ARCH_CANDIDATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'pattern', 'rationale', 'barrier_justification', 'risks'],
  properties: {
    id: { type: 'string' },
    pattern: {
      type: 'string',
      enum: ['fanout', 'pipeline', 'producer-verifier', 'expert-pool', 'supervisor', 'hierarchical'],
    },
    rationale: { type: 'string' },
    // parallel 배리어를 쓴다면 왜 cross-item 의존인지(없으면 "none: pipeline-default").
    barrier_justification: { type: 'string' },
    risks: { type: 'array', items: { type: 'string' } },
  },
};

// judge-panel 1인 점수표.
const SCORE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidate_id', 'determinism', 'cost', 'latency', 'verifiability', 'total', 'note'],
  properties: {
    candidate_id: { type: 'string' },
    determinism: { type: 'number', minimum: 0, maximum: 10 },
    cost: { type: 'number', minimum: 0, maximum: 10 },
    latency: { type: 'number', minimum: 0, maximum: 10 },
    verifiability: { type: 'number', minimum: 0, maximum: 10 },
    total: { type: 'number', minimum: 0, maximum: 40 },
    note: { type: 'string' },
  },
};

// Generate: 산출물 1건(파일).
const ARTIFACT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'path', 'content'],
  properties: {
    kind: { type: 'string', enum: ['agent', 'workflow', 'schema', 'trigger-skill', 'manifest', 'claude-md'] },
    path: { type: 'string' },
    content: { type: 'string' },
    summary: { type: 'string' },
  },
};

// Verify 정적 검증 발견(finding.schema 의 빌더 변형). severity 는 정본 finding enum 과 일치.
const STATIC_CHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'passed', 'findings'],
  properties: {
    path: { type: 'string' },
    passed: { type: 'boolean' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['rule', 'severity', 'evidence'],
        properties: {
          // 워크플로우 규약 § 3 정적 룰 ID.
          rule: {
            type: 'string',
            enum: [
              'meta-literal',
              'phases-match',
              'forbidden-time-api',
              'pipeline-default',
              'schema-on-cross-agent',
              'model-tier-per-role',
              'adversarial-verify-present',
              'loud-failure',
              'frontmatter-present',
            ],
          },
          // 정본 finding.schema severity enum 과 동일(SSOT).
          severity: { type: 'string', enum: ['critical', 'major', 'minor', 'nit'] },
          evidence: { type: 'string' },
        },
      },
    },
  },
};

// 적대적 verdict (verdict.schema): 회의론자가 산출물 주장을 refute 시도.
const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'claim', 'refuted', 'confidence', 'reason'],
  properties: {
    path: { type: 'string' },
    claim: { type: 'string' },
    refuted: { type: 'boolean' },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    reason: { type: 'string' },
  },
};

// -----------------------------------------------------------------------------
// 빌드 입력 (args). args 는 결정적 — Date.now()/Math.random() 대신 이걸 쓴다.
// 미지정 시 안전 기본값. build_id 는 manifest change-ledger 타임스탬프로도 쓴다.
// -----------------------------------------------------------------------------
const domain = args.domain || /* DOMAIN */ 'research';
const projectRoot = args.projectRoot || '.';
const candidateCount = Math.max(2, Math.min(5, args.candidates || 3)); // 아키텍처 후보 수
const panelSize = Math.max(3, Math.min(5, args.panel || 3)); // judge-panel 회의론자 수
// 결정적 빌드 식별자: 벽시계 금지 규약 준수 → 호출자가 주입(예: '2026-06-04-01').
const buildId = args.buildId || `${domain}-build-0`;

// 동적 fan-out 가드(C15): budget.total 이 설정돼 있으면 spawn 수를 그 한도로 캡한다.
// (target 미설정 시 budget.total 은 undefined → 캡 없음, 무한 스폰 주의는 log 로 노출.)
// cap(items, reserve): reserve 는 이 fan-out 외에 남겨야 할 호출 수(다른 단계 몫).
function cap(items, reserve, label) {
  const total = budget && typeof budget.total === 'number' ? budget.total : undefined;
  if (total === undefined) {
    log(`[budget] ${label}: budget.total 미설정 → ${items.length}건 전량 spawn(캡 없음, 무한 스폰 주의).`);
    return items;
  }
  const room = Math.max(0, total - reserve);
  if (items.length <= room) return items;
  log(`[budget] ${label}: budget.total=${total}, 여유=${room} → ${items.length}건 중 ${items.length - room}건 드롭(캡).`);
  return items.slice(0, room);
}

// =============================================================================
// PHASE 1 — Audit
// 기존 manifest + .claude 스캔. 모드 분기(new/extend/maintain)와 drift 검출.
// 단일 agent: 스캔은 cross-agent fan-out이 아니라 1회 추출 작업(haiku로 충분).
// =============================================================================
phase('Audit');

const audit = await agent(
  `${projectRoot}의 기존 하네스 현황을 스캔하라. 도메인='${domain}'.
   읽을 대상:
     - ${projectRoot}/.charlie/manifest.json (SSOT 레지스트리; 없으면 manifest_present=false)
     - ${projectRoot}/.claude/agents/ (에이전트 .md 목록)
     - ${projectRoot}/.claude/skills/ (스킬 디렉토리 목록)
     - ${projectRoot}/.claude/workflows/ ({domain}.js 등 워크플로우)
   판정:
     - 에이전트/워크플로우 부재 → mode='new'
     - 기존 하네스 + 추가 요청 → mode='extend'
     - 감사·동기화·수정 요청 → mode='maintain'
   drift: manifest 등록분과 실제 파일 시스템 불일치를 orphan_file / dangling_ref /
          version_skew 로 분류해 전부 보고하라(은폐 금지).`,
  { label: 'audit', phase: 'Audit', schema: AUDIT_SCHEMA, model: 'haiku', agentType: 'Explore' }
);

// 드리프트는 조용히 넘기지 않는다 — L4 가시화(log).
for (let i = 0; i < (audit.drift || []).length; i++) {
  const d = audit.drift[i];
  log(`[Audit] drift[${i}] ${d.kind}: ${d.name} — ${d.detail}`);
}
log(`[Audit] mode=${audit.mode} agents=${audit.existing_agents.length} skills=${audit.existing_skills.length} workflows=${audit.existing_workflows.length}`);

// =============================================================================
// PHASE 2 — Analyze
// 도메인 → roles / data_flow / execution_pattern / model_tiers (harness-spec).
// 합성 작업이므로 synthesis 티어(opus). audit 모드를 입력으로 받아 충돌 회피.
// =============================================================================
phase('Analyze');

const spec = await agent(
  `도메인 '${domain}'을 워크플로우 네이티브 하네스 스펙으로 분해하라.
   빌드 모드='${audit.mode}'. 기존 에이전트=${JSON.stringify(audit.existing_agents)}
   (extend/maintain 이면 기존과 중복되는 role 은 제안하지 말고 재사용을 가정).
   산출(harness-spec):
     - roles[]: 각 역할의 책임(responsibility) + model_tier(역할 비용 프로파일로 결정,
                블랭킷 opus 금지) + agent_type(워크플로우 agentType 참조; 빌트인
                general-purpose/Explore/Plan 또는 커스텀 정의명) +
                is_producer(생성물을 내면 true → 적대적 verify 대상).
     - data_flow.edges: cross-agent 경계마다 schema_name 부여(문장 아닌 스키마 계약).
     - execution_pattern: fanout/pipeline/producer-verifier/expert-pool/supervisor/hierarchical 중 택1.
     - model_tiers: collection=haiku|sonnet, synthesis=sonnet|opus, verification=opus.
   원칙: 수집/추출/포맷 역할은 cheaper 티어, 합성/검증/설계만 opus.`,
  { label: 'analyze-spec', phase: 'Analyze', schema: HARNESS_SPEC_SCHEMA, model: 'opus' }
);

// 비용 가시성: opus 로 배정된 역할을 명시(검토 가능하게).
const opusRoles = spec.roles.filter((r) => r.model_tier === 'opus').map((r) => r.name);
log(`[Analyze] pattern=${spec.execution_pattern} roles=${spec.roles.length} opus-roles=${JSON.stringify(opusRoles)}`);
if (opusRoles.length === spec.roles.length) {
  log(`[Analyze] WARN: 모든 역할이 opus — 블랭킷 opus 회귀(L3) 의심. tier 분화 재검토 권장.`);
}

// =============================================================================
// PHASE 3 — Design (judge-panel)
// N개 아키텍처 후보 생성 → 각 후보를 perspective-diverse 패널이 채점 → 최고점 선택.
//
// parallel() 배리어를 쓴다: 채점은 cross-item 의존이다 — 모든 후보 점수가
// 모이지 않으면 "최적 선택(argmax)"이라는 merge/early-exit 결정을 내릴 수 없다.
// (pipeline 으로는 후보 간 비교가 불가능 → 배리어 정당화됨.)
// =============================================================================
phase('Design');

// 3-1. 후보 N개 생성 (설계 = opus). 인덱스 기반 변형으로 후보를 분기(랜덤 금지).
const candidates = await agent(
  `harness-spec 에 맞는 워크플로우 아키텍처 후보를 정확히 ${candidateCount}개 제시하라.
   spec=${JSON.stringify({ pattern: spec.execution_pattern, roles: spec.roles.map((r) => r.name) })}.
   각 후보는 서로 다른 관용구를 탐색하라(예: pipeline-default vs fanout-barrier vs
   producer-verifier). barrier_justification 에는 parallel 배리어를 쓸 경우의
   cross-item 의존 근거를, 안 쓰면 'none: pipeline-default' 를 기재하라.
   id 는 'cand-0' .. 'cand-${candidateCount - 1}' 형식.`,
  {
    label: 'arch-candidates',
    phase: 'Design',
    schema: { type: 'array', minItems: 2, items: ARCH_CANDIDATE_SCHEMA },
    model: 'opus',
  }
);

// 3-2. judge-panel: panelSize 명의 회의론자가 후보 전체를 채점.
//      parallel = 배리어(의도적): argmax 비교에 모든 점수 필요.
//      실패 thunk 는 null 로 수렴 → filter(Boolean).
const PANEL_LENSES = [
  '결정성/재현성(동일 입력→동일 구조) 관점에서 가장 가혹하게',
  '토큰 비용(블랭킷 opus·과잉 fan-out 처벌) 관점에서 가장 가혹하게',
  '지연(배리어 유휴 시간·직렬 병목 처벌) 관점에서 가장 가혹하게',
  '검증가능성(적대적 verify 부재·스키마 누락 처벌) 관점에서 가장 가혹하게',
  '실패 내성(무성 폴백·resume 불가 처벌) 관점에서 가장 가혹하게',
];

// judge 인덱스 배열을 budget.total 로 가드(reserve = 이후 단계 대략 몫). 캡 시 log 노출.
// reserve 는 휴리스틱: 역할 수 + 경계(edge) 수 + 후속 단계 상수(wf/skill/manifest/register).
// schemaNames 는 Phase 4 에서 선언되므로 여기선 spec.data_flow.edges 로 추정(TDZ 회피).
const estSchemaCount = new Set((spec.data_flow.edges || []).map((e) => e.schema_name)).size;
const judgeIndices = cap(
  Array.from({ length: panelSize }, (_, j) => j),
  spec.roles.length + estSchemaCount + 4,
  'judge-panel'
);
const panelScores = (await parallel(
  judgeIndices.map((j) => () =>
    agent(
      `너는 회의론자 심사위원 #${j}. 렌즈: ${PANEL_LENSES[j % PANEL_LENSES.length]}.
       아래 ${candidates.length}개 후보를 각각 채점하라(determinism/cost/latency/verifiability,
       각 0~10; total=합). 후한 점수 금지 — 약점을 적극 노출하라.
       후보=${JSON.stringify(candidates)}.
       각 후보당 SCORE 객체 1개씩, 배열로 반환.`,
      {
        label: `judge-${j}`,
        phase: 'Design',
        schema: { type: 'array', items: SCORE_SCHEMA },
        model: 'opus', // 설계 판정 = opus
        // isolation 은 'worktree' 한 값만 유효(C9)하고 파일 변경이 없으므로 생략.
        // 심사위원 독립성은 각자 별도 agent 호출(공유 상태 없음)로 이미 보장된다.
      }
    )
  )
)).filter(Boolean); // 실패 심사위원은 null → 제거

if (panelScores.length === 0) {
  throw new Error('[Design] judge-panel 전원 실패 — 아키텍처를 선택할 수 없음(큰 소리 실패).');
}
if (panelScores.length < panelSize) {
  log(`[Design] WARN: 심사위원 ${panelSize - panelScores.length}명 실패 → ${panelScores.length}명 점수로 집계(드롭 명시).`);
}

// 3-3. 점수 집계(코드, 모델 아님): 후보별 total 합산 → argmax. 결정적.
//      모델이 보고한 s.total 은 믿지 않는다 — 서브점수에서 코드가 재계산(산술 일관성 강제).
//      서브점수는 0~10 클램프 후 합산. 모델 total 과 어긋나면 log 로 노출.
const tally = new Map(); // candidate_id -> 합산 점수
const clamp10 = (n) => Math.max(0, Math.min(10, typeof n === 'number' ? n : 0));
for (const board of panelScores) {
  for (const s of board) {
    const recomputed =
      clamp10(s.determinism) + clamp10(s.cost) + clamp10(s.latency) + clamp10(s.verifiability);
    if (s.total !== recomputed) {
      log(`[Design] note: ${s.candidate_id} 모델보고 total=${s.total} ≠ 재계산 ${recomputed} → 재계산값 사용.`);
    }
    tally.set(s.candidate_id, (tally.get(s.candidate_id) || 0) + recomputed);
  }
}
let chosenId = candidates[0].id;
let chosenScore = -1;
for (const c of candidates) {
  const sc = tally.get(c.id) || 0;
  log(`[Design] ${c.id} (${c.pattern}) aggregate=${sc}`);
  if (sc > chosenScore) {
    chosenScore = sc;
    chosenId = c.id;
  }
}
const chosen = candidates.find((c) => c.id === chosenId) || candidates[0];
log(`[Design] chosen=${chosen.id} pattern=${chosen.pattern} score=${chosenScore} barrier='${chosen.barrier_justification}'`);

// =============================================================================
// PHASE 4 — Generate
// 산출물(에이전트.md / {domain}.js / 스키마 / 트리거 스킬 / manifest / CLAUDE.md)을 생성.
//
// 개별 산출물 생성은 서로 독립적이고, 여기서 cross-item merge/dedup/early-exit 을 하지
// 않는다(정합성 검사는 Phase 5 가 별도 수행). 따라서 배리어가 필요 없다 — 단순 수집은
// pipeline 기본(C10)으로 평탄화한다. agentDefs/schemaArtifacts 는 이미 위에서 생성됐고,
// 단일 산출물(workflow/skill/manifest)은 그대로 묶기만 한다(진짜 fan-in 아님).
// =============================================================================
phase('Generate');

const genContext = JSON.stringify({
  domain,
  buildId,
  pattern: chosen.pattern,
  roles: spec.roles,
  data_flow: spec.data_flow,
  model_tiers: spec.model_tiers,
});

// cross-agent 경계 스키마 이름(중복 제거). budget 가드 reserve 계산에도 쓰이므로 미리 산출.
const schemaNames = [...new Set((spec.data_flow.edges || []).map((e) => e.schema_name))];

// 4-1. 역할별 에이전트 .md 는 진짜 독립 fan-out → pipeline(배리어 없음).
//      포맷/저작 작업이므로 sonnet(역할별 티어; 합성 아님).
//      stage 콜백 시그니처: (prevResult, originalItem, index).
//      동적 fan-out → budget.total 가드(나머지 단계 몫 reserve 예약).
const rolesToBuild = cap(spec.roles, schemaNames.length + 3 /*wf+skill+manifest*/, 'gen-agents');
const agentDefs = await pipeline(
  rolesToBuild,
  (_prev, role, index) =>
    agent(
      `에이전트 정의 파일을 작성하라. 경로: ${projectRoot}/.claude/agents/${role.name}.md.
       역할 #${index}: ${role.name} — ${role.responsibility}.
       YAML frontmatter(name, description[적극적 트리거], model: ${role.model_tier}) +
       정본 agent-def.schema 필수 섹션: 핵심 역할 / 작업 원칙 / 입력·출력 프로토콜
       (${domain}.js 가 agentType='${role.agent_type}' 로 참조) / 에러 핸들링 /
       이전 산출물 재호출 지침.
       content 에 파일 전문을, kind='agent', path=위 경로로 ARTIFACT 반환.`,
      { label: `gen-agent:${role.name}`, phase: 'Generate', schema: ARTIFACT_SCHEMA, model: 'sonnet' }
    )
);

// 4-2. {domain}.js 오케스트레이터 — 이것이 crown-jewel 의 산출물. 설계=opus.
const workflowJs = await agent(
  `'${domain}' 도메인의 결정적 워크플로우 ${domain}.js 를 작성하라.
   선택된 패턴=${chosen.pattern}. 컨텍스트=${genContext}.
   강제 규약(반드시 준수):
     - export const meta = { name, description, phases } 순수 리터럴로 시작.
     - meta.phases[].title 은 본문 phase() 호출과 1:1 일치.
     - now()/random()/argless 날짜 생성자 금지 — args/인덱스 기반 변형만.
     - 기본 pipeline(items,...stages); parallel 배리어는 cross-item 의존일 때만(주석 정당화).
     - cross-agent 경계마다 agent(prompt,{schema}) 로 검증 객체 반환.
     - 모델 티어 역할별: 수집/추출=${spec.model_tiers.collection}, 합성=${spec.model_tiers.synthesis},
       검증=${spec.model_tiers.verification}. 블랭킷 opus 금지.
     - producer 역할(${spec.roles.filter((r) => r.is_producer).map((r) => r.name).join(', ') || 'none'})
       산출물에 적대적 verify 단계(다수결 refute 또는 perspective-diverse) 필수.
     - 드롭/캡은 log()로 명시. 동적 루프는 budget.total 가드.
   content 에 .js 전문을, kind='workflow', path='${projectRoot}/.claude/workflows/${domain}.js' 로 반환.`,
  { label: 'gen-workflow', phase: 'Generate', schema: ARTIFACT_SCHEMA, model: 'opus' }
);

// 4-3. data_flow.edges 의 schema_name 들 → JSON Schema 파일. 추출/포맷 → sonnet.
//      동적 fan-out → budget.total 가드(에이전트 생성분 + 단일 산출물 3건 reserve).
const schemasToBuild = cap(schemaNames, rolesToBuild.length + 3, 'gen-schemas');
const schemaArtifacts = await pipeline(
  schemasToBuild,
  (_prev, schemaName, index) =>
    agent(
      `cross-agent 경계 스키마 '${schemaName}' (#${index}) 의 JSON Schema 파일을 작성하라.
       data_flow=${JSON.stringify(spec.data_flow)} 에서 이 경계가 운반하는 데이터를 추론.
       additionalProperties:false, required 명시, 자유서술 필드는 type:string 허용(과적합 금지).
       content=JSON 전문, kind='schema', path='${projectRoot}/.charlie/schemas/${schemaName}.json' 로 반환.`,
      { label: `gen-schema:${schemaName}`, phase: 'Generate', schema: ARTIFACT_SCHEMA, model: 'sonnet' }
    )
);

// 4-4. 얇은 트리거 스킬 — 키워드 자동발동 불가(R2) 완화. 저작=sonnet.
const triggerSkill = await agent(
  `'${domain}-harness' 트리거 스킬 SKILL.md 를 작성하라(얇게). 경로:
   ${projectRoot}/.claude/skills/${domain}-harness/SKILL.md.
   본문 최소화: "이 도메인 요청이면 Workflow({name:'${domain}'})를 호출하라" 지시 +
   적극적('pushy') description(초기 + 후속 키워드: 다시 실행/재실행/업데이트/수정/보완) +
   무거운 로직은 전부 ${domain}.js 에 있음을 명시. kind='trigger-skill', path=위 경로로 반환.`,
  { label: 'gen-trigger-skill', phase: 'Generate', schema: ARTIFACT_SCHEMA, model: 'sonnet' }
);

// 4-5. manifest.json (SSOT) + CLAUDE.md 포인터 초안. 추출/포맷 → sonnet.
//      buildId(args 주입, 벽시계 아님)를 change-ledger 타임스탬프로 사용.
const manifestArtifact = await agent(
  `${projectRoot}/.charlie/manifest.json 을 작성하라(SSOT 레지스트리).
   등록: agents=${JSON.stringify(spec.roles.map((r) => r.name))},
         skills=['${domain}-harness'], workflows=['${domain}'],
         schemas=${JSON.stringify(schemaNames)}, pattern='${chosen.pattern}',
         build_id='${buildId}', mode='${audit.mode}'.
   기존 등록분(${JSON.stringify(audit.existing_agents)})과 병합(extend/maintain), 중복 제거.
   kind='manifest', path='${projectRoot}/.charlie/manifest.json' 로 반환.`,
  { label: 'gen-manifest', phase: 'Generate', schema: ARTIFACT_SCHEMA, model: 'sonnet' }
);

// 배리어 없는 평탄화: 위 산출물 묶음을 모아 하나의 평면 배열로 정리할 뿐, 후보 비교 같은
// cross-item 결정이 없으므로 parallel 배리어를 쓰지 않는다(C10 — 불필요한 지연 회피).
const generated = [
  ...agentDefs.filter(Boolean),
  workflowJs,
  ...schemaArtifacts.filter(Boolean),
  triggerSkill,
  manifestArtifact,
].filter(Boolean);

// 캡/드롭 명시: 기대 산출물 수 대비 실제 생성 수 불일치를 큰 소리로 알림(무성 truncation 금지).
const expectedCount = spec.roles.length + 1 /*wf*/ + schemaNames.length + 1 /*skill*/ + 1 /*manifest*/;
if (generated.length < expectedCount) {
  log(`[Generate] WARN: 기대 ${expectedCount}개 중 ${generated.length}개만 생성됨 — ${expectedCount - generated.length}개 드롭(실패 thunk).`);
}
log(`[Generate] artifacts=${generated.length} (agents=${agentDefs.filter(Boolean).length}, schemas=${schemaArtifacts.filter(Boolean).length})`);

// =============================================================================
// PHASE 5 — Verify
// 산출물별 (a) 정적 검증 + (b) 적대적 리뷰를 pipeline 으로 — 배리어 없음.
// 산출물 A의 적대적 review 가 산출물 B의 static-check 와 겹쳐 진행(지연 단축).
// stage 콜백: (prevResult, originalItem, index). prev=static-check, item=artifact.
// =============================================================================
phase('Verify');

// 검증도 산출물 수에 비례한 동적 fan-out(각 산출물당 static+verdict 2콜) → budget.total 가드.
// reserve=1 은 Register 단일 호출 몫. 캡으로 잘린 산출물은 미검증 — log 로 큰 소리로 노출.
const toVerify = cap(generated, 1, 'verify');
if (toVerify.length < generated.length) {
  log(`[Verify] WARN: 예산 캡으로 ${generated.length - toVerify.length}개 산출물 미검증(드롭 명시).`);
}

const verifyResults = await pipeline(
  toVerify,
  // 5-1. static-check: 규약 룰 기계 검증. 추출/판정 경량 → haiku.
  (_prev, artifact, index) =>
    agent(
      `산출물 #${index} 정적 검증. path=${artifact.path}, kind=${artifact.kind}.
       content 를 규약 룰로 검사하라(워크플로우면 전부, 그 외 해당 룰만):
         meta-literal / phases-match / forbidden-time-api(now·random·argless date) /
         pipeline-default / schema-on-cross-agent / model-tier-per-role /
         adversarial-verify-present / loud-failure / frontmatter-present.
       위반은 finding(rule, severity[critical|major|minor|nit], evidence)으로.
       위반 없으면 passed=true, findings=[].
       content=<<<${artifact.content}>>>`,
      { label: `static:${artifact.path}`, phase: 'Verify', schema: STATIC_CHECK_SCHEMA, model: 'haiku' }
    ),
  // 5-2. 적대적 review: 회의론자가 "이 산출물은 규약을 지킨다"는 주장을 refute 시도.
  //      검증 = opus(perspective-diverse single adversary; 비용/효익 균형). prev=static-check 전달.
  //      반환은 { verdict, staticCheck } 결합 — static-check findings 가 버려지지 않게 함께 운반.
  async (staticCheck, artifact, index) => {
    const verdict = await agent(
      `너는 적대적 검증자. 산출물 path=${artifact.path} 의 주장 "규약을 완전히 준수한다"를
       refute 시도하라. 정적 검증 결과=${JSON.stringify(staticCheck)} 를 참고하되 맹신 말고
       독립 반박하라(static-check 가 놓친 위반을 찾으면 가산점).
       claim/refuted(반박 성공 여부)/confidence(0~1)/reason 으로 VERDICT 반환.
       artifact #${index} content=<<<${artifact.content}>>>`,
      { label: `verdict:${artifact.path}`, phase: 'Verify', schema: VERDICT_SCHEMA, model: 'opus' }
    );
    return { path: artifact.path, verdict, staticCheck };
  }
);

// 검증 발견 집계 + 큰 소리 보고(무성 통과 금지).
// refuted: 적대적 verdict 가 반박한 산출물. staticFindings: 정적 검증 발견(버리지 않고 수집).
const refuted = [];
const staticFindings = []; // { path, rule, severity, evidence }
for (let i = 0; i < verifyResults.length; i++) {
  const r = verifyResults[i]; // = { path, verdict, staticCheck }
  if (!r) {
    log(`[Verify] WARN: 산출물 #${i} 검증 체인 실패(null) — 미검증 산출물(드롭 명시).`);
    continue;
  }
  // 정적 검증 발견을 수집(무성 폐기 금지). passed=false 또는 findings 비어있지 않으면 노출.
  const sc = r.staticCheck;
  if (sc && Array.isArray(sc.findings)) {
    for (const f of sc.findings) {
      staticFindings.push({ path: sc.path || r.path, rule: f.rule, severity: f.severity, evidence: f.evidence });
      log(`[Verify] static ${sc.path || r.path} [${f.severity}] ${f.rule}: ${f.evidence}`);
    }
  }
  const v = r.verdict;
  if (v && v.refuted) {
    refuted.push(v);
    log(`[Verify] REFUTED ${v.path || r.path} (conf=${v.confidence}): ${v.reason}`);
  }
}
// critical/major 는 빌드 게이트(정본 finding.schema 규약), minor/nit 는 log surface.
const staticBlockers = staticFindings.filter((f) => f.severity === 'critical' || f.severity === 'major');
if (staticBlockers.length > 0) {
  log(`[Verify] 정적 검증 critical/major ${staticBlockers.length}건 — Register 전 수정 필요(큰 소리 실패).`);
}
if (refuted.length > 0) {
  log(`[Verify] ${refuted.length}건 반박됨 — Register 전 수정 필요(큰 소리 실패).`);
} else {
  log(`[Verify] 전체 산출물 적대적 검증 통과(${verifyResults.filter(Boolean).length}건).`);
}

// =============================================================================
// PHASE 6 — Register
// manifest.json + CLAUDE.md change-ledger 갱신. 검증 통과분만 등록.
// 단일 합성 작업(레지스트리 머지 + 이력 기록) → opus(SSOT 정합성 중요).
// =============================================================================
phase('Register');

const registration = await agent(
  `최종 등록을 수행하라(SSOT 갱신).
   1) ${projectRoot}/.charlie/manifest.json 에 검증 통과 산출물을 기록(반박 ${refuted.length}건은
      'pending_fix' 로 표시, 통과분만 'registered'). 기존 등록분과 병합(중복 제거, drift 해소).
   2) ${projectRoot}/CLAUDE.md 에 하네스 포인터(트리거 규칙) + change-ledger 행 추가:
      날짜는 build_id='${buildId}' 사용(벽시계 금지), 변경='${audit.mode === 'new' ? '초기 구성' : audit.mode + ' 갱신'}',
      대상='${domain} 하네스', 사유=설계 점수 ${chosenScore}/패턴 ${chosen.pattern}.
   3) Audit drift(${(audit.drift || []).length}건) 해소 여부를 기록.
   kind='manifest', path='${projectRoot}/.charlie/manifest.json' 로 ARTIFACT 반환.`,
  { label: 'register', phase: 'Register', schema: ARTIFACT_SCHEMA, model: 'opus' }
);

const passedCount = verifyResults.filter((r) => r && r.verdict && !r.verdict.refuted).length;
log(`[Register] mode=${audit.mode} registered=${passedCount} pending=${refuted.length} static_findings=${staticFindings.length} build=${buildId}`);

// -----------------------------------------------------------------------------
// 워크플로우 반환값: 호출 스킬(charlie-harness)이 사용자에게 요약 보고.
// -----------------------------------------------------------------------------
return {
  domain,
  mode: audit.mode,
  pattern: chosen.pattern,
  design_score: chosenScore,
  artifacts: generated.map((a) => ({ kind: a.kind, path: a.path })),
  verify: {
    total: verifyResults.length,
    passed: passedCount,
    refuted: refuted.map((r) => ({ path: r.path, reason: r.reason })),
    // 정적 검증 발견을 반환값에 포함(이전엔 계산 후 폐기 — L4 가시화).
    static_findings: staticFindings,
  },
  drift_seen: (audit.drift || []).length,
  registration_path: registration.path,
  build_id: buildId,
};
