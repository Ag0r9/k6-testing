'use strict';

const path = require('path');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const express = require('express');

const PROTO_PATH = path.join(__dirname, 'quickpizza.proto');
const GRPC_PORT = process.env.GRPC_PORT || '50051';
const REST_PORT = process.env.REST_PORT || 3000;

// Under sustained load a single unexpected error must not take down the
// whole server (which would fail every subsequent request in the run).
process.on('uncaughtException', (err) => {
  console.error('uncaughtException (ignored, server keeps running):', err);
});
process.on('unhandledRejection', (err) => {
  console.error('unhandledRejection (ignored, server keeps running):', err);
});

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function makePayload(bytes) {
  const size = Number(bytes) > 0 ? Number(bytes) : 0;
  return 'x'.repeat(size);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildPingResponse(name, responseBytes, seq) {
  return {
    name: name || '',
    payload: makePayload(responseBytes),
    server_time_ms: Date.now(),
    seq: seq || 0,
  };
}

// ---------------------------------------------------------------------------
// gRPC server
// ---------------------------------------------------------------------------

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});

const benchmarkProto = grpc.loadPackageDefinition(packageDefinition).benchmark;

function grpcPing(call, callback) {
  const req = call.request;
  const delay = Number(req.server_delay_ms) || 0;

  const respond = () => {
    callback(null, buildPingResponse(req.name, req.response_bytes, 1));
  };

  if (delay > 0) {
    setTimeout(respond, delay);
  } else {
    respond();
  }
}

async function grpcPingStream(call) {
  const req = call.request;
  const delay = Number(req.server_delay_ms) || 0;
  const count = Number(req.stream_count) > 0 ? Number(req.stream_count) : 1;

  for (let seq = 1; seq <= count; seq++) {
    if (delay > 0) {
      await sleep(delay);
    }
    call.write(buildPingResponse(req.name, req.response_bytes, seq));
  }
  call.end();
}

function startGrpcServer() {
  const server = new grpc.Server({
    // Allow plenty of concurrent streams per connection so a modest number
    // of k6-side connections isn't artificially bottlenecked at high RPS.
    'grpc.max_concurrent_streams': 1000,
    // Keepalive pings so long-lived connections (reused across many
    // iterations) are detected as dead quickly instead of piling up.
    'grpc.keepalive_time_ms': 30000,
    'grpc.keepalive_timeout_ms': 10000,
    'grpc.http2.min_ping_interval_without_data_ms': 10000,
    'grpc.max_connection_idle_ms': 120000,
  });
  server.addService(benchmarkProto.Benchmark.service, {
    Ping: grpcPing,
    PingStream: grpcPingStream,
  });

  server.bindAsync(
    `0.0.0.0:${GRPC_PORT}`,
    grpc.ServerCredentials.createInsecure(),
    (err, port) => {
      if (err) {
        console.error('Failed to start gRPC server:', err);
        process.exit(1);
      }
      console.log(`gRPC server listening on 0.0.0.0:${port}`);
    }
  );

  return server;
}

// ---------------------------------------------------------------------------
// REST server
// ---------------------------------------------------------------------------

function startRestServer() {
  const app = express();
  app.use(express.json());

  // Unary equivalent: single request -> single JSON response.
  app.post('/ping', async (req, res) => {
    const { name, response_bytes, server_delay_ms } = req.body || {};
    const delay = Number(server_delay_ms) || 0;

    if (delay > 0) {
      await sleep(delay);
    }

    res.json(buildPingResponse(name, response_bytes, 1));
  });

  // Streaming equivalent: single request -> multiple newline-delimited
  // JSON (NDJSON) chunks written progressively to the response, comparable
  // to the gRPC server-streaming RPC.
  app.post('/ping/stream', async (req, res) => {
    const { name, response_bytes, server_delay_ms, stream_count } = req.body || {};
    const delay = Number(server_delay_ms) || 0;
    const count = Number(stream_count) > 0 ? Number(stream_count) : 1;

    res.setHeader('Content-Type', 'application/x-ndjson');

    for (let seq = 1; seq <= count; seq++) {
      if (delay > 0) {
        await sleep(delay);
      }
      res.write(JSON.stringify(buildPingResponse(name, response_bytes, seq)) + '\n');
    }
    res.end();
  });

  app.get('/health', (req, res) => res.send('ok'));

  // Backlog large enough to absorb short connection bursts from k6's
  // constant-arrival-rate executor at high RPS instead of dropping SYNs.
  const server = app.listen(REST_PORT, 1024, () => {
    console.log(`REST server listening on http://0.0.0.0:${REST_PORT}`);
  });

  // Node's default keepAliveTimeout (5s) can race with k6 reusing a
  // keep-alive socket right as the server decides to close it as idle,
  // producing intermittent ECONNRESET/"socket hang up" failures during
  // longer load tests. Keep connections alive well beyond typical test
  // durations, and keep headersTimeout comfortably above that.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  return server;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

startGrpcServer();
startRestServer();
