'use strict';

// Runs the gRPC-stream (grpcio) and REST-stream (FastAPI/asyncio) k6
// benchmarks across a matrix of RESPONSE_BYTES x VUS ("concurrency")
// combinations using Docker Desktop, then produces:
//   - a CSV + JSON with the achieved RPS (k6 `iterations.rate`) for every
//     combination
//   - a self-contained HTML report with one grouped bar chart per VUS
//     level (RESPONSE_BYTES on the x-axis, grpcio vs FastAPI as series),
//     similar to a "RPS (grpcio vs FastAPI)" chart.
//
// Usage (one command, uses Docker Desktop under the hood):
//   node scripts/rps-matrix.js
//   npm run bench:matrix
//
// Overrides (all optional):
//   RESPONSE_BYTES_LIST   comma-separated bytes, default 8,512,16384,65536,262144
//   VUS_LIST              comma-separated concurrency levels, default 10,100,1000,10000
//   DURATION              k6 duration per run, default 15s
//   STREAM_COUNT          messages per stream/request, default 10
//   SERVER_DELAY_MS       artificial server-side delay, default 0
//   KEEP_SERVER=1         don't `docker compose down` the server when done
//
// Note: VUS=10000 spins up 10000 concurrent streams/requests per run. Make
// sure Docker Desktop has enough CPU/memory allocated (Settings > Resources),
// and consider a smaller VUS_LIST first, e.g.:
//   VUS_LIST=10,100 RESPONSE_BYTES_LIST=8,512 node scripts/rps-matrix.js

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const REPORT_DIR = path.join(ROOT, 'reports', 'matrix');
const TS = new Date().toISOString().replace(/[:.]/g, '-');

function parseList(envValue, fallback) {
  if (!envValue) {
    return fallback;
  }
  const parsed = envValue
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v));
  return parsed.length > 0 ? parsed : fallback;
}

const RESPONSE_BYTES_LIST = parseList(process.env.RESPONSE_BYTES_LIST, [8, 512, 16384, 65536, 262144]);
const VUS_LIST = parseList(process.env.VUS_LIST || process.env.MAX_VUS_LIST, [10, 100, 1000]);
const DURATION = process.env.DURATION || '15s';
const STREAM_COUNT = Number(process.env.STREAM_COUNT || 10);
const SERVER_DELAY_MS = Number(process.env.SERVER_DELAY_MS || 0);
const KEEP_SERVER = process.env.KEEP_SERVER === '1';

const TOOLS = [
  {
    key: 'grpc',
    label: 'grpcio (gRPC stream)',
    chartLabel: 'grpcio',
    service: 'grpc-stream',
    script: 'k6/grpc-stream-benchmark.js',
    latencyMetric: 'grpc_stream_total_duration',
    errorMetric: null,
    color: '#4285F4',
  },
  {
    key: 'rest',
    label: 'FastAPI (REST stream)',
    chartLabel: 'FastAPI',
    service: 'rest-stream',
    script: 'k6/rest-stream-benchmark.js',
    latencyMetric: 'rest_stream_total_duration',
    errorMetric: 'http_req_failed',
    color: '#EA4335',
  },
];

function run(cmd, args) {
  return spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
}

function ensureServerUp() {
  console.log('=== Ensuring benchmark server is built and running (docker compose) ===');
  const result = run('docker', ['compose', 'up', '-d', '--build', 'server']);
  if (result.status !== 0) {
    throw new Error('Failed to start server container');
  }
}

function stopServer() {
  if (KEEP_SERVER) {
    console.log('\nKEEP_SERVER=1 set, leaving the server container running.');
    return;
  }
  console.log('\n=== Stopping server container ===');
  run('docker', ['compose', 'down']);
}

function metric(summary, name, field, fallback = null) {
  return summary?.metrics?.[name]?.[field] ?? fallback;
}

function runOne(tool, vus, bytes, index, total) {
  const fileName = `matrix-${tool.key}-vus${vus}-bytes${bytes}.json`;
  const hostPath = path.join(REPORT_DIR, fileName);
  const containerPath = `/scripts/reports/matrix/${fileName}`;

  if (fs.existsSync(hostPath)) {
    fs.unlinkSync(hostPath);
  }

  console.log(`\n[${index}/${total}] ${tool.label} | VUS=${vus} | RESPONSE_BYTES=${bytes}`);

  const args = [
    'compose', 'run', '--rm',
    '-e', `VUS=${vus}`,
    '-e', `RESPONSE_BYTES=${bytes}`,
    '-e', `SERVER_DELAY_MS=${SERVER_DELAY_MS}`,
    '-e', `STREAM_COUNT=${STREAM_COUNT}`,
    '-e', `DURATION=${DURATION}`,
    tool.service,
    'run', '--summary-export', containerPath,
    tool.script,
  ];

  const result = spawnSync('docker', args, { cwd: ROOT, stdio: 'inherit' });

  if (!fs.existsSync(hostPath)) {
    console.warn(`  -> no summary produced (exit code ${result.status}), recording as failed run`);
    return { tool: tool.key, vus, bytes, rps: null, latencyP95: null, errorRate: null, ok: false };
  }

  const summary = JSON.parse(fs.readFileSync(hostPath, 'utf8'));
  const rps = metric(summary, 'iterations', 'rate');
  const latencyP95 = metric(summary, tool.latencyMetric, 'p(95)');
  const errorRate = tool.errorMetric
    ? metric(summary, tool.errorMetric, 'value')
    : 1 - metric(summary, 'checks', 'value', 1);

  return { tool: tool.key, vus, bytes, rps, latencyP95, errorRate, ok: result.status === 0 };
}

