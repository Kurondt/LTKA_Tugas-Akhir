FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.7.8 /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY ai_service ./ai_service
RUN groupadd --gid 10001 app && useradd --create-home --uid 10001 --gid 10001 app
USER 10001:10001
EXPOSE 8001
CMD ["/app/.venv/bin/uvicorn", "ai_service.main:app", "--host", "0.0.0.0", "--port", "8001"]
