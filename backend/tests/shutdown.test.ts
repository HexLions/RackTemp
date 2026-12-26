import http from "http";
import type { AddressInfo } from "net";
import request from "supertest";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db";
import { closeServer } from "../src/shutdown";
import { initWs } from "../src/ws";
import { ADMIN_PASSWORD, ADMIN_USERNAME, buildApp, createAdmin, resetDb } from "./helpers";

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

describe("closeServer", () => {
  it("closes open WebSockets with 1001 and then the database", async () => {
    await createAdmin();
    const app = buildApp();
    const { server, port } = await listen(app);
    initWs(server, "test-session-secret");
    const login = await request(app).post("/api/auth/login").send({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD });
    const cookie = (login.headers["set-cookie"] as unknown as string[]).map((c) => c.split(";")[0]).join("; ");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
    const code = new Promise<number>((resolve) => ws.on("close", resolve));
    await new Promise((resolve) => ws.on("open", resolve));

    const disconnect = vi.spyOn(prisma, "$disconnect");
    await closeServer(server);
    expect(await code).toBe(1001);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(server.listening).toBe(false);
  });

  it("lets a request in progress finish", async () => {
    const { server, port } = await listen((_req, res) => void setTimeout(() => res.end("done"), 100));
    const pending = fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
    await new Promise((resolve) => server.once("request", resolve));
    await closeServer(server);
    expect(await pending).toBe("done");
  });

  it("drops a request that never finishes once the drain time is over", async () => {
    const { server, port } = await listen(() => {});
    const pending = fetch(`http://127.0.0.1:${port}/`).then(
      () => "answered",
      () => "dropped",
    );
    await new Promise((resolve) => server.once("request", resolve));
    await closeServer(server, 50);
    expect(await pending).toBe("dropped");
  });
});
