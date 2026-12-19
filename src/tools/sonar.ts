export type GateStatus = "OK" | "WARN" | "ERROR" | "NONE" | string;

export interface GateCondition {
  status: string;
  metricKey: string;
  comparator?: string;
  errorThreshold?: string;
  actualValue?: string;
}

export interface GateResult {
  status: GateStatus;
  conditions: GateCondition[];
}

export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  message: string;
  component: string;
  line?: number;
}

export class SonarHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`SonarQube HTTP error: ${status}`);
    this.name = 'SonarHttpError';
    this.status = status;
  }
}

export class SonarTimeoutError extends Error {
  readonly lastStatus: string;

  constructor(lastStatus: string) {
    super(`SonarQube quality gate timed out after last status: ${lastStatus}`);
    this.name = 'SonarTimeoutError';
    this.lastStatus = lastStatus;
  }
}

export type FetchFn = (
  url: string,
  init: { headers: Record<string, string> }
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

type RawResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function toHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function normalizeBaseUrl(baseUrl = 'https://sonarcloud.io'): string {
  let normalized = baseUrl;
  while (normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  return normalized;
}

function toGateCondition(value: unknown): GateCondition | null {
  if (!isRecord(value)) return null;
  return {
    status: asString(value.status),
    metricKey: asString(value.metricKey),
    comparator: typeof value.comparator === 'string' ? value.comparator : undefined,
    errorThreshold: typeof value.errorThreshold === 'string' ? value.errorThreshold : undefined,
    actualValue: typeof value.actualValue === 'string' ? value.actualValue : undefined
  };
}

export class SonarClient {
  private readonly token?: string;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;

  constructor(options: { token?: string; baseUrl?: string; fetchFn?: FetchFn; sleepFn?: (ms: number) => Promise<void>; nowFn?: () => number }) {
    this.token = options.token;
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.fetchFn = options.fetchFn ?? (async (url, init) => {
      const response = await fetch(url, init);
      return response as RawResponse;
    });
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nowFn = options.nowFn ?? Date.now;
  }

  async getGateStatus(projectKey: string, pullRequest: number): Promise<GateResult> {
    const url = `${this.baseUrl}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}&pullRequest=${encodeURIComponent(String(pullRequest))}`;
    const response = await this.fetchFn(url, { headers: toHeaders(this.token) });
    // Sonar answers 404 until the pull request analysis exists; treat that as "analysis pending".
    if (!response.ok) {
      if (response.status === 404) return { status: 'NONE', conditions: [] };
      throw new SonarHttpError(response.status);
    }
    const payload = await response.json();
    const projectStatus = isRecord(payload) ? payload.projectStatus : undefined;
    if (!isRecord(projectStatus)) return { status: 'NONE', conditions: [] };
    const status = asString(projectStatus.status, 'NONE') || 'NONE';
    const conditions = Array.isArray(projectStatus.conditions)
      ? projectStatus.conditions.map(toGateCondition).filter((value): value is GateCondition => Boolean(value))
      : [];
    return { status, conditions };
  }

  async getIssues(projectKey: string, pullRequest: number): Promise<SonarIssue[]> {
    const url = `${this.baseUrl}/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&pullRequest=${encodeURIComponent(String(pullRequest))}&resolved=false&ps=100`;
    const response = await this.fetchFn(url, { headers: toHeaders(this.token) });
    // Same as the gate: a missing pull request means no issues reported yet.
    if (!response.ok) {
      if (response.status === 404) return [];
      throw new SonarHttpError(response.status);
    }
    const payload = await response.json();
    const issues = isRecord(payload) && Array.isArray(payload.issues) ? payload.issues : [];
    return issues.map((issue): SonarIssue => {
      const record = isRecord(issue) ? issue : {};
      return {
        key: asString(record.key),
        rule: asString(record.rule),
        severity: asString(record.severity),
        message: asString(record.message),
        component: asString(record.component),
        line: asNumber(record.line)
      };
    });
  }

  async pollGate(options: { projectKey: string; pullRequest: number; intervalMs?: number; timeoutMs?: number }): Promise<GateResult> {
    const intervalMs = options.intervalMs ?? 30000;
    const timeoutMs = options.timeoutMs ?? 900000;
    const startedAt = this.nowFn();
    let lastStatus = 'NONE';
    for (;;) {
      // getGateStatus reports a not-yet-analysed pull request as NONE, so a 404 keeps the wait alive.
      const result = await this.getGateStatus(options.projectKey, options.pullRequest);
      lastStatus = result.status;
      if (lastStatus === 'OK' || lastStatus === 'WARN' || lastStatus === 'ERROR') return result;
      if (this.nowFn() - startedAt > timeoutMs) throw new SonarTimeoutError(lastStatus);
      if (timeoutMs <= 0) throw new SonarTimeoutError(lastStatus);
      await this.sleepFn(intervalMs);
    }
  }
}
