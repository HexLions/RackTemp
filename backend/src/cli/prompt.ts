import readline from "readline";
import { Writable } from "stream";

// Asks on the terminal. A hidden answer (a password) isn't shown while typing.
export function ask(question: string, { hidden = false } = {}): Promise<string> {
  if (!process.stdin.isTTY) throw new Error("this command asks questions: run it in a terminal");
  return new Promise((resolve, reject) => {
    process.stdout.write(question);
    // readline echoes what is typed into its output: give it one that drops it.
    const output = hidden ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stdout;
    const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
    let answered = false;
    rl.on("line", (line) => {
      answered = true;
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(hidden ? line : line.trim());
    });
    // Ctrl+C or Ctrl+D.
    rl.on("close", () => {
      if (answered) return;
      process.stdout.write("\n");
      reject(new Error("cancelled"));
    });
    // Printed by readline itself too, or moving the cursor would erase it.
    if (!hidden) {
      readline.cursorTo(process.stdout, 0);
      rl.setPrompt(question);
      rl.prompt();
    }
  });
}

export async function confirm(question: string) {
  return /^y(es)?$/i.test(await ask(`${question} [y/N] `));
}

export async function askNewPassword() {
  for (;;) {
    const password = await ask("New password (at least 8 characters): ", { hidden: true });
    if (password.length < 8) {
      console.log("Too short.");
      continue;
    }
    if ((await ask("Repeat it: ", { hidden: true })) === password) return password;
    console.log("The two passwords are different.");
  }
}
