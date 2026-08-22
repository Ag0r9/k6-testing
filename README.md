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

## Run everything in Docker Desktop (recommended for comparisons)

No local Node/Python/k6 install required, just Docker Desktop.

1. Build and start the benchmark server (gRPC `50051` + REST `3000`):

   ```bash
   docker compose up -d --build server
   ```

2. Run any benchmark against it with `docker compose run --rm <service>`,
   overriding variables on the command line. The four services map to the
   streaming/non-streaming x gRPC/REST matrix:

   | Service        | Transport | Streaming |
   |----------------|-----------|-----------|
   | `grpc`         | gRPC      | no        |
   | `rest`         | REST      | no        |
   | `grpc-stream`  | gRPC      | yes       |
   | `rest-stream`  | REST      | yes       |

   ```bash
   # Non-streaming, vary RPS and RESPONSE_BYTES:
   RPS=200 RESPONSE_BYTES=1024 docker compose run --rm grpc
   RPS=200 RESPONSE_BYTES=1024 docker compose run --rm rest

   # Streaming, vary VUS, RESPONSE_BYTES and STREAM_COUNT:
   VUS=50 RESPONSE_BYTES=1024 STREAM_COUNT=30 docker compose run --rm grpc-stream
   VUS=50 RESPONSE_BYTES=1024 STREAM_COUNT=30 docker compose run --rm rest-stream
   ```

   Overridable variables (all optional): `DURATION`, `RPS` (unary only),
   `VUS` (streaming only), `PRE_ALLOCATED_VUS`/`MAX_VUS` (unary only),
   `RESPONSE_BYTES`, `SERVER_DELAY_MS`, `STREAM_COUNT` (streaming only).

3. Stop the server when done:

   ```bash
   docker compose down
   ```

Equivalent npm shortcuts: `npm run docker:up`, `npm run docker:grpc`,
`npm run docker:rest`, `npm run docker:grpc:stream`,
`npm run docker:rest:stream`, `npm run docker:down`.

To save a run's summary, add `--summary-export`, e.g.:

```bash
RPS=200 docker compose run --rm grpc run --summary-export=reports/grpc-run.json k6/grpc-benchmark.js
```

> **PowerShell users:** `VAR=value command` (bash-style inline env vars) does
> not work in PowerShell. Either use `docker compose run --rm -e VAR=value <service>`,
> or set `$env:VAR=value` before the command.

## RPS matrix report (one command)

If you don't want to pick an RPS/VUS by hand and instead want to see how
**achieved RPS** (k6's `iterations` rate) scales across a grid of
`RESPONSE_BYTES` x concurrency (`VUS`) for both gRPC streaming (`grpcio`)
and REST streaming (`FastAPI`/asyncio), use the matrix runner. It only
needs Docker Desktop - no local Node/k6/Python required.

```powershell
powershell -File scripts/rps-matrix.ps1
```

By default it sweeps `RESPONSE_BYTES` in `8, 512, 16384, 65536, 262144`
and `VUS` in `10, 100, 1000, 10000` (2 tools x 5 byte sizes x 4 VUS levels
= 40 k6 runs), builds/starts the server, runs every combination, then
writes to `reports/matrix/`:

- `matrix-results-<timestamp>.csv` / `.json` - raw RPS, p95 latency and
  error rate for every combination
- `matrix-report-<timestamp>.html` - a self-contained report (uses
  Chart.js from a CDN) with one grouped bar chart per VUS level, x-axis =
  `RESPONSE_BYTES`, series = grpcio vs FastAPI, y-axis = RPS. Open it
  directly in a browser.

Useful overrides:

```powershell
# Quick smoke test with a small grid and short duration first:
powershell -File scripts/rps-matrix.ps1 -ResponseBytesList "8,512" -VusList "10,100" -Duration 5s

# Keep the server container running afterwards instead of `docker compose down`:
powershell -File scripts/rps-matrix.ps1 -KeepServer
```

Parameters: `-ResponseBytesList`, `-VusList` (comma-separated), `-Duration`
(k6 duration per run, default `15s`), `-StreamCount` (messages per
run, default `10`), `-ServerDelayMs`, `-KeepServer` (switch).

> VUS=10000 spins up 10000 concurrent streams/requests in a single k6 run.
> Make sure Docker Desktop has enough CPU/memory allocated (Settings >
> Resources) before running the full default matrix, and try a smaller
> grid first to validate everything works end to end.


(`./reports` on the host is mounted into the k6 container at
`/scripts/reports`, so the file appears in your local `reports/` folder.)

## Start the benchmark server (without Docker)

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
  rps-matrix.ps1              RESPONSE_BYTES x VUS matrix sweep (Docker) + HTML/Chart.js report
Dockerfile                   builds the combined server image for Docker Desktop
docker-compose.yml            server + k6 (grpc/rest/grpc-stream/rest-stream) services
```
