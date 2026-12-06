FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PATH="/srv/app/.venv/bin:$PATH" \
    PROMPTS_DIR=/srv/prompts \
    KNOWLEDGE_DIR=/srv/knowledge \
    # The app user has no home directory; HuggingFace's downloader (used for the
    # local embedding model) needs a writable cache of its own.
    HF_HOME=/srv/models/hf

WORKDIR /srv/app
COPY apps/ai-service/pyproject.toml apps/ai-service/uv.lock apps/ai-service/.python-version ./
RUN uv sync --frozen --no-dev --no-install-project

COPY apps/ai-service/app ./app
COPY prompts /srv/prompts
COPY knowledge /srv/knowledge

# Writable cache for the local embedding model (mounted as a named volume, which
# inherits this ownership on first use).
RUN useradd --system --uid 10001 app && mkdir -p /srv/models && chown app /srv/models
USER app
EXPOSE 8000
CMD ["uvicorn", "app.server:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
