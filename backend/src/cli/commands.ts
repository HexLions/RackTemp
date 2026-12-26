import { X509Certificate } from "crypto";
import fs from "fs";
import path from "path";
import { pipeline } from "stream/promises";
import { parseArgs } from "util";
import { Api, ApiError, Device, Reading, Sensor, Threshold, dataDirs } from "./api";
import { ago, chart, clean, degrees, isMuted, percent, range, statusOf, table } from "./format";
import { ask, askNewPassword, confirm } from "./prompt";
import { SETTINGS_HELP, runSettings } from "./settings";
import { UsageError, checkLimits, number, print } from "./shared";
import { runTui } from "./tui";

export const HELP = `RackTemp from the terminal. Run it on the machine where RackTemp runs.

  racktemp                          full-screen view (same as "racktemp watch")

First steps
  setup [--restore FILE]            first access: choose username and password,
                                    or start from a backup
  login [--viewer]                  log in; lasts a day, unless the server says otherwise
  logout
  password                          change your password

Sensors (SENSOR is its name, or the first letters of it)
  status                            summary; ends with code 2 if a sensor needs attention
  sensors                           list with the latest readings
  sensors show SENSOR               everything about one sensor
  sensors add NAME [--location L] [--chip CHIP]
                                    CHIP: from "devices", pairs the sensor by itself
  sensors rename SENSOR NAME
  sensors move SENSOR LOCATION
  sensors key SENSOR                show the API key
  sensors reboot SENSOR
  sensors remove SENSOR [--yes]     also deletes its readings
  devices                           sensors found on the network, not added yet
  history SENSOR [--hours N] [--humidity] [--csv]
  limits SENSOR [--min-temp N] [--max-temp N] [--min-humidity N] [--max-humidity N]
                [--offline MINUTES] [--alerts on|off]
                                    N can be "none"
  mute SENSOR HOURS                 no alerts for a while; 0 to end it

Server
  backup [FILE]                     save a copy of the database
  network                           addresses and certificate fingerprint for the sensors
  trust                             accept the server's new certificate after renewing it
  update-check
  version

${SETTINGS_HELP}

Add --json to status, sensors, devices, history, network and version for scripts.`;

const OPTIONS = {
  json: { type: "boolean" },
  yes: { type: "boolean" },
  viewer: { type: "boolean" },
  humidity: { type: "boolean" },
  csv: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  restore: { type: "string" },
  location: { type: "string" },
  chip: { type: "string" },
  hours: { type: "string" },
  "min-temp": { type: "string" },
  "max-temp": { type: "string" },
  "min-humidity": { type: "string" },
  "max-humidity": { type: "string" },
  offline: { type: "string" },
  alerts: { type: "string" },
  every: { type: "string" },
  keep: { type: "string" },
  email: { type: "string" },
  "new-token": { type: "boolean" },
} as const;

export function findSensor<T extends { id: string; name: string }>(sensors: T[], wanted: string | undefined): T {
  if (!wanted) throw new UsageError("which sensor?");
  const lower = wanted.toLowerCase();
  let found = sensors.filter((s) => s.id === wanted || s.name.toLowerCase() === lower);
  if (!found.length) found = sensors.filter((s) => s.name.toLowerCase().startsWith(lower));
  if (found.length === 1) return found[0];
  if (!found.length) throw new UsageError(`no sensor called "${clean(wanted)}"`);
  // Two sensors can have the same name: the id tells them apart.
  throw new UsageError(`more than one sensor matches: ${found.map((s) => `${clean(s.name)} (${s.id})`).join(", ")}`);
}

export function limitsFrom(values: Record<string, unknown>): Partial<Threshold> {
  const result: Partial<Threshold> = {};
  const fields = { "min-temp": "minTemp", "max-temp": "maxTemp", "min-humidity": "minHumidity", "max-humidity": "maxHumidity" } as const;
  for (const [option, field] of Object.entries(fields)) {
    const text = values[option] as string | undefined;
    if (text !== undefined) result[field] = text === "none" ? null : number(text, `--${option}`);
  }
  if (values.offline !== undefined) result.maxOfflineMin = number(values.offline as string, "--offline");
  if (values.alerts !== undefined) {
    if (values.alerts !== "on" && values.alerts !== "off") throw new UsageError("--alerts is on or off");
    result.enabled = values.alerts === "on";
  }
  return result;
}

function readSetupToken(): string | null {
  const dirs = [process.env.SETUP_TOKEN_DIR, ...dataDirs()];
  for (const dir of dirs) {
    if (!dir) continue;
    try {
      return fs.readFileSync(path.join(dir, "SETUP-TOKEN.txt"), "utf8").trim();
    } catch {
      // Not here, or not ours to read.
    }
  }
  return null;
}

