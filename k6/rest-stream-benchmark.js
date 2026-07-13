// k6 REST "streaming" benchmark - equivalent of grpc-stream-benchmark.js.
//
// k6's http module is synchronous/blocking: it waits for the full response
// body before returning control to the script, so there is no true
// message-by-message streaming API like there is for gRPC. To keep the
// comparison meaningful we call the NDJSON endpoint (which the server
// writes progressively, chunk by chunk, exactly like the gRPC stream
// writes message by message) and measure the total time to receive the
// whole stream, plus the number of NDJSON lines (messages) received.
//
// Usage:
//   k6 run -e TARGET=http://127.0.0.1:3000/ping/stream -e DURATION=30s \
//          -e RPS=20 -e RESPONSE_BYTES=512 -e SERVER_DELAY_MS=0 \
//          -e STREAM_COUNT=20 k6/rest-stream-benchmark.js

import http from 'k6/http';
import { check } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const TARGET = __ENV.TARGET || 'http://127.0.0.1:3000/ping/stream';
const DURATION = __ENV.DURATION || '10s';
const RPS = Number(__ENV.RPS || 20);
const PRE_ALLOCATED_VUS = Number(__ENV.PRE_ALLOCATED_VUS || 5);
const MAX_VUS = Number(__ENV.MAX_VUS || 20);
const RESPONSE_BYTES = Number(__ENV.RESPONSE_BYTES || 256);
const SERVER_DELAY_MS = Number(__ENV.SERVER_DELAY_MS || 0);
const STREAM_COUNT = Number(__ENV.STREAM_COUNT || 20);

const streamDuration = new Trend('rest_stream_total_duration', true);
const messagesReceived = new Counter('rest_stream_messages_received');

export const options = {
  scenarios: {
    rest_stream: {
      executor: 'constant-arrival-rate',
      rate: RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: PRE_ALLOCATED_VUS,
      maxVUs: MAX_VUS,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
  },
};

export default () => {
  const payload = JSON.stringify({
    name: `vu-${__VU}-iter-${__ITER}`,
    response_bytes: RESPONSE_BYTES,
    server_delay_ms: SERVER_DELAY_MS,
    stream_count: STREAM_COUNT,
  });

  const params = {
    headers: { 'Content-Type': 'application/json' },
  };

  const start = Date.now();
  const res = http.post(TARGET, payload, params);
  streamDuration.add(Date.now() - start);

  const lines = (res.body || '').split('\n').filter((l) => l.length > 0);
  messagesReceived.add(lines.length);

  check(res, {
    'status is 200': (r) => r.status === 200,
    'received all messages': () => lines.length === STREAM_COUNT,
  });
};
