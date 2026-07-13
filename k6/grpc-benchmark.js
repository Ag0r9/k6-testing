// k6 gRPC unary benchmark.
//
// Usage:
//   k6 run -e TARGET=127.0.0.1:50051 -e DURATION=30s -e RPS=200 \
//          -e RESPONSE_BYTES=512 -e SERVER_DELAY_MS=0 k6/grpc-benchmark.js
//
// Environment variables:
//   TARGET            host:port of the gRPC server (default 127.0.0.1:50051)
//   DURATION          test duration (default 10s)
//   RPS               target requests per second (default 50)
//   PRE_ALLOCATED_VUS initial VU pool size (default 5)
//   MAX_VUS           max VU pool size (default 20)
//   RESPONSE_BYTES    size of payload returned by server (default 256)
//   SERVER_DELAY_MS   artificial server-side delay in ms (default 0)

import grpc from 'k6/net/grpc';
import { check } from 'k6';
import { Trend } from 'k6/metrics';

const TARGET = __ENV.TARGET || '127.0.0.1:50051';
const DURATION = __ENV.DURATION || '10s';
const RPS = Number(__ENV.RPS || 50);
const PRE_ALLOCATED_VUS = Number(__ENV.PRE_ALLOCATED_VUS || 5);
const MAX_VUS = Number(__ENV.MAX_VUS || 20);
const RESPONSE_BYTES = Number(__ENV.RESPONSE_BYTES || 256);
const SERVER_DELAY_MS = Number(__ENV.SERVER_DELAY_MS || 0);

const grpcDuration = new Trend('grpc_ping_duration', true);

export const options = {
  scenarios: {
    grpc_unary: {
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
  // client.connect() is a no-op if this VU is already connected to TARGET,
  // so calling it every iteration is cheap. We deliberately never call
  // client.close() here: closing and reconnecting on every iteration would
  // force a fresh TCP/HTTP2 handshake per request, which under high RPS
  // load tests causes connection churn and intermittent failures. k6 tears
  // down the connection automatically when the VU is discarded.
  client.connect(TARGET, { plaintext: true });

  const data = {
    name: `vu-${__VU}-iter-${__ITER}`,
    response_bytes: RESPONSE_BYTES,
    server_delay_ms: SERVER_DELAY_MS,
  };

  const start = Date.now();
  const response = client.invoke('benchmark.Benchmark/Ping', data);
  grpcDuration.add(Date.now() - start);

  check(response, {
    'status is OK': (r) => r && r.status === grpc.StatusOK,
  });
};
