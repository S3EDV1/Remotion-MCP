#!/usr/bin/env node
// Start the local render worker: node scripts/worker.mjs [--concurrency 2]
import {startWorker} from '../core/worker.mjs';

const argv = process.argv.slice(2);
const i = argv.indexOf('--concurrency');
const concurrency = i >= 0 ? Number(argv[i + 1]) || 2 : 2;
const w = startWorker({concurrency});
if (w.started) process.stdin.resume();
