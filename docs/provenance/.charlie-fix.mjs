export const meta = {
  name: 'fix-charlie-harness',
  description: 'Repair the real issues found by adversarial review, using one canonical contract, then re-verify',
  phases: [
    { title: 'Fix', detail: 'surgically repair each artifact per canonical decisions' },
    { title: 'Reverify', detail: 'contract-aware re-review of each repaired artifact' },
  ],
}

const ROOT = '/Users/tobylee/workspace/ai/charlie-harness'

// Canonical decisions — the SSOT every fixer must obey (resolves cross-artifact drift).
const CANON = `CANONICAL DECISIONS (obey exactly; these resolve the drift the review found):

1. WORKFLOW SCRIPT FORM — read ${ROOT}/skills/charlie-harness/references/WORKFLOW-CONTRACT.md and conform.
   - export const meta = {...} pure literal, THEN top-level body. DO NOT wrap the body in 'export default async function (...)'. Helpers (agent/parallel/pipeline/phase/log/workflow) are AMBIENT GLOBALS — never destructure them from a parameter. Input via ambient 'args', budget via ambient 'budget'. Top-level 'return' IS allowed (the runtime wraps the body — it is NOT a SyntaxError; this was proven by a real run). ALWAYS 'await' agent()/parallel()/pipeline()/workflow() before using the result (.filter/.map on an un-awaited Promise throws).
   - Forbidden inside scripts: wall-clock now(), random(), argless date constructor.
   - isolation: only the string 'worktree' is valid; omit it unless agents mutate files in parallel. 'isolated'/true are WRONG.
   - Default to pipeline() (no barrier). parallel() barrier ONLY for genuine cross-item dependency (dedup/merge/early-exit) and justified in a comment. A decorative parallel() over independent items that are never cross-aggregated must become pipeline().
   - Model tiers per-role: collection/extraction/format => 'haiku'/'sonnet'; synthesis/verification/design => 'opus'. Never blanket opus.
   - agent() calls that map to a defined agent MUST pass agentType.
   - Dynamic fan-outs/loops guard on budget.total. Dropped/capped coverage surfaced with log().
   - If a comment/manifest says 'majority-refute', the code MUST implement it (>=2 of 3 skeptics refute => fail), not a single rotating lens.

2. CANONICAL SCHEMAS — the four files in ${ROOT}/skills/charlie-harness/schemas/ are the SSOT. Make docs and inline JS schemas MATCH these shapes:
   - verdict: { claim:string, refuted:boolean, confidence:NUMBER (0..1), reason:string } — confidence is a NUMBER, not an enum. Fix any doc that says enum.
   - finding: { file:string(req), line:number(optional), title:string(req), severity:enum['critical','major','minor','nit'](req), evidence:string(req), fix:string(optional) }.
   - severity enum everywhere = ['critical','major','minor','nit'].
   - harness-spec: { domain:string(req), roles:[{name,responsibility,model_tier:enum['haiku','sonnet','opus'],agent_type}](req), data_flow:string, execution_pattern:enum['fanout','pipeline','producer-verifier','supervisor','hierarchical','expert-pool'](req), schemas_needed:[string] }.
   - agent-def: { name:string(req), description:string(req), required_sections:[string](req) } — required_sections is a STRING ARRAY, not a boolean map.

3. PATH CONVENTION — in a GENERATED target-project harness, schemas live at .charlie/schemas/ and manifest at .charlie/manifest.json. The charlie-harness REPO's own skills/charlie-harness/schemas/ holds META-schema templates. Keep this distinction; never drop the .charlie/ prefix when referring to generated-harness output.

Fix SURGICALLY — change only what the issues require + what these canonical decisions demand for consistency. Preserve correct structure. Re-read sibling files if needed for coherence. After editing, return {file, fixed:[...short bullet per fix...], residual_risk}.`

const FIX_SCHEMA = {
  type: 'object',
  required: ['file', 'fixed'],
  properties: {
    file: { type: 'string' },
    fixed: { type: 'array', items: { type: 'string' } },
    residual_risk: { type: 'string' },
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
        },
      },
    },
  },
}

