<p align="center">
<img src="design/app-icon.png" alt="Proofwatch" width="120" />
</p>

<h1 align="center">Proofwatch</h1>

<p align="center"><strong>Turns bug reports into proof.</strong></p>

<p align="center">
<a href="https://github.com/vickman787/proofwatch/actions/workflows/ci.yml"><img alt="CI"
src="https://github.com/vickman787/proofwatch/actions/workflows/ci.yml/badge.svg" /></a> <a
href="https://sonarcloud.io/dashboard?id=vickman787_proofwatch"><img alt="SonarQube quality gate"
src="https://sonarcloud.io/api/project_badges/measure?project=vickman787_proofwatch&metric=alert_status"
/></a> <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
<img alt="276 tests" src="https://img.shields.io/badge/tests-276%20passing-brightgreen.svg" />
</p>

An overnight crew of five Omega agents takes open bug issues from a forked repository, proves each one with a
failing test written by Tirion, fixes it through Tirion, and only counts it when the test turns green and the
SonarQube quality gate passes. You wake up to a Morning Report with draft pull requests you can actually
trust, because every claim in it is backed by a test that failed before the fix and passed after it.

Live dashboard: https://proofwatch.verdiktlabs.site

**Submitted December 22, 2026.** Demo video: https://youtu.be/YfT6e_gRang · X thread: https://x.com/verdiktlabs/status/2135355525416333654 · LinkedIn: https://www.linkedin.com/posts/victor-ezenwa-10b01a284_nightshift-aiagents-sonarqube-ugcPost-7541120096862097408-bNaD/ · Official run log: [runs/2026-12-21-night-shift.md](runs/2026-12-21-night-shift.md)

Built for the WeMakeDevs Night Shift hackathon, December 17 to 23, 2026, by Verdikt Labs.

## Contents

