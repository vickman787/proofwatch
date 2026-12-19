# Tirion log

Tirion is the main coding agent for Proofwatch and writes every application and
test code change. Muse (another AI tool, listed in the README per hackathon
rules) orchestrates: it writes the prompts, runs tests/typecheck, reviews
diffs, and writes documentation. Model spend is tracked against a hard $20
total cap across build + rehearsal + overnight run; per-session costs are
parsed from Tirion's `result-json` usage and recorded in the build spend
ledger. Spend source is recorded per entry (`openai` vs `fortytwo-credit`).

| Date (WAT) | Session | Prompt summary | Model | Cost (USD) | Result |
|---|---|---|---|---|---|
| 2026-12-19 13:43 | smoke test | Headless prompt proof via vault-surrogate key route | gpt-5.4-mini (OpenAI) | 0.006434 | Completed, no approval card |
| 2026-12-19 13:45 | chunk1-scaffold-config | package.json, tsconfig, vitest config, .gitignore, then .env.example | gpt-5.4-mini (OpenAI) | 0.021837 | Partial: Tirion sandbox denies `Edit(.env*)` under fail-on-ask; first 4 files written, session failed on .env.example (written by Muse as config names only, see DECISIONS.md) |
| 2026-12-19 13:46 | chunk1b-config-readme-ci | sonar-project.properties, CI workflow, proofwatch.config.json, src/config.ts, tests/config.test.ts, README skeleton | gpt-5.4-mini (OpenAI) | 0.026905 | Completed; config tests 8/8 green after deps installed |
| 2026-12-19 13:48 | fortytwo proof | Tirion openai_compatible profile against FortyTwo DeepSeek: smoke + real coding task | deepseek/deepseek-v4.1-flash-1017 (FortyTwo credit) | 0.018 | Completed, 3 tool calls, files created and verified |
| 2026-12-19 13:48 | chunk2-ledger-log | tsconfig types fix, src/ledger/ledger.ts (atomic state machine), src/ledger/log.ts (JSONL), ledger/log tests | gpt-5.4-mini (OpenAI) | 0.067340 | Completed after self-iterating on typecheck/test failures; 22 tests green |
| 2026-12-19 13:49 | chunk3-cli | vitest coverage config fix, branch-covering tests, src/cli.ts, src/index.ts, CLI tests | gpt-5.4-mini (OpenAI) | 0.067678 | Completed; 34 tests green, coverage 94.4% lines / 88.2% branches |

| 2026-12-19 13:53 | chunk4-build-layout | tsconfig.build.json so build emits dist/index.js matching bin | gpt-5.4-mini (OpenAI) | 0.006728 | Completed and verified: build, typecheck, tests green |

| 2026-12-19 13:55 | tz-fix-log-line | formatLogLine renders UTC HH:MM:SS (was local time; test failed under TZ=Africa/Lagos) | gpt-5.4-mini (OpenAI) | 0.006810 | Completed; 34/34 tests pass under TZ=Africa/Lagos and TZ=UTC, typecheck clean |

Cumulative spend after milestone 1 scaffold: **$0.221732 of the $20 cap**
($0.203732 OpenAI + $0.018 FortyTwo credit, including the tz-fix session).

## Milestone 2 — tools and crew pipeline (2026-12-19 afternoon)

| Date (WAT) | Session | Prompt summary | Model | Cost (USD) | Result |
|---|---|---|---|---|---|
| 2026-12-19 13:57 | m2-chunk1-tirion-tool | src/tools/tirion.ts headless spawn, result-json/cost parsing, provider+model config/env | gpt-5.4-mini (OpenAI) | 0.050644 | Completed; 45 tests green |
| 2026-12-19 13:58 | m2-chunk2-git-tool | src/tools/git.ts worktrees, branch naming, commit, diff stats | gpt-5.4-mini (OpenAI) | 0.061627 | Completed; 55 tests green |
| 2026-12-19 14:00 | m2-chunk3-github-tool | src/tools/github.ts Octokit fork wrapper, hard upstream guard, idempotent draft PR | gpt-5.4-mini (OpenAI) | 0.068400 | Completed; 62 tests green |
| 2026-12-19 14:01 | m2-chunk4-sonar-tool | src/tools/sonar.ts gate status/issues/polling with injectable fetch/clock | gpt-5.4-mini (OpenAI) | 0.047635 | Completed; 71 tests green |
| 2026-12-19 14:03 | m2-chunk5-pytest-tool | src/tools/tests.ts pytest runner, summary parsing, collection-error detection, CI pytest step | gpt-5.4-mini (OpenAI) | 0.039442 | Completed; 81 tests green, integration ran against venv pytest |
| 2026-12-19 14:04 | m2-chunk6a-crew-types-scout | src/crew/types.ts injected CrewDeps, src/crew/scout.ts ranking | gpt-5.4-mini (OpenAI) | 0.071245 | Completed; 87 tests green |
| 2026-12-19 14:10 | m2-chunk6b-pipeline | src/crew/pipeline.ts reproducer/fixer/gatekeeper orchestration, retries, spend cap, resume | gpt-5.4-mini (OpenAI) | 0.515584 | Completed after long self-iteration; 98 tests green |
| 2026-12-19 14:18 | m2-chunk7-branch-coverage | Branch-coverage tests across tools/pipeline/config | gpt-5.4-mini (OpenAI) | 0.904212 | Incomplete: session timed out, 108 tests green, branches 75.57% vs 80% threshold (lines ~90%). Tirion committed the tests itself as cc8444b despite do-not-commit instruction |
| 2026-12-19 14:19 | m2-sonar-issues-fix | Fix 10 SonarQube Cloud issues: S2699 assertion, S2871 sort compare, 8x S8786 super-linear regex rewritten linear | gpt-5.4-mini (OpenAI) | 0.052981 | Completed; 108 tests green, no suppressions |

Cumulative spend after milestone 2 + Sonar fixes: **$2.033502 of the $20 cap**
($2.015502 OpenAI + $0.018 FortyTwo credit).
