# 프로젝트 컨텍스트 — research-harness (예시 v2 생성 하네스)

charlie-harness(v2, 워크플로우 네이티브)로 빌드된 **딥 리서치** 도메인 하네스의 end-to-end 예시. 오케스트레이션은 산문이 아니라 결정적 워크플로우 `.claude/workflows/research.js`에 컴파일되어 있다.

## 하네스 포인터

**도메인:** deep-research
**목표:** 어떤 주제든 다중 소스로 fan-out 수집하고, 적대적으로 fact-check해, 인용 기반 보고서를 합성한다.

**트리거:** 리서치/조사/팩트체크 요청 시 `research-harness` 트리거 스킬이 발동해 `Workflow({ name: "research", args })`를 호출한다. 워크플로우는 키워드로 자동 발동하지 않으므로 이 얇은 스킬이 진입점이다. 단순 단일 사실 질문은 직접 응답.

**SSOT:** `.charlie/manifest.json`이 에이전트·트리거 스킬·워크플로우·스키마를 단일 등록한다. 에이전트·워크플로우·스킬 목록은 여기서 관리하므로 본 CLAUDE.md에는 중복 기재하지 않는다(드리프트 차단).

**구조 요약:**
- 수집(Collect): `researcher`(haiku) fan-out → URL dedup
- 합성(Synthesize): `synthesizer`(opus) 인용 주장 보고서
- 검증(Verify): `fact-checker`(opus) perspective-diverse 적대적 검증

## 변경 이력

| 날짜 | 변경 내용 | 대상 | 사유 |
|------|----------|------|------|
| 2026-06-04 | 초기 구성(v2 워크플로우 네이티브) | 전체 | end-to-end 예시 생성 |
| 2026-06-04 | 모델 티어 역할별 분화 | agents/*.md, research.js | 블랭킷 opus 폐기(L3 해소) — 수집 haiku, 합성·검증 opus |
| 2026-06-04 | 적대적 검증 코드화 | research.js Verify phase | 검증을 산문 권고 아닌 pipeline 단계로(L6 해소) |
| 2026-06-04 | SSOT 매니페스트 도입 | .charlie/manifest.json | 오케스트레이터 로스터 드리프트 차단(L4 해소) |
