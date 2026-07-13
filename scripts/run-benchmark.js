'use strict';

const { spawn } = require('child_process');

const SERVER_URL = process.env.BENCH_SERVER_URL || 'http://127.0.0.1:3000/health';
const SERVER_CMD = process.env.BENCH_SERVER_CMD || process.execPath;
const SERVER_ARGS = process.env.BENCH_SERVER_ARGS ? process.env.BENCH_SERVER_ARGS.split(' ') : ['src/server.js'];
const READY_TIMEOUT_MS = Number(process.env.BENCH_SERVER_TIMEOUT_MS || 15000);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(url, timeoutMs) {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
    } catch {
      // Keep polling until the server is ready or we time out.
    }

    await sleep(250);
  }

  throw new Error(`Server did not become ready at ${url} within ${timeoutMs}ms`);
}

function spawnProcess(command, args) {
  return spawn(command, args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });
}

function parseBenchmarkCommand(argv) {
  const separatorIndex = argv.indexOf('--');
  if (separatorIndex === -1 || separatorIndex === argv.length - 1) {
    throw new Error('Usage: node scripts/run-benchmark.js -- <command> <args...>');
  }

  return argv.slice(separatorIndex + 1);
}

async function main() {
  const benchmarkArgs = parseBenchmarkCommand(process.argv.slice(2));
  const server = spawnProcess(SERVER_CMD, SERVER_ARGS);

  let finished = false;
  const cleanup = (exitCode) => {
    if (finished) {
      return;
    }
    finished = true;

    if (!server.killed) {
      server.kill('SIGTERM');
      setTimeout(() => {
        if (!server.killed) {
          server.kill('SIGKILL');
        }
      }, 2000).unref();
    }

    if (typeof exitCode === 'number') {
      process.exit(exitCode);
    }
  };

  process.on('SIGINT', () => cleanup(130));
  process.on('SIGTERM', () => cleanup(143));

  server.on('exit', (code, signal) => {
    if (!finished) {
      console.error(`Benchmark server exited early (code=${code}, signal=${signal})`);
      cleanup(code ?? 1);
    }
  });

  await waitForServer(SERVER_URL, READY_TIMEOUT_MS);

  const benchmark = spawnProcess(benchmarkArgs[0], benchmarkArgs.slice(1));

  benchmark.on('error', (error) => {
    console.error(error);
    cleanup(1);
  });

  benchmark.on('exit', (code, signal) => {
    cleanup(signal ? 128 + 1 : code ?? 1);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});