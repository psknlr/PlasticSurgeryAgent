# PlastiCraft's API and workspace server, as deploy/cloudflare runs it in a Cloudflare container behind the Worker that
# signs people in at the workspace's own hostname (SITE_URL; plasti.impf.ai is the public capture page on GitHub Pages).
# The Worker starts it with PLASTICRAFT_GATEWAY_TOKEN and sends that token
# with every request it forwards; the server answers nothing else (plasticraft/api/app.py, GatewayOnly). The demo's data
# are synthetic and live in memory: a container that went to sleep starts again from the seeded demo.
#
#   docker build -t plasticraft .
#   docker run --rm -p 8080:8080 -e PLASTICRAFT_GATEWAY_TOKEN="$(openssl rand -hex 24)" plasticraft
#
# The base image by digest (python:3.12-slim, the one TaoChronos's containers use), and FastAPI and uvicorn from the
# hashed lockfile deploy/requirements.txt: the same bytes each build. The engine needs only the standard library, and
# runs from its source tree: nothing is built.
FROM python:3.12-slim@sha256:12316debbfb86890f6b2d825820612741ba527ad5a44e3902759141d572bfe8f
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONPATH=/srv/plasticraft PLASTICRAFT_DEMO=1
WORKDIR /srv/plasticraft
COPY deploy/requirements.txt /tmp/requirements.txt
RUN pip install --require-hashes -r /tmp/requirements.txt && rm /tmp/requirements.txt
COPY plasticraft ./plasticraft
# the server runs unprivileged: its database is in memory, captures and twins go to a private temporary directory
# (plasticraft/twin/jobs.py), and the code stays root's
RUN python -c "import plasticraft.api.app" \
    && useradd --system --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin plasticraft
USER 10001:10001
EXPOSE 8080
CMD ["python", "-m", "plasticraft", "serve", "--host", "0.0.0.0", "--port", "8080"]
