# The Best engine's image, buildable on any architecture (CONTRACT_HOSTING section 2: arm64 on Oracle).
# The same OpenHands SDK 1.44.0 the spike image carries, plus the same headless driver. constraints.txt is the spike
# image's own `pip freeze`, so every package pip resolves for openhands-sdk and openhands-tools gets the version the
# spike ran with. fastmcp is named because the SDK imports its client, which the spike image had through agent-server.
# Started only as `docker run ...containerArgs(...) <image>`: no network, read-only root, a non-root uid, the run's
# gateway socket the only way out. No provider key is ever in here.
# Build from lib/engine:  docker build -f openhands/Dockerfile -t i7-openhands:1.44.0 .
FROM python:3.13-slim-trixie
RUN apt-get update && apt-get install -y --no-install-recommends tmux bash git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY openhands/constraints.txt /tmp/constraints.txt
RUN pip install --no-cache-dir -c /tmp/constraints.txt openhands-sdk==1.44.0 openhands-tools==1.44.0 fastmcp \
  && pip check \
  && rm /tmp/constraints.txt
# The driver looks in /home/openhands/.local for the spike image's packages; here they are system-wide, and the home
# folder exists only so that path stays harmless. The container runs as the host's own non-root uid (sandbox.mjs).
RUN useradd --uid 10001 --create-home --home-dir /home/openhands openhands && chmod 0711 /home/openhands
COPY oh-driver.py /driver/oh-driver.py
RUN chmod 0444 /driver/oh-driver.py
LABEL org.opencontainers.image.version="1.44.0"
USER 10001:10001
ENTRYPOINT ["python3", "/driver/oh-driver.py"]
