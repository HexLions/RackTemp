import express from "express";
import cookieSession from "cookie-session";
import bcrypt from "bcryptjs";
import { Prisma } from "../src/generated/prisma/client";
import { prisma } from "../src/db";
import { authRouter } from "../src/routes/auth";
import { firmwareRouter } from "../src/routes/firmware";
import { discoveryRouter } from "../src/routes/discovery";
import { healthRouter } from "../src/routes/health";
import { ingestRouter } from "../src/routes/ingest";
import { integrationsRouter } from "../src/routes/integrations";
import { metricsRouter } from "../src/routes/metrics";
import { prtgRouter } from "../src/routes/prtg";
import { notificationsRouter } from "../src/routes/notifications";
import { sensorsRouter } from "../src/routes/sensors";
import { statusRouter } from "../src/routes/status";
import { systemRouter } from "../src/routes/system";
import { applyRateLimits } from "../src/rateLimits";
import { errorHandler } from "../src/middleware/errorHandler";

// Mirrors the middleware/router wiring in src/index.ts, which builds the
// app inside main() and doesn't export it. Differences on purpose: rate
// limiters only when asked for (most tests log in many times) and a
// non-secure cookie, because supertest talks plain HTTP and cookie-session
// refuses to set a secure cookie there.
export function buildApp({ rateLimits = false }: { rateLimits?: boolean } = {}) {
  const app = express();
  app.use(express.json());
  app.use(
    cookieSession({
      name: "session",
      keys: ["test-session-secret"],
      maxAge: 3600_000,
      sameSite: "strict",
      secure: false,
      httpOnly: true,
    }),
  );
  if (rateLimits) applyRateLimits(app);
  app.use("/api/auth", authRouter);
  app.use("/api/sensors", sensorsRouter);
  app.use("/api/system", systemRouter);
  app.use("/api/prtg", prtgRouter);
  app.use("/metrics", metricsRouter);
  app.use("/health", healthRouter);
  app.use("/api/ingest", ingestRouter);
  app.use("/api/status", statusRouter);
  app.use("/api/discovery", discoveryRouter);
  app.use("/api/integrations", integrationsRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api/firmware", firmwareRouter);
  app.use(errorHandler);
  return app;
}

export async function resetDb() {
  await prisma.auditLog.deleteMany();
  await prisma.notificationLog.deleteMany();
  await prisma.threshold.deleteMany();
  await prisma.reading.deleteMany();
  await prisma.sensor.deleteMany();
  await prisma.discoveredDevice.deleteMany();
  await prisma.integrationSettings.deleteMany();
  await prisma.viewerUser.deleteMany();
  await prisma.adminUser.deleteMany();
}

export const ADMIN_USERNAME = "admin1";
export const ADMIN_PASSWORD = "correct-horse-battery";

// bcrypt cost 4 instead of the app's 12 keeps the suite fast; bcrypt.compare
// reads the cost from the hash, so the app's own checks are unaffected.
export async function createAdmin(overrides: Partial<Prisma.AdminUserCreateInput> = {}) {
  return prisma.adminUser.create({
    data: {
      id: 1,
      username: ADMIN_USERNAME,
      passwordHash: await bcrypt.hash(ADMIN_PASSWORD, 4),
      mustChangePassword: false,
      ...overrides,
    },
  });
}

export async function createViewer(username: string, password: string) {
  return prisma.viewerUser.create({
    data: { username, passwordHash: await bcrypt.hash(password, 4) },
  });
}
