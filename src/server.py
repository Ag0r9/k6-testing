import asyncio
import json
import os
import signal
import time
from typing import Any, AsyncIterator

import grpc
import uvicorn
from fastapi import FastAPI
from fastapi.responses import PlainTextResponse, StreamingResponse
from pydantic import BaseModel

import quickpizza_pb2
import quickpizza_pb2_grpc

PingResponseMessage = getattr(quickpizza_pb2, "PingResponse")


GRPC_PORT = int(os.getenv("GRPC_PORT", "50051"))
REST_PORT = int(os.getenv("REST_PORT", "3000"))


def make_payload(bytes_count: int) -> str:
    size = int(bytes_count) if int(bytes_count) > 0 else 0
    return "x" * size


def build_ping_response(name: str, response_bytes: int, seq: int) -> Any:
    return PingResponseMessage(
        name=name or "",
        payload=make_payload(response_bytes),
        server_time_ms=int(time.time() * 1000),
        seq=seq,
    )


class PingRequestModel(BaseModel):
    name: str = ""
    response_bytes: int = 0
    server_delay_ms: int = 0
    stream_count: int = 1


def response_to_dict(response: Any) -> dict:
    return {
        "name": response.name,
        "payload": response.payload,
        "server_time_ms": response.server_time_ms,
        "seq": response.seq,
    }


class BenchmarkServicer(quickpizza_pb2_grpc.BenchmarkServicer):
    async def Ping(self, request: Any, context: grpc.aio.ServicerContext) -> Any:
        delay = int(request.server_delay_ms) if int(request.server_delay_ms) > 0 else 0
        if delay > 0:
            await asyncio.sleep(delay / 1000)
        return build_ping_response(request.name, request.response_bytes, 1)

    async def PingStream(
        self, request: Any, context: grpc.aio.ServicerContext
    ) -> AsyncIterator[Any]:
        delay = int(request.server_delay_ms) if int(request.server_delay_ms) > 0 else 0
        count = int(request.stream_count) if int(request.stream_count) > 0 else 1

        for seq in range(1, count + 1):
            if delay > 0:
                await asyncio.sleep(delay / 1000)
            yield build_ping_response(request.name, request.response_bytes, seq)


app = FastAPI()


@app.get("/health", response_class=PlainTextResponse)
async def health() -> str:
    return "ok"


@app.post("/ping")
async def ping(body: PingRequestModel) -> dict:
    delay = int(body.server_delay_ms) if int(body.server_delay_ms) > 0 else 0
    if delay > 0:
        await asyncio.sleep(delay / 1000)
    return response_to_dict(build_ping_response(body.name, body.response_bytes, 1))


@app.post("/ping/stream")
async def ping_stream(body: PingRequestModel) -> StreamingResponse:
    delay = int(body.server_delay_ms) if int(body.server_delay_ms) > 0 else 0
    count = int(body.stream_count) if int(body.stream_count) > 0 else 1

    async def stream_rows() -> AsyncIterator[str]:
        for seq in range(1, count + 1):
            if delay > 0:
                await asyncio.sleep(delay / 1000)
            row = response_to_dict(build_ping_response(body.name, body.response_bytes, seq))
            yield json.dumps(row) + "\n"

    return StreamingResponse(stream_rows(), media_type="application/x-ndjson")


async def start_grpc_server() -> grpc.aio.Server:
    server = grpc.aio.server(
        options=[
            ("grpc.max_concurrent_streams", 1000),
            ("grpc.keepalive_time_ms", 30000),
            ("grpc.keepalive_timeout_ms", 10000),
            ("grpc.http2.min_ping_interval_without_data_ms", 10000),
            ("grpc.max_connection_idle_ms", 120000),
        ]
    )
    quickpizza_pb2_grpc.add_BenchmarkServicer_to_server(BenchmarkServicer(), server)
    server.add_insecure_port(f"0.0.0.0:{GRPC_PORT}")
    await server.start()
    print(f"gRPC server listening on 0.0.0.0:{GRPC_PORT}")
    return server


async def main() -> None:
    grpc_server = await start_grpc_server()

    config = uvicorn.Config(app=app, host="0.0.0.0", port=REST_PORT, log_level="info")
    rest_server = uvicorn.Server(config)

    stop_event = asyncio.Event()

    def handle_stop_signal() -> None:
        if not stop_event.is_set():
            stop_event.set()

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, handle_stop_signal)

    rest_task = asyncio.create_task(rest_server.serve())
    stop_task = asyncio.create_task(stop_event.wait())

    done, pending = await asyncio.wait({rest_task, stop_task}, return_when=asyncio.FIRST_COMPLETED)

    if stop_task in done:
        rest_server.should_exit = True
        await rest_task

    for task in pending:
        task.cancel()

    await grpc_server.stop(grace=1)


if __name__ == "__main__":
    asyncio.run(main())