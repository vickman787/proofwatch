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
2. `proofwatch shift start`

## AI tools used

Tirion is the main coding agent and writes every code change (see `docs/TIRION_LOG.md`). Omega is the agent runtime. Muse is another AI tool used only to orchestrate, plan, and review, listed per hackathon rules.

## Honest limits

This project is under construction for WeMakeDevs Night Shift, deadline Dec 23 2026. It is a scaffold, not a finished automation system, and it still needs the remaining implementation, integration, and operational hardening work.