async function login(api: Api, viewer: boolean) {
  const username = await ask("Username: ");
  const password = await ask("Password: ", { hidden: true });
  api.forget();
  const res = await api.post<{ mfaRequired?: boolean; mustChangePassword?: boolean }>(
    viewer ? "/api/auth/viewer-login" : "/api/auth/login",
    { username, password },
  );
  if (res.mfaRequired) await api.post("/api/auth/mfa/login", { code: await ask("Code from your authenticator app: ") });
  if (res.mustChangePassword) {
    console.log("RackTemp isn't set up yet. Run: racktemp setup");
    return;
  }
  console.log("Logged in.");
}

async function setup(api: Api, restore: string | undefined) {
  const backup = restore ? new Blob([fs.readFileSync(restore)]) : null;
  api.forget();
  try {
    const res = await api.post<{ mustChangePassword?: boolean }>("/api/auth/login", { username: "admin", password: "admin" });
    if (!res.mustChangePassword) throw new ApiError(401, "");
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) throw new Error("RackTemp is already set up. Run: racktemp login");
    throw err;
  }

  let token = readSetupToken();
  if (!token) {
    console.log("The setup token is in the server's log, and in SETUP-TOKEN.txt in the data folder.");
    console.log('With "sudo racktemp setup" it is read from there by itself.');
    token = await ask("Setup token: ");
  }

  if (backup) {
    const form = new FormData();
    form.append("bootstrapToken", token);
    form.append("backup", backup, "backup.sqlite");
    const res = await api.post<{ unreadable: { mfa: boolean; notifications: boolean } }>("/api/auth/restore-backup", form);
    api.forget();
    console.log("Backup restored. RackTemp is restarting: log in with the username and password of the backup.");
    if (res.unreadable.mfa)
      console.log("Its two-factor codes can't be read without the field-encryption-key file: put that file in the data folder and restart.");
    if (res.unreadable.notifications)
      console.log("The passwords for the notifications can't be read either, and have to be entered again.");
    return;
  }

  const newUsername = await ask("Choose a username (at least 3 characters): ");
  const newPassword = await askNewPassword();
  const res = await api.post<{ recoveryKey: string }>("/api/auth/first-login", { newUsername, newPassword, bootstrapToken: token });
  console.log(`\nDone. Recovery key, to get back in if you forget the password:\n\n  ${res.recoveryKey}\n`);
  console.log("Write it down now: it isn't shown again.");
  if (process.env.SUDO_USER) console.log("\nTo use RackTemp without sudo: racktemp login");
}

function sensorRows(sensors: Sensor[]) {
  return sensors.map((s) => {
    const r = s.readings?.[0];
    return [
      clean(s.name),
      clean(s.location) || "-",
      degrees(r?.temperature),
      percent(r?.humidity),
      statusOf(s) + (isMuted(s) ? ", muted" : ""),
      ago(s.lastSeenAt),
    ];
  });
}

const SENSOR_HEADER = ["SENSOR", "LOCATION", "TEMP", "HUMIDITY", "STATUS", "LAST SEEN"];

// Keys only leave through "sensors key", not in every list a script saves.
const withoutKey = ({ apiKey: _apiKey, ...sensor }: Sensor) => ({ ...sensor, status: statusOf(sensor) });

