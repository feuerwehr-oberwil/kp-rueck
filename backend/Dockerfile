FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

WORKDIR /app

# Install system dependencies.
#
# postgresql-client comes from PGDG, not from Debian, and the major version is PINNED. Debian
# bookworm ships client 15; production runs Postgres 17.x, and pg_dump 15 does not dump a 17
# server — it refuses with "aborting because of server version mismatch". That would make
# start.sh's pre-migration snapshot fail exactly when it is needed, so the client is pinned one
# major AHEAD of the compose database (16) and level with production (17). A newer client
# against an older server is supported; the reverse is not. Raise this before raising the
# server, never after.
ARG PG_CLIENT_MAJOR=17
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl gnupg bash gosu \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
       | gpg --dearmor -o /usr/share/keyrings/pgdg.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
       > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends \
       "postgresql-client-${PG_CLIENT_MAJOR}" age \
    && apt-get purge -y gnupg && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

# The app runs as this user: entrypoint.sh drops to it with gosu. It owns only what the app
# writes: its home (the uv cache), /mnt/data (photos, map layers and snapshots – a mounted volume is chowned
# again by entrypoint.sh) and /app/data (the photo directory while PHOTOS_DIR is unset).
# Code and virtualenv below stay root's, so the app can read them and cannot change them.
# No `chown -R` over /app: it rewrites every file, and the layer then holds a second copy of
# the virtualenv and the code (223 MB of a 706 MB image, 04.12.2026).
RUN groupadd -r appuser && useradd -r -g appuser -m appuser \
    && install -d -o appuser -g appuser \
       /home/appuser/.cache /home/appuser/.cache/uv /mnt/data /mnt/data/photos /mnt/data/map-layers /app/data

# Copy dependency files
COPY pyproject.toml uv.lock ./

# Install dependencies using uv. Bytecode is compiled here, not at the first start: the app
# user cannot write next to these files, and a new container does not start by compiling them.
RUN uv sync --frozen --no-dev --compile-bytecode

# Copy application code
COPY . .

# Make scripts executable, and compile the app's own bytecode for the same reason as above
RUN chmod +x start.sh start-dev.sh entrypoint.sh \
    && .venv/bin/python -m compileall -q app alembic

# Set environment variable for uv cache
ENV UV_CACHE_DIR=/home/appuser/.cache/uv
# Dependencies are frozen into the image. Startup must never resolve packages or fetch
# development tools, including when the station boots without an internet connection.
ENV UV_NO_SYNC=true

# The commit /health reports (Settings.commit). The image workflows pass GIT_SHA; Railway
# passes RAILWAY_GIT_COMMIT_SHA to a declared ARG. Last, so a new commit reuses every layer above.
ARG GIT_SHA=""
ARG RAILWAY_GIT_COMMIT_SHA=""
ENV GIT_SHA=${GIT_SHA:-$RAILWAY_GIT_COMMIT_SHA}

# Expose port (Railway will set PORT env var)
EXPOSE ${PORT:-8000}

# Entrypoint fixes volume permissions then drops to appuser via gosu
ENTRYPOINT ["./entrypoint.sh"]

# Run the startup script
CMD ["./start.sh"]