- [What it means for your team](#what-it-means-for-your-team) - [What only Proofwatch
does](#what-only-proofwatch-does) - [Evidence](#evidence) - [The rehearsal bug, in
full](#the-rehearsal-bug-in-full) - [The pull-the-plug test, in detail](#the-pull-the-plug-test-in-detail) -
[Build findings, bugs caught while building](#build-findings-bugs-caught-while-building) - [Sponsor features,
and where they live](#sponsor-features-and-where-they-live) - [Measured](#measured) - [What it
costs](#what-it-costs) - [Check it yourself in 90 seconds, no keys
needed](#check-it-yourself-in-90-seconds-no-keys-needed) - [How a shift works](#how-a-shift-works) -
[Architecture](#architecture) - [The state machine](#the-state-machine) - [Repository map](#repository-map) -
[Run it yourself](#run-it-yourself) - [Security and trust model](#security-and-trust-model) - [Objections,
answered honestly](#objections-answered-honestly) - [AI tools used](#ai-tools-used) - [Honest
limits](#honest-limits) - [Roadmap](#roadmap) - [For the judges](#for-the-judges) - [License](#license)

## What it means for your team

Bug backlogs rot because nobody knows which reports are real. Proofwatch answers that question while you
sleep. Each bug is either proven with a failing test and fixed behind a quality gate, marked not reproducible
with the evidence attached, or handed back to a human with a clear reason. Nothing merges itself, every fix
arrives as a draft pull request, and nothing is ever posted to the upstream repository.

The unit of value is not a pull request. Plenty of tools can open pull requests overnight, and most of them
move the work rather than remove it, because now a human has to review an unproven fix. The unit of value here
is a verdict you can check in minutes: here is the test, here is it failing on the old code, here is it
passing on the new code, here is the full suite staying green, here is the quality gate passing. If any link
in that chain is missing, the bug does not get counted as fixed, it gets reported as exactly what it is.

That matters most for the bugs nobody has time to reproduce. A report that sits for months because triage is
expensive either becomes a proven fix, a documented not-reproducible with the attempted test attached, or a
needs-human note saying precisely where the crew got stuck. All three outcomes shrink the unknown part of the
backlog, and none of them asks a maintainer to trust an agent's summary.

## What only Proofwatch does

1. **No fix without proof.** A bug only moves forward after a test exists
   that fails because of it. The pipeline verifies this itself, it never
   trusts the coding agent's word.
2. **The gate decides, not the agent.** A fix counts only when the single
   test passes, the full suite passes, and the SonarQube quality gate on
   the pull request passes. Gate findings go back into the next attempt.
3. **It survives being killed.** Every step checkpoints to an atomic ledger
   on disk. Pull the plug mid-shift, restart, and the crew resumes from the
   last checkpoint without duplicating pull requests.
4. **Hard rules, enforced in code.** Fork only, draft pull requests only,
   never push to the default branch, never change a public API alone, and a
   hard spend cap checked before every model call.

Each of those is a code path, not a prompt instruction. The fork guard is checked before every GitHub write.
The draft flag is set when the pull request is created. The spend cap is compared against recorded spend
before each Tirion call, and the issue parks as needs_human when the cap is hit. The public API rule is a
signal Tirion returns instead of a fix, and the pipeline treats that signal as a stop, not a suggestion.
Prompts can be talked around, these checks cannot, because the deterministic pipeline, not the model, owns the
transitions.

## Evidence

Real links from the December 19 rehearsal and the December 21 to 22 official run on the Arrow fork, nothing here is a mockup:

1. Draft pull request with the failing test, the fix, and proof summary:
   https://github.com/vickman787/arrow/pull/41
2. Morning Report posted on the fork after the rehearsal shift:
   https://github.com/vickman787/arrow/issues/43
3. SonarQube quality gate for Proofwatch itself, passing on main:
   https://sonarcloud.io/dashboard?id=vickman787_proofwatch
4. SonarQube quality gate for the Arrow fork, passing on master and on
   pull request 41: https://sonarcloud.io/dashboard?id=vickman787_arrow
5. The rehearsal bug was fork issue 25, MAX_TIMESTAMP calculation error,
   mirrored from arrow-py/arrow issue 1095. The crew wrote a timezone
   regression test that failed before the fix, then a one line fix attaching
   UTC before computing the timestamp.
6. Official run draft pull requests, each SonarQube gate OK: PR 44
   https://github.com/vickman787/arrow/pull/44, PR 45
   https://github.com/vickman787/arrow/pull/45 and PR 46
   https://github.com/vickman787/arrow/pull/46, alongside rehearsal PR 41.
   Four draft PRs, four gates passing.
7. Official run log with honest timeline, stalls disclosed, checkpoint
   resumes, and spend about $11.24 of the $20 cap:
   [runs/2026-12-21-night-shift.md](runs/2026-12-21-night-shift.md)
8. Demo video https://youtu.be/YfT6e_gRang, X thread
   https://x.com/verdiktlabs/status/2135355525416333654, LinkedIn post
   https://www.linkedin.com/posts/victor-ezenwa-10b01a284_nightshift-aiagents-sonarqube-ugcPost-7541120096862097408-bNaD/
9. Every Tirion build session is logged with model and cost in
   [docs/TIRION_LOG.md](docs/TIRION_LOG.md).

The fork itself is public at https://github.com/vickman787/arrow, with the 36 mirrored bug issues labelled and
linked back to their upstream originals. Upstream arrow-py/arrow has received nothing from this project, no
issues, no comments, no pull requests. That is deliberate, and the mirroring script hard-codes the fork guard
so it cannot be pointed upstream by accident.

## The rehearsal bug, in full

The rehearsal ran on December 19, 2026, against fork issue 25, MAX_TIMESTAMP calculation error, mirrored from
arrow-py/arrow issue 1095. It is a good specimen of the class of bug Proofwatch exists for: real, small,
timezone-dependent, and easy to argue about without a test.

The bug: Arrow's `MAX_TIMESTAMP` constant was computed from a naive maximum datetime, so its value depended on
the local timezone of the machine running the code. In the rehearsal environment the constant came out as
253402318800.0, while the correct UTC-based value is 253402300800.0, a difference of exactly the local UTC
offset. Code that compares timestamps against that constant silently behaves differently depending on where it
runs, which is the kind of defect that survives code review because it looks correct on the author's machine.

What the crew did, in order:

1. Scout ranked the 36 mirrored issues and the rehearsal targeted issue 25.
2. Reproducer handed the issue to Tirion, which wrote a regression test in the fork at `tests/test_constants.py` asserting the UTC-correct value.
3. Proofwatch ran that single test itself, before any fix existed, and
   recorded it failing with the wrong local-timezone value. Only then did
   the ledger move to `repro_verified_failing`.
4. Fixer handed the proven bug to Tirion, which changed the constant in
   `arrow/constants.py` to attach UTC before computing the timestamp, the
   equivalent of `datetime.max.replace(tzinfo=timezone.utc).timestamp()`.
5. Proofwatch ran the single test again, green, then the full Arrow suite,
   green.
6. Gatekeeper pushed branch
   `proofwatch/issue-25-max-timestamp-calculation-error`, opened draft pull
   request 41, and polled the SonarQube gate until it reported OK.
7. Reporter posted the Morning Report as fork issue 43, claiming exactly
   one bug proven and fixed, because that is what the ledger recorded.

The rehearsal was not a clean first run, and the README would be lying by omission if it pretended otherwise.
Getting to that result surfaced real defects in Proofwatch itself, including a crew that never actually ran, a
verification step that trusted the wrong signal, and a branch push path that could not work with the available
credential. Each one is documented under build findings below, fixed by Tirion, and covered by tests. The
resume path was exercised repeatedly through those failures, which is why the ledger ended at checkpoint 29
for that issue rather than a tidy small number. The failures were the test.

## The pull-the-plug test, in detail

An overnight agent that loses its place when the machine dies is a liability, so the kill case is a
first-class test, not a demo trick.

`shift plug-test`, wrapped by `scripts/plug-test.sh`, spawns a deterministic fixture shift as a child process,
waits until the ledger reaches a checkpoint mid-run, then sends SIGKILL, the signal that cannot be caught or
cleaned up after. It respawns the shift and verifies four things: the ledger reaches `pr_ready`, exactly one
pull request creation is recorded, the resume count is at least one, and the JSONL run log still parses line
by line. It prints PASS or FAIL evidence and needs no network and no keys, because the fixture pull request
and report stores are local files.

Why this passes: every state transition writes the per-issue ledger atomically, write to a temporary file,
fsync, rename over the old file, so a kill at any instant leaves either the old checkpoint or the new one,
never a torn file. Pull request creation is idempotent, the crew looks for an existing Proofwatch pull request
for the issue before creating one, so a resume after a kill that landed between push and record still produces
one pull request, not two. The same atomic-write discipline was later applied to the plug-test fixture itself
after a real race was caught there, described below.

You can run it yourself in the 90 second check. The dashboard also exposes a pull-the-plug button, but only
when `PROOFWATCH_DEMO=1` is set, so the demo affordance can never exist in a real shift.

## Build findings, bugs caught while building

Proofwatch was built in one day, December 19, 2026, and the build kept finding real bugs in itself. These are
recorded in [docs/DECISIONS.md](docs/DECISIONS.md) as they happened. The honest list:

- **The crew that never ran.** The first live shift ended in about six seconds with no stages executed.
`runShiftDurably` submitted only the Scout agent to Omega's durable controller and never called
`crew.kickoff()`. The fix kickoffs the full five agent crew sequentially, once-guards each stage, and throws
naming any stage that did not run, so a silent no-op shift is now impossible to mistake for success. -
**Verification trusted the wrong signal.** Tirion correctly wrote a failing repro and a fix, but its calls
reported failure because the permission mode blocked the shell commands it tried to run. The pipeline read
that as failed work and discarded a verified repro, and worse, one path advanced state without ever running a
test. Now Proofwatch owns test execution, Tirion only reads and edits files, and verification is decided by
real test results regardless of the agent's own success flag. - **A coverage threshold quietly lowered.** One
Tirion session set the vitest coverage thresholds to 0 to make a focused run pass. The coordinator caught it
in review and reverted it before committing. Thresholds stayed at 80, and branch-covering tests were written
instead. This is exactly why every session diff is reviewed before it lands. - **Stale bytecode passing as
fresh.** A same-size, same-second edit could leave a stale Python `.pyc` that pytest then ran instead of the
new code. The pytest runner now sets `PYTHONDONTWRITEBYTECODE=1`. - **The target's own config breaking
verification.** Arrow's tox configuration injects coverage arguments through pytest `addopts`, which broke
verification runs. The runner now passes `-o addopts=` to neutralise target config, and treats pytest usage
errors as environment errors, not test failures. - **Credential shape deciding architecture.** Plain fetch
with a bearer token worked against the GitHub API, the Octokit client did not work with the vault-surrogate
credential route, and git https push could not use it at all. Octokit was removed, the GitHub client is plain
fetch, and branch push goes through the GitHub Git Data API, blobs, tree, commit, ref, with force updates
allowed only on `proofwatch/*` branches. - **Silent failure swallowing.** A missing git identity and a
swallowed tool error once ended a rehearsal with no pull request and no explanation. The crew now sets a
Proofwatch git identity when none exists, never overwriting an existing one, surfaces per-issue errors into
the ledger as needs_human with the reason, and continues the queue. - **Wrong default branch, missing
analysis.** The draft pull request first targeted `main` on a fork whose default branch is `master`, and the
Sonar poller threw on a 404 before the pull request analysis existed. The base branch now resolves from the
repository itself, and the poller treats 404 as analysis pending and keeps waiting. - **The plug test racing
its own fixture.** The fixture wrote its ledger with a plain truncating write, so a SIGKILL mid-write left
partial JSON and resume failed. The fixture now writes atomically, and ledger loading retries briefly on
partial JSON as belt and braces. - **Sonar findings fixed, not suppressed.** The first SonarQube analysis of
Proofwatch found 10 issues, including a weak test assertion, a sort without a compare function, and
super-linear regular expressions. All were fixed in code by Tirion with linear rewrites and real assertions.
No NOSONAR comments, no exclusions, and the gate was never weakened.

The pattern worth noticing: none of these were caught by reading code, they were caught by running the thing
against a real repository, a real gate, and a real kill signal, then refusing to call it done. That is the
same standard the crew applies to other people's bugs.

## Sponsor features, and where they live

| Sponsor tool | How Proofwatch uses it | Code |
|---|---|---|
| Tirion | Writes every code change, both the failing tests and the fixes, headless in a per-issue git worktree. Also built Proofwatch itself, session by session. | `src/tools/tirion.ts`, `docs/TIRION_LOG.md` |
| Omega | Runs the five agent crew, Scout, Reproducer, Fixer, Gatekeeper, Reporter, as sequential crew tasks with a durable run record. | `src/crew/omega.ts` |
| SonarQube Cloud | Quality gate on Proofwatch main in CI, and on every fix pull request in the fork. Gate findings feed back into retries. | `src/tools/sonar.ts`, `.github/workflows/ci.yml` |

Tirion runs headless with a prompt, a fail-on-ask permission mode, a result JSON format, and a timeout, inside
a per-issue git worktree so parallel or resumed work never contaminates the main checkout. The fail-on-ask
mode is a feature here: Tirion's own sandbox denies editing environment files, so the crew structurally cannot
touch secrets while it works. Provider and model are selectable by configuration and environment, which is how
the build moved from OpenAI to FortyTwo mid-day without code changes.

Omega provides the crew definition, the agent and tool primitives, the sequential kickoff, and the durable run
controller and file store that record the shift. Each agent has exactly one tool wrapping a deterministic
stage, and the reproduce and fix stages share a once-guard so the pipeline queue runs once per crew instance
even if an agent calls twice. The honest boundary is stated in the limits section: per-issue durability lives
in the Proofwatch ledger, Omega records and runs the crew.

SonarQube Cloud gates both repositories. Proofwatch main is scanned in CI with coverage imported, and the
Arrow fork scans on pushes to master and `proofwatch/*` branches and on pull requests. Automatic analysis is
off on both projects so CI is the single source of analysis. The crew polls the gate through the Sonar API,
waits through the not-yet-analysed window, and feeds gate findings back into the next fix attempt instead of
just reporting failure.

## Measured

Real numbers from December 19 to 22, 2026, nothing rounded up:

| Measure | Value |
|---|---|
| Tests | 276 passing, 19 files |
| Coverage | about 92% statements, 80% branch threshold enforced in CI |
| Bug issues mirrored into the fork | 36, upstream untouched |
| Rehearsal plus official run | 4 bugs proven, fixed, draft PRs 41, 44, 45, 46, Sonar gate OK on each |
| Arrow suite, issue 30 fix verification | 1,904 passed, 1 skipped |
| Model spend | About $11.24 of a $20 hard cap, build plus rehearsal plus official run, December 22 |
| Models | FortyTwo DeepSeek V4.1 Flash for Tirion and the Omega crew, zero OpenAI after the December 19 switch |

Coverage in detail at the last full run: roughly 92.5% statements, 80.6% branches, 92.4% functions, 94.0%
lines, with the 80% thresholds enforced so a regression fails the test command rather than quietly eroding.
SonarQube reported 86.2% coverage on Proofwatch main from its own import. Both numbers are shown because they
measure slightly different things, and picking only the larger one would be marketing.

Scout ranking is also measured, not vibes. On the 36 mirrored issues the top-ranked bugs scored 75, three
issues tied, the rehearsal target issue 25 scored 72, and the next scored 70. Ranking favours issues with
clear reproduction signals and bounded scope, because an overnight crew should spend its attempts where proof
is achievable.

## What it costs

The whole project runs against one hard cap: $20 of model spend across building Proofwatch, the rehearsal, and
the official overnight run. The cap is checked in code before every Tirion call during a shift, and every
build session is logged with model and cost in [docs/TIRION_LOG.md](docs/TIRION_LOG.md).

| Stage | Recorded spend | Notes |
|---|---|---|
| Milestone 1, scaffold, ledger, CLI | $0.22 | OpenAI gpt-5.4-mini, plus a FortyTwo proof |
| Milestone 2, tools and pipeline | $2.03 cumulative | Includes a $0.90 coverage session that timed out |
| Milestone 3, Omega, Reporter, dashboard | $3.60 cumulative | 140 tests at the end of it |
| Milestone 4, shift start, plug test, mirror | $4.48 cumulative | Provider switched to FortyTwo DeepSeek mid-milestone |
| Live rehearsal hardening | $8.12 cumulative | Real fork, real gate, the build findings above |
| Verify script, December 20 | $8.22 cumulative | Pre-official-run total |
| Official run, December 21 to 22 | About $11.24 cumulative | PRs 44, 45 and 46 gate OK, stalls disclosed in run log |

Two honesty notes on cost. Early sessions ran on OpenAI gpt-5.4-mini and report exact prices. FortyTwo
sessions are unpriced by the provider, so their costs are upper-bound estimates computed from token usage at
$0.30 per million input tokens and $1.20 per million output tokens, the same rates the pipeline itself uses
when estimating shift spend. Estimates are labelled as estimates in the log. A small number of mid-build
sessions reported neither price nor usable token counts and are recorded as unknown, so the true total is
slightly above the recorded $11.24, still far inside the $20 cap.

Per shift, cost is bounded three ways: the spend cap, a maximum of 15 issues per night by default, and attempt
limits of 2 reproduction tries and 3 fix tries per issue. A bug that cannot be proven in two tries or fixed in
three stops consuming money and becomes a report line instead.

## Check it yourself in 90 seconds, no keys needed

```bash
npm ci --ignore-scripts npm run verify     # config, fixtures, sponsor wiring, PASS lines npm test           #
276 tests npm run build && node dist/index.js shift plug-test
```

The plug test kills a fixture shift mid-run and proves it resumes to a ready pull request with exactly one PR
creation. The dashboard needs no keys either:

```bash
node dist/index.js shift dashboard   # http://127.0.0.1:4173
```

`npm run verify` checks the Node version, that the configuration parses with a fork repository, Sonar project
key, and spend cap, that the demo ledger fixtures and run log parse, that the demo report exists, and that the
plug test script, sponsor code files, and Tirion log are present. It makes no network calls and needs no
credentials, and it prints a PASS line per check so a failure names itself.

The dashboard renders the Morning Report, the live shift view, and per-issue proof detail from the real ledger
and log files on each request. Demo mode, `PROOFWATCH_DEMO=1`, reads the labelled sample fixtures under
`demo/` and banners every page as sample data, so a screenshot can never be mistaken for a real shift.

## How a shift works

Scout ranks open bug issues in the fork. Reproducer asks Tirion for a failing test, then Proofwatch runs that
test itself and only proceeds if it fails for the right reason. Fixer asks Tirion for the smallest fix, up to
three attempts, and each attempt is verified against the single test and the full suite. Gatekeeper pushes the
branch, opens a draft pull request, and polls the SonarQube gate, feeding findings back if it fails. Reporter
writes the Morning Report from the ledger, so it can only claim what was recorded.

Each issue moves through a checkpointed state machine, queued, triaged, repro_writing, repro_verified_failing,
fix_writing, fix_verified_green, gate_pending, gate_passed, pr_ready, with honest side exits to
not_reproducible and needs_human. The ledger is written atomically, the run log is timestamped JSONL, and a
spend cap is checked before every Tirion call.

A shift also knows how to fill the night honestly. When the queue empties before report time, a regression
re-check re-runs the suites of ready branches on an interval until the report is due, so a fix that stops
passing at 4 a.m. is caught before the Morning Report claims it. The shift record tracks start, end, spend,
crashes, and resumes, and the run log is timestamped JSONL in UTC, so the evidence reads identically in any
timezone.

## Architecture

```mermaid
flowchart TD
    CLI[shift start CLI] --> Omega[Omega crew kickoff]
    Omega --> Scout[Scout: rank bug issues]
    Scout --> Repro[Reproducer: Tirion writes failing test]
    Repro --> Verify1{Proofwatch runs test}
    Verify1 -->|fails as expected| Fixer[Fixer: Tirion writes fix]
    Verify1 -->|passes or no test| NotRepro[not_reproducible report]
    Fixer --> Verify2{Single test + full suite}
    Verify2 -->|green| Gate[Gatekeeper: push branch, draft PR]
    Verify2 -->|red, attempts left| Fixer
    Gate --> Sonar{SonarQube quality gate}
    Sonar -->|OK| Ready[pr_ready]
    Sonar -->|findings, attempts left| Fixer
    Ready --> Reporter[Reporter: Morning Report]
    NotRepro --> Reporter
    Ledger[(Atomic ledger checkpoints)] -.-> Repro
    Ledger -.-> Fixer
    Ledger -.-> Gate
    Log[(Timestamped JSONL run log)] -.-> Reporter
```

The design split is deliberate: models propose, deterministic code decides. Omega agents call stage tools, but
retries, spend checks, state transitions, test execution, gate polling, and report claims all live in ordinary
TypeScript that is unit tested without any model. That is why the test suite can cover the pipeline end to end
with injected fakes, and why a model having a bad night produces honest report lines instead of corrupted
state.

Dependencies are kept small on purpose: the Omega packages, execa for process execution, and zod for
configuration validation. The dashboard is `node:http` with no framework. The GitHub client is plain fetch.
Fewer moving parts means fewer ways for an unattended 3 a.m. run to die of something unrelated to the work.

## The state machine

| State | Meaning | Next |
|---|---|---|
| `queued` | Issue selected by Scout, not started | `triaged` |
| `triaged` | Ranked and accepted into the shift | `repro_writing` |
| `repro_writing` | Tirion is writing the failing test, max 2 attempts | `repro_verified_failing` or `not_reproducible` |
| `repro_verified_failing` | Proofwatch ran the test and it failed because of the bug | `fix_writing` |
| `fix_writing` | Tirion is writing the fix, max 3 attempts | `fix_verified_green` or `needs_human` |
| `fix_verified_green` | Single test and full suite pass | `gate_pending` |
| `gate_pending` | Branch pushed, draft PR open, Sonar gate polling | `gate_passed` or back to `fix_writing` with findings |
| `gate_passed` | SonarQube quality gate OK on the pull request | `pr_ready` |
| `pr_ready` | Done, draft PR ready for a human | terminal |
| `not_reproducible` | Test passed pre-fix, or no failing test in 2 attempts | terminal, evidence reported |
| `needs_human` | API change signal, attempts exhausted, spend cap, or tool error | terminal, reason reported |

Every transition is a ledger checkpoint with a running checkpoint number and a history entry, so the Morning
Report and the dashboard can show not just where an issue ended, but the path it took and what each attempt
produced, including the real failing output. Resume is simply re-entering the machine at the recorded state,
which is why killing the process is boring, as it should be.

## Repository map

| Path | What lives there |
|---|---|
| `src/cli.ts`, `src/index.ts` | Command line: shift start, status, resume, report, dashboard, plug-test |
| `src/config.ts` | Zod-validated configuration, fork, label, caps, models, directories |
| `src/crew/omega.ts` | Omega crew definition, five agents, durable shift run |
| `src/crew/pipeline.ts` | Per-issue pipeline, retries, spend cap, verification decisions |
| `src/crew/scout.ts` | Issue ranking |
| `src/crew/reporter.ts` | Morning Report generation from ledger and log only |
| `src/crew/recheck.ts` | Regression re-check of ready branches until report time |
| `src/ledger/ledger.ts` | Atomic per-issue ledger and state machine |
| `src/ledger/log.ts` | Timestamped JSONL run log |
| `src/tools/tirion.ts` | Headless Tirion invocation, result and cost parsing |
| `src/tools/github.ts` | Fork-only GitHub client, plain fetch, idempotent draft PRs |
| `src/tools/git.ts` | Worktrees, branches, commits, diff stats, Git Data API push |
| `src/tools/sonar.ts` | SonarQube gate status, issues, polling |
| `src/tools/tests.ts` | Pytest runner, summary parsing, environment error detection |
| `src/shift/start.ts` | Live shift wiring |
| `src/shift/plugTest.ts` | Kill and resume proof |
| `src/web/` | Dashboard server and rendering, Morning Report, live, proof detail |
| `scripts/verify.mjs` | No-keys judge verification |
| `scripts/mirror-issues.mjs` | Idempotent bug issue mirroring into the fork |
| `scripts/plug-test.sh` | Plug test wrapper |
| `tests/` | 19 test files, 276 tests |
| `demo/` | Labelled sample fixtures, never real results |
| `design/` | Logo board, screen designs, app icon |
| `docs/TIRION_LOG.md` | Every Tirion session, model, cost, result |
| `docs/DECISIONS.md` | Decisions and build findings as they happened |
| `docs/BUILD-BRIEF.md` | The original build brief |
| `docs/TARGET-CANDIDATES.md` | How the Arrow target was screened and chosen |

## Run it yourself

Prerequisites: Node 22.18 or newer, Python with pytest for the target suite, a Tirion install on PATH or at
`~/.local/bin/tirion`, a fork of the target repository you control, and a SonarQube Cloud project for that
fork.

1. Clone and install:

   ```bash
   git clone https://github.com/vickman787/proofwatch
   cd proofwatch
   npm ci --ignore-scripts
   npm run verify
   npm run build
   ```

2. Point `proofwatch.config.json` at your fork. The fields that matter:
   `forkRepo`, `issueLabel`, `maxIssuesPerNight`, `spendCapUsd`,
   `reportBy`, `sonarProjectKey`, and the model selections. Configuration is
   validated on load and errors name the offending field.

3. Set credentials in the environment, never in files:

   | Variable | Purpose |
   |---|---|
   | `GITHUB_TOKEN` | Fine-grained token scoped to your fork only, Contents, Issues, and Pull requests read and write |
   | `FORTYTWO_API_KEY` | FortyTwo key for Tirion and the Omega crew, or set an OpenAI profile instead |
   | `SONAR_TOKEN` | Optional, public project gate reads work without it, CI scans use it as a secret |

4. Mirror the bug issues into your fork. Dry run first, it prints what it
   would create and writes nothing:

   ```bash
   node scripts/mirror-issues.mjs
   node scripts/mirror-issues.mjs --apply
   ```

   Mirroring is idempotent through a marker comment linking each fork issue
   to its upstream original, and the fork guard is checked before every
   write.

5. Rank without spending anything:

   ```bash
   node dist/index.js shift start --dry-run
   ```

6. Run one bug end to end, then a full shift:

   ```bash
   node dist/index.js shift start --issue 25
   node dist/index.js shift start --max-issues 5
   ```

   Useful flags: `--retry` reopens a needs_human issue, `--recheck-minutes
   <n>` keeps re-running ready branch suites until report time. Missing
   credential errors name the environment variable, never a value.

7. Read the results: the Morning Report lands as a file under `reports/` and
   as an issue on the fork, and the dashboard serves the same ledger at
   `http://127.0.0.1:4173` with `node dist/index.js shift dashboard`.

If the process dies at any point, restart the same command. The ledger resumes each issue at its last
checkpoint, finished issues are skipped, and pull request creation is idempotent.

## Security and trust model

- **Fork only, enforced before every write.** The GitHub client refuses to write anywhere except the
configured fork, and the mirroring script hard-codes its guard. Upstream repositories are read-only inputs. -
**Least-privilege token.** The documented token is fine-grained, scoped to the single fork, with Contents,
Issues, and Pull requests permissions and nothing else. It cannot touch other repositories or account
settings. - **Secrets live in the environment.** Credentials are read from environment variables, never
committed, never logged, and error messages name variables rather than values. Tirion runs in fail-on-ask
permission mode and its sandbox denies environment file edits, so the coding agent cannot read or modify
secrets while it works. - **Draft pull requests only.** Nothing merges itself, nothing pushes to a default
branch, and branch force-updates are restricted to `proofwatch/*` branches. A human reviews and merges, or
closes, every fix. - **No public API changes alone.** When a fix would change a public API, Tirion returns a
signal instead of code and the issue parks as needs_human with the reason. API decisions belong to
maintainers. - **Spend is capped in code.** The cap is checked before every model call, attempt limits bound
per-issue cost, and hitting the cap parks work honestly instead of overspending quietly. - **Claims come from
records.** The Reporter generates the Morning Report from the ledger and log only. If it is not recorded, it
is not claimed, and demo data is labelled sample everywhere it can appear. - **The gate cannot be weakened by
the crew.** SonarQube analysis runs in CI, the quality gate is the project's own, and findings are fixed in
code or reported, never suppressed to force a pass.

## Objections, answered honestly

**Won't the agent open junk pull requests?** It can try, and the pipeline is built assuming it will. A pull
request only exists after a test failed pre-fix, passed post-fix, the full suite stayed green, and the Sonar
gate passed. Anything weaker becomes a report line, not a pull request. Draft status means even a good-looking
fix still waits for a human. Junk is filtered by evidence requirements, not by hoping the model behaves.

**What if the bug report is not real?** Then the reproduction test passes before any fix, or no failing test
can be written in two attempts, and the issue closes the night as not_reproducible with the attempted test and
output attached. That is a useful answer, it is how a backlog gets smaller without a maintainer spending an
afternoon on it. The report includes a question draft asking the reporter for version, configuration, and a
minimal example.

**What if the fix breaks the public API?** Tirion is instructed to return an API change signal instead of code
in that case, and the pipeline parks the issue as needs_human. The crew never changes a public API on its own
authority, because that is a maintainer decision with downstream consequences no overnight agent should make.

**What does a shift cost?** Bounded by the cap you set, $20 across this whole project including building it,
with per-issue attempt limits and a default maximum of 15 issues a night. The rehearsal end total was $8.12
including all build sessions, recorded per session in the Tirion log, with FortyTwo figures labelled as
upper-bound estimates. A single bug's proof and fix is a small fraction of that.

**Why draft pull requests only?** Because trust is the product. A draft says the evidence is ready and the
decision is yours. Auto-merging overnight agent code into a real project would be reckless even with a gate,
and marking ready-for-review is a one-click human act that keeps accountability where it belongs.

**Why fork only, why not work upstream directly?** Because unsolicited agent activity on someone else's
repository is spam until proven otherwise. The fork is a proving ground the operator controls. When a fix is
proven there, a human can carry it upstream with the evidence attached, which is a contribution instead of a
surprise.

**What if the machine dies at 3 a.m.?** Restart the command. Atomic ledger checkpoints, idempotent pull
request creation, and a parseable JSONL log mean the shift resumes where it stopped without duplicates. This
is tested by SIGKILL, not asserted.

**Is the Morning Report just the model grading itself?** No. The Reporter reads the ledger and log,
deterministic records written by the pipeline as events happened. It cannot claim a fix that was not recorded,
a gate that did not pass, or spend that was not tracked. A conditional-checklist honesty bug in an early
version was caught and fixed for exactly this reason.

## AI tools used

Tirion is the main builder, it wrote the application and test code for Proofwatch and writes every fix during
a shift, with each session logged in [docs/TIRION_LOG.md](docs/TIRION_LOG.md). Muse is the other AI tool, used
as orchestrator and for documentation, prompts, and verification. Models ran on FortyTwo DeepSeek V4.1 Flash
after an early OpenAI start, recorded per session in the log.

The division of labour is worth stating plainly. Tirion wrote the code, including the tests. Muse wrote
prompts, reviewed diffs, ran verification, caught the lowered coverage threshold and the crew that never ran,
and wrote documentation including this README. Neither tool's output was trusted without a check the other
could not fake: tests, typecheck, coverage thresholds, the Sonar gate, and live runs against the real fork.

## Honest limits

The per-issue durable steps live in the Proofwatch ledger, Omega records the shift run and runs the crew
tasks, the ledger is the resume source of truth. The December 19 rehearsal proved one bug end to end, and the
December 21 to 22 official run added PRs 44, 45 and 46, gate OK on each, and finished the 10-issue queue on December 22. Honestly: that run stalled repeatedly on
environment failures, home permissions, a permission allow-list, and VM replacements, and resumed from
checkpoints each time, so we do not claim six continuous unattended hours. The full timeline is in
[runs/2026-12-21-night-shift.md](runs/2026-12-21-night-shift.md). Demo fixtures under `demo/` are labelled
sample data, they are not real shift results. Fixes land as draft pull requests on the fork only, a human
still merges.

More limits, stated before a judge has to find them. The target runner is pytest-shaped today, the pipeline is
built around a Python suite, and other languages need a runner implementation behind the same interface. Scout
ranking is heuristic, it favours reproducible-looking bounded issues and will sometimes rank a hard bug above
an easy one. Two reproduction attempts and three fix attempts are a budget decision, some real bugs need more,
and those become needs_human rather than silent retries. The dashboard is a local read view, not a hosted
product, and it binds to localhost by default. Cost figures for FortyTwo sessions are upper-bound estimates,
as labelled. One rehearsal bug is proof the loop works, it is not yet proof of a high fix rate across a whole
backlog, and the official run exists to measure exactly that.

## Roadmap

- Longer unattended runs with the environment failures from December 21 to 22 hardened out, measured fix
rate across a whole backlog. - A second target repository and a
non-Python test runner, to prove the pipeline is not Arrow-shaped. - Richer Scout signals, using past shift
outcomes to rank issues by proven fixability rather than surface features alone. - Gate finding history per
issue in the dashboard proof detail, so retries are visible as a story, not just a count. - A carry-upstream
helper that prepares a human-reviewed contribution from a proven fork fix, still never posting upstream by
itself.

Nothing on this list is claimed as done. Items move into the evidence section when they have links, numbers,
and dates, not before.

## For the judges

| Criterion | Where the evidence is |
|---|---|
| Tirion and SonarQube, 25 | Tirion writes every change, `docs/TIRION_LOG.md`, Sonar gate passing on main, dashboard link above |
| Omega, 25 | Five agent crew in `src/crew/omega.ts`, sequential tasks, durable run store, stage errors surfaced not swallowed |
| Integration, 20 | Every change handed to Tirion, nothing counts until tests and Sonar gate pass, `src/crew/pipeline.ts` |
| Real team trust, 20 | Draft PRs 41, 44, 45, 46 gate OK, official run log with stalls disclosed, hard rules enforced in code |
| Video, 10 | https://youtu.be/YfT6e_gRang shows Tirion building, agents working, and the pull-the-plug test |

## License

MIT, see [LICENSE](LICENSE).
