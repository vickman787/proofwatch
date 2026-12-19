import type { MorningReport } from '../crew/reporter.js';
import type { IssueLedger } from '../ledger/ledger.js';
import { formatLogLine, type LogEntry } from '../ledger/log.js';

export interface DashboardData {
  report: MorningReport;
  ledgers: IssueLedger[];
  log: LogEntry[];
  demo: boolean;
  spendCapUsd?: number;
}

const PAGE_TITLE = 'Proofwatch';

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout(title: string, body: string, demo: boolean): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;700&display=swap" rel="stylesheet">
<style>
:root{--bg:#F5F6FA;--ink:#111827;--muted:#5B6472;--card:#fff;--line:#E5E7EB;--accent:#7C3AED;--indigo:#0B0B1F;--pass:#15803D;--fail:#B91C1C;--warn:#B45309;--shadow:0 12px 30px rgba(17,24,39,.08)}
*{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--ink);font-family:Manrope,system-ui,sans-serif;line-height:1.45} a{color:inherit} .wrap{max-width:960px;margin:0 auto;padding:0 16px 36px} .top{background:var(--indigo);color:#fff;padding:28px 0 22px} .brand{display:flex;justify-content:space-between;gap:16px;align-items:flex-start} .wordmark{font-size:14px;letter-spacing:.22em;text-transform:uppercase;font-weight:800} .nav{display:flex;gap:16px;flex-wrap:wrap;font-size:14px} .nav a{color:#D8DDF0;text-decoration:none} .banner{background:#FFF7D6;border:1px solid #F1D58A;color:#6B4F00;padding:10px 14px;border-radius:14px;margin:16px 0 0} h1{margin:16px 0 8px;font-size:clamp(28px,4vw,42px);line-height:1.05} .sub{color:#CDD3EA;max-width:70ch} .grid{display:grid;gap:14px} .stats{grid-template-columns:repeat(4,minmax(0,1fr));margin-top:18px} .cards{grid-template-columns:repeat(auto-fit,minmax(250px,1fr));margin-top:16px} .panel{background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);padding:16px} .stat{background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.15);border-radius:16px;padding:14px;color:#fff} .stat .k{display:block;color:#CAD0EA;font-size:13px}.stat .v{display:block;font-size:26px;font-weight:800;margin-top:8px} .section{margin-top:18px} .section h2{margin:0 0 10px;font-size:20px} .muted{color:var(--muted)} .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center} .pill{display:inline-flex;align-items:center;border-radius:999px;padding:5px 10px;font-size:12px;font-weight:700;border:1px solid transparent} .pill.pass{background:#E7F6EC;color:var(--pass);border-color:#BFE4CB} .pill.fail{background:#FCE8E8;color:var(--fail);border-color:#F4B5B5} .pill.warn{background:#FEF1E5;color:var(--warn);border-color:#F8D0A8} .pill.neutral{background:#EEF2FF;color:#4338CA;border-color:#C7D2FE} .meta{font-size:13px;color:var(--muted)} .list{display:grid;gap:10px} .item{padding:12px;border:1px solid var(--line);border-radius:14px;background:#fff} .small{font-size:13px}.mono{font-family:'JetBrains Mono',ui-monospace,monospace} pre,code{font-family:'JetBrains Mono',ui-monospace,monospace} pre{margin:10px 0 0;white-space:pre-wrap;word-break:break-word;background:#0F172A;color:#E5E7EB;padding:12px;border-radius:12px;overflow:auto} table{width:100%;border-collapse:collapse} th,td{padding:10px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;font-size:14px} .timeline{background:#111827;color:#E5E7EB} .timeline h2,.timeline .muted{color:#E5E7EB} .timeline pre{background:transparent;padding:0;margin:0;white-space:pre-wrap} .bar{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;height:12px;border-radius:999px;overflow:hidden;background:#E5E7EB} .bar span{display:block;height:100%} .b1{background:#7C3AED}.b2{background:#15803D}.b3{background:#B45309}.b4{background:#0B0B1F}.stack{display:grid;gap:12px} .footer{padding:12px 0 0;color:var(--muted);font-size:13px} .headband{margin-top:-4px} .headline{color:#fff;font-size:18px;max-width:72ch;margin:0} .badge{font-size:11px;padding:3px 8px;border-radius:999px;background:#EEF2FF;color:#4338CA;font-weight:800} .spend{display:grid;gap:8px} .meter{height:12px;background:#E5E7EB;border-radius:999px;overflow:hidden} .meter > div{height:100%;background:linear-gradient(90deg,var(--accent),#A855F7)} @media (max-width:720px){.stats{grid-template-columns:repeat(2,minmax(0,1fr))} .brand{flex-direction:column} }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function navLinks(): string {
  return `<nav class="nav" aria-label="Primary"><a href="/">Morning Report</a><a href="/live">Night Shift</a></nav>`;
}

