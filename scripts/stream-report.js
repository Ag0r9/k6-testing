'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const REPORT_DIR = path.join(ROOT, 'reports');
const TS = new Date().toISOString().replace(/[:.]/g, '-');

const DURATION = process.env.DURATION || '30s';
const RPS = Number(process.env.RPS || 50);
const PRE_ALLOCATED_VUS = Number(process.env.PRE_ALLOCATED_VUS || 10);
const MAX_VUS = Number(process.env.MAX_VUS || 100);
const RESPONSE_BYTES = Number(process.env.RESPONSE_BYTES || 524288);
const SERVER_DELAY_MS = Number(process.env.SERVER_DELAY_MS || 5);
const STREAM_COUNT = Number(process.env.STREAM_COUNT || 20);

function ensureReportDir() {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
}

function runK6Stream(label, scriptPath, summaryPath, target) {
  const benchmarkRunner = path.join(ROOT, 'scripts', 'run-benchmark.js');

  const args = [
    benchmarkRunner,
    '--',
    'k6',
    'run',
    '--summary-export',
    summaryPath,
    '-e',
    `TARGET=${target}`,
    '-e',
    `DURATION=${DURATION}`,
    '-e',
    `RPS=${RPS}`,
    '-e',
    `PRE_ALLOCATED_VUS=${PRE_ALLOCATED_VUS}`,
    '-e',
    `MAX_VUS=${MAX_VUS}`,
    '-e',
    `RESPONSE_BYTES=${RESPONSE_BYTES}`,
    '-e',
    `SERVER_DELAY_MS=${SERVER_DELAY_MS}`,
    '-e',
    `STREAM_COUNT=${STREAM_COUNT}`,
    scriptPath,
  ];

  console.log(`\n=== Running ${label} stream benchmark ===`);
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      BENCH_SERVER_CMD: process.env.BENCH_SERVER_CMD || 'python3',
      BENCH_SERVER_ARGS: process.env.BENCH_SERVER_ARGS || 'src/server.py',
    },
  });

  if (result.status !== 0) {
    throw new Error(`${label} benchmark failed with exit code ${result.status}`);
  }

  return JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
}

function metric(summary, name, field, fallback = null) {
  return summary?.metrics?.[name]?.values?.[field] ?? fallback;
}

function pctDiff(base, compare) {
  if (typeof base !== 'number' || typeof compare !== 'number' || base === 0) {
    return null;
  }
  return ((compare - base) / base) * 100;
}

function fmtNumber(value, digits = 2) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return 'n/a';
  }
  return value.toFixed(digits);
}

function fmtPercent(value) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return 'n/a';
  }
  return `${value.toFixed(2)}%`;
}

function buildExtract(summary, kind) {
  const isGrpc = kind === 'grpc';
  const latencyMetric = isGrpc ? 'grpc_stream_total_duration' : 'rest_stream_total_duration';
  const messagesMetric = isGrpc ? 'grpc_stream_messages_received' : 'rest_stream_messages_received';
  const errorRateMetric = isGrpc ? null : 'http_req_failed';

  return {
    iterationsRate: metric(summary, 'iterations', 'rate'),
    latencyP95: metric(summary, latencyMetric, 'p(95)'),
    latencyP99: metric(summary, latencyMetric, 'p(99)'),
    checksRate: metric(summary, 'checks', 'rate'),
    messagesRate: metric(summary, messagesMetric, 'rate'),
    messagesCount: metric(summary, messagesMetric, 'count'),
    errorRate: errorRateMetric ? metric(summary, errorRateMetric, 'rate') : null,
  };
}

function buildMarkdown(grpc, rest, files) {
  const latencyP95Diff = pctDiff(grpc.latencyP95, rest.latencyP95);
  const latencyP99Diff = pctDiff(grpc.latencyP99, rest.latencyP99);
  const throughputDiff = pctDiff(grpc.iterationsRate, rest.iterationsRate);
  const messagesRateDiff = pctDiff(grpc.messagesRate, rest.messagesRate);

  return [
    '# Stream benchmark report (gRPC stream vs FastAPI stream)',
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
    '## Parameters',
    '',
    `- DURATION: ${DURATION}`,
    `- RPS: ${RPS}`,
    `- PRE_ALLOCATED_VUS: ${PRE_ALLOCATED_VUS}`,
    `- MAX_VUS: ${MAX_VUS}`,
    `- RESPONSE_BYTES: ${RESPONSE_BYTES}`,
    `- SERVER_DELAY_MS: ${SERVER_DELAY_MS}`,
    `- STREAM_COUNT: ${STREAM_COUNT}`,
    '',
    '## Summary',
    '',
    '| Metric | gRPC stream | FastAPI stream | Diff (FastAPI vs gRPC) |',
    '|---|---:|---:|---:|',
    `| Iterations/s | ${fmtNumber(grpc.iterationsRate)} | ${fmtNumber(rest.iterationsRate)} | ${fmtPercent(throughputDiff)} |`,
    `| Latency p95 (ms) | ${fmtNumber(grpc.latencyP95)} | ${fmtNumber(rest.latencyP95)} | ${fmtPercent(latencyP95Diff)} |`,
    `| Latency p99 (ms) | ${fmtNumber(grpc.latencyP99)} | ${fmtNumber(rest.latencyP99)} | ${fmtPercent(latencyP99Diff)} |`,
    `| Checks success rate | ${fmtPercent((grpc.checksRate ?? 0) * 100)} | ${fmtPercent((rest.checksRate ?? 0) * 100)} | n/a |`,
    `| Stream messages/s | ${fmtNumber(grpc.messagesRate)} | ${fmtNumber(rest.messagesRate)} | ${fmtPercent(messagesRateDiff)} |`,
    `| Stream messages count | ${fmtNumber(grpc.messagesCount, 0)} | ${fmtNumber(rest.messagesCount, 0)} | n/a |`,
    `| HTTP failed rate | n/a | ${fmtPercent((rest.errorRate ?? 0) * 100)} | n/a |`,
    '',
    '## Raw summaries',
    '',
    `- gRPC summary JSON: \`${path.relative(ROOT, files.grpcSummary)}\``,
    `- FastAPI summary JSON: \`${path.relative(ROOT, files.restSummary)}\``,
    '',
  ].join('\n');
}

function main() {
  ensureReportDir();

  const grpcSummary = path.join(REPORT_DIR, `grpc-stream-summary-${TS}.json`);
  const restSummary = path.join(REPORT_DIR, `rest-stream-summary-${TS}.json`);
  const reportMd = path.join(REPORT_DIR, `stream-report-${TS}.md`);

  const grpcRaw = runK6Stream('gRPC', 'k6/grpc-stream-benchmark.js', grpcSummary, '127.0.0.1:50051');
  const restRaw = runK6Stream('FastAPI', 'k6/rest-stream-benchmark.js', restSummary, 'http://127.0.0.1:3000/ping/stream');

  const grpc = buildExtract(grpcRaw, 'grpc');
  const rest = buildExtract(restRaw, 'rest');

  const markdown = buildMarkdown(grpc, rest, { grpcSummary, restSummary });
  fs.writeFileSync(reportMd, markdown, 'utf8');

  console.log('\n=== Stream report generated ===');
  console.log(`Report: ${path.relative(ROOT, reportMd)}`);
  console.log(`gRPC summary: ${path.relative(ROOT, grpcSummary)}`);
  console.log(`FastAPI summary: ${path.relative(ROOT, restSummary)}`);
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}