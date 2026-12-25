import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { ADMIN_PASSWORD, ADMIN_USERNAME, buildApp, createAdmin, createViewer, resetDb } from "./helpers";

const app = buildApp();
let agent: ReturnType<typeof request.agent>;

beforeEach(async () => {
  await resetDb();
  await createAdmin();
  agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD })).status).toBe(200);
});

const setWebhook = (portainerWebhookUrl: unknown) =>
  agent.put("/api/integrations/portainer-webhook").send({ portainerWebhookUrl });

describe("/api/integrations", () => {
  it("is for admins only", async () => {
    await createViewer("viewer1", "viewer-password");
    const viewer = request.agent(app);
    await viewer.post("/api/auth/viewer-login").send({ username: "viewer1", password: "viewer-password" });
    for (const client of [request(app), viewer]) {
      expect((await client.get("/api/integrations")).status).toBe(401);
      expect((await client.post("/api/integrations/regenerate-prtg-token")).status).toBe(401);
    }
  });

  it("creates a token once and replaces it on request", async () => {
    const { prtgToken } = (await agent.get("/api/integrations")).body;
    expect(prtgToken).toMatch(/^[0-9a-f]{64}$/);
    expect((await agent.get("/api/integrations")).body.prtgToken).toBe(prtgToken);

    const renewed = (await agent.post("/api/integrations/regenerate-prtg-token")).body.prtgToken;
    expect(renewed).toMatch(/^[0-9a-f]{64}$/);
    expect(renewed).not.toBe(prtgToken);
    expect((await agent.get("/api/integrations")).body.prtgToken).toBe(renewed);

    expect((await request(app).get(`/api/prtg/all?key=${renewed}`)).status).toBe(200);
    expect((await request(app).get(`/api/prtg/all?key=${prtgToken}`)).status).toBe(401);
  });

  it("saves and clears the Portainer webhook, on a private address too", async () => {
    const url = "https://192.168.1.10:9443/api/webhooks/abc";
    expect((await setWebhook(url)).status).toBe(200);
    expect((await agent.get("/api/integrations")).body.portainerWebhookUrl).toBe(url);
    expect((await setWebhook(null)).status).toBe(200);
    expect((await agent.get("/api/integrations")).body.portainerWebhookUrl).toBeNull();
  });

  it("refuses webhooks that aren't http(s) or point back at the server", async () => {
    for (const url of [
      "not a url",
      "file:///etc/passwd",
      "http://localhost:7431/",
      "http://127.0.0.1/",
      "http://2130706433/", // 127.0.0.1 as a number
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
    ]) {
      expect((await setWebhook(url)).status, url).toBe(400);
    }
    expect((await agent.get("/api/integrations")).body.portainerWebhookUrl).toBeNull();
  });
});