function banner(demo: boolean): string {
  return demo ? `<div class="banner">Demo data — sample shift, not a real run</div>` : '';
}

function issueLink(issueNumber: number): string {
  return `<a href="/issue/${issueNumber}">#${issueNumber}</a>`;
}

function lineOrNone(value: string | undefined | null): string {
  return value ? escapeHtml(value) : 'Not recorded';
}

function evidenceBadge(label: string, kind: 'pass' | 'fail' | 'warn' | 'neutral'): string {
  return `<span class="pill ${kind}">${escapeHtml(label)}</span>`;
}

function statePill(state: string): string {
  const cls = state === 'pr_ready' || state === 'gate_passed' ? 'pass' : state === 'needs_human' || state === 'not_reproducible' ? 'warn' : 'neutral';
  return `<span class="pill ${cls}">${escapeHtml(state)}</span>`;
}

function hasInProgress(ledgers: IssueLedger[], states: IssueLedger['state'][]): boolean {
  return ledgers.some((ledger) => states.includes(ledger.state));
}

function crewStatus(name: string, active: boolean, done: boolean): string {
  const status = active ? 'active' : done ? 'done' : 'idle';
  return `<div class="meta">${escapeHtml(name)} — ${status} (derived)</div>`;
}

function renderMorningStats(report: MorningReport): string {
  const cards: Array<[string, number]> = [
    ['Examined', report.totals.examined],
    ['Proven & fixed', report.totals.provenAndFixed],
    ['Needs a human', report.totals.needsHuman],
    ['Not reproducible', report.totals.notReproducible]
  ];
  return `<section class="grid stats">${cards.map(([label, value]) => `<div class="stat"><span class="k">${escapeHtml(label)}</span><span class="v">${value}</span></div>`).join('')}</section>`;
}

