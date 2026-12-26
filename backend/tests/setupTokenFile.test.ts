import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveDataDir } from "../src/services/dbPath";
import { clearSetupTokenFile, writeSetupTokenFile } from "../src/services/setupTokenFile";

const inDataDir = () => path.join(resolveDataDir(), "SETUP-TOKEN.txt");

describe("setup token file", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "racktemp-setup-"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(inDataDir(), { force: true });
  });

  it("goes next to the database by default", () => {
    vi.stubEnv("SETUP_TOKEN_DIR", "");
    writeSetupTokenFile("abcd1234");
    expect(fs.readFileSync(inDataDir(), "utf8")).toBe("abcd1234\n");
    clearSetupTokenFile();
    expect(fs.existsSync(inDataDir())).toBe(false);
  });

  it("goes only to SETUP_TOKEN_DIR when that is set", () => {
    vi.stubEnv("SETUP_TOKEN_DIR", dir);
    writeSetupTokenFile("abcd1234");
    expect(fs.readFileSync(path.join(dir, "SETUP-TOKEN.txt"), "utf8")).toBe("abcd1234\n");
    expect(fs.existsSync(inDataDir())).toBe(false);
  });

  it("clears a file left in the data directory by an older version", () => {
    vi.stubEnv("SETUP_TOKEN_DIR", dir);
    fs.writeFileSync(inDataDir(), "old\n");
    writeSetupTokenFile("abcd1234");
    clearSetupTokenFile();
    expect(fs.existsSync(inDataDir())).toBe(false);
    expect(fs.existsSync(path.join(dir, "SETUP-TOKEN.txt"))).toBe(false);
  });
});
