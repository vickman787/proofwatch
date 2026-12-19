# Decisions

## 2026-12-19 — Hybrid model plan (user decision)

- **Building Proofwatch itself:** Tirion on OpenAI `gpt-5.4-mini`.
- **Overnight run fix attempts:** Tirion on FortyTwo DeepSeek
  (`deepseek/deepseek-v4.1-flash-1017`), spending the user's FortyTwo credit,
  with OpenAI as fallback if the rehearsal shows it struggling.
- **Omega crew:** cheap OpenAI (`gpt-6-luna`) unless a FortyTwo custom
  provider for Omega is proven later.
- **Proof (2026-12-19):** a Tirion `openai_compatible` provider profile with
  `base_url https://api.fortytwo.network/v1` and `FORTYTWO_API_KEY` from the
  environment (vault surrogate; the real key never enters chat, repo, or
  logs) completed a real coding task: 3 tool calls, files created and
  verified, ~$0.018 of credit for smoke + coding tests.
- **Implications for the build:**
  - `src/tools/tirion.ts` must support provider-profile + model selection via
    config/env (e.g. `PROOFWATCH_TIRION_PROVIDER_PROFILE`,
    `PROOFWATCH_TIRION_MODEL`) so build-time OpenAI and run-time FortyTwo are
    both first-class. The default documented for judges is their own OpenAI
    key.
  - Spend tracking records the source (`openai` vs `fortytwo-credit`) against
    the single hard $20 total cap (build + rehearsal + overnight run).
- **Spend guardrail:** stop and get approval if cumulative spend would exceed
  $15 before the overnight run, reserving headroom; $20 is absolute.

## 2026-12-19 — Tirion sandbox denies `.env*` edits

Under `--prompt-permission-mode fail-on-ask`, Tirion's system deny rule
`Edit(.env*)` blocks writing `.env.example` (chunk 1 session failed on it
after writing package.json/tsconfig/vitest.config/.gitignore). `.env.example`
contains variable names only and was written by Muse as configuration, not
application code. No other scaffold files were affected. This is good
behaviour for the overnight run: the crew can never touch env files.

## 2026-12-19 — Vitest coverage config location

Vitest 5 reads coverage settings from `test.coverage`; a top-level `coverage`
block is silently ignored and thresholds never apply. The scaffold initially
had it top-level (branch coverage 75% passed unnoticed). Fixed in chunk 3 and
branch-covering tests added honestly rather than lowering the 80% thresholds.

## 2026-12-19 — CI Sonar step guarded until secret exists

`.github/workflows/ci.yml` runs the SonarQube scan only when
`secrets.SONAR_TOKEN` is non-empty, so CI is green before SonarQube Cloud
signup. `sonar-project.properties` carries clearly marked `REPLACE_ME`
project/organization keys until then.

## 2026-12-19 — Readable log lines render UTC, not local time

`formatLogLine` rendered the local time (`toTimeString()`), so the same
JSONL entry read differently depending on the machine's timezone and the
test expecting `02:14:22` from `2026-12-19T02:14:22.000Z` failed under
`TZ=Africa/Lagos` (rendered `03:14:22`). The JSONL log stores ISO UTC
timestamps and is the run evidence judges re-read, so the readable line now
renders deterministic UTC `HH:MM:SS` (`toISOString().slice(11, 19)`) and
reads identically in any timezone. The designs show local night times; that
localisation belongs to the Morning Report/dashboard presentation layer,
which can convert from the stored UTC timestamp for the reader, rather than
to the evidence log line itself.

## 2026-12-19 — SonarQube Cloud live; first-analysis issues fixed, not suppressed

Organization `vickman787` (Free), projects `vickman787_proofwatch` and
`vickman787_arrow`, automatic analysis on. `sonar-project.properties` now
carries the real project key and organization. First analysis found 10 open
issues (1 BLOCKER S2699 weak test assertion, 1 CRITICAL BUG S2871 sort
without compare function, 8 MAJOR S8786 super-linear regex). All fixed in
code by Tirion with linear parsing rewrites and a real rename/binary test;
no NOSONAR or exclusions. Next push should clear them on re-analysis.

## 2026-12-19 — Branch coverage below local threshold (open)

After milestone 2, lines ~90% but branches 75.57% against the 80% vitest
threshold, so `npm run test:coverage` exits nonzero on the threshold while
all 108 tests pass. A dedicated Tirion coverage session ($0.90) timed out
before reaching 80%. Threshold stays; more branch tests are needed before
claiming coverage green. Note Sonar automatic analysis does not import the
lcov report, so this is a local/CI gate issue, not yet a Sonar gate input.

## 2026-12-19 — Milestone 3: coverage green, Omega adapter limits, dashboard

Branch coverage reached 81.32% (123 tests) then, after Omega/Reporter/
dashboard landed, final 80.27% branches / 93.06% lines with 140 tests and
`test:coverage` exit 0. Thresholds were never lowered in the committed tree:
one Tirion session set them to 0 to make a focused run pass; the coordinator
reverted that file before committing. Sonar S8786 (tests.ts) and S2699
(tools-git test) fixed in code, no suppressions.

Omega wiring (`src/crew/omega.ts`) is the thinnest honest adapter: five
named agents (Scout/Reproducer/Fixer/Gatekeeper/Reporter) defined with
`agent()`/`defineCrew`, each with one tool wrapping an injected deterministic
stage; the reproduce/fix tools share a once-guard so the pipeline queue runs
once per crew instance. `runShiftDurably` records the shift as a durable run
(FileDurableRunStore + DurableRunController/Worker, stale recovery 60s).
What it does NOT do: per-issue durable steps inside Omega — the atomic
per-issue ledger remains the source of truth for resume, and the pipeline
core (not the model) enforces retries, spend cap and gate rules. Model from
PROOFWATCH_OMEGA_MODEL, default gpt-6-luna via createProviderFromModel
(openai:<model>), key from OPENAI_API_KEY env only. Durable smoke test uses
an injected echo provider and a private OMEGA_HOME; live Omega model run not
yet exercised.

Reporter generates Morning Report JSON + markdown from ledger/log only,
claiming evidence only when recorded (a conditional-checklist honesty bug
was caught and fixed). Dashboard (`src/web/`) is node:http, no new deps,
reads real ledger/log files per request; demo data only under
PROOFWATCH_DEMO=1 with a separate demo dir, banner on every page, and the
pull-the-plug button/endpoint exist only in demo mode.
