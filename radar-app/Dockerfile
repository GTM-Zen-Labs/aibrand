# Build from repo root: docker build -f radar-app/Dockerfile -t radar-backend .
FROM python:3.12-slim-bookworm

RUN pip install --no-cache-dir "psycopg[binary,pool]" google-auth requests

RUN useradd --create-home --uid 1000 app

WORKDIR /app
RUN mkdir -p /app/local/radar_app && chown -R app /app/local

COPY --chown=app tools/loop /app/tools/loop
COPY --chown=app radar-app/server.py radar-app/schema.sql /app/radar-app/
COPY --chown=app radar-app/backend /app/radar-app/backend
COPY --chown=app radar-app/web /app/radar-app/web

USER app
ENV PYTHONUNBUFFERED=1 \
    RADAR_PORT=8787
EXPOSE 8787

CMD ["sh", "-c", "exec python radar-app/server.py --host 0.0.0.0 --port \"${RADAR_PORT:-8787}\""]
