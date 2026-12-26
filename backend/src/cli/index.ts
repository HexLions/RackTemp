#!/usr/bin/env node
import { ApiError } from "./api";
import { run } from "./commands";
import { clean } from "./format";
import { UsageError } from "./shared";

// "racktemp sensors | head" closes our output early: that's not an error.
process.stdout.on("error", (err: NodeJS.ErrnoException) => process.exit(err.code === "EPIPE" ? 0 : 1));

run(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: Error) => {
    const loggedOut = err instanceof ApiError && err.status === 401 && /^(not authenticated|session expired)$/.test(err.message);
    if (loggedOut) console.error("You're not logged in. Run: racktemp login");
    else if (err instanceof ApiError && err.message === "must_change_password") console.error("RackTemp isn't set up yet. Run: racktemp setup");
    else console.error(`racktemp: ${clean(err.message)}`);
    if (err instanceof UsageError) console.error('See "racktemp help".');
    process.exitCode = 1;
  },
);
