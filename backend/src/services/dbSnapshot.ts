import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { createPrismaClient } from "../db";
import type { PrismaClient } from "../generated/prisma/client";
import { resolveDataDir } from "./dbPath";

const SNAPSHOT_TMP_DIR = path.join(resolveDataDir(), "backup-tmp");
fs.mkdirSync(SNAPSHOT_TMP_DIR, { recursive: true });
// A process killed between creating a snapshot and deleting it leaves the
// file behind - same startup sweep as RESTORE_TMP_DIR in routes/auth.ts.
for (const f of fs.readdirSync(SNAPSHOT_TMP_DIR)) {
  fs.unlinkSync(path.join(SNAPSHOT_TMP_DIR, f));
}

// Copying (or streaming) the live database file is not safe: a sensor
// reading written halfway through leaves the copy with pages from two
// different moments, and SQLite then calls it malformed. VACUUM INTO writes
// a consistent copy under SQLite's own locking.
//
// It runs on a connection of its own because VACUUM is refused inside a
// transaction, and the shared client may have one open. The caller deletes
// the returned file.
export async function createDbSnapshot(dbPath: string): Promise<string> {
  const dest = path.join(SNAPSHOT_TMP_DIR, `snapshot-${randomUUID()}.sqlite`);
  const client = createPrismaClient(dbPath);
  try {
    await client.$executeRawUnsafe(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  } catch (err) {
    fs.rmSync(dest, { force: true });
    throw err;
  } finally {
    await client.$disconnect();
  }
  return dest;
}

async function passesIntegrityCheck(client: PrismaClient): Promise<boolean> {
  try {
    const rows = await client.$queryRawUnsafe<{ integrity_check: string }[]>("PRAGMA integrity_check");
    return rows.length === 1 && rows[0].integrity_check === "ok";
  } catch {
    return false;
  }
}

// Backups downloaded before createDbSnapshot() existed can be damaged. When
// only an index is out of step with its table the rows are all still there,
// so rebuild the indexes before giving up on what may be the only backup.
export async function ensureIntactDb(client: PrismaClient): Promise<boolean> {
  if (await passesIntegrityCheck(client)) return true;
  try {
    await client.$executeRawUnsafe("REINDEX");
  } catch {
    return false;
  }
  return passesIntegrityCheck(client);
}