export function renderMorningReportPage(data: DashboardData): string {
  const report = data.report;
  const ready = report.readyToMerge.length > 0 ? report.readyToMerge : [];
  const needsHuman = report.needsHuman.length > 0 ? report.needsHuman : [];
  const notRepro = report.notReproducible.length > 0 ? report.notReproducible : [];
  const timeline = report.timeline.length > 0 ? report.timeline : ['No issues examined yet'];
  const spendLine = report.spend.spentUsd !== null && report.spend.capUsd !== null ? `$${report.spend.spentUsd.toFixed(2)} of $${report.spend.capUsd.toFixed(2)} cap` : 'Not recorded';
  const body = `<header class="top"><div class="wrap"><div class="brand"><div><div class="wordmark">Proofwatch</div><h1>Morning Report</h1><p class="headline">${escapeHtml(report.headline)}</p></div>${navLinks()}</div>${banner(data.demo)}${renderMorningStats(report)}</div></header><main class="wrap">${[
    `<section class="section"><div class="panel"><div class="row" style="justify-content:space-between"><h2>Ready to merge</h2><span class="badge">${ready.length}</span></div><div class="list">${ready.length > 0 ? ready.map((item) => `<article class="item"><div class="row" style="justify-content:space-between"><strong>${issueLink(item.issueNumber)} ${escapeHtml(item.title)}</strong>${item.prUrl ? `<a href="${escapeHtml(item.prUrl)}">PR #${item.prNumber ?? ''}</a>` : '<span class="muted">No PR</span>'}</div><div class="row">${evidenceBadge('Failed before fix', item.evidence.includes('failed before fix') ? 'fail' : 'neutral')}${evidenceBadge('Passes after fix', item.evidence.includes('passes after fix') ? 'pass' : 'neutral')}${evidenceBadge(`Sonar gate: ${item.gateStatus ?? 'Not recorded'}`, item.gateStatus ? 'warn' : 'neutral')}${evidenceBadge(`diff +${item.diff.insertions ?? 0} -${item.diff.deletions ?? 0} ${item.diff.filesChanged ?? 0} files`, 'neutral')}</div></article>`).join('') : '<div class="muted">No issues examined yet</div>'}</div></div></section>`,
    `<section class="section"><div class="panel"><h2>Needs a human</h2><div class="list">${needsHuman.length > 0 ? needsHuman.map((item) => `<article class="item"><div class="row" style="justify-content:space-between"><strong>${issueLink(item.issueNumber)} ${escapeHtml(item.title)}</strong><span class="pill warn">Needs human</span></div><div class="small">${escapeHtml(item.reason)}</div>${item.questionDraft ? `<pre>${escapeHtml(item.questionDraft)}</pre>` : '<div class="meta">Not recorded</div>'}</article>`).join('') : '<div class="muted">No issues examined yet</div>'}</div></div></section>`,
    `<section class="section"><div class="panel"><h2>Not reproducible</h2><div class="list">${notRepro.length > 0 ? notRepro.map((item) => `<article class="item"><div class="row" style="justify-content:space-between"><strong>${issueLink(item.issueNumber)} ${escapeHtml(item.title)}</strong><span class="pill warn">Not reproducible</span></div>${item.questionDraft ? `<pre>${escapeHtml(item.questionDraft)}</pre>` : '<div class="meta">Not recorded</div>'}</article>`).join('') : '<div class="muted">No issues examined yet</div>'}</div></div></section>`,
    `<section class="section"><div class="panel timeline"><h2>Timeline</h2><div class="muted">Latest activity</div><pre>${timeline.map((line) => escapeHtml(line)).join('\n')}</pre></div></section>`,
    `<section class="section"><div class="panel"><div class="spend"><h2>Spend</h2><div class="meta">${escapeHtml(spendLine)}</div><div class="meter"><div style="width:${report.spend.capUsd && report.spend.spentUsd !== null ? Math.min(100, Math.max(0, (report.spend.spentUsd / report.spend.capUsd) * 100)) : 0}%"></div></div></div></div></section>`
  ].join('')}</main>`;
  return layout(`${PAGE_TITLE} — Morning Report`, body, data.demo);
}

function crewCard(name: string, role: string, status: string, detail: string): string {
  return `<article class="item"><div class="row" style="justify-content:space-between"><strong>${escapeHtml(name)}</strong><span class="pill neutral">${escapeHtml(role)}</span></div><div class="meta">${escapeHtml(status)}</div><div class="small">${escapeHtml(detail)}</div></article>`;
}

function renderProgress(state: string): string {
  const map: Record<string, [number, number, number, number]> = {
    queued: [0, 0, 0, 0],
    triaged: [1, 0, 0, 0],
    repro_writing: [1, 0, 0, 0],
    repro_verified_failing: [1, 1, 0, 0],
    fix_writing: [1, 1, 0, 0],
    fix_verified_green: [1, 1, 0, 0],
    gate_pending: [1, 1, 1, 0],
    gate_passed: [1, 1, 1, 0],
    pr_ready: [1, 1, 1, 1],
    not_reproducible: [1, 0, 0, 0],
    needs_human: [0, 0, 0, 0]
  };
  const segs = map[state] ?? [0, 0, 0, 0];
  return `<div class="bar">${segs.map((on, i) => `<span class="b${i + 1}" style="opacity:${on ? 1 : .15}"></span>`).join('')}</div>`;
}

export function renderNightShiftPage(data: DashboardData): string {
  const active = hasInProgress(data.ledgers, ['repro_writing', 'fix_writing', 'fix_verified_green', 'gate_pending']);
  const done = data.ledgers.length > 0 && data.ledgers.every((ledger) => ['pr_ready', 'not_reproducible', 'needs_human'].includes(ledger.state));
  const capText = data.spendCapUsd !== undefined && data.report.spend.spentUsd !== null ? `$${data.report.spend.spentUsd.toFixed(2)} of $${data.spendCapUsd.toFixed(2)} cap` : 'Not recorded';
  const capPct = data.spendCapUsd && data.report.spend.spentUsd !== null ? Math.min(100, Math.max(0, (data.report.spend.spentUsd / data.spendCapUsd) * 100)) : 0;
  const body = `<header class="top"><div class="wrap"><div class="brand"><div><div class="wordmark">Proofwatch</div><h1>Night Shift</h1><p class="headline">Crew status and queue view</p></div>${navLinks()}</div>${banner(data.demo)}</div></header><main class="wrap"><section class="section grid cards">${crewCard('Scout', 'triage', active ? 'active (derived)' : done ? 'done (derived)' : 'idle (derived)', 'Finds the next issue to investigate.')}${crewCard('Reproducer', 'repro', active ? 'active (derived)' : done ? 'done (derived)' : 'idle (derived)', 'Writes and verifies a failing reproduction.')}${crewCard('Fixer', 'fix', active ? 'active (derived)' : done ? 'done (derived)' : 'idle (derived)', 'Works the patch and rechecks the bug.')}${crewCard('Gatekeeper', 'gate', active ? 'active (derived)' : done ? 'done (derived)' : 'idle (derived)', 'Confirms gates before a PR is ready.')}${crewCard('Reporter', 'report', done ? 'done (derived)' : active ? 'active (derived)' : 'idle (derived)', 'Packages the run for humans.')}</section><section class="section"><div class="panel"><h2>Queue</h2><div class="list">${data.ledgers.length > 0 ? data.ledgers.map((ledger) => `<article class="item"><div class="row" style="justify-content:space-between"><strong>${issueLink(ledger.issueNumber)} ${escapeHtml(ledger.title)}</strong>${statePill(ledger.state)}</div><div class="small">Checkpoint ${ledger.checkpoint}</div>${renderProgress(ledger.state)}</article>`).join('') : '<div class="muted">No issues examined yet</div>'}</div></div></section><section class="section"><div class="panel timeline"><h2>Run log</h2><pre>${(data.log.slice(-30).length > 0 ? data.log.slice(-30) : []).map((entry) => escapeHtml(formatLogLine(entry))).join('\n') || 'No issues examined yet'}</pre></div></section><section class="section"><div class="panel"><h2>Spend cap</h2><div class="meta">${escapeHtml(capText)}</div><div class="meter"><div style="width:${capPct}%"></div></div></div></section>${data.demo ? `<section class="section"><form method="post" action="/plug-test"><button type="submit" class="pill fail" style="border:none;cursor:pointer;padding:10px 14px;font:inherit">Pull the plug (test)</button></form></section>` : ''}</main>`;
  return layout(`${PAGE_TITLE} — Night Shift`, body, data.demo);
}

function maybe(value: string | undefined | null): string {
  return value ? escapeHtml(value) : 'Not recorded';
}

export function renderProofDetailPage(data: DashboardData, issueNumber: number): string | null {
  const ledger = data.ledgers.find((item) => item.issueNumber === issueNumber);
  if (!ledger) return null;
  const historyRows = ledger.history.length > 0 ? ledger.history.map((step) => `<tr><td>${step.checkpoint}</td><td>${escapeHtml(step.step)}</td><td>${escapeHtml(step.state)}</td><td>${escapeHtml(step.startedAt)}</td><td>${escapeHtml(step.finishedAt ?? '') || 'Not recorded'}</td><td>${step.attempt}</td></tr>`).join('') : '<tr><td colspan="6">Not recorded</td></tr>';
  const body = `<header class="top"><div class="wrap"><div class="brand"><div><div class="wordmark">Proofwatch</div><h1>Issue ${issueNumber}</h1><p class="headline">${escapeHtml(ledger.title)}</p></div>${navLinks()}</div>${banner(data.demo)}</div></header><main class="wrap"><section class="section"><div class="panel"><div class="row" style="justify-content:space-between"><h2>State</h2>${statePill(ledger.state)}</div><div class="meta">Checkpoint ${ledger.checkpoint}</div><div class="row"><span class="pill neutral">${escapeHtml(ledger.state)}</span></div></div></section><section class="section"><div class="panel"><h2>Evidence chain</h2><div class="list"><div class="item"><div class="small">Failing output</div><pre>${maybe(ledger.outputs.failingOutput)}</pre></div><div class="item"><div class="small">Passing output</div><pre>${maybe(ledger.outputs.passingOutput)}</pre></div><div class="item"><div class="small">Gate status</div><div>${maybe(ledger.outputs.gateStatus)}</div></div><div class="item"><div class="small">Diff stats</div><div>${ledger.outputs.filesChanged !== undefined || ledger.outputs.insertions !== undefined || ledger.outputs.deletions !== undefined ? escapeHtml(`files ${ledger.outputs.filesChanged ?? 0}, +${ledger.outputs.insertions ?? 0}, -${ledger.outputs.deletions ?? 0}`) : 'Not recorded'}</div></div><div class="item"><div class="small">Branch</div><div>${maybe(ledger.outputs.branch)}</div></div><div class="item"><div class="small">PR link</div><div>${ledger.outputs.prUrl ? `<a href="${escapeHtml(ledger.outputs.prUrl)}">${escapeHtml(ledger.outputs.prUrl)}</a>` : 'Not recorded'}</div></div><div class="item"><div class="small">Attempts</div><div>${escapeHtml(`repro ${ledger.attempts.repro}, fix ${ledger.attempts.fix}, gate ${ledger.attempts.gate}`)}</div></div><div class="item"><div class="small">Checkpoint</div><div>${ledger.checkpoint}</div></div></div></div></section><section class="section"><div class="panel"><h2>History steps</h2><table><thead><tr><th>Checkpoint</th><th>Step</th><th>State</th><th>Started</th><th>Finished</th><th>Attempt</th></tr></thead><tbody>${historyRows}</tbody></table></div></section></main>`;
  return layout(`${PAGE_TITLE} — Issue ${issueNumber}`, body, data.demo);
}
