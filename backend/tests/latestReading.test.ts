import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { ADMIN_PASSWORD, ADMIN_USERNAME, buildApp, createAdmin, resetDb } from "./helpers";

const app = buildApp();
const PRTG_TOKEN = "prtg-test-token";

// Two sensors with several readings, inserted newest first so that insertion
// order can't pass for time order, and one that never sent anything.
beforeEach(async () => {
  await resetDb();
  await createAdmin();
  const now = Date.now();
  for (const [name, base] of [["rack-a", 20], ["rack-b", 30]] as const) {
    const sensor = await prisma.sensor.create({
      data: { name, apiKey: `key-${name}`, lastSeenAt: new Date(now), threshold: { create: {} } },
    });
    for (let age = 0; age < 3; age++) {
      await prisma.reading.create({
        data: { sensorId: sensor.id, temperature: base + 5 - age, humidity: 40, createdAt: new Date(now - age * 60_000) },
      });
    }
  }
  await prisma.sensor.create({ data: { name: "rack-new", apiKey: "key-new", threshold: { create: {} } } });
  await prisma.integrationSettings.upsert({
    where: { id: 1 },
    update: { prtgToken: PRTG_TOKEN },
    create: { id: 1, prtgToken: PRTG_TOKEN },
  });
});

describe("latest reading of each sensor", () => {
  it("is what the sensor list returns", async () => {
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD });
    const res = await agent.get("/api/sensors").expect(200);
    const seen = res.body.map((s: { name: string; readings: { temperature: number }[] }) => [
      s.name,
      s.readings.map((r) => r.temperature),
    ]);
    expect(seen).toEqual([["rack-a", [25]], ["rack-b", [35]], ["rack-new", []]]);
    expect(res.body[0].threshold).toBeTruthy();
  });

  it("is what Prometheus scrapes", async () => {
    const res = await request(app).get("/metrics").expect(200);
    const temperatures = res.text.split("\n").filter((l) => l.startsWith("rack_temp_celsius{"));
    expect(temperatures.map((l) => l.split(" ").pop())).toEqual(["25", "35"]);
  });

  it("is what PRTG gets", async () => {
    const res = await request(app).get(`/api/prtg/all?key=${PRTG_TOKEN}`).expect(200);
    const temperatures = res.body.prtg.result.filter((c: { channel: string }) => c.channel.endsWith("- Temperature"));
    expect(temperatures.map((c: { value: number }) => c.value)).toEqual([25, 35]);
  });
});
