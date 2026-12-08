# syntax=docker/dockerfile:1.7
# Two-layer image: deps (cached by requirements hash) + app.
# pip packages come from Nexus (BUILD_PIP_INDEX_URL), not public PyPI.

ARG PYTHON_IMAGE=python:3.12-slim-bookworm
ARG BASE_IMAGE=

# ---------- deps ----------
FROM ${PYTHON_IMAGE} AS deps

ARG BUILD_PIP_INDEX_URL=https://nexus.dariasystem.ir/repository/pypi-group/simple
ARG BUILD_PIP_TRUSTED_HOST=nexus.dariasystem.ir

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_INDEX_URL=${BUILD_PIP_INDEX_URL} \
    PIP_TRUSTED_HOST=${BUILD_PIP_TRUSTED_HOST}

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install -r requirements.txt

# ---------- app ----------
FROM ${BASE_IMAGE:-deps} AS app

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    APP_ENV=production

COPY . .
RUN chmod +x entrypoint.sh \
    && useradd --create-home --uid 10001 --shell /usr/sbin/nologin appuser \
    && chown -R appuser:appuser /app

USER appuser

EXPOSE 8000

CMD ["./entrypoint.sh"]
