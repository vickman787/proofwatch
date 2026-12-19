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

## 2026-12-19 — Milestone 4: shift start, plug-test, mirroring, demo, recheck; provider switch

`shift start` is wired end to end: config -> GithubFork (GITHUB_TOKEN),
SonarClient (SONAR_TOKEN), Tirion tool (provider/model from config/env),
git worktrees under `.proofwatch/worktrees/issue-<n>`, target clone at
PROOFWATCH_TARGET_DIR or `.proofwatch/target` (public clone, no token in
URL; branch push relies on the operator's git credential setup), pytest
runner (PYTHON_BIN), atomic ledger/log, `.proofwatch/shift.json`
(start/end/spend/crashes/resumes), Omega `runShiftDurably`, Morning Report
file in `reports/` plus a report issue on the fork. Flags: `--max-issues`,
`--dry-run` (scout+rank only, no Tirion, no report issue), `--issue <n>`,
`--recheck-minutes <n>`. Missing-token errors name env vars only.
A CLI bug where parsed flags were not forwarded to runShiftStart (dry-run
would have executed) was caught by the recheck session and fixed with a
regression test.

`shift plug-test` (scripts/plug-test.sh) spawns a deterministic fixture
shift child, SIGKILLs it mid-run at a ledger checkpoint, respawns it, and
verifies ledger pr_ready, exactly one PR creation, resumes>=1, parseable
JSONL log; prints PASS/FAIL evidence. Fixture PR/report stores are local
files; no network.

scripts/mirror-issues.mjs mirrors open `bug` issues from arrow-py/arrow
(public read) into vickman787/arrow only: hard-coded fork guard checked
before every POST, idempotent via `<!-- proofwatch-mirror: <url> -->`
marker, labels bug+proofwatch-mirror, dry-run default, `--apply` needs
GITHUB_TOKEN. Upstream is never written.

Demo fixtures in `demo/` are sample data only (titles prefixed `[sample]`,
example.invalid links); dashboard demo mode (PROOFWATCH_DEMO=1) defaults
to `demo/` and banners every page. Second chore shipped: regression
re-check re-runs pr_ready branch suites every N minutes after the queue
empties until report time (fake-clock tested).

CI fix: pytest integration test hardcoded /tmp/pw-venv/bin/python; in CI
the missing binary made execa resolve exitCode undefined and the runner's
`?? 0` reported a failing test as passed. Runner now maps missing exit
code to 127 and the test uses PYTHON_BIN (CI: python + pip pytest), so
the integration test really runs in CI.

Provider switch 2026-12-19 ~15:02 WAT: user's OpenAI balance running low,
so remaining Tirion build sessions moved to FortyTwo DeepSeek V4.1 Flash
(fortytwo-credit in spend ledger; several sessions report no pricing, so
costs are token-estimated or noted unknown). One OpenAI plug-test session
already in flight finished ($0.41881). Omega crew model still defaults to
OpenAI gpt-6-luna via createProviderFromModel; no proven FortyTwo custom
base-URL provider spec yet, so live Omega model calls remain an OpenAI
cost to keep minimal until proven otherwise.

## 2026-12-19 — Everything on FortyTwo; Omega crew kickoff fix (user decision)

User instruction: "Put everything to fortytwonetwork". Omega crew now defaults
to FortyTwo DeepSeek (`deepseek/deepseek-v4.1-flash-1017`) via omega-core
`ChatCompletionsCompatibleProvider` (base `https://api.fortytwo.network/v1`,
key from `FORTYTWO_API_KEY`; `PROOFWATCH_OMEGA_BASE_URL` /
`PROOFWATCH_OMEGA_API_KEY_ENV` override). OpenAI is used only when
`PROOFWATCH_OMEGA_MODEL=openai:<model>` is set explicitly. This supersedes the
gpt-6-luna Omega default above. No live FortyTwo Omega call yet; provider
resolution is unit-tested with mocks only.

Same change fixes a live-verified no-op: `runShiftDurably` submitted only the
scout agent to the durable controller and never called `crew.kickoff()`, so a
shift ended in seconds with no stages run. It now kickoffs the full crew
(scout -> reproducer -> fixer -> gatekeeper -> reporter), each agent directed
to call its stage tool exactly once, stages once-guarded and tracked, and a
kickoff that finishes with a stage unrun throws naming the missing stage(s).

## 2026-12-19 — Verification is decided by our test runs, never by Tirion's ok flag

Live rehearsal evidence: on an Arrow issue Tirion wrote both the failing repro
and the fix, but its calls reported `ok=false` because the `fail-on-ask`
permission mode blocked the shell commands it tried (venv/pip/pytest). The
pipeline read `ok=false` as failed work, discarded a correct verified repro and
burned the attempt budget; worse, the repro branch moved to
`repro_verified_failing` without ever running a test.

Behavior change in `src/crew/pipeline.ts`:

- Both prompts now carry an explicit rule: "Do NOT run shell commands, do NOT
  create venvs, do NOT pip install, do NOT run pytest. Only read and edit
  files. Proofwatch runs the tests itself to verify." Proofwatch owns pytest;
  Tirion only reads and edits.
- Repro: the test path is parsed from `TEST_PATH:` or from changed files
  regardless of `result.ok`, and a found path is always run. Collection error
  -> recorded (with the Tirion error) and retried. Test passes -> the bug is
  not reproducible (`not_reproducible` plus a question draft, no fix attempt).
  Test fails -> `repro_verified_failing` with the real failing output. Only a
  missing test path counts as a failed attempt: recorded and retried, never
  verified.
- Fix: the `API_CHANGE` signal still short-circuits, but otherwise `result.ok`
  decides nothing. With a test path we run the single test, then the suite;
  both green -> `fix_verified_green`, anything else -> failing output recorded
  (test output preferred, Tirion error appended) and retried. No test path ->
  recorded and retried.
- The attempt-exhaustion and "repro test passes" exits now transition the
  ledger to `not_reproducible` instead of leaving it in `repro_writing`, so the
  reporter, the dashboard and `plugTest` see the state they already expect.

Tests: `tests/crew-pipeline.test.ts` adds cases for (a) `ok=false` with a
failing pre-fix test -> verified failing, (b) `ok=false` with a green
test+suite -> `fix_verified_green` and `pr_ready`, (c) `ok=false` with no test
file -> retries then `not_reproducible`, plus the passing-repro exit. Tests that
encoded the old `ok=false` shortcut were updated. Coverage thresholds stay at
80 and `npm run test:coverage` passes.
