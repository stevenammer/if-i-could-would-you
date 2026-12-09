# The OpenCode engine's image (CONTRACT_BAKEOFF section 1): Node 22 + OpenCode, pinned, plus the headless driver.
# Started only as `docker run ...containerArgs(...) i7-opencode:1.19.5`: no network, read-only root, the host's own
# non-root uid, the run's gateway socket the only way out. No provider key is ever in here.
FROM node:22-bookworm-slim
ARG OPENCODE_VERSION=1.19.5
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g opencode-ai@${OPENCODE_VERSION} --no-audit --no-fund \
  && npm cache clean --force
COPY oc-driver.mjs /driver/oc-driver.mjs
RUN chmod 0444 /driver/oc-driver.mjs
LABEL org.opencontainers.image.version="${OPENCODE_VERSION}"
USER 65532:65532
ENTRYPOINT []
CMD ["node", "/driver/oc-driver.mjs"]
