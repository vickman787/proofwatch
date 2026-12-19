# Proofwatch

Turns bug reports into proof.

Proofwatch is a scaffold for an overnight bug-fixing crew that turns reported issues into failing tests, repairs the code, and gates every change on automated proof before anything is shipped.

## How it works

- Scout: finds and frames the bug report.
- Reproducer: writes the failing test first.
- Fixer: makes the smallest code change that satisfies the test.
- Gatekeeper: runs tests and SonarQube checks.
- Reporter: summarizes the proof and outcome.

## Hard rules

- No fix without a failing test first.
- Nothing counts until tests are green and the Sonar gate has passed.
- Never push to main; use draft PRs only.
- Never change a public API alone.
- Never post to upstream.

## How to run

Prerequisites:

- Node 22.18+
- Tirion
- SonarQube Cloud token
- GitHub token scoped to the fork
- Model key

Steps:

1. `npm install`
2. `node scripts/mirror-issues.mjs` (dry-run; `--apply` with GITHUB_TOKEN mirrors Arrow bug issues into the fork)
3. `proofwatch shift start --dry-run` to scout, then `proofwatch shift start` for a real shift
4. `bash scripts/plug-test.sh` for kill/resume evidence

Demo data: `demo/` contains clearly labelled sample ledgers, log and report
(titles prefixed `[sample]`). With `PROOFWATCH_DEMO=1` the dashboard shows
that sample shift with a demo banner on every page; it is not a real run.

## AI tools used

Tirion is the main coding agent and writes every code change (see `docs/TIRION_LOG.md`). Omega is the agent runtime. Muse is another AI tool used only to orchestrate, plan, and review, listed per hackathon rules.

## Honest limits

This project is under construction for WeMakeDevs Night Shift, deadline Dec 23 2026. It is a scaffold, not a finished automation system, and it still needs the remaining implementation, integration, and operational hardening work.