export async function run(argv: string[], api = new Api()): Promise<number> {
  let parsed;
  try {
    // "--min-temp -5": parseArgs would take the -5 for another option.
    const args = argv.flatMap((arg, i) =>
      /^-\d/.test(arg) && /^--(min|max)-temp$/.test(argv[i - 1] ?? "") ? [] :
      /^--(min|max)-temp$/.test(arg) && /^-\d/.test(argv[i + 1] ?? "") ? [`${arg}=${argv[i + 1]}`] : [arg]);
    parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  const { values, positionals } = parsed;
  const [command = "watch", ...rest] = positionals;
  const json = (data: unknown) => console.log(JSON.stringify(data, null, 2));
  const listSensors = () => api.get<Sensor[]>("/api/sensors");

  if (values.help || command === "help") {
    console.log(HELP);
    return 0;
  }

  switch (command) {
    case "watch":
      await runTui(api);
      return 0;

    case "setup":
      await setup(api, values.restore);
      return 0;

    case "login":
      await login(api, !!values.viewer);
      return 0;

    case "logout":
      await api.post("/api/auth/logout").finally(() => api.forget());
      console.log("Logged out.");
      return 0;

    case "password": {
      const currentPassword = await ask("Current password: ", { hidden: true });
      await api.post("/api/auth/change-password", { currentPassword, newPassword: await askNewPassword() });
      console.log("Password changed. Other sessions have been closed.");
      return 0;
    }

    case "version": {
      const version = await api.get<{ version: string }>("/api/version");
      if (values.json) json(version);
      else console.log(`RackTemp ${clean(version.version)}`);
      return 0;
    }

    case "status": {
      const sensors = await listSensors();
      const count = (status: string) => sensors.filter((s) => statusOf(s) === status).length;
      const attention = sensors.filter((s) => ["alarm", "offline"].includes(statusOf(s)));
      if (values.json) {
        json({ sensors: sensors.length, ok: count("ok"), alarm: count("alarm"), offline: count("offline"), waiting: count("waiting") });
      } else {
        console.log(`${sensors.length} sensors: ${count("ok")} ok, ${count("alarm")} in alarm, ${count("offline")} offline, ${count("waiting")} waiting for a first reading`);
        if (attention.length) print(["", ...table(SENSOR_HEADER, sensorRows(attention))]);
      }
      return attention.length ? 2 : 0;
    }

    case "sensors":
      return sensorsCommand();

    case "devices": {
      const devices = await api.get<Device[]>("/api/discovery");
      if (values.json) json(devices);
      else if (!devices.length) console.log("No new sensors on the network in the last 10 minutes.");
      else {
        print(table(["CHIP", "ADDRESS", "FIRMWARE", "LAST SEEN"], devices.map((d) => [clean(d.chipId), clean(d.ip) || "-", clean(d.firmware) || "-", ago(d.lastSeenAt)])));
        console.log("\nTo add one: racktemp sensors add NAME --chip CHIP");
      }
      return 0;
    }

    case "history": {
      const sensor = findSensor(await listSensors(), rest[0]);
      const hours = values.hours === undefined ? 24 : number(values.hours, "--hours");
      if (hours <= 0 || hours > 720) throw new UsageError("--hours goes from 1 to 720");
      if (values.csv) {
        await pipeline(await api.open("GET", `/api/sensors/${sensor.id}/readings.csv?hours=${hours}`), process.stdout, { end: false });
        process.stdout.write("\n");
        return 0;
      }
      const readings = await api.get<Reading[]>(`/api/sensors/${sensor.id}/readings?hours=${hours}`);
      if (values.json) {
        json(readings);
        return 0;
      }
      const t = sensor.threshold;
      const now = Date.now();
      const metric = values.humidity ? "humidity" : "temperature";
      console.log(`${clean(sensor.name)}: ${metric}, last ${hours} h\n`);
      print(chart(readings, {
        metric,
        from: now - hours * 3600_000,
        to: now,
        width: Math.min(process.stdout.columns || 80, 120),
        height: 16,
        limits: values.humidity ? [t?.minHumidity, t?.maxHumidity] : [t?.minTemp, t?.maxTemp],
      }));
      return 0;
    }

    case "limits": {
      const sensor = findSensor(await listSensors(), rest[0]);
      const changes = limitsFrom(values);
      checkLimits({ ...sensor.threshold, ...changes });
      const t = Object.keys(changes).length
        ? await api.put<Threshold>(`/api/sensors/${sensor.id}/threshold`, changes)
        : sensor.threshold;
      print(limitLines(t));
      return 0;
    }

    case "mute": {
      const sensor = findSensor(await listSensors(), rest[0]);
      const hours = number(rest[1] ?? "", "hours");
      if (hours < 0 || hours > 24 * 365) throw new UsageError("hours go from 0 to 8760, a year");
      const mutedUntil = hours ? new Date(Date.now() + hours * 3600_000).toISOString() : null;
      await api.put(`/api/sensors/${sensor.id}/threshold`, { mutedUntil });
      console.log(mutedUntil ? `No alerts for ${clean(sensor.name)} until ${new Date(mutedUntil).toLocaleString("sv")}.` : `Alerts for ${clean(sensor.name)} are active again.`);
      return 0;
    }

    case "backup": {
      const file = rest[0] ?? `racktemp-backup-${new Date().toISOString().slice(0, 10)}.sqlite`;
      if (fs.existsSync(file)) throw new Error(`${file} is already there`);
      const res = await api.open("POST", "/api/system/backup");
      try {
        // It contains the login and the sensors' keys: for this user only.
        await pipeline(res, fs.createWriteStream(file, { flags: "wx", mode: 0o600 }));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") fs.rmSync(file, { force: true });
        throw err;
      }
      console.log(`Saved to ${path.resolve(file)}`);
      return 0;
    }

    case "network": {
      const info = await api.get<{ ips: string[]; port: number }>("/api/system/network-info");
      const { cert } = await api.get<{ cert: { fingerprint: string | null } }>("/api/system/https-settings");
      if (values.json) json({ ...info, fingerprint: cert.fingerprint });
      else {
        console.log(`Server address for the sensors: ${info.ips.map((ip) => (info.port === 7431 ? ip : `${ip}:${info.port}`)).join(", ") || "unknown"}`);
        console.log(`Certificate fingerprint:        ${cert.fingerprint ?? "none yet"}`);
      }
      return 0;
    }

    case "trust":
      console.log(`Trusted certificate: ${new X509Certificate(await api.trust()).fingerprint256}`);
      return 0;

    case "update-check": {
      const u = await api.get<{ currentVersion: string; latestVersion: string; updateAvailable: boolean; releaseUrl: string }>("/api/system/update-check");
      console.log(u.updateAvailable ? `Version ${clean(u.latestVersion)} is available, you have ${u.currentVersion}: ${clean(u.releaseUrl)}` : `${u.currentVersion} is the latest version.`);
      return 0;
    }
  }
  const code = await runSettings(api, command, rest, values);
  if (code !== null) return code;
  throw new UsageError(`unknown command "${clean(command)}"`);

  async function sensorsCommand(): Promise<number> {
    const [action = "list", ...args] = rest;
    if (action === "list") {
      const sensors = await listSensors();
      if (values.json) json(sensors.map(withoutKey));
      else if (!sensors.length) console.log('No sensors yet. See "racktemp devices".');
      else print(table(SENSOR_HEADER, sensorRows(sensors)));
      return 0;
    }
    if (action === "add") {
      if (!args[0]) throw new UsageError("what is the sensor called?");
      const sensor = await api.post<Sensor>("/api/sensors", { name: args.join(" "), location: values.location, chipId: values.chip });
      console.log(`Added ${clean(sensor.name)}.`);
      if (values.chip) console.log("It gets its key by itself within a minute or so.");
      else console.log(`API key, for the sensor's setup page: ${sensor.apiKey}`);
      return 0;
    }

    const sensor = findSensor(await listSensors(), args[0]);
    const text = args.slice(1).join(" ");
    const name = clean(sensor.name);
    switch (action) {
      case "show": {
        if (values.json) json(withoutKey(sensor));
        else print(detailLines(sensor));
        return 0;
      }
      case "rename":
        if (!text) throw new UsageError("what is the new name?");
        await api.put(`/api/sensors/${sensor.id}`, { name: text });
        console.log(`${name} is now ${clean(text)}.`);
        return 0;
      case "move":
        await api.put(`/api/sensors/${sensor.id}`, { location: text || null });
        console.log(text ? `${name} is now in ${clean(text)}.` : `${name} has no location now.`);
        return 0;
      case "key":
        if (!sensor.apiKey) throw new Error("a viewer can't see the keys");
        console.log(sensor.apiKey);
        return 0;
      case "reboot":
        await api.post(`/api/sensors/${sensor.id}/reboot`);
        console.log(`${name} restarts the next time it sends a reading, within a minute or so.`);
        return 0;
      case "remove":
        if (!values.yes && !(await confirm(`Delete ${name} and all its readings?`))) return 1;
        await api.delete(`/api/sensors/${sensor.id}`);
        console.log(`Deleted ${name}.`);
        return 0;
    }
    throw new UsageError(`unknown command "sensors ${clean(action)}"`);
  }
}

export function limitLines(t: Threshold | null): string[] {
  return [
    `Temperature limits:  ${range(t?.minTemp, t?.maxTemp, "C")}`,
    `Humidity limits:     ${range(t?.minHumidity, t?.maxHumidity, "%")}`,
    `Offline after:       ${t?.maxOfflineMin ?? 15} minutes`,
    `Alerts:              ${t?.enabled === false ? "off" : "on"}`,
  ];
}

export function detailLines(s: Sensor): string[] {
  const r = s.readings?.[0];
  return [
    `Name:                ${clean(s.name)}`,
    `Location:            ${clean(s.location) || "-"}`,
    `Status:              ${statusOf(s)}${isMuted(s) ? ", muted" : ""}`,
    `Temperature:         ${degrees(r?.temperature)}`,
    `Humidity:            ${percent(r?.humidity)}`,
    `WiFi signal:         ${r?.rssi == null ? "-" : `${r.rssi} dBm`}`,
    `Last seen:           ${ago(s.lastSeenAt)}`,
    `Firmware:            ${clean(s.firmwareVersion) || "-"}`,
    `Chip:                ${clean(s.chipId) || "-"}`,
    ...limitLines(s.threshold),
  ];
}
