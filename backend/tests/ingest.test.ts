import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { buildApp, resetDb } from "./helpers";

const app = buildApp();
const CHIP = "0000A1B2C3D4E5F6";

beforeEach(resetDb);

const createSensor = (data = {}) => prisma.sensor.create({ data: { name: "Rack 1", apiKey: "key-1", ...data } });
const ingest = (body: object, key = "key-1") => request(app).post("/api/ingest").set("X-Api-Key", key).send(body);

describe("POST /api/ingest", () => {
  it("refuses a missing or unknown key, and a key in the query string", async () => {
    await createSensor();
    expect((await request(app).post("/api/ingest").send({ temperature: 20 })).status).toBe(401);
    expect((await request(app).post("/api/ingest?key=key-1").send({ temperature: 20 })).status).toBe(401);
    expect((await ingest({ temperature: 20 }, "other")).status).toBe(401);
    expect(await prisma.reading.count()).toBe(0);
  });

  it("refuses a body without a numeric temperature", async () => {
    await createSensor();
    expect((await ingest({})).status).toBe(400);
    expect((await ingest({ temperature: "20" })).status).toBe(400);
    expect(await prisma.reading.count()).toBe(0);
  });

  it("stores the reading and updates the sensor", async () => {
    const { id } = await createSensor();
    const res = await ingest({ temperature: 21.5, humidity: 40, rssi: -60, firmwareVersion: "1.2.3" });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ ok: true, reboot: false });

    expect(await prisma.reading.findFirst()).toMatchObject({ sensorId: id, temperature: 21.5, humidity: 40, rssi: -60 });
    const sensor = await prisma.sensor.findUniqueOrThrow({ where: { id } });
    expect(sensor.firmwareVersion).toBe("1.2.3");
    expect(Date.now() - sensor.lastSeenAt!.getTime()).toBeLessThan(10_000);
  });

  it("links the chip on its first reading and clears its discovery entry", async () => {
    const { id } = await createSensor();
    await prisma.discoveredDevice.create({ data: { chipId: CHIP } });
    await ingest({ temperature: 20, chipId: CHIP });
    expect((await prisma.sensor.findUniqueOrThrow({ where: { id } })).chipId).toBe(CHIP);
    expect(await prisma.discoveredDevice.count()).toBe(0);
  });

  it("keeps the chip already linked, and accepts readings from a chip linked elsewhere", async () => {
    const linked = await createSensor({ chipId: CHIP });
    await ingest({ temperature: 20, chipId: "0000000000000001" });
    expect((await prisma.sensor.findUniqueOrThrow({ where: { id: linked.id } })).chipId).toBe(CHIP);

    const other = await createSensor({ name: "Rack 2", apiKey: "key-2" });
    expect((await ingest({ temperature: 20, chipId: CHIP }, "key-2")).status).toBe(201);
    expect((await prisma.sensor.findUniqueOrThrow({ where: { id: other.id } })).chipId).toBeNull();
  });

  it("hands out a requested reboot once", async () => {
    await createSensor({ rebootRequested: true });
    expect((await ingest({ temperature: 20 })).body.reboot).toBe(true);
    expect((await ingest({ temperature: 20 })).body.reboot).toBe(false);
  });
});
