import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaClient, prisma } from "../src/db";
import { BACKUPS_DIR, performBackup } from "../src/services/backupScheduler";
import { createDbSnapshot } from "../src/services/dbSnapshot";
import { resolveDbPath } from "../src/services/dbPath";
import { encryptField } from "../src/services/fieldEncryption";
import { sendEmail, sendTelegram } from "../src/services/notifier";
import { ADMIN_PASSWORD, ADMIN_USERNAME, buildApp, createAdmin, resetDb } from "./helpers";

const app = buildApp();
const dataDir = process.env.RACKTEMP_TEST_DATA_DIR!;
const snapshotDir = path.join(dataDir, "backup-tmp");
const workDir = path.join(dataDir, "backups-test");
const SETUP_TOKEN = "abcd1234";
// Encrypted with a key that isn't this server's.
const FOREIGN_SECRET = `enc:v1:${[12, 16, 8].map((n) => Buffer.alloc(n, 7).toString("base64")).join(":")}`;

async function loginAdmin() {
  const agent = request.agent(app);
  await agent.post("/api/auth/login").send({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD });
  return agent;
}

async function integrity(file: string) {
  const client = createPrismaClient(file);
  try {
    const rows = await client.$queryRawUnsafe<{ integrity_check: string }[]>("PRAGMA integrity_check");
    return rows.map((r) => r.integrity_check);
  } finally {
    await client.$disconnect();
  }
}

async function addReadings(count: number) {
  const sensor = await prisma.sensor.upsert({ where: { apiKey: "k1" }, update: {}, create: { name: "rack-a", apiKey: "k1" } });
  await prisma.reading.createMany({
    data: Array.from({ length: count }, (_, i) => ({ sensorId: sensor.id, temperature: 20 + (i % 10), humidity: 40 })),
  });
}

