export const meta = {
  name: 'build-charlie-harness',
  description: 'Generate the charlie-harness workflow-native meta-harness artifacts from the design SPEC, then adversarially review them',
  phases: [
    { title: 'Generate', detail: 'parallel author each artifact file per SPEC' },
    { title: 'Verify', detail: 'static + adversarial review of each artifact' },
  ],
}

const ROOT = '/Users/tobylee/workspace/ai/charlie-harness'
const FORBIDDEN = 'the wall-clock now() call, the random() call, and the argless date constructor (these break resume)'

const SPEC = `You are generating ONE artifact file for the "charlie-harness" project — a workflow-native meta-harness that rebuilds the original prose-orchestrator "harness" to actively use Claude Code's new Workflow tool (deterministic JS orchestration: agent()/pipeline()/parallel()/schema/budget/resume) and ultracode opt-in.

BEFORE WRITING, you MUST Read these two SPEC files (single source of truth) and conform exactly:
- ${ROOT}/docs/01-advantages-prediction.md
- ${ROOT}/docs/02-design.md

Also Read the original v1 harness skill for style/continuity (Korean, technical-English terms):
- /Users/tobylee/workspace/opensource/harness/skills/harness/SKILL.md

HARD RULES for any workflow JS you write (these are validated later — get them right):
- Script MUST begin with: export const meta = { name, description, phases } as a PURE LITERAL (no variables/calls/spreads).
- meta.phases titles MUST match the phase() calls in the body.
- FORBIDDEN inside scripts: ${FORBIDDEN}. Use index-based variation or args for timestamps.
- DEFAULT to pipeline(items, ...stages) — NO barrier between stages. Use parallel() ONLY for genuine cross-item dependency (dedup/merge/early-exit). Justify any barrier in a comment.
- Every cross-agent output uses agent(prompt, {schema}). schema is a JSON Schema object → returns validated object.
- Model tiers are PER-ROLE, never blanket opus: collection/extraction/format => 'haiku' or 'sonnet'; synthesis/verification/design => 'opus'. Omitting model inherits the session model — only set it when a cheaper tier clearly fits.
- Every generator/producer output gets an adversarial verify stage (majority-refute or perspective-diverse). Verification is CODE, not prose advice.
- Dropped/capped coverage MUST be surfaced with log(). No silent truncation.
- Guard dynamic loops on budget.total (remaining() is Infinity when no target set).
- agent() opts: {label, phase, schema, model, agentType, isolation}. parallel(thunks) is a barrier; failed thunks => null (filter Boolean). pipeline stage callbacks receive (prevResult, originalItem, index).

STYLE: Write in Korean with technical-English terms, matching the v1 harness docs register. Be dense, imperative, no fluff. Tables where v1 used tables. Keep SKILL.md bodies under 500 lines (progressive disclosure — push detail to references). Reference files may include a ToC if over 300 lines.

Write the file with the Write tool at the EXACT absolute path given. Then return a JSON object via the schema: {file, lines, summary, conformance_notes}. conformance_notes = how you satisfied the hard rules (esp. for JS: meta literal, pipeline-default, schema usage, model tiers, adversarial verify, no forbidden time/random APIs).`

const GEN_SCHEMA = {
  type: 'object',
  required: ['file', 'lines', 'summary', 'conformance_notes'],
  properties: {
    file: { type: 'string' },
    lines: { type: 'number' },
    summary: { type: 'string' },
    conformance_notes: { type: 'string' },
  },
}

const REVIEW_SCHEMA = {
  type: 'object',
  required: ['file', 'verdict', 'issues'],
  properties: {
    file: { type: 'string' },
    verdict: { type: 'string', enum: ['pass', 'minor-issues', 'major-issues'] },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'title', 'detail'],
        properties: {
          severity: { type: 'string', enum: ['critical', 'major', 'minor', 'nit'] },
          title: { type: 'string' },
          detail: { type: 'string' },
          fix: { type: 'string' },
        },
      },
    },
    strengths: { type: 'string' },
  },
}

