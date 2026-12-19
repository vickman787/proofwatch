import type { Server } from 'node:http';
import { createServer } from 'node:http';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { buildMorningReport } from '../crew/reporter.js';
import { listLedgers, type IssueLedger } from '../ledger/ledger.js';
import { RunLog, type LogEntry } from '../ledger/log.js';
import { renderMorningReportPage, renderNightShiftPage, renderProofDetailPage, type DashboardData } from './render.js';

export interface DashboardOptions {
  ledgerDir: string;
  logDir: string;
  demo?: boolean;
  demoDir?: string;
  spendCapUsd?: number;
  port?: number;
  host?: string;
  onPlugTest?: () => void;
}

async function readNewestRunLog(dir: string): Promise<LogEntry[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const runFiles = entries.filter((entry) => entry.isFile() && /^run-.*\.jsonl$/.test(entry.name)).map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
    if (runFiles.length === 0) return [];
    const newest = runFiles[runFiles.length - 1];
    return new RunLog(join(dir, newest)).readAll();
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export async function loadDashboardData(options: DashboardOptions): Promise<DashboardData> {
  const demoRoot = options.demo ? (options.demoDir ?? 'demo') : undefined;
  const ledgerDir = demoRoot ? join(demoRoot, 'ledger') : options.ledgerDir;
  const logDir = demoRoot ? join(demoRoot, 'logs') : options.logDir;
  const [ledgers, log] = await Promise.all([listLedgers(ledgerDir), readNewestRunLog(logDir)]);
  return {
    report: buildMorningReport(ledgers, log, { spendCapUsd: options.spendCapUsd }),
    ledgers,
    log,
    demo: options.demo ?? false,
    ...(options.spendCapUsd !== undefined ? { spendCapUsd: options.spendCapUsd } : {})
  };
}

function responseHeaders(contentType: string): Record<string, string> {
  return { 'content-type': contentType };
}

function send(res: import('node:http').ServerResponse, statusCode: number, body: string, contentType: string): void {
  res.writeHead(statusCode, responseHeaders(contentType));
  res.end(body);
}

function sendJson(res: import('node:http').ServerResponse, statusCode: number, body: unknown): void {
  send(res, statusCode, `${JSON.stringify(body)}\n`, 'application/json; charset=utf-8');
}

export function createDashboardServer(options: DashboardOptions): Server {
  return createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const data = await loadDashboardData(options);

      if (method === 'GET' && url.pathname === '/') {
        send(res, 200, renderMorningReportPage(data), 'text/html; charset=utf-8');
        return;
      }
      if (method === 'GET' && url.pathname === '/live') {
        send(res, 200, renderNightShiftPage(data), 'text/html; charset=utf-8');
        return;
      }
      if (method === 'GET' && url.pathname === '/api/report') {
        sendJson(res, 200, data.report);
        return;
      }
      if (method === 'GET' && /^\/issue\/\d+$/.test(url.pathname)) {
        const issueNumber = Number(url.pathname.split('/').pop());
        const html = renderProofDetailPage(data, issueNumber);
        if (html === null) {
          send(res, 404, '<!doctype html><html><body><h1>Not Found</h1></body></html>', 'text/html; charset=utf-8');
          return;
        }
        send(res, 200, html, 'text/html; charset=utf-8');
        return;
      }
      if (method === 'POST' && url.pathname === '/plug-test') {
        if (!options.demo) {
          send(res, 404, 'Not found', 'text/plain; charset=utf-8');
          return;
        }
        options.onPlugTest?.();
        send(res, 202, 'plug test triggered (demo)', 'text/plain; charset=utf-8');
        return;
      }
      send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    } catch (error: unknown) {
      send(res, 500, error instanceof Error ? error.message : 'Internal Server Error', 'text/plain; charset=utf-8');
    }
  });
}

export async function startDashboard(options: DashboardOptions): Promise<{ server: Server; url: string }> {
  const server = createDashboardServer(options);
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
  const address = server.address();
  const boundPort = address !== null && typeof address === 'object' ? address.port : port;
  return { server, url: `http://${host}:${boundPort}` };
}

export function dashboardOptionsFromEnv(env: NodeJS.ProcessEnv, base: Pick<DashboardOptions, 'ledgerDir' | 'logDir' | 'demoDir' | 'spendCapUsd' | 'port' | 'host' | 'onPlugTest'>): DashboardOptions {
  return { ...base, demo: env.PROOFWATCH_DEMO === '1' };
}
