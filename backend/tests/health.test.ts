import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db";
import { buildApp } from "./helpers";

afterEach(() => vi.restoreAllMocks());

describe("GET /health", () => {
  it("answers without a session and says nothing but the status", async () => {
    const res = await request(buildApp()).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("answers 503 when the database fails, without the error text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma, "$queryRaw").mockRejectedValue(new Error("disk I/O error"));
    const res = await request(buildApp()).get("/health");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "error" });
  });

  it("is rate limited", async () => {
    const app = buildApp({ rateLimits: true });
    for (let i = 0; i < 120; i++) expect((await request(app).get("/health")).status).toBe(200);
    expect((await request(app).get("/health")).status).toBe(429);
  });
});