const ARTIFACTS = [
  {
    label: 'SKILL.md',
    path: `${ROOT}/skills/charlie-harness/SKILL.md`,
    kind: 'doc',
    spec: `THE central meta-skill. YAML frontmatter (name: charlie-harness, pushy Korean description covering: '하네스 구성/구축/재구성/감사/동기화' + workflow keywords + 후속작업 키워드 '다시/재실행/업데이트/수정/보완'). Body: the build philosophy (오케스트레이션은 코드다), the v2 output structure (.claude/agents, .claude/skills/{domain}-harness trigger skill, .claude/workflows/{domain}.js, .charlie/manifest.json + schemas, CLAUDE.md), and the build process which RUNS the build-harness.js workflow with phases Audit/Analyze/Design/Generate/Verify/Register. Explain the 10 principles (5 inherited + 5 new). Keep under 500 lines; point to references/ for detail. Include 산출물 체크리스트 and 테스트 시나리오 (정상 1 + 에러 1). Make crystal clear: this skill, when triggered, invokes Workflow({name:'build-harness'}) — the heavy logic lives in the workflow, not prose.`,
  },
  {
    label: 'ref:workflow-patterns',
    path: `${ROOT}/skills/charlie-harness/references/workflow-orchestration-patterns.md`,
    kind: 'doc',
    spec: `Reference: how to map the 6 v1 team patterns to Workflow idioms (fanout->parallel+dedup+synth, pipeline, producer-verifier, expert-pool->conditional agentType, supervisor->dynamic work-list pipeline, hierarchical->workflow() nesting). For each: when to use, the canonical code skeleton (correct Workflow API), barrier-vs-pipeline decision rule, model-tier guidance. Include the smell test for when a barrier is NOT justified. ToC at top.`,
  },
  {
    label: 'ref:schema-contracts',
    path: `${ROOT}/skills/charlie-harness/references/schema-contracts.md`,
    kind: 'doc',
    spec: `Reference: why agent-to-agent boundaries become JSON Schema (replacing v1 prose contracts, fixing L1). How to design schemas for structured output, how agent({schema}) enforces+retries, the standard meta-schemas (harness-spec, agent-def, finding, verdict), and how QA boundary cross-comparison becomes schema diff. Show a before(prose)/after(schema) example.`,
  },
  {
    label: 'ref:verification-patterns',
    path: `${ROOT}/skills/charlie-harness/references/verification-patterns.md`,
    kind: 'doc',
    spec: `Reference: adversarial verification as CODE. Provide copy-paste skeletons: majority-refute (N skeptics, default refuted=true), perspective-diverse verify (distinct lenses), loop-until-dry, judge-panel, multi-modal sweep, completeness critic. Each with a short Workflow JS snippet using parallel/pipeline + verdict schema. Explain dedup-vs-seen convergence gotcha. ToC at top.`,
  },
  {
    label: 'ref:agent-skill-design',
    path: `${ROOT}/skills/charlie-harness/references/agent-and-skill-design.md`,
    kind: 'doc',
    spec: `Reference: distilled+updated v1 wisdom that STILL applies in v2 — agent definition structure (frontmatter + sections), agent separation criteria (4 axes), agent reuse/dedup, skill writing (pushy description, why-not-imperative, lean<500, progressive disclosure), skill-vs-agent distinction. BUT updated for v2: agents are now agentType for agent() calls; the orchestrator is no longer a prose skill but a workflow; model tier is per-role not blanket opus. Condense — do not copy v1 verbatim; cut what workflows made obsolete.`,
  },
  {
    label: 'ref:migration',
    path: `${ROOT}/skills/charlie-harness/references/migration-from-v1.md`,
    kind: 'doc',
    spec: `Reference: step-by-step migration of an existing v1 prose-orchestrator harness to v2 workflow-native. Map each v1 artifact to its v2 counterpart, how to convert a prose orchestrator skill into a {domain}.js workflow, how to extract prose data contracts into schemas, how to introduce the trigger skill + manifest, and a compatibility note (v1 and v2 can coexist). Include a migration checklist.`,
  },
  {
    label: 'tpl:build-harness.js',
    path: `${ROOT}/skills/charlie-harness/templates/build-harness.js`,
    kind: 'js',
    spec: `THE builder workflow itself (dogfooding). Phases: Audit (scan existing .charlie/manifest.json + .claude), Analyze (decompose domain -> roles/data_flow/execution_pattern/model_tiers via schema), Design (judge-panel: a few architecture candidates -> score -> pick, via schema), Generate (parallel: author agent .md files, the {domain}.js workflow, schemas, trigger skill, manifest), Verify (pipeline: static-check each artifact + adversarial review -> verify findings), Register (update manifest.json + CLAUDE.md change-ledger). This is a TEMPLATE/reference workflow — it may contain illustrative agent() prompts and clearly-marked placeholders like /* DOMAIN */, but the Workflow API usage MUST be 100% correct and runnable-shaped. Include realistic JSON schemas inline. This file is the crown jewel — get every API detail right.`,
  },
  {
    label: 'tpl:wf-fanout.js',
    path: `${ROOT}/skills/charlie-harness/templates/wf-fanout.js`,
    kind: 'js',
    spec: `Fan-out/fan-in template: parallel() barrier over N specialist collectors (cheaper model tier), dedup/merge across ALL results (the genuine barrier justification — comment it), then opus synthesis, then adversarial verify of the synthesis. Placeholders for domain specifics. Correct meta literal + phases.`,
  },
  {
    label: 'tpl:wf-pipeline.js',
    path: `${ROOT}/skills/charlie-harness/templates/wf-pipeline.js`,
    kind: 'js',
    spec: `Pipeline template: pipeline(items, stage1, stage2, stage3) with NO barrier, showing per-item independent progression and using (prevResult, originalItem, index) in later stages. Each stage labeled+phased. Verify stage at the end. Demonstrate model tiers per stage. Correct meta literal.`,
  },
  {
    label: 'tpl:wf-producer-verifier.js',
    path: `${ROOT}/skills/charlie-harness/templates/wf-producer-verifier.js`,
    kind: 'js',
    spec: `Producer-verifier template: pipeline(items, produce, verifyAdversarially) where verify spawns a perspective-diverse panel (parallel inside the stage) returning verdict schema, with a bounded retry/regenerate loop (max 2-3) for items that fail verification. Show the loop-until-pass with a counter (no random). Correct meta literal.`,
  },
  {
    label: 'tpl:wf-supervisor.js',
    path: `${ROOT}/skills/charlie-harness/templates/wf-supervisor.js`,
    kind: 'js',
    spec: `Supervisor/dynamic-dispatch template: first agent discovers a work-list (schema: array of items), then pipeline over the discovered items (dynamic count), with budget.total guard to scale depth, and log() for any capped/dropped items. Verify stage. Correct meta literal.`,
  },
  {
    label: 'schemas',
    path: `${ROOT}/skills/charlie-harness/schemas/`,
    kind: 'bundle',
    spec: `Write FOUR JSON Schema files (draft 2020-12) at this directory: harness-spec.schema.json (build input: {domain, roles:[{name,responsibility,model_tier,agent_type}], data_flow, execution_pattern enum[fanout,pipeline,producer-verifier,supervisor,hierarchical,expert-pool], schemas_needed}), agent-def.schema.json (frontmatter name/description + required sections list), finding.schema.json ({file,line,title,severity enum,evidence,fix}), verdict.schema.json ({claim,refuted bool,confidence number,reason}). Each a valid standalone .json schema with $schema, $id, title, type, required, properties. Write all four, then report file = the directory and summarize all four in summary.`,
  },
  {
    label: 'example:research-harness',
    path: `${ROOT}/examples/research-harness/`,
    kind: 'bundle',
    spec: `A COMPLETE end-to-end example generated harness for a "deep research" domain, demonstrating v2 output. Create these files under ${ROOT}/examples/research-harness/:
- .claude/agents/researcher.md, .claude/agents/synthesizer.md, .claude/agents/fact-checker.md (full agent defs, frontmatter + sections, model tier noted)
- .claude/skills/research-harness/SKILL.md (THIN trigger skill: pushy description + 'invoke Workflow({name:"research"})' + 후속 키워드)
- .claude/workflows/research.js (REAL runnable-shaped workflow: phase Collect [parallel cheap researchers, fanout], phase Synthesize [opus synthesizer], phase Verify [perspective-diverse fact-check with verdict schema], returns cited report. Correct meta literal, schemas, model tiers, adversarial verify, no forbidden time/random APIs)
- .charlie/manifest.json (SSOT registry listing the agents, the trigger skill, the workflow, the schemas)
- .charlie/schemas/source.schema.json + claim.schema.json
- CLAUDE.md (하네스 포인터 + 변경 이력 table)
This example must be COHERENT — manifest references match actual files, workflow agentTypes match agent files. report file = the directory.`,
  },
  {
    label: 'project-meta',
    path: `${ROOT}/`,
    kind: 'bundle',
    spec: `Write the charlie-harness PROJECT meta files:
- ${ROOT}/README.md (English+Korean ok; explain: what charlie-harness is, the v1->v2 paradigm shift table, quick start = how to invoke the skill / run a build, the output structure, requires ultracode opt-in, link to docs/). Single correct install/usage instruction (v1 had a broken-install bug — do NOT repeat; keep it simple and correct).
- ${ROOT}/.claude-plugin/plugin.json (name charlie-harness, version 0.1.0, description, author, a skills entry pointing to skills/charlie-harness)
- ${ROOT}/.claude-plugin/marketplace.json (marketplace listing referencing the plugin)
- ${ROOT}/CLAUDE.md (project-level: 하네스 포인터 — charlie-harness 메타 스킬 트리거 규칙 + 변경 이력 table with one row 초기 구성)
report file = the directory.`,
  },
]

