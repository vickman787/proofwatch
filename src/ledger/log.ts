import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type LogActor = 'omega' | 'tirion' | 'sonar' | 'tests' | 'git' | 'github' | 'proofwatch';

export interface LogEntry {
  ts: string;
  cp?: number;
  actor: LogActor;
  issue?: number;
  event: string;
  detail?: Record<string, unknown>;
}

/** The run log one shift writes and the morning report reads; both must agree on this name. */
export function runLogFileName(shiftId: string): string {
  return `run-${shiftId}.jsonl`;
}

export function formatLogLine(entry: LogEntry): string {
  const time = new Date(entry.ts).toISOString().slice(11, 19);
  const parts = [time, entry.actor];
  if (entry.issue !== undefined) parts.push(`#${entry.issue}`);
  parts.push(entry.event);
  if (entry.cp !== undefined) parts.push(`(cp ${entry.cp})`);
  return `${parts[0]} ${parts.slice(1).join(' · ')}`;
}

export class RunLog {
  constructor(private readonly filePath: string) {}

  async append(entry: Omit<LogEntry, 'ts'> & { ts?: string }): Promise<LogEntry> {
    const fullEntry: LogEntry = { ...entry, ts: entry.ts ?? new Date().toISOString() };
    await mkdir(dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, `${JSON.stringify(fullEntry)}\n`, 'utf8');
    return fullEntry;
  }

  async readAll(): Promise<LogEntry[]> {
    try {
      const contents = await readFile(this.filePath, 'utf8');
      return contents
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line, index) => {
          try {
            return JSON.parse(line) as LogEntry;
          } catch (error: unknown) {
            throw new Error(`Invalid JSON in log file ${this.filePath} at line ${index + 1}: ${error instanceof Error ? error.message : 'Unknown parse error'}`);
          }
        });
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  async tail(n: number): Promise<LogEntry[]> {
    const entries = await this.readAll();
    return entries.slice(Math.max(0, entries.length - n));
  }
}
