#!/usr/bin/env bash
# Installs RackTemp as a systemd service. Must be run (as root) from the
# folder extracted from racktemp-linux-x64.tar.gz or, without the web pages,
# racktemp-headless-linux-x64.tgz — it uses paths
# relative to itself (node/, backend/, racktemp.service next to this
# script), there's no need to be in any particular location on the filesystem.
#
# Idempotent: rerunning it (e.g. after extracting a newer version
# of the tarball) updates the program without touching the existing data in
# /var/lib/racktemp nor regenerating the SESSION_SECRET that's already there.

set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Root required: sudo ./install.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="/opt/racktemp"
DATA_DIR="/var/lib/racktemp/data"
ENV_FILE="$INSTALL_DIR/backend/.env"
COMMAND="/usr/local/bin/racktemp"

if [ "$SCRIPT_DIR" = "$INSTALL_DIR" ]; then
  echo "Extract the tarball somewhere other than $INSTALL_DIR and run install.sh from there." >&2
  exit 1
fi

echo "== Service user =="
if ! id racktemp >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin racktemp
  echo "Created system user 'racktemp'."
else
  echo "User 'racktemp' already present."
fi

echo "== Copying program files to $INSTALL_DIR =="
# On an update the service is still running from these files: Linux refuses to
# overwrite a program in use. It's started again at the end. The old copies go
# first, so no file of the previous version is left behind (.env stays).
systemctl stop racktemp 2>/dev/null || true
for old in node backend/dist backend/public backend/node_modules backend/prisma; do
  rm -rf "${INSTALL_DIR:?}/$old"
done
mkdir -p "$INSTALL_DIR"
cp -r "$SCRIPT_DIR/node" "$INSTALL_DIR/"
mkdir -p "$INSTALL_DIR/backend"
cp -r "$SCRIPT_DIR/backend/dist" "$INSTALL_DIR/backend/"
if [ -d "$SCRIPT_DIR/backend/public" ]; then
  cp -r "$SCRIPT_DIR/backend/public" "$INSTALL_DIR/backend/"
fi
cp -r "$SCRIPT_DIR/backend/node_modules" "$INSTALL_DIR/backend/"
cp -r "$SCRIPT_DIR/backend/prisma" "$INSTALL_DIR/backend/"
cp "$SCRIPT_DIR/backend/prisma.config.ts" "$INSTALL_DIR/backend/"
cp "$SCRIPT_DIR/backend/package.json" "$INSTALL_DIR/backend/package.json"

echo "== Data in $DATA_DIR =="
mkdir -p "$DATA_DIR"

if [ ! -f "$ENV_FILE" ]; then
  echo "== Generating configuration (.env) =="
  SESSION_SECRET="$(openssl rand -hex 32 2>/dev/null || head -c48 /dev/urandom | base64)"
  cat > "$ENV_FILE" <<EOF
PORT=7431
DATABASE_URL=file:$DATA_DIR/db.sqlite
SESSION_SECRET=$SESSION_SECRET
DEPLOY_TARGET=linux
EOF
  chmod 600 "$ENV_FILE"
else
  echo "Existing .env, leaving it alone (update, not first install)."
fi

# Only the headless edition has the command. Removed first, so installing the
# other edition over it leaves nothing behind. The mark tells our file from
# anything else with the same name.
MARK="# Written by RackTemp's install.sh"
if grep -qsF "$MARK" "$COMMAND"; then
  rm -f "$COMMAND"
fi
HEADLESS=0
if [ ! -d "$SCRIPT_DIR/backend/public" ]; then
  HEADLESS=1
  if [ -e "$COMMAND" ]; then
    echo "$COMMAND is already there and isn't ours, leaving it alone. Use this instead:" >&2
    echo "  $INSTALL_DIR/node/bin/node $INSTALL_DIR/backend/dist/cli/index.js" >&2
  else
    echo "== Command $COMMAND =="
    # The port is copied here because normal users can't read .env.
    PORT="$(sed -n 's/^PORT=\([0-9]*\).*/\1/p' "$ENV_FILE" | tail -n 1)"
    cat > "$COMMAND" <<EOF
#!/bin/sh
$MARK
PORT="\${PORT:-${PORT:-7431}}" exec "$INSTALL_DIR/node/bin/node" "$INSTALL_DIR/backend/dist/cli/index.js" "\$@"
EOF
    chmod 755 "$COMMAND"
  fi
fi

# racktemp only needs to run the program, not modify it — root:root on
# INSTALL_DIR means an RCE in the app can't rewrite its own dist/ or
# node_modules/ for persistence. Only the data dir needs to be writable by
# the service (systemd's own ReadWritePaths=/var/lib/racktemp backs that
# up), and .env needs its own ownership since it lives under INSTALL_DIR
# but the service still has to read it at startup.
chown -R root:root "$INSTALL_DIR"
chown -R racktemp:racktemp /var/lib/racktemp
chown racktemp:racktemp "$ENV_FILE"
chmod 600 "$ENV_FILE"

# UMask=0077 in racktemp.service only applies to files the service creates
# from now on - an existing install already has db.sqlite/backups/etc left
# world-readable (0644, the previous default) from before that was added.
# go-rwx here closes that retroactively on every upgrade, not just fresh
# installs, without touching directory listability for racktemp itself.
chmod -R go-rwx /var/lib/racktemp

echo "== systemd service =="
cp "$SCRIPT_DIR/racktemp.service" /etc/systemd/system/racktemp.service
systemctl daemon-reload
systemctl enable --now racktemp

echo "== Firewall (best-effort) =="
if command -v ufw >/dev/null 2>&1; then
  ufw allow 7431/tcp || true
elif command -v firewall-cmd >/dev/null 2>&1; then
  firewall-cmd --permanent --add-port=7431/tcp || true
  firewall-cmd --reload || true
fi

echo ""
if [ "$HEADLESS" -eq 1 ]; then
  echo "Done. RackTemp is running, without web pages."
else
  echo "Done. RackTemp at https://$(hostname -I 2>/dev/null | awk '{print $1}' || echo localhost):7431"
fi
echo "Status:     systemctl status racktemp"
echo "Log:        journalctl -u racktemp -f"
if [ "$HEADLESS" -eq 1 ]; then
  echo "First access: sudo racktemp setup"
else
  echo "First login: admin / admin (you'll be asked to change it right away)."
fi
