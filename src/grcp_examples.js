// NOTE: This file is kept only as a reference example showing how to hit
// the public grpc-quickpizza.grafana.com demo service directly with k6.
// It is UNRELATED to the local gRPC vs REST benchmark in this repo (see
// src/server.js and the k6/*.js scripts) and it is NOT wired to any npm
// script. It also will no longer run as-is because src/quickpizza.proto
// was repurposed for the local Benchmark service (Ping/PingStream) used
// by this project's benchmarks.
import grpc from 'k6/net/grpc';
import { check, sleep } from 'k6';

// Download quickpizza.proto for grpc-quickpizza.grafana.com, located at:
// https://raw.githubusercontent.com/grafana/quickpizza/refs/heads/main/proto/quickpizza.proto
// and put it in a separate folder if you want to run this example again.
const client = new grpc.Client();
client.load(null, 'quickpizza.proto');

export default () => {
  client.connect('grpc-quickpizza.grafana.com:443', {
    // plaintext: false
  });

  const data = { ingredients: ['Cheese'], dough: 'Thick' };
  const response = client.invoke('quickpizza.GRPC/RatePizza', data);

  check(response, {
    'status is OK': (r) => r && r.status === grpc.StatusOK,
  });

  console.log(JSON.stringify(response.message));

  client.close();
  sleep(1);
};