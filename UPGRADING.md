# Upgrading

How to upgrade, go back and restore a backup, then notes for existing installations affected by
breaking or semi-breaking changes, ordered by the phase that introduced them.

## Before you upgrade

1. **Settings → Backup**: download a backup and keep it somewhere else. It contains sensors, readings,
   settings and the login.
2. Copy the `field-encryption-key` file from the data folder once, if you haven't already (see
   [Backups](./README.md#-backups-and-first-boot-restore)).
3. Note the version you're on: **Settings → Updates**.

Then upgrade:

| Install | How |
|---|---|
| Docker Compose | `git pull`, then `docker compose up -d --build` |
| Portainer | pull the image again and recreate the container |
| Linux | extract the new tarball in a new folder, then `sudo systemctl stop racktemp` and `sudo ./install.sh` |
| Windows | run the new `RackTemp-Setup-X.Y.Z.exe` |

The database is adapted to the new version at the first start. Changes that would lose data are refused:
the app then doesn't start, and the reason is in the logs.

## Going back to the previous version

Install the old version over the same data. The examples use v1.0.8.

**Docker Compose**

```bash
docker compose down
git checkout v1.0.8
docker compose up -d --build
```

To upgrade again later: `git checkout main`, `git pull`.

**Portainer**: in the stack, replace `ghcr.io/hexlions/racktemp:latest` with
`ghcr.io/hexlions/racktemp:v1.0.8` and update the stack. It stays on that version until you put
`:latest` back.

**Linux**: download the tarball of the old version from the [Releases](../../releases), then:

```bash
sudo systemctl stop racktemp
mkdir racktemp-old
tar -xzf racktemp-linux-x64.tar.gz -C racktemp-old
sudo racktemp-old/racktemp-linux-x64/install.sh
```

Don't skip the first command: up to v1.0.8, `install.sh` stops with "Text file busy" if RackTemp is running.

**Windows**: uninstall RackTemp from Windows Settings and answer **Yes** when it asks whether to keep the
data, then run the old `RackTemp-Setup-X.Y.Z.exe` from the [Releases](../../releases).

If the old version doesn't start and its log mentions possible data loss, the newer one stored something the
old one doesn't know. Your data hasn't been changed: put back the backup you took before upgrading, as below.

## Putting a backup back

This replaces the whole database: anything recorded after the backup is lost, and the login is the one from
that day. Stop RackTemp first, and keep a copy of the current `db.sqlite` if you might need it.

**Docker**, from the folder that contains `racktemp-backup.sqlite` (with Portainer, stop and start the
container from there instead of using the first and last command):

```bash
docker stop rack-temp-monitor
docker run --rm --volumes-from rack-temp-monitor -v "$PWD":/backup alpine sh -c \
  'cd /app/backend/data && rm -f db.sqlite-* && cp /backup/racktemp-backup.sqlite db.sqlite && chown 1000:1000 db.sqlite'
docker start rack-temp-monitor
```

**Linux**

```bash
sudo systemctl stop racktemp
sudo sh -c 'rm -f /var/lib/racktemp/data/db.sqlite-*'
sudo install -o racktemp -g racktemp -m 600 racktemp-backup.sqlite /var/lib/racktemp/data/db.sqlite
sudo systemctl start racktemp
```

**Windows**: choose **Exit and stop the service** from the tray icon, go to `C:\ProgramData\RackTemp\data`,
delete any file whose name starts with `db.sqlite-`, replace `db.sqlite` with the backup (same name), then
open RackTemp again.

## Docker: container now runs as a non-root user (FASE 1.4)

The `rack-temp-monitor` container now runs as `node` (uid 1000) instead of
root. If your `rack-temp-data` volume was created by an earlier version
(root-owned files), the app will fail to write to it after upgrading.

Fix, before starting the new version:

```bash
docker compose stop
docker run --rm --volumes-from rack-temp-monitor alpine chown -R 1000:1000 /app/backend/data
docker compose up -d
```

If you're not sure whether this applies to you: it's harmless to run even if
the volume is already owned correctly.

## Sensor API keys / PRTG token: rotate the weak (cuid-based) ones (FASE 3.1)

Sensor API keys and the PRTG integration token used to default to `cuid()` —
not meant to be unguessable credential material (it's k-sortable, embeds a
timestamp and a process/host fingerprint). New sensors/tokens are now
generated with 32 random bytes instead.

Existing installations aren't rotated automatically — run this once after
upgrading:

```bash
cd backend
npm run rotate-keys
```

It only touches keys still in the old cuid format (safe to re-run; does
nothing on a second run) and prints each rotated sensor's new key. **Every
sensor it rotates needs that new key pasted into its setup portal** ([how to
reopen it](./README.md#reopening-the-setup-portal)) — until then, that sensor's readings
will be rejected (401) since the server no longer recognizes its old key.
Same for the PRTG token, if it gets rotated: update it in your PRTG sensor
URL(s).

## Watchtower is no longer part of the default Portainer stack (FASE 5.1)

If you deployed `docker-compose.portainer.yml` before this change, it
included a `watchtower` service that auto-pulled and restarted
`rack-temp-monitor` on every new image. That service has moved to its own
file, [`docker-compose.watchtower.yml`](./docker-compose.watchtower.yml),
deployed separately — re-applying the updated `docker-compose.portainer.yml`
removes Watchtower from that stack. If you still want auto-updates, deploy
the new file as its own Portainer stack alongside the existing one; its
default (`WATCHTOWER_MONITOR_ONLY: "true"`) only notifies instead of
auto-applying — set it to `"false"` to keep the old auto-apply behavior.

Also from this phase: `ghcr.io/hexlions/racktemp:latest` now only moves on
a published release, not on every push to `main` — pull explicitly if you
were relying on `:latest` tracking the newest commit; that's now `:edge`.

## OTA firmware updates are checked against the server's hash (FASE 4.2)

If the `.bin` in Settings → Firmware was uploaded before this backend version, upload it again: the server
now computes its MD5 and sends it with the version check. A sensor with a newer firmware refuses to update
itself when that hash is missing. Sensors with an older firmware don't check it and are not affected.

From firmware `2026-12-26.1` a sensor also needs the server's certificate fingerprint to update itself:
without it, it only logs that an update is available. Copy it from Settings → Network into the
[setup portal](./README.md#reopening-the-setup-portal) of each sensor. Readings are sent either way.
