// k6 gRPC server-streaming benchmark.
//
// Usage:
//   k6 run -e TARGET=127.0.0.1:50051 -e DURATION=30s -e RPS=50 \
//          -e RESPONSE_BYTES=512 -e SERVER_DELAY_MS=0 -e STREAM_COUNT=20 \
//          k6/grpc-stream-benchmark.js

import grpc from 'k6/net/grpc';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const TARGET = __ENV.TARGET || '127.0.0.1:50051';
const DURATION = __ENV.DURATION || '10s';
const RPS = Number(__ENV.RPS || 20);
const PRE_ALLOCATED_VUS = Number(__ENV.PRE_ALLOCATED_VUS || 5);
const MAX_VUS = Number(__ENV.MAX_VUS || 20);
const RESPONSE_BYTES = Number(__ENV.RESPONSE_BYTES || 256);
const SERVER_DELAY_MS = Number(__ENV.SERVER_DELAY_MS || 0);
const STREAM_COUNT = Number(__ENV.STREAM_COUNT || 20);

const streamDuration = new Trend('grpc_stream_total_duration', true);
const messagesReceived = new Counter('grpc_stream_messages_received');

export const options = {
  scenarios: {
    grpc_stream: {
      executor: 'constant-arrival-rate',
      rate: RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: PRE_ALLOCATED_VUS,
      maxVUs: MAX_VUS,
    },
  },
  thresholds: {
    checks: ['rate>0.99'],
  },
};

const client = new grpc.Client();
client.load(null, '../src/quickpizza.proto');

export default () => {
  // See grpc-benchmark.js for why we intentionally never call
  // client.close() here: it would force a fresh handshake every iteration.
  client.connect(TARGET, { plaintext: true });

  const data = {
    name: `vu-${__VU}-iter-${__ITER}`,
    response_bytes: RESPONSE_BYTES,
    server_delay_ms: SERVER_DELAY_MS,
    stream_count: STREAM_COUNT,
  };

  const start = Date.now();
  let received = 0;

  const stream = new grpc.Stream(client, 'benchmark.Benchmark/PingStream');

  stream.on('data', () => {
    received++;
  });

  stream.on('error', (e) => {
    console.error('stream error: ' + JSON.stringify(e));
  });

  // Note: k6's gRPC stream events are delivered asynchronously and are only
  // guaranteed to have fired by the time this 'end' callback itself runs, so
  // all metric recording/checks that depend on the fully received message
  // count must happen here rather than immediately after stream.end()/sleep()
  // in the main iteration body.
  stream.on('end', () => {
    streamDuration.add(Date.now() - start);
    messagesReceived.add(received);

    check(null, {
      'received all messages': () => received === STREAM_COUNT,
    });
  });

  stream.write(data);
  stream.end();

  // Give the async stream events a chance to be delivered/processed before
  // this iteration ends.
  sleep(Math.max(0.05, (SERVER_DELAY_MS * STREAM_COUNT) / 1000 + 0.2));
};