const FIXES = [
  { label: 'wf-fanout.js', path: `${ROOT}/skills/charlie-harness/templates/wf-fanout.js`, issues: `Form is CORRECT (top-level body) — do NOT add export default. REAL bugs: (a) both parallel(...) calls (≈line 132 collectors, ≈line 205 verdicts) are NOT awaited before .filter(Boolean) => TypeError; add 'await'. (b) isolation:'isolated' is invalid and unjustified (collectors don't mutate files) => remove the isolation option entirely.` },
  { label: 'wf-pipeline.js', path: `${ROOT}/skills/charlie-harness/templates/wf-pipeline.js`, issues: `(a) Convert from 'export default async function ({...})' to the canonical top-level form with ambient globals. (b) Stage-1 callback first param IS the item (prevResult); fix the wrong param read. (c) No phase() calls in body — add phase() calls matching meta.phases titles 1:1. (d) verdictSchema must match verdict.schema.json (confidence NUMBER). (e) isolation value fix per canon.` },
  { label: 'wf-producer-verifier.js', path: `${ROOT}/skills/charlie-harness/templates/wf-producer-verifier.js`, issues: `(a) Convert to canonical top-level form (helpers are ambient, not injected/destructured). (b) Pipeline stage callback signature is (prevResult, originalItem, index) — fix the dropped/misbound index. (c) budget_capped path returns the last UNVERIFIED artifact while commenting '통과 처리' — make it explicitly mark unverified + log() the drop, do not claim pass. (d) Panel dropout can flip odd->even (tie-prone); enforce odd panel size or an explicit tie-break = FAIL. (e) isolation per canon.` },
  { label: 'wf-supervisor.js', path: `${ROOT}/skills/charlie-harness/templates/wf-supervisor.js`, issues: `(a) Convert to canonical top-level form. (b) All four agent() calls omit agentType — add agentType per the agent/skill separation rule (C16). (c) depthFor() claims 'deterministic/resume-safe' but reads live budget.remaining(); compute the depth ONCE up front from budget.total (not per-item under the loop) and adjust the comment.` },
  { label: 'build-harness.js', path: `${ROOT}/skills/charlie-harness/templates/build-harness.js`, issues: `Form is CORRECT (top-level) — do NOT add export default; that review flag was a false positive. REAL bugs: (a) the Phase-4/Generate parallel() barrier is decorative (independent file generations never cross-aggregated) — convert to pipeline() unless there is a genuine fan-in; if a real fan-in exists keep parallel and justify in a comment. (b) Add budget.total guards to the dynamic fan-outs (roles, schemaNames, verify pipeline). (c) Static-check findings are computed then discarded — include them in the returned object. (d) argmax trusts model-reported SCORE.total — recompute total from sub-scores before argmax. (e) Align any inline schemas to the canonical shapes.` },
  { label: 'example:research.js', path: `${ROOT}/examples/research-harness/.claude/workflows/research.js`, issues: `(a) Convert to canonical top-level form (currently export default async function). (b) Manifest + comments claim 'majority-refute' but the impl uses a single rotating lens — implement a real perspective-diverse panel of 3 skeptics where >=2 refute => claim fails, OR change the wording everywhere to match a single-lens design. Prefer implementing the panel. (c) isolation per canon. Keep agentTypes consistent with the three agent files (researcher/synthesizer/fact-checker).` },
  { label: 'example:manifest.json', path: `${ROOT}/examples/research-harness/.charlie/manifest.json`, issues: `Align the verification wording with whatever research.js actually implements after its fix (majority-refute panel). Ensure every referenced file (agents, trigger skill, workflow, schemas) exists on disk at the stated path.` },
  { label: 'schema-contracts.md', path: `${ROOT}/skills/charlie-harness/references/schema-contracts.md`, issues: `Align §4.1–§4.4 EXACTLY to the four SSOT json files: verdict.confidence is a NUMBER not enum (fix §4.4 and the §2 argument built on it); harness-spec shape (no nonexistent model_tiers property — model_tier lives per-role; correct role fields); agent-def required_sections is a string array not a boolean map; finding required = file,title,severity,evidence with line+fix optional; severity enum = critical|major|minor|nit. Fix schema paths to .charlie/schemas/ for generated harnesses.` },
  { label: 'harness-spec.schema.json', path: `${ROOT}/skills/charlie-harness/schemas/harness-spec.schema.json`, issues: `Make this the canonical shape: domain(req), roles(req): items {name,responsibility,model_tier enum[haiku,sonnet,opus],agent_type}, data_flow, execution_pattern(req) enum[fanout,pipeline,producer-verifier,supervisor,hierarchical,expert-pool], schemas_needed string[]. Keep $schema/$id/title/type/required/properties.` },
  { label: 'finding.schema.json', path: `${ROOT}/skills/charlie-harness/schemas/finding.schema.json`, issues: `required = [file,title,severity,evidence]; line optional (number); fix optional (string); severity enum [critical,major,minor,nit]. Keep $schema/$id/title.` },
  { label: 'agent-def.schema.json', path: `${ROOT}/skills/charlie-harness/schemas/agent-def.schema.json`, issues: `required_sections must be a STRING ARRAY (not boolean map). required = [name,description,required_sections]. Keep $schema/$id/title.` },
  { label: 'verdict.schema.json', path: `${ROOT}/skills/charlie-harness/schemas/verdict.schema.json`, issues: `Confirm confidence is type number with min/max 0..1; required = [claim,refuted,confidence,reason]. (Likely already correct — verify and leave if so.)` },
  { label: 'agent-and-skill-design.md', path: `${ROOT}/skills/charlie-harness/references/agent-and-skill-design.md`, issues: `Restore the .charlie/ prefix on schema/manifest paths (generated-harness output). Clarify: the trigger skill of a GENERATED harness invokes its own domain workflow Workflow({name:'<domain>'}); only the charlie-harness meta-skill invokes Workflow({name:'build-harness'}).` },
  { label: 'verification-patterns.md', path: `${ROOT}/skills/charlie-harness/references/verification-patterns.md`, issues: `Pattern 1 budget cap uses a wrong unset-sentinel making the no-budget branch dead code — use 'budget.total && budget.remaining() > N' guard form. Pattern 3 same. Use Title-case phase labels to match canonical workflows. Ensure all snippets follow WORKFLOW-CONTRACT (ambient helpers, await, no export default).` },
  { label: 'workflow-orchestration-patterns.md', path: `${ROOT}/skills/charlie-harness/references/workflow-orchestration-patterns.md`, issues: `Pin EVERY code skeleton to the canonical form in WORKFLOW-CONTRACT.md (top-level body, ambient globals, await, no export default). Remove the destructured-context signature entirely. Standardize input via ambient args (not a destructured 'items'). phase() called once before a loop, not inside per-item pipeline stage callbacks. Add a one-line link to WORKFLOW-CONTRACT.md at the top.` },
  { label: 'SKILL.md', path: `${ROOT}/skills/charlie-harness/SKILL.md`, issues: `NOTE: the 'build-harness.js missing' and 'dead reference pointers' review flags were FALSE POSITIVES (pipeline timing — files exist). Do not delete those pointers. DO: add references/WORKFLOW-CONTRACT.md to the tier-3 reference list. Relabel the Generate-phase parallel() note so it doesn't undercut the barrier-justification rule (generation fan-in is genuine; say so). Reconcile any phase-count vs branch-mode wording so it is internally consistent. Keep under 500 lines.` },
]

