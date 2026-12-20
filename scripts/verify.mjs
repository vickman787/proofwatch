// No-keys self-check for judges: proves the repo is wired together without
// network, without tokens, and without running the crew. Every check reads a
// file that ships in this repo. Plain Node ESM on purpose: no dependencies,
// so it runs with `npm run verify` or `node scripts/verify.mjs`.
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const MIN_NODE = { major: 22, minor: 18 };
export const CONFIG_FILE = 'proofwatch.config.json';
export const CONFIG_KEYS = ['forkRepo', 'sonarProjectKey', 'spendCapUsd'];
export const DEMO_LEDGER_DIR = join('demo', 'ledger');
export const DEMO_LOG_FILE = join('demo', 'logs', 'run-demo.jsonl');
export const DEMO_REPORT_FILE = join('demo', 'report.md');
export const PLUG_TEST_FILE = join('scripts', 'plug-test.sh');
export const SOURCE_FILES = [
  join('src', 'tools', 'tirion.ts'),
  join('src', 'crew', 'omega.ts'),
  join('src', 'tools', 'sonar.ts')
];
export const TIRION_LOG_FILE = join('docs', 'TIRION_LOG.md');

function atLeast(version, min) {
  const [major, minor] = String(version).split('.').map((part) => Number.parseInt(part, 10));
  return major > min.major || (major === min.major && minor >= min.minor);
}

function notSet(value) {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

async function readText(relative) {
  try {
    return await readFile(join(ROOT, relative), 'utf8');
  } catch {
    throw new Error(`missing ${relative}`);
  }
}

async function requireFile(relative) {
  let info;
  try {
    info = await stat(join(ROOT, relative));
  } catch {
    throw new Error(`missing ${relative}`);
  }
  if (!info.isFile()) throw new Error(`${relative} is not a file`);
  if (info.size === 0) throw new Error(`${relative} is empty`);
  return info;
}

async function parseJson(relative) {
  const text = await readText(relative);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${relative} does not parse: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const checks = [
  {
    label: `Node >= ${MIN_NODE.major}.${MIN_NODE.minor}`,
    async run() {
      const version = process.versions.node;
      if (!atLeast(version, MIN_NODE)) throw new Error(`found Node ${version}`);
      return `Node ${version}`;
    }
  },
  {
    label: `${CONFIG_FILE} parses with ${CONFIG_KEYS.join('/')}`,
    async run() {
      const config = await parseJson(CONFIG_FILE);
      if (config === null || typeof config !== 'object' || Array.isArray(config)) {
        throw new Error(`${CONFIG_FILE} is not an object`);
      }
      const missing = CONFIG_KEYS.filter((key) => notSet(config[key]));
      if (missing.length > 0) throw new Error(`missing ${missing.join(', ')}`);
      if (typeof config.spendCapUsd !== 'number' || !(config.spendCapUsd > 0)) {
        throw new Error('spendCapUsd must be a positive number');
      }
      return CONFIG_KEYS.join(', ');
    }
  },
  {
    label: `${DEMO_LEDGER_DIR}/ fixtures parse`,
    async run() {
      let entries;
      try {
        entries = await readdir(join(ROOT, DEMO_LEDGER_DIR));
      } catch {
        throw new Error(`missing ${DEMO_LEDGER_DIR}/`);
      }
      const files = entries.filter((name) => name.endsWith('.json')).sort();
      if (files.length === 0) throw new Error(`no .json ledgers in ${DEMO_LEDGER_DIR}/`);
      for (const name of files) await parseJson(join(DEMO_LEDGER_DIR, name));
      return `${files.length} ledger files`;
    }
  },
  {
    label: `${DEMO_LOG_FILE} lines parse`,
    async run() {
      const lines = (await readText(DEMO_LOG_FILE)).split('\n').map((line) => line.trim()).filter((line) => line !== '');
      if (lines.length === 0) throw new Error('no log lines');
      lines.forEach((line, index) => {
        try {
          JSON.parse(line);
        } catch {
          throw new Error(`line ${index + 1} does not parse`);
        }
      });
      return `${lines.length} log lines`;
    }
  },
  {
    label: `${DEMO_REPORT_FILE} exists and is not empty`,
    async run() {
      const info = await requireFile(DEMO_REPORT_FILE);
      return `${info.size} bytes`;
    }
  },
  {
    label: `${PLUG_TEST_FILE} exists`,
    async run() {
      await requireFile(PLUG_TEST_FILE);
    }
  },
  ...SOURCE_FILES.map((file) => ({
    label: `${file} exists`,
    async run() {
      await requireFile(file);
    }
  })),
  {
    label: `${TIRION_LOG_FILE} exists`,
    async run() {
      await requireFile(TIRION_LOG_FILE);
    }
  }
];

export async function runChecks() {
  const results = [];
  for (const check of checks) {
    try {
      const detail = await check.run();
      results.push({ ok: true, label: check.label, detail: detail ?? '' });
    } catch (error) {
      results.push({ ok: false, label: check.label, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

export async function main(print = (line) => console.log(line)) {
  const results = await runChecks();
  for (const result of results) {
    print(`${result.ok ? 'PASS' : 'FAIL'}  ${result.label}${result.detail ? ` — ${result.detail}` : ''}`);
  }
  const failed = results.filter((result) => !result.ok).length;
  if (failed > 0) {
    print(`VERIFY FAIL — ${failed} of ${results.length} checks failed`);
    return 1;
  }
  print(`VERIFY PASS — ${results.length}/${results.length} checks`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`verify: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  );
}
