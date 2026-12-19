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
