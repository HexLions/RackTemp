import type { Server } from "http";
import { prisma } from "./db";
import { closeWs } from "./ws";

// Short on purpose: Docker, systemd and the Windows service all kill the
// process if it takes too long, 10 seconds at the least.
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
  const stop = (reason: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[shutdown] ${reason} received, stopping`);
    closeServer(server)
      .then(() => process.exit(0))
      .catch((err) => {
        console.error("[shutdown] failed", err);
        process.exit(1);
      });
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  // Windows can't send these signals to a service's process: the service closes
  // our standard input instead (windows-tray/RackTempService). Opt-in, because
  // under Docker and systemd it's closed from the start.
  if (process.env.STOP_ON_STDIN_END === "1") {
    process.stdin.on("end", () => stop("end of input"));
    process.stdin.resume();
  }
}
