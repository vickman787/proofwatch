<p align="center">
  <img src="design/app-icon.png" alt="Proofwatch" width="120" />
</p>

<h1 align="center">Proofwatch</h1>

<p align="center"><strong>Turns bug reports into proof.</strong></p>

<p align="center">
  <a href="https://github.com/vickman787/proofwatch/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/vickman787/proofwatch/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://sonarcloud.io/dashboard?id=vickman787_proofwatch"><img alt="SonarQube quality gate" src="https://sonarcloud.io/api/project_badges/measure?project=vickman787_proofwatch&metric=alert_status" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
  <img alt="276 tests" src="https://img.shields.io/badge/tests-276%20passing-brightgreen.svg" />
</p>

An overnight crew of five Omega agents takes open bug issues from a forked
repository, proves each one with a failing test written by Tirion, fixes it
through Tirion, and only counts it when the test turns green and the
SonarQube quality gate passes. You wake up to a Morning Report with draft
pull requests you can actually trust, because every claim in it is backed by
a test that failed before the fix and passed after it.

Built for the WeMakeDevs Night Shift hackathon, December 17 to 23, 2026,
by Verdikt Labs.

## What it means for your team

Bug backlogs rot because nobody knows which reports are real. Proofwatch
answers that question while you sleep. Each bug is either proven with a
failing test and fixed behind a quality gate, marked not reproducible with
the evidence attached, or handed back to a human with a clear reason. Nothing
merges itself, every fix arrives as a draft pull request, and nothing is
ever posted to the upstream repository.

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

## Evidence

Real links from the December 19 rehearsal on the Arrow fork, nothing here is
a mockup:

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
6. Every Tirion build session is logged with model and cost in
   [docs/TIRION_LOG.md](docs/TIRION_LOG.md).

## Sponsor features, and where they live

| Sponsor tool | How Proofwatch uses it | Code |
|---|---|---|
| Tirion | Writes every code change, both the failing tests and the fixes, headless in a per-issue git worktree. Also built Proofwatch itself, session by session. | `src/tools/tirion.ts`, `docs/TIRION_LOG.md` |
| Omega | Runs the five agent crew, Scout, Reproducer, Fixer, Gatekeeper, Reporter, as sequential crew tasks with a durable run record. | `src/crew/omega.ts` |
| SonarQube Cloud | Quality gate on Proofwatch main in CI, and on every fix pull request in the fork. Gate findings feed back into retries. | `src/tools/sonar.ts`, `.github/workflows/ci.yml` |

## Measured

Real numbers from December 19 to 20, 2026, nothing rounded up:

| Measure | Value |
|---|---|
| Tests | 276 passing, 19 files |
| Coverage | about 92% statements, 80% branch threshold enforced in CI |
| Bug issues mirrored into the fork | 36, upstream untouched |
| Rehearsal | 1 bug proven, fixed, draft PR 41, Sonar gate OK |
| Arrow suite in fork CI | 1,903 passed, 1 skipped, 99.93% coverage |
| Model spend | $8.12 of a $20 hard cap at rehearsal end |
| Models | FortyTwo DeepSeek V4.1 Flash for Tirion and the Omega crew, zero OpenAI after the December 19 switch |

## Check it yourself in 90 seconds, no keys needed

```bash
npm ci --ignore-scripts
npm run verify     # config, fixtures, sponsor wiring, PASS lines
npm test           # 276 tests
npm run build && node dist/index.js shift plug-test
```

The plug test kills a fixture shift mid-run and proves it resumes to a
ready pull request with exactly one PR creation. The dashboard needs no
keys either:

```bash
node dist/index.js shift dashboard   # http://127.0.0.1:4173
```

## How a shift works

Scout ranks open bug issues in the fork. Reproducer asks Tirion for a
failing test, then Proofwatch runs that test itself and only proceeds if it
fails for the right reason. Fixer asks Tirion for the smallest fix, up to
three attempts, and each attempt is verified against the single test and the
full suite. Gatekeeper pushes the branch, opens a draft pull request, and
polls the SonarQube gate, feeding findings back if it fails. Reporter writes
the Morning Report from the ledger, so it can only claim what was recorded.

Each issue moves through a checkpointed state machine, queued, triaged,
repro_writing, repro_verified_failing, fix_writing, fix_verified_green,
gate_pending, gate_passed, pr_ready, with honest side exits to
not_reproducible and needs_human. The ledger is written atomically, the run
log is timestamped JSONL, and a spend cap is checked before every Tirion
call.

## Setup for a live shift

You need Node 22.18 or newer, Python with pytest for the target suite, a
Tirion install, and three credentials, all read from the environment and
never committed:

| Variable | Purpose |
|---|---|
| `GITHUB_TOKEN` | Fine-grained token scoped to your fork only, Contents, Issues, and Pull requests read and write |
| `FORTYTWO_API_KEY` | FortyTwo key for Tirion and the Omega crew, or set an OpenAI profile instead |
| `SONAR_TOKEN` | Optional, public project gate reads work without it, CI scans use it as a secret |

Point `proofwatch.config.json` at your fork and Sonar project, mirror the
bug issues with `node scripts/mirror-issues.mjs --apply`, then run
`node dist/index.js shift start --max-issues 5`. Add `--issue <n>` for one
bug, `--dry-run` to only rank, `--retry` to reopen a needs_human issue, and
`--recheck-minutes <n>` to keep re-running ready branch suites until report
time.

## AI tools used

Tirion is the main builder, it wrote the application and test code for
Proofwatch and writes every fix during a shift, with each session logged in
[docs/TIRION_LOG.md](docs/TIRION_LOG.md). Muse is the other AI tool,
used as orchestrator and for documentation, prompts, and verification.
Models ran on FortyTwo DeepSeek V4.1 Flash after an early OpenAI start,
recorded per session in the log.

## Honest limits

The per-issue durable steps live in the Proofwatch ledger, Omega records the
shift run and runs the crew tasks, the ledger is the resume source of truth.
The December 19 rehearsal proved one bug end to end, the official six hour
unattended run is scheduled for Monday night, December 21, and this README
will be updated with its Morning Report. Demo fixtures under `demo/` are
labelled sample data, they are not real shift results. Fixes land as draft
pull requests on the fork only, a human still merges.

## For the judges

| Criterion | Where the evidence is |
|---|---|
| Tirion and SonarQube, 25 | Tirion writes every change, `docs/TIRION_LOG.md`, Sonar gate passing on main, dashboard link above |
| Omega, 25 | Five agent crew in `src/crew/omega.ts`, sequential tasks, durable run store, stage errors surfaced not swallowed |
| Integration, 20 | Every change handed to Tirion, nothing counts until tests and Sonar gate pass, `src/crew/pipeline.ts` |
| Real team trust, 20 | Draft PR 41 with failing then passing test, Morning Report issue 43, hard rules enforced in code |
| Video, 10 | Demo video linked in the submission, shows Tirion building, agents working, and the pull-the-plug test |

## License

MIT, see [LICENSE](LICENSE).