function toCsv(rows) {
  const header = 'tool,vus,response_bytes,rps,latency_p95_ms,error_rate,ok';
  const lines = rows.map((r) =>
    [r.tool, r.vus, r.bytes, r.rps ?? '', r.latencyP95 ?? '', r.errorRate ?? '', r.ok].join(',')
  );
  return [header, ...lines].join('\n');
}

function buildHtmlReport(rows) {
  const seriesFor = (vus, toolKey) =>
    RESPONSE_BYTES_LIST.map((bytes) => {
      const row = rows.find((r) => r.vus === vus && r.bytes === bytes && r.tool === toolKey);
      return row && typeof row.rps === 'number' ? Number(row.rps.toFixed(2)) : null;
    });

  const chartsHtml = VUS_LIST.map((vus, i) => `
    <div class="chart-block">
      <canvas id="chart-${i}" height="110"></canvas>
    </div>`).join('\n');

  const chartScripts = VUS_LIST.map((vus, i) => `
    new Chart(document.getElementById('chart-${i}'), {
      type: 'bar',
      data: {
        labels: ${JSON.stringify(RESPONSE_BYTES_LIST.map((b) => `${b} b`))},
        datasets: [
          { label: '${TOOLS[0].chartLabel}', backgroundColor: '${TOOLS[0].color}', data: ${JSON.stringify(seriesFor(vus, TOOLS[0].key))} },
          { label: '${TOOLS[1].chartLabel}', backgroundColor: '${TOOLS[1].color}', data: ${JSON.stringify(seriesFor(vus, TOOLS[1].key))} },
        ],
      },
      options: {
        responsive: true,
        plugins: {
          title: { display: true, text: 'RPS (grpcio vs FastAPI) @ VUS=${vus}' },
        },
        scales: {
          y: { beginAtZero: true, title: { display: true, text: 'RPS' } },
          x: { title: { display: true, text: 'bytes' } },
        },
      },
    });`).join('\n');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>gRPC vs REST streaming RPS matrix</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script>
  <style>
    body { font-family: sans-serif; margin: 2rem; }
    .chart-block { max-width: 800px; margin-bottom: 3rem; }
    h1 { margin-bottom: 0.2rem; }
    p.meta { color: #555; margin-top: 0; }
  </style>
</head>
<body>
  <h1>gRPC (grpcio) vs REST (FastAPI) streaming &mdash; RPS matrix</h1>
  <p class="meta">Generated: ${new Date().toISOString()} | DURATION=${DURATION} | STREAM_COUNT=${STREAM_COUNT} | SERVER_DELAY_MS=${SERVER_DELAY_MS}</p>
  ${chartsHtml}
  <script>
    ${chartScripts}
  </script>
</body>
</html>
`;
}

function main() {
  fs.mkdirSync(REPORT_DIR, { recursive: true });

  ensureServerUp();

  const combos = [];
  for (const tool of TOOLS) {
    for (const vus of VUS_LIST) {
      for (const bytes of RESPONSE_BYTES_LIST) {
        combos.push({ tool, vus, bytes });
      }
    }
  }

  console.log(`\nRunning ${combos.length} k6 stream benchmarks (this can take a while)...`);

  const rows = combos.map((combo, i) => runOne(combo.tool, combo.vus, combo.bytes, i + 1, combos.length));

  const csvPath = path.join(REPORT_DIR, `matrix-results-${TS}.csv`);
  const jsonPath = path.join(REPORT_DIR, `matrix-results-${TS}.json`);
  const htmlPath = path.join(REPORT_DIR, `matrix-report-${TS}.html`);

  fs.writeFileSync(csvPath, toCsv(rows), 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify(rows, null, 2), 'utf8');
  fs.writeFileSync(htmlPath, buildHtmlReport(rows), 'utf8');

  console.log('\n=== Matrix run complete ===');
  console.log(`CSV:  ${path.relative(ROOT, csvPath)}`);
  console.log(`JSON: ${path.relative(ROOT, jsonPath)}`);
  console.log(`HTML report (open in a browser): ${path.relative(ROOT, htmlPath)}`);
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  stopServer();
}
