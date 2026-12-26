import fs from "fs";
import https from "https";
import type { AddressInfo } from "net";
import os from "os";
import path from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Api, Sensor } from "../src/cli/api";
import { findSensor, limitsFrom, run } from "../src/cli/commands";
import { chart, clean, statusOf } from "../src/cli/format";
import { firmwareVersion } from "../src/cli/settings";
import { UsageError } from "../src/cli/shared";
import { cardLayout, gauge, sparkline } from "../src/cli/cards";
import { paint, plain } from "../src/cli/style";
import { comparedIds, historyKey, initialState, ordered, screen, State, wantedHistory } from "../src/cli/view";
import { prisma } from "../src/db";
import { resolveTlsCert } from "../src/services/tls";
import { ADMIN_PASSWORD, ADMIN_USERNAME, buildApp, createAdmin, resetDb } from "./helpers";

const NOW = Date.parse("2026-01-10T12:00:00Z");
const limits = { minTemp: null, maxTemp: 30, minHumidity: null, maxHumidity: null, maxOfflineMin: 15, hysteresis: 0.5, cooldownMin: 15, enabled: true, mutedUntil: null };

function sensor(name: string, temperature: number | null, minutesAgo = 1): Sensor {
  const at = new Date(NOW - minutesAgo * 60_000).toISOString();
  return {
    id: `id-${name}`,
    name,
    location: "Rack 1",
    apiKey: "secret-key",
    chipId: null,
    firmwareVersion: "1",
    lastSeenAt: temperature === null ? null : at,
    threshold: limits,
    readings: temperature === null ? [] : [{ temperature, humidity: 40, rssi: -60, createdAt: at }],
  };
}

describe("format", () => {
  it("tells the status like the dashboard does", () => {
    expect(statusOf(sensor("a", 20), NOW)).toBe("ok");
    expect(statusOf(sensor("a", 31), NOW)).toBe("alarm");
    expect(statusOf(sensor("a", 20, 16), NOW)).toBe("offline");
    expect(statusOf(sensor("a", null), NOW)).toBe("waiting");
  });

  it("removes terminal commands from names", () => {
    expect(clean("rack\x1b[2J\x9b1m\r\n")).toBe("rack?[2J?1m??");
  });

  it("draws the readings where they belong", () => {
    const readings = [0, 30, 60].map((minutes, i) => ({ temperature: 20 + i * 2, humidity: null, rssi: null, createdAt: new Date(NOW + minutes * 60_000).toISOString() }));
    const lines = chart(readings, { metric: "temperature", from: NOW, to: NOW + 3600_000, width: 19, height: 7, limits: [null, 23, 99] });
    expect(lines.slice(0, 6)).toEqual([
      "  24.0 |          *",
      "       |-----------",
      "  22.0 |     *",
      "       |",
      "  20.0 |*",
      "       +-----------",
    ]);
    expect(chart(readings, { metric: "humidity", from: NOW, to: NOW + 1, width: 40, height: 9 })).toEqual(["No readings in this period."]);
  });
});

describe("arguments", () => {
  it("finds a sensor by name, by its first letters or by id", () => {
    const list = [sensor("Rack A", 20), sensor("Rack B", 20), sensor("Rack", 20), sensor("Office", 20)];
    expect(findSensor(list, "rack").name).toBe("Rack");
    expect(findSensor(list, "off").name).toBe("Office");
    expect(findSensor(list, "id-Rack B").name).toBe("Rack B");
    expect(() => findSensor(list.slice(0, 2), "rack")).toThrow(/more than one/);
    expect(() => findSensor(list, "x")).toThrow(UsageError);
  });

  it("reads limits", () => {
    expect(limitsFrom({ "min-temp": "-5", "max-temp": "none", alerts: "off" })).toEqual({ minTemp: -5, maxTemp: null, enabled: false });
    expect(() => limitsFrom({ "max-temp": "warm" })).toThrow(UsageError);
    expect(() => limitsFrom({ "max-temp": "" })).toThrow(UsageError);
  });
});