phase('Generate')

const results = await pipeline(
  ARTIFACTS,
  (art) => agent(
    `${SPEC}\n\n=== YOUR ARTIFACT ===\nkind: ${art.kind}\nWrite to EXACT path: ${art.path}\n\nSpec:\n${art.spec}`,
    { label: art.label, phase: 'Generate', schema: GEN_SCHEMA }
  ),
  (gen, art) => {
    if (!gen) return null
    return agent(
      `Adversarially review the artifact just written for the charlie-harness project. Read it from disk: ${art.path} (if it is a directory/bundle, read the files inside it).\n\nReview against the SPEC in ${ROOT}/docs/02-design.md and these criteria:\n- For workflow JS (.js): meta is a PURE LITERAL; phases match phase() calls; none of the forbidden time/random APIs are used; pipeline() is the default and any parallel() barrier is genuinely justified (cross-item dep); every cross-agent output uses a schema; model tiers are per-role NOT blanket opus; an adversarial verify stage EXISTS; dropped coverage uses log(); budget guarded. Flag any API misuse that would throw at runtime.\n- For docs (.md): conforms to design, dense, no fluff, correct Workflow API in any examples, pushy description if a skill, under 500 lines if SKILL.md.\n- For JSON: valid schema shape, has $schema/type/required/properties.\n- For bundles (example/manifest): internal coherence — manifest references match real files, workflow agentTypes match agent files.\n\nBe a skeptic. Default to reporting an issue if uncertain about correctness. Return the verdict schema.`,
      { label: `verify:${art.label}`, phase: 'Verify', schema: REVIEW_SCHEMA, model: 'opus' }
    )
  }
)

const reviews = results.filter(Boolean)
const allIssues = reviews.flatMap(r => (r.issues || []).map(i => ({ ...i, file: r.file })))
const critical = allIssues.filter(i => i.severity === 'critical' || i.severity === 'major')

log(`Generated ${ARTIFACTS.length} artifacts; ${reviews.length} reviewed; ${critical.length} critical/major issues`)

return {
  artifacts: ARTIFACTS.length,
  reviewed: reviews.length,
  verdicts: reviews.map(r => ({ file: r.file, verdict: r.verdict, issueCount: (r.issues || []).length })),
  criticalIssues: critical,
  allIssues,
}
