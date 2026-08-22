# Server image: runs the combined FastAPI (REST) + gRPC benchmark server
# from src/server.py. Used by docker-compose.yml as the "server" service
# that k6 (running in its own container) sends load against.

FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY src/ ./src/

EXPOSE 3000 50051

CMD ["python3", "src/server.py"]
