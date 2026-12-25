import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { Prisma } from "../generated/prisma/client";

// Catches every rejection the ah() wrapper forwards via next(err), plus what
// middleware throws before a route runs. Without it Express's own default
// handler would respond with the stack trace in the body. Must be registered
// last. Bad requests get their real 4xx status: reported as 500 they look
// like a server fault to the caller and fill the log with stack traces.
export function errorHandler(err: unknown, _req: Request, res: Response, next: NextFunction) {
  // A download that fails halfway can't get a JSON body any more; Express's
  // default handler closes the connection instead.
  if (res.headersSent) return next(err);

  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
    return res.status(404).json({ error: "not found" });
  }
  if (err instanceof multer.MulterError) {
    return err.code === "LIMIT_FILE_SIZE"
      ? res.status(413).json({ error: "file too large" })
      : res.status(400).json({ error: "invalid upload" });
  }
  // express.json() and the router (malformed %-escapes) set a status on
  // their errors. The original message isn't forwarded: for a JSON error it
  // quotes part of the body, which may hold a password.
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    return res.status(status).json({ error: status === 413 ? "request too large" : "invalid request" });
  }

  console.error(err);
  res.status(500).json({ error: "internal server error" });
}
