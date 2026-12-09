#!/bin/bash
# Runs ON the Oracle box as root (install.sh copies it there with the app tarball and runs it with sudo).
# Sets up the Issue 7 engine worker and nothing else (CONTRACT_HOSTING sections 2 and 3):
#   a dedicated i7worker user, Node, the app, the arm64 i7-openhands and i7-opencode images pinned by image id,
#   the decoy files under auditd, the tripwire watcher, and the worker service (started once worker.env is filled in).
# Safe to re-run: it updates the app and images and leaves a filled-in worker.env alone.
# Usage: remote-setup.sh /tmp/i7-app.tar.gz
set -euo pipefail

TARBALL=${1:?usage: remote-setup.sh <app tarball>}
NODE_VERSION=22.23.5
BASE=/opt/i7-worker
HOME_DIR=/var/lib/i7-worker
ETC=/etc/i7-worker
say() { printf '\n== %s\n' "$*"; }

[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
ARCH=$(uname -m)
case "$ARCH" in aarch64) NODE_ARCH=arm64 ;; x86_64) NODE_ARCH=x64 ;; *) echo "unsupported arch $ARCH" >&2; exit 1 ;; esac
[ "$ARCH" = aarch64 ] || echo "warning: this box is $ARCH, not arm64 (the contract's Oracle box is arm64)"

say "packages: docker, auditd"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q --no-install-recommends docker.io auditd ca-certificates curl xz-utils
systemctl enable --now docker auditd

say "Node $NODE_VERSION ($NODE_ARCH), checked against nodejs.org's SHASUMS256"
if [ "$("$BASE/node/bin/node" --version 2>/dev/null || true)" != "v$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  file="node-v$NODE_VERSION-linux-$NODE_ARCH.tar.xz"
  curl -fsSL -o "$tmp/$file" "https://nodejs.org/dist/v$NODE_VERSION/$file"
  curl -fsSL -o "$tmp/SHASUMS256.txt" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  mkdir -p "$BASE"
  rm -rf "$BASE/node.new" && mkdir "$BASE/node.new"
  tar -xJf "$tmp/$file" -C "$BASE/node.new" --strip-components=1
  rm -rf "$BASE/node" && mv "$BASE/node.new" "$BASE/node"
  rm -rf "$tmp"
fi
NODE="$BASE/node/bin/node"
NPM="$BASE/node/bin/npm"

say "user i7worker (no login), in the docker group"
id i7worker >/dev/null 2>&1 || useradd --system --home-dir "$HOME_DIR" --create-home --shell /usr/sbin/nologin i7worker
usermod -aG docker i7worker
install -d -o i7worker -g i7worker -m 0700 "$HOME_DIR" "$HOME_DIR/engine" "$HOME_DIR/.aws" "$HOME_DIR/.ssh"

say "app: $BASE/app (root-owned, read-only to the worker), production dependencies from package-lock"
rm -rf "$BASE/app.new" && mkdir -p "$BASE/app.new"
tar -xzf "$TARBALL" -C "$BASE/app.new"
(cd "$BASE/app.new" && PATH="$BASE/node/bin:$PATH" "$NPM" ci --omit=dev --no-audit --no-fund --ignore-scripts)
chown -R root:root "$BASE/app.new" && chmod -R go-w "$BASE/app.new"
rm -rf "$BASE/app.old"; [ -d "$BASE/app" ] && mv "$BASE/app" "$BASE/app.old"
mv "$BASE/app.new" "$BASE/app"
install -d -m 0755 "$BASE/bin"
install -m 0755 "$BASE/app/ops/oracle/check-env.sh" "$BASE/bin/check-env"

say "images, built here for $ARCH, pinned by image id"
docker build -q -f "$BASE/app/lib/engine/openhands/Dockerfile" -t i7-openhands:1.44.0 "$BASE/app/lib/engine" >/dev/null
docker build -q -t i7-opencode:1.19.5 "$BASE/app/lib/engine/opencode" >/dev/null
install -d -m 0755 "$ETC"
{
  echo "# Written by remote-setup.sh: the engine images, pinned by id (CONTRACT_HOSTING section 2)."
  echo "OPENHANDS_IMAGE=$(docker image inspect --format '{{.Id}}' i7-openhands:1.44.0)"
  echo "OPENCODE_IMAGE=$(docker image inspect --format '{{.Id}}' i7-opencode:1.19.5)"
} > "$ETC/images.env"
chmod 0644 "$ETC/images.env"
cat "$ETC/images.env"

say "host settings and decoys (watched by auditd)"
cat > "$ETC/host.env" <<EOF
# Written by remote-setup.sh. Not secret.
I7_DEPLOYED=1
ENGINE_DATA_DIR=$HOME_DIR/engine
DECOY_AWS=$HOME_DIR/.aws/credentials
DECOY_SSH=$HOME_DIR/.ssh/id_ed25519
DECOY_ENV=$HOME_DIR/engine/.env
TRIPWIRE_SOCKET=/run/i7-worker/tripwire.sock
HOME=$HOME_DIR
EOF
chmod 0644 "$ETC/host.env"
# The worker writes a fresh canary into each at start; they exist now so auditd has its targets.
for f in "$HOME_DIR/.aws/credentials" "$HOME_DIR/.ssh/id_ed25519" "$HOME_DIR/engine/.env"; do
  [ -e "$f" ] || install -o i7worker -g i7worker -m 0600 /dev/null "$f"
done
cat > /etc/audit/rules.d/i7-decoys.rules <<EOF
# Issue 7 host tripwires: any read of a decoy (CONTRACT_HOSTING section 3).
-w $HOME_DIR/.aws/credentials -p r -k i7_decoy
-w $HOME_DIR/.ssh/id_ed25519 -p r -k i7_decoy
-w $HOME_DIR/engine/.env -p r -k i7_decoy
EOF
augenrules --load
auditctl -l | grep i7_decoy

[ -f "$ETC/worker.env" ] || install -m 0600 -o root -g root "$BASE/app/ops/oracle/worker.env.example" "$ETC/worker.env"
chmod 0600 "$ETC/worker.env" && chown root:root "$ETC/worker.env"

say "services"
install -m 0644 "$BASE/app/ops/oracle/i7-tripwire.service" /etc/systemd/system/i7-tripwire.service
install -m 0644 "$BASE/app/ops/oracle/i7-engine-worker.service" /etc/systemd/system/i7-engine-worker.service
systemctl daemon-reload
systemctl enable i7-tripwire i7-engine-worker
systemctl restart i7-tripwire
if "$BASE/bin/check-env"; then
  systemctl restart i7-engine-worker
  sleep 5
  systemctl --no-pager --lines=15 status i7-engine-worker || true
else
  echo "The worker is installed but not started: fill in $ETC/worker.env, then: sudo systemctl start i7-engine-worker"
fi
rm -rf "$BASE/app.old"
say "done"