beforeEach(async () => {
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  await resetDb();
  await prisma.notificationConfig.deleteMany();
  await createAdmin();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("database snapshot", () => {
  it("is a complete copy even while a transaction is open on the live database", async () => {
    await addReadings(50);
    const snapshot = await prisma.$transaction(async (tx) => {
      await tx.sensor.create({ data: { name: "uncommitted", apiKey: "k2" } });
      return createDbSnapshot(resolveDbPath()!);
    });

    expect(await integrity(snapshot)).toEqual(["ok"]);
    const client = createPrismaClient(snapshot);
    expect(await client.reading.count()).toBe(50);
    expect(await client.sensor.count()).toBe(1);
    await client.$disconnect();
    fs.rmSync(snapshot);
  });
});

describe("on-demand backup", () => {
  it("sends an intact database and removes its temporary copy", async () => {
    await addReadings(20);
    const agent = await loginAdmin();
    const res = await agent.post("/api/system/backup").buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toMatch(/racktemp-backup-[\d-]+\.sqlite/);

    const file = path.join(workDir, "download.sqlite");
    fs.writeFileSync(file, res.body);
    expect(await integrity(file)).toEqual(["ok"]);
    await vi.waitFor(() => expect(fs.readdirSync(snapshotDir)).toEqual([]));
  });
});

describe("saved backup", () => {
  it("writes an intact file and says when it was not emailed", async () => {
    const result = await performBackup(true);
    expect(result?.emailed).toBe(false);
    expect(await integrity(path.join(BACKUPS_DIR, result!.name))).toEqual(["ok"]);
    expect(fs.readdirSync(BACKUPS_DIR).filter((f) => f.endsWith(".partial"))).toEqual([]);
    expect(fs.readdirSync(snapshotDir)).toEqual([]);
  });
});

describe("restore", () => {
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  async function startSetup() {
    await resetDb();
    await prisma.notificationConfig.deleteMany();
    await createAdmin({ mustChangePassword: true, bootstrapTokenHash: await bcrypt.hash(SETUP_TOKEN, 4) });
    return loginAdmin();
  }

  function upload(agent: Awaited<ReturnType<typeof loginAdmin>>, file: string) {
    return agent.post("/api/auth/restore-backup").field("bootstrapToken", SETUP_TOKEN).attach("backup", file);
  }

  async function saveBackup(name: string) {
    const snapshot = await createDbSnapshot(resolveDbPath()!);
    const file = path.join(workDir, name);
    fs.copyFileSync(snapshot, file);
    fs.rmSync(snapshot);
    return file;
  }

  // What a download torn by a write looks like: one page of the file comes
  // from an earlier moment than the rest.
  async function tear(kind: "index" | "table") {
    await addReadings(5);
    const before = fs.readFileSync(resolveDbPath()!);
    await addReadings(5);
    const after = fs.readFileSync(resolveDbPath()!);
    const [{ page }] = await prisma.$queryRaw<{ page: bigint }[]>`
      SELECT rootpage AS page FROM sqlite_master WHERE tbl_name = 'Reading' AND type = ${kind} LIMIT 1`;
    const pageSize = after.readUInt16BE(16);
    const start = (Number(page) - 1) * pageSize;
    if (kind === "index") before.copy(after, start, start, start + pageSize);
    else after.fill(1, start, start + pageSize);
    const file = path.join(workDir, `torn-${kind}.sqlite`);
    fs.writeFileSync(file, after);
    expect(await integrity(file).catch(() => ["malformed"])).not.toEqual(["ok"]);
    return file;
  }

  it("brings the data back and restarts", async () => {
    await addReadings(7);
    const file = await saveBackup("good.sqlite");
    const agent = await startSetup();
    expect(await prisma.reading.count()).toBe(0);

    const res = await upload(agent, file);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, restarting: true, unreadable: { mfa: false, notifications: false } });
    expect(await prisma.reading.count()).toBe(7);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  });

  it("repairs a backup whose only damage is an index", async () => {
    const file = await tear("index");
    const agent = await startSetup();
    const res = await upload(agent, file);
    expect(res.status).toBe(200);
    expect(await integrity(resolveDbPath()!)).toEqual(["ok"]);
    expect(await prisma.reading.count()).toBe(10);
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
  });

  it("refuses a backup with damaged data and keeps the current database", async () => {
    const file = await tear("table");
    const agent = await startSetup();
    const res = await upload(agent, file);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/damaged/);
    expect((await prisma.adminUser.findFirst())?.mustChangePassword).toBe(true);
    expect(exit).not.toHaveBeenCalled();
  });

  it("says which secrets can't be read without the old server's key", async () => {
    await prisma.adminUser.update({ where: { id: 1 }, data: { totpEnabled: true, totpSecret: FOREIGN_SECRET } });
    await prisma.notificationConfig.create({ data: { id: 1, smtpPass: FOREIGN_SECRET } });
    const file = await saveBackup("foreign.sqlite");
    const agent = await startSetup();
    const res = await upload(agent, file);
    expect(res.status).toBe(200);
    expect(res.body.unreadable).toEqual({ mfa: true, notifications: true });
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
  });
});

describe("notification secrets encrypted with another key", () => {
  it("still opens the settings, and saving them back keeps the stored value", async () => {
    await prisma.notificationConfig.create({
      data: { id: 1, smtpPass: FOREIGN_SECRET, telegramToken: encryptField("123456:token") },
    });
    const agent = await loginAdmin();
    const res = await agent.get("/api/notifications/config");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ smtpPass: "****", telegramToken: "12****en", unreadableSecrets: ["smtpPass"] });

    await agent.put("/api/notifications/config").send(res.body).expect(200);
    expect((await prisma.notificationConfig.findUnique({ where: { id: 1 } }))?.smtpPass).toBe(FOREIGN_SECRET);

    const fixed = await agent.put("/api/notifications/config").send({ smtpPass: "new-password" }).expect(200);
    expect(fixed.body.unreadableSecrets).toEqual([]);
  });

  it("names the unreadable secret when it is needed, without blocking the other channel", async () => {
    await prisma.notificationConfig.create({
      data: { id: 1, smtpEnabled: true, smtpHost: "localhost", smtpTo: "a@example.com", smtpPass: FOREIGN_SECRET },
    });
    await expect(sendEmail("s", "t")).rejects.toThrow(/SMTP password can't be decrypted/);
    await expect(sendTelegram("t")).resolves.toBeUndefined();
  });
});
