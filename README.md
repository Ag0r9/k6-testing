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
- Python 3.10+
- `k6` installed and available in PATH

## Install

```bash
npm install
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Start the benchmark server

```bash
npm start
```

This starts both the gRPC server (port `50051`) and the REST server (port
`3000`) in a single process (`src/server.py`).

The `bench:*` npm scripts now start that server automatically, wait for
`GET /health`, run k6, and then stop the server when the benchmark ends.

## Run smoke tests (quick check)

These scripts start the server for you:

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

## Stream commands (k6 + Python)

```bash
npm run bench:grpc:stream
npm run bench:fastapi:stream
```

## Generate stream comparison report

Runs gRPC stream and FastAPI stream benchmark sequentially, then writes a
final Markdown report and raw k6 summaries to `reports/`.

```bash
npm run bench:stream:report
```

Optional overrides:

```bash
DURATION=20s RPS=30 STREAM_COUNT=10 npm run bench:stream:report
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

## Troubleshooting failed requests under load

If you see `http_req_failed`/failed checks or connection errors during the
`*:load` scripts (500 rps, 60s), it's almost always a client- or OS-side
resource limit rather than a real correctness bug:

- Make sure only one instance of `node src/server.js` is running, and
- Make sure only one instance of `python3 src/server.py` is running, and
  restart it between runs so leftover sockets from a previous test don't
  pile up.
- Check your file-descriptor limit with `ulimit -n`. If it's low (e.g. the
  macOS default of 256), raise it for the shell running k6, e.g.
  `ulimit -n 65536`.
- Lower `RPS`/`MAX_VUS` first (e.g. run with `-e RPS=100 -e MAX_VUS=100`) to
  confirm the setup works, then scale back up.
- `dropped_iterations` in the k6 summary is not the same as a failed
  request: it means the executor couldn't spin up enough VUs fast enough to
  sustain the target rate during a latency spike, not that a request
  failed. Only `checks_failed` / `http_req_failed` / `grpc` check failures
  indicate an actual failed request.

The server (`src/server.py`) is already hardened for this kind of load: it
raises the HTTP `keepAliveTimeout`/`headersTimeout` (avoiding races between
k6 reusing a keep-alive socket and the server closing it as idle), enlarges
the gRPC server's concurrent-stream limit, and catches uncaught
errors/rejections so a single bad request can't take down the whole process
mid-test. The gRPC k6 scripts also reuse one connection per VU across
iterations instead of reconnecting every iteration, to avoid connection
storms at high RPS.

## Project structure

```
src/
  server.py          Python FastAPI + gRPC server implementing Ping/PingStream
  quickpizza.proto    Benchmark service definition (Ping, PingStream)
  quickpizza_pb2.py   generated protobuf models
  quickpizza_pb2_grpc.py generated gRPC service stubs
  grcp_examples.js    Unrelated reference example (public demo service)
k6/
  grpc-benchmark.js          gRPC unary benchmark
  rest-benchmark.js          REST unary benchmark
  grpc-stream-benchmark.js   gRPC server-streaming benchmark
  rest-stream-benchmark.js   REST "streaming" (NDJSON) benchmark
scripts/
  stream-report.js           runs stream benchmarks and generates final report
```
