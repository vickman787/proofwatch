# Morning Report (sample demo data — not a real run)

> Every issue number, branch, PR link (`example.invalid`) and log line below is
> sample data shipped with the repo for demos and screenshots. No shift ran and
> no maintainer was contacted.

2 bugs proven and fixed, 1 bug needs a human, 1 bug not reproducible, and 1 bug still in progress

| Metric | Count |
| --- | ---: |
| Examined | 5 |
| Proven and fixed | 2 |
| Needs a human | 1 |
| Not reproducible | 1 |
| In progress | 1 |

## Ready to merge

### #101 [sample] Cart total drops the last line item at 12+ rows
PR: https://example.invalid/pull/12
PR #12
Test path: tests/sample/issue-101.test.ts
Gate status: OK
- [x] Test failed before the fix
- [x] Passes after fix
- [x] Gate status recorded
Diff: 2 files changed, 14 insertions, 3 deletions

### #102 [sample] Export CSV omits the header after a project rename
PR: https://example.invalid/pull/13
PR #13
Test path: tests/sample/issue-102.test.ts
Gate status: OK
- [x] Test failed before the fix
- [x] Passes after fix
- [x] Gate status recorded
Diff: 1 files changed, 9 insertions, 4 deletions

## Needs a human

### #103 [sample] Public report response needs a new field for downstream clients
Reason: api_change: sample — would change public API
> Sample draft for a maintainer:
>
> The failing reproduction for #103 needs a new required field (`gateSummary`) on the public `/v1/report` response. That changes the public API, so we stopped before opening a PR.
>
> Question: should we ship it as an additive field in a minor release, or hold it for the next major release behind a version flag?
>
> — Proofwatch (sample data; no maintainer was pinged)

## Not reproducible

### #104 [sample] Intermittent timeout when replaying a webhook payload
> Sample draft for a maintainer:
>
> We could not reproduce #104 against the fork at its current head: the sample webhook replay passed 20 consecutive runs with no timeout.
>
> Could you share the request payload and the timestamp of one failing replay, so we can pin the race?
>
> — Proofwatch (sample data; no maintainer was pinged)

## Still in progress

### #105 [sample] Scheduler skips the second issue of a night queue
State: fix_writing
Checkpoint: 7

## Spend

not recorded (sample data — no shift file is shipped with the demo)

## Timeline

```
21:03:12 proofwatch · shift_start
21:04:11 proofwatch · #101 · issue_queued (cp 0)
21:04:41 omega · #101 · triaged (cp 1)
21:10:05 tests · #101 · repro_verified_failing (cp 4)
21:19:30 github · #101 · pull_request_opened (cp 12)
21:20:38 proofwatch · worker_stopped
21:22:05 proofwatch · shift_resume
21:23:10 omega · #102 · triaged (cp 1)
21:36:33 sonar · #102 · gate_passed (cp 10)
21:39:02 proofwatch · #103 · needs_human (cp 8)
21:40:38 omega · #104 · not_reproducible (cp 5)
21:45:26 tests · #105 · repro_verified_failing (cp 5)
21:52:31 tirion · #105 · fix_attempt (cp 7)
```
