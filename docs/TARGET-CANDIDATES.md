# Target repo candidates

Researched 2026-12-19 via the public GitHub API (read-only; nothing forked)
plus shallow clones in /tmp to time test suites. Criteria from the brief:
small, well-tested Python library, MIT/BSD/Apache, 12–20 open issues
labelled `bug`, pytest suite under 60 s. A first batch of 24 well-known
libraries was screened; most label almost nothing `bug` (click, marshmallow,
tenacity, urllib3, pyyaml and others had 0), so label discipline matters as
much as size.

| Repo | Open `bug` issues | Licence | Stars | Size | Test suite (measured) | Notes |
|---|---|---|---|---|---|---|
| [arrow-py/arrow](https://github.com/arrow-py/arrow) | 36 | Apache-2.0 | 9,050 | 1.2 MB clone | 1,889 passed, 1 skipped, 14 errors in 3.84 s (errors are parser-cache fixture issues in a bare venv; needs pytz/simplejson/freezegun) | Date/time library; recent runtime bugs (humanize granularity, timezone parsing, tzinfo=None). Queue larger than brief's 12–20, but Scout caps at 15/night and surplus fills the 6-hour run. |
| [python-attrs/attrs](https://github.com/python-attrs/attrs) | 15 | MIT | 5,896 | 3.7 MB clone | 1,417 passed, 11 skipped, 3 failed in 14.27 s (3 packaging/version failures from editable install) | Exactly in the 12–20 band, zero runtime dependencies. But many bug issues are typing/mypy issues, which are hard to prove with a failing runtime pytest. |
| [python-babel/babel](https://github.com/python-babel/babel) | 21 | BSD-3-Clause | 1,474 | 2.4 MB clone | Suite does not collect from a bare clone: `UnknownLocaleError` because locale data must be generated from CLDR (`scripts/import_cldr.py`) | i18n library, good bug count, but the data-generation step is friction for the crew's worktrees and for Sonar coverage on the fork. |

## Recommendation

**arrow-py/arrow as primary.** Its bug queue is recent and runtime-shaped
(humanize, parsing, timezone handling), which suits the
failing-test-then-fix loop; the suite runs in under 4 seconds, so the crew
can afford full-suite verification on every attempt; Apache-2.0 allows
forking. The 36-issue queue is an asset for filling 6+ unattended hours,
with Scout ranking and capping at 15 per night.

attrs is the fallback if a smaller queue is preferred, accepting that
typing-shaped issues will mostly land in "couldn't reproduce / needs a
human". Babel is third due to the CLDR data step.

Forking, mirroring issues, and any upstream contact all wait for user
approval. The crew only ever writes to the fork.
