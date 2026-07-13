# gRPC vs REST performance benchmark with k6

This project exposes the **same** `Ping` benchmark logic, both as a **unary**
call and as a **server-streaming** call, over two transports:

- gRPC on `127.0.0.1:50051` (`benchmark.Benchmark/Ping` and
  `benchmark.Benchmark/PingStream`, defined in `src/quickpizza.proto`)
- REST on `http://127.0.0.1:3000`:
  - `POST /ping` - unary equivalent
  - `POST /ping/stream` - streaming equivalent (NDJSON, chunked response)

Both APIs accept the same parameters so conditions can be kept identical:

- `name` (string) - echoed back
- `response_bytes` (int) - size of the payload in each response message
- `server_delay_ms` (int) - artificial delay before responding (unary) or
  before each message (streaming)
- `stream_count` (int, streaming only) - number of messages to stream back

## Requirements

- Node.js 18+
- `k6` installed and available in PATH

## Install

```bash
npm install
```

## Start the benchmark server

```bash
npm start
```

This starts both the gRPC server (port `50051`) and the REST server (port
`3000`) in a single process (`src/server.js`).

## Run smoke tests (quick check)

In another terminal:

```bash
npm run bench:grpc:smoke
npm run bench:rest:smoke
npm run bench:grpc:stream:smoke
npm run bench:rest:stream:smoke
```

## Run load tests (comparison)

```bash
npm run bench:grpc:load
npm run bench:rest:load
npm run bench:grpc:stream:load
npm run bench:rest:stream:load
```

## Keep conditions identical for fair comparison

Use the same values for `RPS`, `DURATION`, `RESPONSE_BYTES`,
`SERVER_DELAY_MS`, and (for streaming) `STREAM_COUNT` when comparing gRPC
against REST.

### Unary

```bash
k6 run -e TARGET=127.0.0.1:50051 -e DURATION=30s -e RPS=200 \
  -e RESPONSE_BYTES=512 -e SERVER_DELAY_MS=0 k6/grpc-benchmark.js

k6 run -e TARGET=http://127.0.0.1:3000/ping -e DURATION=30s -e RPS=200 \
  -e RESPONSE_BYTES=512 -e SERVER_DELAY_MS=0 k6/rest-benchmark.js
```

### Streaming

```bash
k6 run -e TARGET=127.0.0.1:50051 -e DURATION=30s -e RPS=50 \
  -e RESPONSE_BYTES=512 -e SERVER_DELAY_MS=5 -e STREAM_COUNT=20 \
  k6/grpc-stream-benchmark.js

k6 run -e TARGET=http://127.0.0.1:3000/ping/stream -e DURATION=30s -e RPS=50 \
  -e RESPONSE_BYTES=512 -e SERVER_DELAY_MS=5 -e STREAM_COUNT=20 \
  k6/rest-stream-benchmark.js
```

> Note: k6's `http` module is request/response based and has no true
> message-by-message streaming API like gRPC's. `k6/rest-stream-benchmark.js`
> calls the NDJSON endpoint (which the server writes progressively, chunk by
> chunk, just like the gRPC stream) and measures total time-to-complete plus
> the number of NDJSON lines received, so it's still an apples-to-apples
> comparison of "how long to receive N streamed messages", even though the
> per-message timing granularity that gRPC streaming gives you isn't
> available on the REST side.

## What to compare

- **Throughput**: iterations / requests per second
- **Latency**: `p(95)`, `p(99)` of `grpc_ping_duration` vs `rest_ping_duration`
  (unary), or `grpc_stream_total_duration` vs `rest_stream_total_duration`
  (streaming)
- **Errors**: `checks` success rate (gRPC has no built-in `*_req_failed`
  metric) vs `http_req_failed` (REST)
- **Message completeness** (streaming only): `grpc_stream_messages_received`
  vs `rest_stream_messages_received`, and the `received all messages` checks

Run each test at least 3 times and compare medians.

## Project structure

```
src/
  server.js          gRPC + REST server implementing Ping/PingStream
  quickpizza.proto    Benchmark service definition (Ping, PingStream)
  grcp_examples.js    Unrelated reference example (public demo service)
k6/
  grpc-benchmark.js          gRPC unary benchmark
  rest-benchmark.js          REST unary benchmark
  grpc-stream-benchmark.js   gRPC server-streaming benchmark
  rest-stream-benchmark.js   REST "streaming" (NDJSON) benchmark
```
