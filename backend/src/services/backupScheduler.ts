import fs from "fs";
import path from "path";
import { prisma } from "../db";
import { resolveDbPath, resolveDataDir } from "./dbPath";
import { createDbSnapshot } from "./dbSnapshot";
import { sendEmail } from "./notifier";

// resolveDataDir(), not a hardcoded "../../data": on Docker they coincide,
// but on the native Windows/Linux installs the actual data dir is
// elsewhere (/var/lib/racktemp/data, %ProgramData%\RackTemp\data) — the
// hardcoded path was writing scheduled backups outside it there.
export const BACKUPS_DIR = path.join(resolveDataDir(), "backups");
fs.mkdirSync(BACKUPS_DIR, { recursive: true });
// Left behind when the process stops halfway through performBackup().
for (const f of fs.readdirSync(BACKUPS_DIR)) {
  if (f.endsWith(".partial")) fs.unlinkSync(path.join(BACKUPS_DIR, f));
}

const CHECK_INTERVAL_MS = 15 * 60 * 1000;

export async function getBackupSettings() {
  return prisma.backupSettings.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1 },
  });
}

export function listBackups() {
  return fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => f.endsWith(".sqlite"))
    .map((name) => {
      const stat = fs.statSync(path.join(BACKUPS_DIR, name));
      return { name, size: stat.size, createdAt: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function pruneOldBackups(retentionCount: number) {
  const files = listBackups();
  for (const file of files.slice(retentionCount)) {
    fs.unlinkSync(path.join(BACKUPS_DIR, file.name));
  }
}

// Used both by the scheduler and by the "Backup now" button in Settings:
// same logic, the only difference is who calls it.
export async function performBackup(emailIt: boolean): Promise<{ name: string; emailed: boolean } | null> {
  const dbPath = resolveDbPath();
  if (!dbPath || !fs.existsSync(dbPath)) return null;

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `racktemp-backup-${stamp}.sqlite`;
  const dest = path.join(BACKUPS_DIR, name);
  const snapshot = await createDbSnapshot(dbPath);
  // Copy under a temporary name, then rename: a copy cut short (disk full,
  // crash) never shows up in the list as if it were a good backup. Not a
  // direct move, since the backups folder can be a mount of its own.
  const partial = `${dest}.partial`;
  try {
    await fs.promises.copyFile(snapshot, partial);
    fs.renameSync(partial, dest);
  } finally {
    fs.rmSync(snapshot, { force: true });
    fs.rmSync(partial, { force: true });
  }

  const settings = await getBackupSettings();
  await prisma.backupSettings.update({ where: { id: 1 }, data: { lastBackupAt: new Date() } });
  pruneOldBackups(settings.retentionCount);

  let emailed = false;
  if (emailIt) {
    emailed = await sendEmail(
      "RackTemp — settings backup",
      `Automatic backup attached (${name}). It is a full copy of the database: sensors, readings, thresholds, notifications and login. The key that decrypts the MFA secret and the notification passwords is not included — it is the file "field-encryption-key" in the server's data folder.`,
      [{ filename: name, path: dest }]
    );
  }

  return { name, emailed };
}

export function startBackupScheduler() {
  // The whole tick sits in the try: a failing settings read used to be an
  // unhandled rejection, which terminates the Node process.
  setInterval(async () => {
    try {
      const settings = await getBackupSettings();
      if (!settings.enabled) return;

      const dueAt = settings.lastBackupAt
        ? settings.lastBackupAt.getTime() + settings.intervalHours * 3600_000
        : 0;
      if (Date.now() < dueAt) return;

      const result = await performBackup(settings.emailOnBackup);
      if (result && settings.emailOnBackup && !result.emailed) {
        console.warn("[backup] backup created but not emailed: email notifications are off or incomplete");
      }
    } catch (err) {
      console.error("[backup] scheduled backup failed", err);
    }
  }, CHECK_INTERVAL_MS);
}
