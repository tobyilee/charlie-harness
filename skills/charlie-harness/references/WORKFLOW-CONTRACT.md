# WORKFLOW-CONTRACT — 워크플로우 스크립트 정본 규약 (SSOT)

> 이 문서는 charlie-harness가 생성하는 **모든** `.js` 워크플로우의 작성 형식을 못 박는 단일 진실 원천이다. 초기 생성에서 일부 템플릿이 형식을 제각각 썼고(`export default async function` vs 톱레벨 본문) 적대적 리뷰가 이를 잡아냈다. 본 규약은 **실제로 실행되어 검증된 형식**(`.charlie-build.mjs` 실행 성공)을 기준으로 한다.

## 정본 형식 (이대로만 작성한다)

```js
export const meta = {                 // ① 순수 리터럴. 변수/함수/스프레드/보간 금지.
  name: 'my-workflow',
  description: '한 줄 설명',
  phases: [                           // phases[].title 은 본문 phase() 호출과 1:1 정확히 일치
    { title: 'Collect', detail: '...' },
    { title: 'Verify',  detail: '...' },
  ],
}
// ② 본문은 톱레벨 문(statement)이다. export default async function 으로 감싸지 않는다.
//    런타임이 본문을 async 컨텍스트로 래핑한다.
phase('Collect')
const items = await agent('...', { schema: ITEMS_SCHEMA })   // ③ 모든 agent/parallel/pipeline/workflow는 await
const out = await pipeline(items.list, stageA, stageB)
phase('Verify')
const ok = (await parallel(out.map(x => () => agent('verify', { schema: VERDICT })))).filter(Boolean)
return { out, ok }                    // ④ 톱레벨 return 허용 — 워크플로우 반환값
```

## 강제 규칙

| # | 규칙 | 위반 시 |
|---|------|--------|
| C1 | `export const meta` 는 **순수 리터럴**. | 파싱/검증 실패 |
| C2 | 본문은 **톱레벨**. `export default async function (...)` 래핑 **금지**. | 헬퍼가 `undefined`로 destructure → `TypeError` |
| C3 | `agent`·`parallel`·`pipeline`·`phase`·`log`·`workflow` 는 **앰비언트 글로벌**. 파라미터에서 구조분해하지 않는다. | C2와 동일 |
| C4 | 입력은 앰비언트 `args`, 예산은 앰비언트 `budget`. | 입력 누락 |
| C5 | `agent()/parallel()/pipeline()/workflow()` 결과는 **반드시 `await`** 후 사용. | Promise에 `.filter`/`.map` → `TypeError` |
| C6 | 톱레벨 `return` 허용. (ES 모듈 SyntaxError 아님 — 런타임이 래핑.) | — |
| C7 | `phases[].title` ↔ 본문 `phase()` **정확히 일치**. | 진행 표시 깨짐 |
| C8 | 금지 API: wall-clock now(), random(), argless date 생성자. 인덱스 변형/`args` 타임스탬프로 대체. | 결정성/resume 파괴 → 런타임 거부 |
| C9 | 격리는 `isolation: 'worktree'` **한 값만** 유효. 병렬 파일 변경이 있을 때만 사용. `'isolated'`/`true` 등은 무효. | 무시되거나 오류 |
| C10 | 기본은 `pipeline()` (무배리어). `parallel()` 배리어는 cross-item 의존(dedup/merge/early-exit)일 때만, 주석으로 정당화. | 불필요한 지연 |
| C11 | cross-agent 산출물은 `agent(prompt, { schema })`. | 계약 미강제 |
| C12 | 모델 티어는 **역할별**: 수집/추출/포맷 `'haiku'`/`'sonnet'`, 합성/검증/설계 `'opus'`. 블랭킷 opus 금지. omit 시 세션 모델 상속. | 비용 폭증 |
| C13 | 적대적 verify 단계 필수(majority-refute 또는 perspective-diverse). 매니페스트/주석이 'majority-refute'라 적으면 **실제로** 다수결 refute를 구현한다. | 검증 허위 |
| C14 | 드롭/캡 커버리지는 `log()`로 노출. 무성 truncation 금지. | 커버리지 은폐 |
| C15 | 동적 fan-out/루프는 `budget.total` 가드(미설정 시 `remaining()`은 `Infinity`). | 무한 스폰 |
| C16 | 정의된 에이전트로 매핑되는 `agent()`는 `agentType` 명시(에이전트=누가 / 프롬프트=무엇). | 에이전트 분리 위반 |

## 자가 점검 스니펫 (생성 후 정적 검증)

```bash
# C2/C3 위반 탐지: export default function 래핑 금지
grep -L "export default async function" *.js   # 통과 = 출력에 포함
# C5 위반 탐지: await 없는 parallel/pipeline 뒤 체이닝
grep -nE "[^t][^i][^a]parallel\(|[^=] pipeline\(" *.js | grep -v await
# C9 위반 탐지
grep -nE "isolation:\s*(true|'isolated')" *.js
# C8 위반 탐지
grep -nE "Date\.now|Math\.random|new Date\(\)" *.js
```

## 비고

- v1(harness)의 산문 오케스트레이터에는 이런 형식 계약이 없었다 — 그래서 비결정·비검증이었다. C1~C16은 그 부재를 메우는 v2의 핵심 자산이다.
- 이 규약은 `references/workflow-orchestration-patterns.md`(패턴별 골격)와 짝을 이룬다. 패턴 문서의 모든 코드는 본 규약을 따라야 한다.
