#!/usr/bin/env node
import { runCli } from './cli.js';

const io = {
  out: (line: string) => {
    console.log(line);
  },
  err: (line: string) => {
    console.error(line);
  }
};

const code = await runCli(process.argv.slice(2), io);
process.exitCode = code;
