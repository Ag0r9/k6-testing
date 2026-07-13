// k6 REST unary benchmark - equivalent of grpc-benchmark.js Ping RPC.
//
// Usage:
//   k6 run -e TARGET=http://127.0.0.1:3000/ping -e DURATION=30s -e RPS=200 \
//          -e RESPONSE_BYTES=512 -e SERVER_DELAY_MS=0 k6/rest-benchmark.js

import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';

const TARGET = __ENV.TARGET || 'http://127.0.0.1:3000/ping';
const DURATION = __ENV.DURATION || '10s';
const RPS = Number(__ENV.RPS || 50);
const PRE_ALLOCATED_VUS = Number(__ENV.PRE_ALLOCATED_VUS || 5);
const MAX_VUS = Number(__ENV.MAX_VUS || 20);
const RESPONSE_BYTES = Number(__ENV.RESPONSE_BYTES || 256);
const SERVER_DELAY_MS = Number(__ENV.SERVER_DELAY_MS || 0);

const httpDuration = new Trend('rest_ping_duration', true);

export const options = {
  scenarios: {
    rest_unary: {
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
  });

  const params = {
    headers: { 'Content-Type': 'application/json' },
  };

  const start = Date.now();
  const res = http.post(TARGET, payload, params);
  httpDuration.add(Date.now() - start);

  check(res, {
    'status is 200': (r) => r.status === 200,
  });
};
