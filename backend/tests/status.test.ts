import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { buildApp, resetDb } from "./helpers";

const app = buildApp();
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

beforeEach(resetDb);

const createSensor = (data = {}) => prisma.sensor.create({ data: { name: "Rack 1", apiKey: "key-1", ...data } });

describe("GET /api/status/:sensorId", () => {
  it("answers the same 401 for a missing key, a wrong key and an unknown sensor", async () => {
    const { id } = await createSensor();
    for (const path of [id, `${id}?key=wrong`, "unknown?key=key-1", `${id}?key=key-1&key=key-1`]) {
      const res = await request(app).get(`/api/status/${path}`);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: "invalid sensor or key" });
    }
  });

  it("returns the latest reading and never the key", async () => {
    const { id } = await createSensor({ location: "Room A", lastSeenAt: new Date(), firmwareVersion: "1.2.3" });
    await prisma.reading.create({ data: { sensorId: id, temperature: 30, createdAt: minutesAgo(5) } });
    await prisma.reading.create({ data: { sensorId: id, temperature: 21.5, humidity: 40, rssi: -60 } });

    const res = await request(app).get(`/api/status/${id}?key=key-1`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      sensor: "Rack 1",
      location: "Room A",
      online: true,
      firmwareVersion: "1.2.3",
      temperature: 21.5,
      humidity: 40,
      rssi: -60,
    });
    expect(JSON.stringify(res.body)).not.toContain("key-1");
  });

  it("reports a sensor that never sent anything as offline, with null values", async () => {
    const { id } = await createSensor();
    const res = await request(app).get(`/api/status/${id}?key=key-1`);
    expect(res.body).toMatchObject({ online: false, lastSeenAt: null, temperature: null, readingAt: null });
  });

  it("uses the sensor's own offline limit, 15 minutes by default", async () => {
    const online = async (id: string, key: string) =>
      (await request(app).get(`/api/status/${id}?key=${key}`)).body.online;
    const byDefault = await createSensor({ lastSeenAt: minutesAgo(20) });
    const patient = await createSensor({
      apiKey: "key-2",
      lastSeenAt: minutesAgo(20),
      threshold: { create: { maxOfflineMin: 30 } },
    });
    expect(await online(byDefault.id, "key-1")).toBe(false);
    expect(await online(patient.id, "key-2")).toBe(true);
  });
});
