#!/usr/bin/env node
import { Api, ApiError } from "./api";
import { run } from "./commands";
import { clean } from "./format";
import { UsageError } from "./shared";

// "racktemp sensors | head" closes our output early: that's not an error.
process.stdout.on("error", (err: NodeJS.ErrnoException) => process.exit(err.code === "EPIPE" ? 0 : 1));

const api = new Api();

async function explain(err: Error): Promise<string> {
  if (!(err instanceof ApiError)) return `racktemp: ${clean(err.message)}`;
  if (err.message === "must_change_password") return "RackTemp isn't set up yet. Run: racktemp setup";
  if (err.status === 401 && /^(not authenticated|session expired)$/.test(err.message)) {
    // The server says the same to a read-only account.
    const me = await api.get<{ role: string }>("/api/auth/me").catch(() => null);
    return me?.role === "viewer" ? "This needs the administrator's account." : "You're not logged in. Run: racktemp login";
  }
  return `racktemp: ${clean(err.message)}`;
}

run(process.argv.slice(2), api).then(
  (code) => {
    process.exitCode = code;
  },
  async (err: Error) => {
    process.exitCode = 1;
    console.error(await explain(err));
    if (err instanceof UsageError) console.error('See "racktemp help".');
  },
);
