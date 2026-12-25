import type { Server } from "http";
import { prisma } from "./db";
import { closeWs } from "./ws";

// Short on purpose: Docker, systemd and the Windows service wrapper all kill
// the process if it takes too long, the wrapper after about 1.5 seconds.
const DRAIN_MS = 1000;

// Stops accepting connections, gives requests in progress a moment to finish,
// then closes the database so SQLite can merge its journal cleanly.
export async function closeServer(server: Server, drainMs = DRAIN_MS) {
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  closeWs();
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([closed, new Promise<void>((resolve) => (timer = setTimeout(resolve, drainMs)))]);
  clearTimeout(timer);
  server.closeAllConnections();
  await prisma.$disconnect();
}

export function handleShutdownSignals(server: Server) {
  let stopping = false;
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.log(`[shutdown] ${signal} received, stopping`);
    closeServer(server)
      .then(() => process.exit(0))
      .catch((err) => {
        console.error("[shutdown] failed", err);
        process.exit(1);
      });
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
