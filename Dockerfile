FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt

# Copy only what the app needs (never .env or .venv).
COPY backend/ backend/
COPY frontend/ frontend/
COPY samples/ samples/

RUN useradd --create-home --uid 10001 app && chown -R app /app
USER app

# Render provides $PORT; default 8000 for local `docker run`.
EXPOSE 8000
CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
