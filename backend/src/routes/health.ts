import { Router } from "express";
import { ah } from "../middleware/asyncHandler";
import { prisma } from "../db";

export const healthRouter = Router();

// Public on purpose: the Docker HEALTHCHECK and external uptime monitors
// have no session. It says whether the app and its database answer, and
// nothing else (no version, no error text).
healthRouter.get("/", ah(async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok" });
  } catch (err) {
    console.error("[health] database check failed", err);
    res.status(503).json({ status: "error" });
  }
}));