phase('Fix')

const results = await pipeline(
  FIXES,
  (fx) => agent(
    `${CANON}\n\n=== YOUR FILE ===\n${fx.path}\n\nRead it, then fix these REAL issues:\n${fx.issues}`,
    { label: fx.label, phase: 'Fix', schema: FIX_SCHEMA }
  ),
  (fixed, fx) => {
    if (!fixed) return null
    return agent(
      `Re-review the repaired file: ${fx.path} (read from disk; if a bundle, read inside).\n\nIMPORTANT — you MUST apply the canonical contract, do NOT re-flag correct things:\n- Workflow .js files use TOP-LEVEL body (NO export default function); helpers agent/parallel/pipeline/phase/log are AMBIENT GLOBALS injected by the runtime (NOT undefined); top-level 'return' is ALLOWED (not a SyntaxError). These are CORRECT — do not report them as bugs.\n- Verify the REAL fixes landed: ${fx.issues}\n- Also check canonical schema shapes: verdict.confidence is a number; severity enum critical|major|minor|nit; isolation only 'worktree'; await on all parallel/pipeline; per-role model tiers; agentType present where required; budget.total guards on dynamic loops; majority-refute claims backed by real >=2/3 refute code.\n\nReturn the verdict schema. Only report issues that are genuinely still present.`,
      { label: `reverify:${fx.label}`, phase: 'Reverify', schema: REVIEW_SCHEMA, model: 'opus' }
    )
  }
)

const reviews = results.filter(Boolean)
const remaining = reviews.flatMap(r => (r.issues || []).filter(i => i.severity === 'critical' || i.severity === 'major').map(i => ({ ...i, file: r.file })))
log(`Fixed ${FIXES.length} files; ${reviews.filter(r => r.verdict === 'pass').length} now pass; ${remaining.length} critical/major remain`)

return {
  fixed: FIXES.length,
  passNow: reviews.filter(r => r.verdict === 'pass').length,
  verdicts: reviews.map(r => ({ file: (r.file || '').split('/').slice(-1)[0], verdict: r.verdict, n: (r.issues || []).length })),
  remainingCriticalMajor: remaining,
}
