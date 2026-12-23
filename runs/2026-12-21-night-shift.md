# Proofwatch night shift run — 2026-12-21

Honest run log for the WeMakeDevs Night Shift submission. Times are Africa/Lagos (WAT).

## Summary

- Target: fork `vickman787/arrow`, 36 mirrored Arrow bug issues, top 10 ranked for the shift.
- Crew: 5 Omega agents (Scout, Reproducer, Fixer, Gatekeeper, Reporter). Every code change written by Tirion. SonarQube quality gate decides what counts.
- Model spend: about **$11.24 of a hard $20 cap** at Tue Dec 22, 17:04 Lagos, FortyTwo DeepSeek only, zero OpenAI.
- Final queue result: 4 draft PRs with SonarQube gates OK (one rehearsal, three official run). All 10 ranked issues are terminal; the queue finished Tue Dec 22, 17:00 Lagos.
- **No claim of 6 continuous unattended hours.** The run hit infrastructure stalls, disclosed below, and resumed from its durable ledger checkpoints each time with no duplicated PRs. Checkpoint resume is the evidenced behaviour.

## Results

| Issue | Proof | Draft PR | Sonar gate |
|---|---|---|---|
| #25 MAX_TIMESTAMP computed in local timezone (rehearsal, Dec 19) | Failing regression test, then fix | https://github.com/vickman787/arrow/pull/41 | OK |
| #11 pytest fails in multiple units (official run) | Failing regression test, then fix | https://github.com/vickman787/arrow/pull/44 | OK |
| #29 pytest fails with pytest-randomly (official run) | Failing regression test, then fix | https://github.com/vickman787/arrow/pull/45 | OK |
| #30 Parsing date from file path (official run) | Failing regression test, then fix, Arrow suite 1,904 passed, 1 skipped | https://github.com/vickman787/arrow/pull/46 | OK |

Draft PRs only. Nothing merged. Nothing posted upstream.

## Timeline

- **Mon Dec 21, 21:45** — Official run started (`shift-20261221-204547`), top 10 ranked issues, recheck every 30 minutes.
- **Tue Dec 22, ~01:00** — Supervision check found the run dead. Tirion was blocked by home-directory permissions (group-writable home), so early issues failed as environment errors, not real results. Permission fixed, five affected ledgers reset with backup, run resumed ~01:02.
- **Tue Dec 22, ~01:03–06:32** — Run stalled again after one repro attempt. No Morning Report produced overnight. Disclosed, not hidden.
- **Tue Dec 22, 06:32** — Restarted with Tirion using a separate home folder the runtime cannot revert. Issue #27 reset.
- **Tue Dec 22, 06:45** — Stopped deliberately: repro attempts were dying on Tirion permission prompts. Deny rules added so shell attempts deny cleanly instead of killing the session. Issue #11 attempts reset with backup.
- **Tue Dec 22, 07:50** — Resumed after fixing invalid permission tool names in Tirion's allow-list (Write/Glob/Grep/LS name no tool; replaced with Search/Graph/Agent/Memory, verified search/read/edit allow, shell deny).
- **Tue Dec 22, ~08:00** — Issue #11 repro proven.
- **Tue Dec 22, 09:24–09:34** — VM replaced, run dead on arrival at supervision. Stale Tirion workspace volume records burned attempts; protective kill 09:28, workspaces relinked cross-volume, poisoned ledgers reset with backup, resumed 09:29. Issue #11 fix verified green 09:32, PR #44 ready 09:34, Sonar gate OK. Issue #29 repro running.
- **Tue Dec 22, 09:50** — Process found dead again, resumed. Issue #29 repro proven on attempt 2 before midday death.
- **Tue Dec 22, 12:55–13:01** — VM replaced again. Home permissions re-fixed, ledgers backed up, resumed 12:56. Issue #29 gate pending with PR #45 by 13:01, gate OK confirmed shortly after. Spend about $10.57 of $20.
- **Tue Dec 22, 14:06** — Entry submitted. The run kept going afterwards at the builder's instruction, to keep updating the repo until Wed Dec 23 evening.
- **Tue Dec 22, 16:37–16:51** — Run resumed again. Issues #31, #10, #12, #27 and #18 reached terminal `not_reproducible` after their 15 repro attempts were burned by earlier infrastructure failures (stale Tirion workspace volume records); those are not clean not-reproducible verdicts and are not claimed as such. Issue #30 then proved, fixed and reached `pr_ready` at 16:51 with draft PR #46 and Sonar gate OK. Issue #8 repro started 16:51.
- **Tue Dec 22, 17:00** — Issue #8 marked `not_reproducible`: its repro test passed without any fix (724 passed), so the reported IndexError did not reproduce on this codebase. That finished the 10-issue queue. Spend about $11.24 of $20.

## Checkpoint resume evidence

- Durable ledger checkpoints every issue state transition (queued → triaged → repro_writing → repro_verified_failing → fix_writing → fix_verified_green → gate_pending → gate_passed → pr_ready).
- Every restart above resumed from ledger state: proven issues stayed proven, PR-ready issues were skipped as terminal, queued issues continued. No duplicated PRs across all restarts.
- Pull-the-plug case tested separately in rehearsal: SIGKILL mid-run, resume to pr_ready, exactly one PR (`scripts/plug-test.sh`).

## Honest limits

- Wall clock Mon 21:45 → Tue 13:01 is about 15 hours, but that is **not** 6+ hours of continuous unattended work. Stalls: overnight permission block, permission-ask stop, three VM replacements.
- A pipeline bug wired `maxReproAttempts` to `maxIssuesPerNight` (15), so infra failures could burn 15 attempts per issue before terminal state. Fixed Wed Dec 23 by Tirion (override removed, regression assertion added, 276/276 tests, typecheck clean).
- Queue finished Tue Dec 22, 17:00 Lagos: 4 `pr_ready`, 6 `not_reproducible`. Of those six, only #8 is a clean verdict (test passed without a fix). Issues #31, #10, #12, #27 and #18 are terminal `not_reproducible` only because infrastructure failures burned their 15 repro attempts; no clean verdict is claimed for them.
- CI note on PR #44: Ubuntu Python 3.8/3.9 jobs failed because GitHub runners no longer offer those versions, macOS jobs cancelled by fail-fast. All other jobs including SonarCloud passed. Not a code failure.

## Links

- Repo: https://github.com/vickman787/proofwatch
- Dashboard: https://proofwatch.verdiktlabs.site
- Demo: https://youtu.be/YfT6e_gRang
- X thread: https://x.com/verdiktlabs/status/2135355525416333654
- LinkedIn: https://www.linkedin.com/posts/victor-ezenwa-10b01a284_nightshift-aiagents-sonarqube-ugcPost-7541120096862097408-bNaD/
