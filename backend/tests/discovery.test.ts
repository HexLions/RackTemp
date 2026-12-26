import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db";
import { notifyAll } from "../src/services/notifier";
import { ADMIN_PASSWORD, ADMIN_USERNAME, buildApp, createAdmin, createViewer, resetDb } from "./helpers";

vi.mock("../src/services/notifier", () => ({ notifyAll: vi.fn() }));

const app = buildApp();
const CHIP = "0000A1B2C3D4E5F6";
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000);

beforeEach(async () => {
  await resetDb();
  vi.mocked(notifyAll).mockClear();
});
afterEach(() => vi.restoreAllMocks());

const announce = (body: object) => request(app).post("/api/discovery/announce").send(body);
const createSensor = (data = {}) => prisma.sensor.create({ data: { name: "Rack 1", apiKey: "key-1", ...data } });

async function loginAdmin() {
  await createAdmin();
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD })).status).toBe(200);
  return agent;
}

describe("POST /api/discovery/announce", () => {
  it("refuses anything that isn't a 16-digit hex chip id", async () => {
    for (const chipId of [undefined, "", "A1B2", `${CHIP}0`, "ZZZZA1B2C3D4E5F6"]) {
      expect((await announce({ chipId })).status).toBe(400);
    }
    expect(await prisma.discoveredDevice.count()).toBe(0);
  });

  it("lists a new chip and notifies only the first time", async () => {
    expect((await announce({ chipId: CHIP, firmware: "1.0" })).status).toBe(204);
    expect((await announce({ chipId: CHIP, firmware: "1.1" })).status).toBe(204);
    expect(await prisma.discoveredDevice.findMany()).toMatchObject([{ chipId: CHIP, firmware: "1.1" }]);
    expect(notifyAll).toHaveBeenCalledOnce();
  });

  it("hands out the key of a linked sensor once, inside the window", async () => {
    await createSensor({ chipId: CHIP, keyHandoutUntil: inMinutes(5) });
    const first = await announce({ chipId: CHIP });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ apiKey: "key-1" });

    const second = await announce({ chipId: CHIP });
    expect(second.status).toBe(204);
    expect(second.text).toBe("");
  });

  it("answers a linked chip outside the window like an unknown one", async () => {
    await createSensor({ chipId: CHIP, keyHandoutUntil: inMinutes(-1) });
    const res = await announce({ chipId: CHIP });
    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(await prisma.discoveredDevice.count()).toBe(0);
    expect(notifyAll).not.toHaveBeenCalled();
  });

  // Last in this block: the cap is counted per process, not per test.
  it("stops notifying after 10 new chips but keeps listing them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 12; i++) await announce({ chipId: i.toString(16).padStart(16, "0") });
    expect(await prisma.discoveredDevice.count()).toBe(12);
    // One of the ten was used by the "notifies only the first time" test.
    expect(notifyAll).toHaveBeenCalledTimes(9);
  });
});

describe("the discovery list", () => {
  it("is for admins only", async () => {
    await createViewer("viewer1", "viewer-password");
    const viewer = request.agent(app);
    await viewer.post("/api/auth/viewer-login").send({ username: "viewer1", password: "viewer-password" });
    for (const client of [request(app), viewer]) {
      expect((await client.get("/api/discovery")).status).toBe(401);
      expect((await client.delete("/api/discovery/x")).status).toBe(401);
      expect((await client.post("/api/discovery/x/claim").send({ sensorId: "x" })).status).toBe(401);
    }
  });

  it("shows devices seen in the last 10 minutes and forgets dismissed ones", async () => {
    const agent = await loginAdmin();
    const recent = await prisma.discoveredDevice.create({ data: { chipId: CHIP } });
    await prisma.discoveredDevice.create({ data: { chipId: "0000000000000001", lastSeenAt: inMinutes(-11) } });
    expect((await agent.get("/api/discovery")).body).toMatchObject([{ chipId: CHIP }]);

    expect((await agent.delete(`/api/discovery/${recent.id}`)).status).toBe(204);
    expect((await agent.get("/api/discovery")).body).toEqual([]);
  });
});

describe("POST /api/discovery/:id/claim", () => {
  it("links the device, which then receives the key on its next announce", async () => {
    const agent = await loginAdmin();
    const sensor = await createSensor();
    const device = await prisma.discoveredDevice.create({ data: { chipId: CHIP } });

    const res = await agent.post(`/api/discovery/${device.id}/claim`).send({ sensorId: sensor.id });
    expect(res.status).toBe(200);
    expect(res.body.chipId).toBe(CHIP);
    expect(await prisma.discoveredDevice.count()).toBe(0);
    expect((await announce({ chipId: CHIP })).body).toEqual({ apiKey: "key-1" });
  });

  it("answers 400, 404 and 409 for a bad body, an unknown device and an unusable sensor", async () => {
    const agent = await loginAdmin();
    const device = await prisma.discoveredDevice.create({ data: { chipId: CHIP } });
    expect((await agent.post(`/api/discovery/${device.id}/claim`).send({})).status).toBe(400);
    expect((await agent.post("/api/discovery/unknown/claim").send({ sensorId: "x" })).status).toBe(404);
    expect((await agent.post(`/api/discovery/${device.id}/claim`).send({ sensorId: "unknown" })).status).toBe(409);
    expect(await prisma.discoveredDevice.count()).toBe(1);
  });
});