describe("full screen", () => {
  const SIZES = [[80, 24], [40, 12], [200, 60], [30, 8], [27, 20]] as const;

  function stateWith(sensors: Sensor[]): State {
    const state = { ...initialState(), sensors, sensorId: sensors[0]?.id ?? null, updatedAt: NOW };
    for (const s of sensors) state.history.set(historyKey(s.id, 24), s.readings ?? []);
    return state;
  }
  const many = (count: number) => Array.from({ length: count }, (_, i) => sensor(`Sensor ${i} with quite a long name`, 20));

  it("always fills the terminal exactly", () => {
    const lists = [[], many(1), many(6), many(60), [sensor("hot", 35), sensor("gone", 20, 500), sensor("new", null)]];
    for (const sensors of lists) {
      for (const view of ["main", "detail", "devices", "help"] as const) {
        for (const layout of ["cards", "table", "compare"] as const) {
          for (const [cols, rows] of SIZES) {
            const lines = screen({ ...stateWith(sensors), view, layout }, cols, rows, NOW).map(plain);
            expect(lines).toHaveLength(rows);
            expect(lines.filter((l) => l.length !== cols), `${view} ${layout} ${cols}x${rows}`).toEqual([]);
          }
        }
      }
    }
  });

  it("uses only plain ASCII", () => {
    const sensors = [sensor("hot", 35), sensor("ok", 20), sensor("gone", 20, 500), sensor("new", null)];
    for (const layout of ["cards", "table", "compare"] as const) {
      expect(screen({ ...stateWith(sensors), layout }, 100, 40, NOW).map(plain).join("")).toMatch(/^[\x20-\x7e]*$/);
    }
  });

  it("keeps the selected sensor visible in every layout and never shows a key", () => {
    const state = stateWith(many(60));
    for (const s of state.sensors) {
      for (const layout of ["cards", "table", "compare"] as const) {
        for (const [cols, rows] of [[80, 24], [40, 12]] as const) {
          const lines = screen({ ...state, layout, sensorId: s.id }, cols, rows, NOW);
          expect(lines.slice(1).some((l) => l.some((span) => span.style === "reverse" && span.text.includes(s.name.slice(0, 9)))), `${s.name} ${layout}`).toBe(true);
          expect(JSON.stringify(lines)).not.toContain("secret-key");
        }
      }
    }
  });

  it("puts what needs attention first, and says why", () => {
    const state = stateWith([sensor("ok", 20), sensor("new", null), sensor("gone", 20, 500), sensor("hot", 35)]);
    expect(ordered(state, NOW).map((s) => s.name)).toEqual(["hot", "gone", "ok", "new"]);
    expect(ordered({ ...state, byName: true }, NOW).map((s) => s.name)).toEqual(["gone", "hot", "new", "ok"]);
    const text = screen(state, 120, 40, NOW).map(plain).join("\n");
    expect(text).toContain("35.0 C is above 30 C");
    expect(text).toMatch(/#= hot =+ ALARM #/);
    expect(text).toMatch(/\+~ gone ~+ OFFLINE \+/);
  });

  it("shares the space between the cards", () => {
    expect(cardLayout(6, 80, 21)).toMatchObject({ compact: false, perRow: 3, width: 26, traceRows: 4 });
    expect(cardLayout(12, 160, 37)).toMatchObject({ perRow: 4, width: 39 });
    expect(cardLayout(6, 40, 9)).toMatchObject({ compact: true, visibleRows: 4 });
  });

  it("places the value on the gauge", () => {
    expect(plain(gauge(23, 18, 28, "ok", 24))).toBe("18 <<<|.....O....|>>> 28");
    expect(plain(gauge(99, 18, 28, "alarm", 24))).toMatch(/>>! 28$/);
    expect(plain(gauge(-5, 18, 28, "alarm", 24))).toMatch(/^18 !<</);
    expect(plain(gauge(20, null, 28, "ok", 24))).toMatch(/^\.+O\.+\|>+ 28$/);
  });

  it("keeps a short peak visible in the last 24 hours", () => {
    const readings = Array.from({ length: 1440 }, (_, i) => ({ temperature: i === 700 ? 40 : 20, humidity: null, rssi: null, createdAt: new Date(NOW - i * 60_000).toISOString() }));
    const lines = sparkline(readings, "temperature", null, 30, 22, 3, NOW);
    expect(lines.flat().filter((s) => s.style === "alarm").map((s) => s.text)).toEqual(["'"]);
    expect(lines.every((l) => plain(l).length === 22)).toBe(true);
  });

  it("compares at most eight sensors and loads only what is on screen", () => {
    const state = stateWith(many(60));
    expect(comparedIds(state, NOW)).toHaveLength(8);
    expect(wantedHistory({ ...state, layout: "compare" }, 80, 24, NOW)).toHaveLength(8);
    expect(wantedHistory(state, 80, 24, NOW)).toHaveLength(9);
    expect(wantedHistory({ ...state, layout: "table" }, 80, 24, NOW)).toEqual([]);
  });

  it("writes colours only when wanted", () => {
    expect(paint([{ text: "x", style: "alarm" }], true)).toBe("\x1b[1;31mx\x1b[0m");
    expect(paint([{ text: "x", style: "alarm" }], false)).toBe("x");
    expect(paint([{ text: "x", style: "reverse" }], false)).toBe("\x1b[7mx\x1b[0m");
  });
});

describe("commands against a server", () => {
  let server: https.Server;
  let dir: string;
  let api: Api;
  let output: string[];

  beforeAll(async () => {
    server = https.createServer(await resolveTlsCert(), buildApp());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  afterAll(() => void server.close());

  beforeEach(async () => {
    await resetDb();
    await createAdmin();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "racktemp-cli-"));
    api = new Api((server.address() as AddressInfo).port, dir, []);
    await api.post("/api/auth/login", { username: ADMIN_USERNAME, password: ADMIN_PASSWORD });
    output = [];
    vi.spyOn(console, "log").mockImplementation((line) => void output.push(String(line)));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the session in a file only its user can read", async () => {
    const file = path.join(dir, "session.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const again = new Api(api.port, dir, []);
    expect(await again.get("/api/auth/me")).toMatchObject({ role: "admin" });
    expect(await run(["logout"], again)).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
    await expect(again.get("/api/auth/me")).rejects.toMatchObject({ status: 401 });
  });

  it("sends nothing to a program with another certificate", async () => {
    const requests: string[] = [];
    const { generate } = await import("selfsigned");
    const pems = await generate([{ name: "commonName", value: "rack-temp-monitor" }]);
    const fake = https.createServer({ key: pems.private, cert: pems.cert }, (req, res) => {
      requests.push(String(req.headers.cookie));
      res.end("{}");
    });
    await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
    const port = (fake.address() as AddressInfo).port;
    await expect(new Api(port, dir, []).get("/api/auth/me")).rejects.toThrow(/certificate isn't the expected one/);
    expect(requests).toEqual([]);
    // Until told that it's the right one.
    const api2 = new Api(port, dir, []);
    await api2.trust();
    await api2.get("/");
    expect(requests).toHaveLength(1);
    fake.close();
  });

  it("still answers when the login can't be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const file = path.join(dir, "not-a-folder");
    fs.writeFileSync(file, "");
    const unsaved = new Api(api.port, file, []);
    expect(await unsaved.post("/api/auth/login", { username: ADMIN_USERNAME, password: ADMIN_PASSWORD })).toMatchObject({ ok: true });
    expect(console.error).toHaveBeenCalledOnce();
  });

  it("refuses limits the wrong way round, also against a saved one", async () => {
    await run(["sensors", "add", "A"], api);
    await run(["limits", "A", "--max-temp", "20"], api);
    await expect(run(["limits", "A", "--min-temp", "30"], api)).rejects.toThrow(UsageError);
    await expect(run(["mute", "A", "1e10"], api)).rejects.toThrow(UsageError);
  });

  it("adds a sensor, sets its limits and reports an alarm", async () => {
    expect(await run(["sensors", "add", "Rack", "A", "--location", "Cellar"], api)).toBe(0);
    const { id, apiKey } = await prisma.sensor.findFirstOrThrow();
    expect(output.join("\n")).toContain(apiKey);

    await run(["limits", "rack", "--min-temp", "-5", "--max-temp", "25"], api);
    expect(await prisma.threshold.findUnique({ where: { sensorId: id } })).toMatchObject({ minTemp: -5, maxTemp: 25 });

    expect(await run(["status"], api)).toBe(0);
    await prisma.reading.create({ data: { sensorId: id, temperature: 26 } });
    await prisma.sensor.update({ where: { id }, data: { lastSeenAt: new Date() } });
    expect(await run(["status"], api)).toBe(2);

    output = [];
    await run(["sensors", "--json"], api);
    expect(JSON.parse(output[0])).toMatchObject([{ name: "Rack A", status: "alarm" }]);
    expect(output[0]).not.toContain(apiKey);

    expect(await run(["sensors", "remove", "rack a", "--yes"], api)).toBe(0);
    expect(await prisma.sensor.count()).toBe(0);
  });

  it("saves a backup for this user only and never overwrites a file", async () => {
    const file = path.join(dir, "copy.sqlite");
    await run(["backup", file], api);
    expect(fs.readFileSync(file).subarray(0, 15).toString()).toBe("SQLite format 3");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    await expect(run(["backup", file], api)).rejects.toThrow(/already there/);
  });

  it("takes the firmware version from the file and refuses other files", async () => {
    const image = Buffer.alloc(200);
    expect(() => firmwareVersion(image)).toThrow(/merged/);
    image.writeUInt32LE(0xabcd5432, 0x20);
    expect(() => firmwareVersion(image)).toThrow(/isn't RackTemp/);
    image.write('"rack_temp_sensor@2026-12-26.1"}', 100);
    const file = path.join(dir, "fw.bin");
    fs.writeFileSync(file, image);
    await run(["firmware", "upload", file, "--yes"], api);
    expect(await prisma.firmwareRelease.findFirst()).toMatchObject({ version: "2026-12-26.1" });
    await prisma.firmwareRelease.deleteMany();
  });

  it("changes the automatic backups", async () => {
    await run(["backups", "on", "--every", "12", "--keep", "3"], api);
    expect(await prisma.backupSettings.findFirst()).toMatchObject({ enabled: true, intervalHours: 12, retentionCount: 3 });
    await run(["backups", "off"], api);
    expect(await prisma.backupSettings.findFirst()).toMatchObject({ enabled: false, intervalHours: 12 });
  });

  it("shows notifications, viewers, PRTG address, network and audit log", async () => {
    for (const command of ["notifications", "viewers", "prtg", "network", "audit", "mfa", "firmware", "devices"]) {
      expect(await run([command], api), command).toBe(0);
    }
    expect(output.join("\n")).toMatch(/\/api\/prtg\/all\?key=[0-9a-f]{64}/);
  });

  it("refuses unknown commands and options", async () => {
    await expect(run(["sensor"], api)).rejects.toThrow(UsageError);
    await expect(run(["status", "--jsn"], api)).rejects.toThrow(UsageError);
  });
});
