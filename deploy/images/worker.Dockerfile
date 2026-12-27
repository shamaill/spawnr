FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY worker/pyproject.toml worker/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY worker/src src
RUN uv sync --frozen --no-dev --no-editable
USER 1000
# Not "uv run", so that a stop signal reaches the worker itself.
CMD ["/app/.venv/bin/spawnr-worker", "run"]
