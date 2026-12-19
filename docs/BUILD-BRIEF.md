# Proofwatch: Build Brief

> **Turns bug reports into proof.** An overnight crew of AI agents that takes open bug issues, proves each one with a failing test, fixes it through Tirion, and lets nothing through until the SonarQube quality gate passes. By morning you get a report where every fix carries its own evidence.

**For the AI agent building this:** this file plus the `design/` folder is everything you need. Read it all once before writing code. If anything here turns out to be wrong when you check the real tools (a command, a flag, an API), trust the real tool, note the difference in `docs/DECISIONS.md`, and tell the human. Don't guess.

- Team: **Verdikt Labs**
- Hackathon: **WeMakeDevs Night Shift** — https://www.wemakedevs.org/hackathons/nightshift
- **Hard deadline: Wed Dec 23, 2026, 11:59 PM IST = 18:29 UTC = 7:29 PM Lagos (WAT).** Aim to submit by Dec 23 at 3 PM Lagos.

---

## 0. Rules that decide whether this can win (read first)

These come from the hackathon page. Breaking any one of them disqualifies the entry or caps the score.

| Rule | What it means for the build |
|---|---|
| **Build with Tirion** (Sonar's coding agent) **and run agents on Omega** (Future AGI's framework). Projects that use only one tool can't win. | Omega runs the crew. Tirion writes **every code change**, both Proofwatch's own code and the fixes in the target repo. |
| Other AI tools are allowed **only if Tirion is the main one**, and they **must be listed in the README**. | If you (the agent reading this) are not Tirion, drive Tirion with `tirion --prompt …` to write the code, and keep a log of those sessions in `docs/TIRION_LOG.md`. List yourself in the README's "AI tools used" section. |
| The repo must be **public and started during the hackathon** (from Dec 17). | Make a new public repo. Don't copy old code. |
| **SonarQube Cloud quality gate must pass on `main`** of the Proofwatch repo. | Set up SonarQube Cloud in the first hour. Keep the gate green on every merge (this needs tests and coverage for Proofwatch's own code). |
| Agents run **unattended for at least 6 hours**, with a **timestamped log**. Answering an agent's question counts as touching it. | Nothing may ever prompt a human. Tirion runs with `--prompt-permission-mode fail-on-ask`. The log is JSONL with ISO timestamps. |
| **Pull-the-plug test:** stop the program mid-job, restart it, and it resumes from the last saved step without redoing finished work. | Every step is saved before and after. Restarting skips finished steps and logs that it skipped them. Finalists get this test **live from the judges**. |
| Use a **real repo you're allowed to use** (a fork of an open-source project is fine). Your own time and machine only, with no employer code. | The target repo is a fork of a small open-source library (section 4). |

**Scoring (100 points):**
- 25: use of Tirion and SonarQube
- 25: use of Omega (clear agent roles, resumable progress, a readable long run)
- **20: how well the two tools work together** (this breaks ties)
- 20: whether a real team would leave it running
- 10: the demo video

The page's top integration level is: agents hand **every** change to Tirion, and nothing merges until SonarQube passes it. That's the design below.

**Prizes:**
- Best use of both tools: $1,500
- Best use of Tirion: $1,000
- Best use of Omega: $1,000
- Bonus, **Best Morning Report**: AirPods for each team member
- Bonus, best social post: a keyboard
- Prize draw: star Omega on GitHub before close

---

## 1. What Proofwatch does

Each night, one **shift**:

1. **Scout** (Omega agent) reads open issues labelled `bug` in the target repo, drops anything that isn't a reproducible bug (feature requests, questions, issues with no details), ranks the rest, and puts them in a queue.
2. **Reproducer** (Omega agent, code written by Tirion) asks Tirion for **a test that fails because of this bug**. Proofwatch runs it and **checks that it really fails**, for the right reason, on unchanged code. If after 2 tries the test doesn't fail, the issue becomes "couldn't reproduce" and Proofwatch drafts a question for the reporter.
3. **Fixer** (Omega agent, code written by Tirion) asks Tirion for **the smallest fix**. Proofwatch runs the new test (it must turn **green**) and the full test suite (nothing else may break). Tirion gets **at most 3 tries**, then the issue goes to "Needs a human".
4. **Gatekeeper** (Omega agent) pushes the branch, opens a **draft PR on the fork**, waits for the **SonarQube Cloud analysis of that PR**, and reads the quality gate result. Gate failed → it sends Sonar's findings back to the Fixer as a retry (counts toward the 3 tries). Gate passed → the issue is "Proven fix".
5. **Reporter** (Omega agent) writes the **Morning Report**: an HTML page (design 01) plus a Markdown copy posted as one issue on the fork.

**Hard rules the crew enforces:**
- No fix without a failing test first.
- Nothing counts as fixed until the same test is green **and** the Sonar gate has passed.
- Never push to `main`. Draft PRs only.
- Never change a public API alone. If the fix would change a public function's signature, mark the issue "Needs a human".
- Never post anything to the **upstream** project. All issues, comments and PRs happen on the fork only.

---

## 2. Designs (in `design/`)

| File | Screen | Must-haves |
|---|---|---|
| `00-logo-board.png` | Logo, colours | Use this logo. Colours: Deep Indigo `#0B0B1F`, Electric Purple `#7C3AED`, Soft Gray `#F5F6FA`. Tagline: "Turns bug reports into proof". |
| `app-icon.png` | App icon | Sidebar logo, favicon, GitHub avatar. |
| `01-morning-report.png` | **Morning report** (top priority: wins the bonus) | Headline with the night's window and "unattended" length. Four totals: reproduced, fixed and gate passed, needs you, survived a crash. "Ready to merge" cards showing *failed before → passes after → Sonar gate passed → diff size*, with a "See proof" link. A "Needs a human" panel with the reason for each item. A dark "The night, step by step" timeline that includes the crash and the resume. |
| `02-night-shift-live.png` | Live shift | "Live · running unattended". Time elapsed, last checkpoint time, "nobody has touched it". Five crew cards (role, tool, state, current task). Queue rows with a 4-segment progress bar (Reproduce, Fix, Gate, PR). A live run-log panel. A spend-cap bar. A **"Pull the plug (test)"** button. |
| `03-proof-detail.png` | One issue's proof | A 5-step proof chain. The failing test's code. Before/after run output (red vs green). Tirion's diff. The Sonar gate table. The saved-steps list. |
| `04-start-a-shift.png` | Shift setup | Repo, issue label, most bugs per night, SonarQube project. Crew-rule toggles. Start time, report-by time, spend cap. A pre-flight checklist. |

**Style:**
- Fonts: **Manrope** for the UI (600–800 for headings) and **JetBrains Mono** for logs, code and IDs.
- Dark-indigo sidebar on a light grey main area.
- Status colours: pass `#15803D`, fail `#B91C1C`, warn `#B45309`, purple for "in progress".
- No emoji in the UI.
- Pages must work on a phone (the sidebar stacks on top).

All data in the designs is **sample data**. The real UI shows real data from the shift's state files.

---

## 3. Tools: exact setup

### Omega (agent runtime)
- Needs Node.js **≥ 22.18**. `npm install @future-agi/omega-core @future-agi/omega-sdk @future-agi/omega-memory`. The optional CLI is `npm i -g @future-agi/omega`.
- **Don't install anything from the `@omega/*` npm scope.** It belongs to an unrelated third party.
- Models use `vendor:model` strings. Keys come from env vars (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, …). `OMEGA_MODEL` sets the default.
- Crew: `createOmega({ providers, agents: [agent({ id, name, instructions, model })] })`, then `defineCrew({ app, tasks: [{ id, agent, description, expectedOutput, context }] })` and `crew.kickoff({...})`.
- **Durable runs** (this is what passes the pull-the-plug test):
  ```ts
  const controller = new DurableRunController({ runtime: app.runtime, store: new FileDurableRunStore(".omega/runs.json") });
  await controller.submit(agentForIssue, { input });           // persists the goal
  await new DurableRunWorker({ controller, workerId: "night-1" }).run(); // claims & runs; resumes after restart
  ```
  Omega's file store checkpoints every step to disk and recovers automatically when the worker restarts.
- Spend budgets, schedules and `tool()` aren't shown in the README. Read `docs/public-docs/production/cost-and-budgets.md` and the tools docs in the Omega repo before using them.
- Telemetry: set `DO_NOT_TRACK=1` or `OMEGA_TELEMETRY=0` on the demo machine if you want it off.
- **Check every name above against the installed package's types before coding.** Omega is new (v1.x).

### Tirion (coding agent: writes every change)
- Install (macOS/Linux): `curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`. Repo: https://github.com/tirioncode/tirion
- Headless use from code. This is how Proofwatch calls it:
  ```bash
  tirion --prompt "<task>" --prompt-permission-mode fail-on-ask --format result-json --timeout 900
  ```
  - `--prompt` runs one prompt without the interface and exits with a code you can check.
  - `fail-on-ask` refuses anything that needs approval, so nothing ever waits for a human.
  - `--format result-json` prints one JSON object at the end.
  - Run it **with the working directory set to the issue's own git worktree**.
- Models: 33 providers (OpenAI, Anthropic, Gemini, OpenRouter, Groq, Ollama…), set with `/config`. Set this up once by hand before the long run.
- **SonarQube inside Tirion:** connect the project through Sonar Vortex, then `/config vortex`. Tirion then gets coding guidelines before it writes and analyses its own changes. Turn this on if your Sonar plan allows it. It's extra points for "use of Tirion and SonarQube". If it isn't available, the PR gate (below) still does the job.
- Check the flags with `tirion --help` on the installed version.

### SonarQube Cloud (the gate)
- Two SonarQube Cloud projects (free for public repos):
  1. **Proofwatch's own repo.** Its gate must pass on `main` (a submission requirement).
  2. **The target fork.** Its gate judges every fix the crew makes.
- On both repos, a GitHub Action runs on `push` to `main` and on `pull_request`, using `SonarSource/sonarqube-scan-action` with a `SONAR_TOKEN` secret and a `sonar-project.properties` file (`sonar.projectKey`, `sonar.organization`, sources, tests, coverage report path).
- Gatekeeper reads the result through the Web API: `GET https://sonarcloud.io/api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`, with header `Authorization: Bearer <token>`. It polls every 30 s with a 15 min limit. `status: "OK"` means passed.
  - Also read `GET /api/issues/search?componentKeys=<key>&pullRequest=<n>&resolved=false` so a failed gate can send Sonar's findings back to Tirion.
  - Check both endpoints against the current SonarQube Cloud Web API docs.
- **Coverage:** the default gate ("Sonar way") checks coverage on new code. So both Proofwatch's code and the fixes need tests, and the CI must upload a coverage report (`pytest --cov` → `coverage.xml` for Python, `lcov` for TypeScript).

---

## 4. Target repo (where the crew works)

- Pick a **small, well-tested open-source Python library** with **12–20 open issues labelled bug** and a fast test suite (under 60 s). Python plus pytest keeps the "write a failing test" step simple.
  - Good candidates are small HTTP, date, parsing or validation helpers.
  - Check the licence allows forking. MIT, BSD or Apache are fine.
- Fork it to `verdiktlabs/<name>` (or your GitHub account).
- Issues live upstream, but the crew must not touch upstream. Run `scripts/mirror-issues.ts` once: it copies the chosen upstream bug issues into the fork's Issues, with a link back to the original. The crew only reads and writes the **fork**.
- **You need enough work for over 6 hours.** About 15 issues × (2 repro tries + up to 3 fix tries + Sonar waits) usually fills it. If the queue empties early, the shift runs its **second chore** until report time:
  - **Regression re-check:** every 45 min, re-run every proven test against the latest branch of each open PR, and record any that broke.
  - This keeps the run real and readable, not padded with idle "heartbeat" lines.

---

## 5. Architecture

```
proofwatch/
├─ src/
│  ├─ index.ts            # CLI: `proofwatch shift start|resume|status|report|plug-test`
│  ├─ config.ts           # loads proofwatch.config.json (+ zod validation)
│  ├─ crew/
│  │  ├─ omega.ts         # createOmega, agents, DurableRunController/Worker
│  │  ├─ scout.ts         # pick + rank issues
│  │  ├─ reproducer.ts    # Tirion → failing test → verify it fails
│  │  ├─ fixer.ts         # Tirion → smallest fix → verify green + full suite
│  │  ├─ gatekeeper.ts    # push, draft PR, poll Sonar gate, feed findings back
│  │  └─ reporter.ts      # Morning Report (HTML + Markdown)
│  ├─ tools/
│  │  ├─ tirion.ts        # spawn tirion headless; parse result-json; timeouts
│  │  ├─ git.ts           # worktree per issue, branch, commit, push
│  │  ├─ github.ts        # issues, draft PRs, comments (fork only — guard!)
│  │  ├─ sonar.ts         # quality gate + issues API
│  │  └─ tests.ts         # run one test / full suite; parse pass/fail
│  ├─ ledger/
│  │  ├─ ledger.ts        # per-issue state machine, saved atomically
│  │  └─ log.ts           # JSONL run log + pretty console
│  └─ web/                # dashboard (screens 01–04), reads ledger + log
├─ tests/                 # Proofwatch's own unit tests (coverage for the gate)
├─ scripts/plug-test.sh   # kill -9 mid-step, restart, show skipped steps
├─ scripts/mirror-issues.ts
├─ proofwatch.config.json
├─ docs/ (DECISIONS.md, TIRION_LOG.md, RUN-<date>.md)
├─ sonar-project.properties
└─ .github/workflows/ci.yml   # tests + coverage + SonarQube scan
```

Stack: TypeScript on Node 22, `zod`, `execa` (subprocesses), `@octokit/rest`, and `vitest` with coverage. For the web UI, use a small Vite plus React static app, or plain server-rendered HTML from the same Node process. Keep it simple: it only reads JSON.

### 5.1 The per-issue state machine (the core of "resumable")

```
queued → triaged → repro_writing → repro_verified_failing → fix_writing
      → fix_verified_green → gate_pending → gate_passed → pr_ready  ✅
Side exits: not_reproducible ↩ (question drafted) · needs_human (api_change | tries_exhausted | gate_failed_3x | suite_broken)
```

- The ledger lives in `.proofwatch/ledger/<issue>.json`. Write it **atomically**: write `*.tmp`, `fsync`, then `rename`. One step = one checkpoint, with a running checkpoint number (`cp 27`).
- **Before** a step starts, record `{step, startedAt, attempt}`. **After** it succeeds, record the outputs (test path, failing output, diff hash, PR number, gate status) and move to the next state.
- **Idempotency:** every step must be safe to re-run after a crash.
  - The worktree is recreated from the saved branch.
  - A PR that already exists is found by branch name, not opened twice.
  - Tirion is re-asked only if its result wasn't saved.
  - A Sonar poll just polls again.
- On start, `resume` reads every ledger. Finished issues are logged as `skip #412 · already done`. In-flight ones restart at their last saved step. This must match Omega's durable-run recovery. Omega owns the agent run, and the ledger owns the domain state. Log both.
- `shift.json` holds the shift's start time, end time, spend so far, crash count and resume times. "Survived a crash: 1× · 0 steps redone" in the report comes from here, with real numbers.

### 5.2 How the tools connect (the "work together" 20 points)
- **The agents never edit code.** Every change to code (a test or a fix) is a `tirion --prompt` call in the issue's worktree. Prompts include the issue text, the repo's test conventions, and, on retries, the failing output or **Sonar's findings**.
- **The SonarQube result decides.** Only `gate_passed` plus green tests can reach `pr_ready`. A failed gate turns Sonar's issue list into the next Tirion prompt.
- Every log line says which tool acted: `omega`, `tirion`, `sonar`, `tests`, `git`, `github`.

### 5.3 Run log (the 6-hour evidence)
- `logs/run-<shiftId>.jsonl`, one JSON object per line: `{ "ts": "2026-12-21T23:02:11.482Z", "cp": 27, "actor": "tirion", "issue": 412, "event": "patch_applied", "detail": {...} }`.
- Also write `docs/RUN-<date>.md`, a readable summary for judges: start and end times, total unattended hours, every crash and resume, and per-issue outcomes. Commit it after the long run.
- Log a line at **every** step change, so the timeline is dense and readable.
- **No interactive input anywhere.** If any tool asks a question, that's a failure: log it and move the issue to `needs_human`. Never wait.

### 5.4 Safety and secrets
- Tokens (`GITHUB_TOKEN` with fork-only access, `SONAR_TOKEN`, model keys) go in `.env` only. `.env` is in `.gitignore`. Never log tokens.
- A **fork guard** in `github.ts` refuses any API call whose owner/repo isn't the configured fork.
- Use a **spend cap**: Omega budgets if available, otherwise count model spend in `shift.json` and stop at the cap. The shift then writes the report early and logs why.
- Run untrusted repo code (tests) in the worktree with a timeout. Never run tests from the Proofwatch repo's own folder.

---

## 6. Morning Report (bonus prize: make it beautiful and honest)

Build design `01` exactly, as `reports/<date>/index.html` (one self-contained file) and as a route in the dashboard. It must have:

- A headline: "Good morning. Your crew proved **N fixes** overnight." plus the window (for example `23:02 – 05:48 · 6h 46m unattended`).
- **Four totals from real data:**
  - reproduced X of Y
  - fixed and gate passed
  - needs you (with the reasons)
  - survived N crashes / 0 steps redone
- **Ready to merge:** one card per proven fix, with the badges ✕ failed before · ✓ passes after · Sonar gate passed · `+a −b · n tests`, and a link to its proof page (design 03) and its PR.
- **Needs a human:** each item's reason in plain words, for example "Fix changes a public API", "Gate failed 3 times: security hotspot", or "Couldn't reproduce: asked the reporter for Python version".
- **The night, step by step:** a short timeline taken from the log, including crash and resume lines.
- A footer with the links: run log, SonarQube project, Omega run id, and the Tirion version and model.

Also post the same report as Markdown in one issue on the fork, titled "Proofwatch morning report — <date>".

Never invent numbers. If a value is missing, show "—".

---

## 7. Dashboard (screens 02–04)

- **02 Live:** reads the ledger and the tail of the log every 3 s.
  - "Pull the plug (test)" calls `scripts/plug-test.sh`, which sends **SIGKILL** to the worker, waits 5 s and starts `proofwatch shift resume`.
  - Show it only when `PROOFWATCH_DEMO=1`.
- **03 Proof:** per issue, render the saved test code, the before and after output, Tirion's diff, the Sonar gate measures, and the saved-steps list.
- **04 Start a shift:** writes `proofwatch.config.json`. The CLI (`proofwatch shift start`) is the real way to start. "Dry run one bug now" runs one issue with a 30-minute limit.
- The dashboard is **read-only for the crew's work**. It can't approve, merge or answer anything, so the run stays unattended.

---

## 8. Build order (time-boxed to the deadline)

| When (Lagos) | Do | Done when |
|---|---|---|
| **Sat Dec 19, afternoon** | New public repo, Node/TS skeleton, CI with tests, coverage and the SonarQube scan; SonarQube Cloud set up for both repos; Tirion installed and configured; Omega installed; pick, fork and mirror the target repo | Gate green on Proofwatch `main`; `tirion --prompt "say ok" --format result-json` works from code |
| **Sat night – Sun Dec 20** | Ledger plus log; `tirion.ts`, `tests.ts`, `git.ts`; Reproducer and Fixer end to end on **one** issue, locally | One issue goes queued → fix_verified_green with a real failing → passing test |
| **Sun Dec 20** | Gatekeeper (draft PR, Sonar polling, findings → retry); Scout; Omega crew and durable worker; `resume` and `plug-test.sh` | A kill -9 mid-fix restarts and skips finished steps; one issue reaches `pr_ready` |
| **Mon Dec 21, day** | Reporter (HTML report as design 01); dashboard 02 and 03; second chore (regression re-check); a 1-hour rehearsal run | A rehearsal report renders with real numbers |
| **Mon Dec 21, ~22:30 → Tue 06:00** | **The official long run (7+ hours)**, on a VPS or always-on machine, with a `tmux`/`systemd` service, **nobody touching it**. Do one plug test during it (log it). | `docs/RUN-<date>.md` shows ≥ 6 h unattended plus a crash and resume |
| **Tue Dec 22** | Screen 04; README; polish the report; make sure the gate is green; record the video | Video ≤ 3 min uploaded |
| **Wed Dec 23, by 15:00** | Submit on the WeMakeDevs project page; social posts; star Omega; feedback form | Submitted, with all links opening while logged out |

If time runs short, cut screen 04 and the second chore first. Never cut the ledger, resume, the gate, or the report.

---

## 9. Proofwatch's own quality (25 points depend on this)

- Write unit tests for the ledger (atomic save, resume, idempotent steps), the Tirion JSON parsing, the Sonar polling (a mocked HTTP server), the fork guard, and report building. Aim for **≥ 80% coverage on new code** so "Sonar way" passes.
- Keep functions small, avoid duplication, and handle errors explicitly. Sonar flags these, and judges see the Sonar dashboard.
- Don't commit generated reports, `.omega/`, `.proofwatch/` or `logs/` to `main`. **Exception:** commit one finished `docs/RUN-<date>.md` and one sample report as evidence.
- After the long run, the Sonar dashboard for the Proofwatch repo should show **Passed** with no open bugs or vulnerabilities. Link it in the README.

---

## 10. README (judges read this first)

In this order:
1. Logo, the one-line pitch, and the badges: SonarQube quality gate badge and CI badge.
2. **A 3-minute video link.**
3. "What happened last night": a link to the long-run report and `docs/RUN-<date>.md`, with the real totals.
4. How it works: the five roles, a diagram of Omega → Tirion → tests → SonarQube → PR, and the hard rules.
5. **How it survives the pull-the-plug test:** the ledger plus Omega durable runs, and how to try it yourself (`npm run plug-test`).
6. How to run: prerequisites (Node 22.18+, Tirion, a SonarQube Cloud token, a GitHub token scoped to the fork, a model key), `.env.example`, `proofwatch shift start`.
7. **AI tools used:** Tirion (main; links to `docs/TIRION_LOG.md`), Omega (runtime), and any other AI used while building, with what each did.
8. Honest limits:
   - It only works on repos with a fast test suite.
   - Sonar data is checked per PR.
   - The crew never merges.
   - Model costs are paid by the user.
9. Links: SonarQube Cloud project, the target fork, the morning report issue.

---

## 11. Demo video (≤ 3 minutes, 10 points; must show 3 things)

1. **0:00–0:20:** the problem: "a backlog of bug reports nobody has time to prove."
2. **0:20–0:55, Tirion building:** a short clip of Tirion writing part of Proofwatch (from `TIRION_LOG.md`), then Tirion inside the run writing a failing test for an issue.
3. **0:55–1:40, the agents working:**
   - the live screen (02): crew cards and the queue moving
   - one issue going red → green
   - the Sonar gate turning to Passed
   - the draft PR
4. **1:40–2:15, pull the plug:** press "Pull the plug (test)", or run `kill -9` in a terminal next to it. The process dies, restarts, and the log shows `restored checkpoint 27 · skip #412 #427 · resume #431 at fix`.
5. **2:15–2:50, the morning report** (01) and one proof page (03).
6. **2:50–3:00:** "Proofwatch: checked and trustworthy by morning."

---

## 12. Submission checklist (from the hackathon page)

- [ ] Public GitHub repo with a README explaining what the agents do and how to run them
- [ ] SonarQube Cloud project link with a **passing quality gate** on `main`
- [ ] A run log showing **≥ 6 hours of unattended work**
- [ ] A demo video **≤ 3 min** showing Tirion building, the agents working, and the pull-the-plug test
- [ ] The Tirion and Omega feedback form
- [ ] Optional: X **and** LinkedIn posts tagging Sonar, Future AGI and WeMakeDevs, **posted before the close**
- [ ] Star `future-agi/omega` on GitHub (prize draw)
- [ ] Every team member registered on WeMakeDevs
- [ ] Submitted on the WeMakeDevs project page before **Dec 23, 7:29 PM Lagos**
