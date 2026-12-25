import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_PASSWORD, ADMIN_USERNAME, buildApp, createAdmin, resetDb } from "./helpers";

const app = buildApp();

beforeEach(async () => {
  await resetDb();
  await createAdmin();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("bad requests", () => {
  it("answers 400 to malformed JSON, without echoing or logging it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send('{"username":"admin1","password":hunter2');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "invalid request" });
    expect(log).not.toHaveBeenCalled();
  });

  it("answers 413 to a body over the size limit", async () => {
    const res = await request(app).post("/api/auth/login").send({ username: "a".repeat(200 * 1024), password: "x" });
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: "request too large" });
  });

  it("answers 413 to a firmware file over the size limit", async () => {
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD });
    const res = await agent
      .post("/api/firmware")
      .field("version", "2026-01-01.1")
      .attach("firmware", Buffer.alloc(8 * 1024 * 1024 + 1), "firmware.bin");
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: "file too large" });
  });
});
