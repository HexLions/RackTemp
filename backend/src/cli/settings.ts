import fs from "fs";
import path from "path";
import { generateURI } from "otplib";
import QRCode from "qrcode";
import type { Api } from "./api";
import { ago, clean, table } from "./format";
import { ask, askNewPassword, confirm } from "./prompt";
import { UsageError, number, print } from "./shared";

export const SETTINGS_HELP = `Settings
  notifications                     what is configured
  notifications email               set up email (SMTP or Microsoft Graph)
  notifications telegram            set up Telegram
  notifications test email|telegram
  notifications off email|telegram
  notifications log                 the last alerts sent
  backups                           automatic backups: settings and list
  backups on|off [--every HOURS] [--keep N] [--email on|off]
  firmware                          firmware offered to the sensors
  firmware upload FILE.bin          sensors install it by themselves within a day
  mfa                               two-factor login: on or off
  mfa on|off
  viewers                           read-only accounts
  viewers add|password|remove NAME
  recovery-key                      new recovery key; the old one stops working
  forgot-password                   back in with the recovery key
  prtg [--new-token]                address for PRTG
  renew-certificate                 after the server's address changed
  audit                             logins and settings changes`;

interface NotificationConfig {
  smtpEnabled: boolean;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUser: string | null;
  smtpPass: string | null;
  smtpFrom: string | null;
  smtpTo: string | null;
  emailProvider: string;
  graphTenantId: string | null;
  graphClientId: string | null;
  graphClientSecret: string | null;
  graphSenderEmail: string | null;
  telegramEnabled: boolean;
  telegramToken: string | null;
  telegramChatId: string | null;
  unreadableSecrets: string[];
}

interface Options {
  every?: string;
  keep?: string;
  email?: string;
  yes?: boolean;
  "new-token"?: boolean;
}

const onOff = (value: boolean) => (value ? "on" : "off");

// Enter keeps the current value.
async function change(label: string, current: string | number | null) {
  const shown = current == null || current === "" ? "" : ` [${clean(current)}]`;
  return (await ask(`${label}${shown}: `)) || (current == null ? null : String(current));
}

async function changeSecret(label: string, current: string | null) {
  return (await ask(`${label}${current ? " [enter keeps the saved one]" : ""}: `, { hidden: true })) || undefined;
}

async function offerTest(api: Api, channel: "smtp" | "telegram") {
  if (!(await confirm("Saved. Send a test message now?"))) return;
  await api.post("/api/notifications/test", { channel });
  console.log("Sent.");
}

async function notifications(api: Api, args: string[]): Promise<number> {
  const [action, which] = args;
  const cfg = await api.get<NotificationConfig>("/api/notifications/config");
  const save = (data: Partial<NotificationConfig>) => api.put("/api/notifications/config", data);

  if (!action) {
    const server = cfg.emailProvider === "graph" ? `Microsoft Graph, from ${clean(cfg.graphSenderEmail) || "?"}` : `${clean(cfg.smtpHost) || "?"}:${cfg.smtpPort ?? "?"}`;
    console.log(`Email:     ${onOff(cfg.smtpEnabled)}${cfg.smtpEnabled ? `, ${server}, to ${clean(cfg.smtpTo) || "?"}` : ""}`);
    console.log(`Telegram:  ${onOff(cfg.telegramEnabled)}${cfg.telegramEnabled ? `, chat ${clean(cfg.telegramChatId) || "?"}` : ""}`);
    if (cfg.unreadableSecrets.length) console.log("\nA saved password can't be read with this server's key file: enter it again.");
    return 0;
  }
  if (action === "email") {
    const provider = await change("Server type, smtp or graph (Microsoft 365)", cfg.emailProvider);
    if (provider !== "smtp" && provider !== "graph") throw new UsageError("the type is smtp or graph");
    const data: Partial<NotificationConfig> = { smtpEnabled: true, emailProvider: provider };
    if (provider === "graph") {
      data.graphTenantId = await change("Tenant ID", cfg.graphTenantId);
      data.graphClientId = await change("Client ID", cfg.graphClientId);
      data.graphClientSecret = await changeSecret("Client secret", cfg.graphClientSecret);
      data.graphSenderEmail = await change("Sender address", cfg.graphSenderEmail);
    } else {
      data.smtpHost = await change("Mail server", cfg.smtpHost);
      data.smtpPort = number((await change("Port", cfg.smtpPort ?? 587)) ?? "", "port");
      // 465 speaks TLS from the first byte, 587 and 25 switch to it.
      data.smtpSecure = data.smtpPort === 465;
      data.smtpUser = await change("Username", cfg.smtpUser);
      data.smtpPass = await changeSecret("Password", cfg.smtpPass);
      data.smtpFrom = await change("Sender address", cfg.smtpFrom);
    }
    data.smtpTo = await change("Send alerts to", cfg.smtpTo);
    await save(data);
    await offerTest(api, "smtp");
    return 0;
  }
  if (action === "telegram") {
    const telegramToken = await changeSecret("Bot token", cfg.telegramToken);
    const telegramChatId = await change("Chat ID", cfg.telegramChatId);
    await save({ telegramEnabled: true, telegramToken, telegramChatId });
    await offerTest(api, "telegram");
    return 0;
  }
  if (action === "log") {
    const log = await api.get<{ sentAt: string; sensor: { name: string }; message: string }[]>("/api/notifications/log?limit=30");
    if (!log.length) console.log("No alerts sent yet.");
    else print(table(["WHEN", "SENSOR", "MESSAGE"], log.map((l) => [ago(l.sentAt), clean(l.sensor.name), clean(l.message)])));
    return 0;
  }
  if ((action === "test" || action === "off") && (which === "email" || which === "telegram")) {
    if (action === "off") {
      await save(which === "email" ? { smtpEnabled: false } : { telegramEnabled: false });
      console.log(`No more alerts by ${which}.`);
    } else {
      await api.post("/api/notifications/test", { channel: which === "email" ? "smtp" : "telegram" });
      console.log("Sent.");
    }
    return 0;
  }
  throw new UsageError("notifications email, telegram, test, off or log");
}

interface BackupSettings {
  enabled: boolean;
  intervalHours: number;
  retentionCount: number;
  emailOnBackup: boolean;
}

async function backups(api: Api, args: string[], options: Options): Promise<number> {
  const { enabled, intervalHours, retentionCount, emailOnBackup } = await api.get<BackupSettings>("/api/system/backup-settings");
  let settings: BackupSettings = { enabled, intervalHours, retentionCount, emailOnBackup };
  if (args[0]) {
    if (args[0] !== "on" && args[0] !== "off") throw new UsageError("backups on or off");
    if (options.email !== undefined && !["on", "off"].includes(options.email)) throw new UsageError("--email is on or off");
    settings = {
      enabled: args[0] === "on",
      intervalHours: options.every === undefined ? intervalHours : number(options.every, "--every"),
      retentionCount: options.keep === undefined ? retentionCount : number(options.keep, "--keep"),
      emailOnBackup: options.email === undefined ? emailOnBackup : options.email === "on",
    };
    await api.put("/api/system/backup-settings", settings);
  }
  console.log(`Automatic backups: ${onOff(settings.enabled)}, every ${settings.intervalHours} h, the last ${settings.retentionCount} are kept${settings.emailOnBackup ? ", also sent by email" : ""}`);
  const files = await api.get<{ name: string; size: number; createdAt: string }[]>("/api/system/backups");
  if (files.length) print(["", ...table(["FILE", "SIZE", "WHEN"], files.map((f) => [clean(f.name), `${(f.size / 1e6).toFixed(1)} MB`, ago(f.createdAt)]))]);
  return 0;
}

// The version is written inside the file. A different one typed by hand would
// make the sensors install it again at every start.
export function firmwareVersion(file: Buffer): string {
  // The mark every ESP32 app image has here, and a whole-flash image doesn't.
  if (file.length < 0x24 || file.readUInt32LE(0x20) !== 0xabcd5432)
    throw new Error("this isn't an update file: use rack_temp_sensor.ino.bin, not the one with \"merged\" in its name");
  const version = /rack_temp_sensor@([\w.-]{1,32})/.exec(file.toString("latin1"))?.[1];
  if (!version) throw new Error("this isn't RackTemp firmware");
  return version;
}

async function firmware(api: Api, args: string[], options: Options): Promise<number> {
  if (args[0] === "upload") {
    if (!args[1]) throw new UsageError("which file?");
    const file = fs.readFileSync(args[1]);
    const version = firmwareVersion(file);
    if (!options.yes && !(await confirm(`Offer firmware ${version} to all the sensors?`))) return 1;
    const form = new FormData();
    form.append("version", version);
    form.append("firmware", new Blob([file]), path.basename(args[1]));
    await api.post("/api/firmware", form);
    console.log("Uploaded. The sensors look for it once a day and when they start (racktemp sensors reboot SENSOR).");
    console.log("From firmware 2026-12-26.1 they need the certificate fingerprint to install it: racktemp network");
    return 0;
  }
  if (args[0]) throw new UsageError("firmware upload FILE.bin");
  const current = await api.get<{ version: string; uploadedAt?: string } | undefined>("/api/firmware/latest").catch((err) => {
    if (err.status === 404) return undefined;
    throw err;
  });
  console.log(current ? `Firmware offered to the sensors: ${clean(current.version)}` : "No firmware uploaded yet.");
  return 0;
}

async function mfa(api: Api, args: string[]): Promise<number> {
  const { enabled } = await api.get<{ enabled: boolean }>("/api/auth/mfa/status");
  if (!args[0]) {
    console.log(`Two-factor login: ${onOff(enabled)}`);
    return 0;
  }
  if (args[0] === "off") {
    await api.post("/api/auth/mfa/disable", { currentPassword: await ask("Current password: ", { hidden: true }) });
    console.log("Two-factor login is off.");
    return 0;
  }
  if (args[0] !== "on") throw new UsageError("mfa on or off");
  if (enabled) {
    console.log("It's already on. To move it to another phone: racktemp mfa off, then on.");
    return 0;
  }
  const { username } = await api.get<{ username: string }>("/api/auth/me");
  const { secret } = await api.post<{ secret: string }>("/api/auth/mfa/setup", {});
  console.log(await QRCode.toString(generateURI({ issuer: "RackTemp", label: username, secret }), { type: "terminal", small: true }));
  console.log(`Scan it with your authenticator app, or type this key into it: ${secret}\n`);
  await api.post("/api/auth/mfa/enable", { code: await ask("Code shown by the app: ") });
  console.log("Two-factor login is on.");
  return 0;
}

async function viewers(api: Api, args: string[], options: Options): Promise<number> {
  const [action, name] = args;
  const list = await api.get<{ id: number; username: string; createdAt: string }[]>("/api/auth/viewers");
  if (!action) {
    if (!list.length) console.log("No read-only accounts.");
    else print(table(["USERNAME", "CREATED"], list.map((v) => [clean(v.username), ago(v.createdAt)])));
    return 0;
  }
  if (!["add", "password", "remove"].includes(action) || !name) throw new UsageError("viewers add, password or remove, and a name");
  if (action === "add") {
    await api.post("/api/auth/viewers", { username: name, password: await askNewPassword() });
    console.log(`Added ${clean(name)}. They log in with: racktemp login --viewer`);
    return 0;
  }
  const viewer = list.find((v) => v.username === name);
  if (!viewer) throw new UsageError(`no account called "${clean(name)}"`);
  if (action === "password") {
    await api.post(`/api/auth/viewers/${viewer.id}/reset-password`, { password: await askNewPassword() });
    console.log("Password changed.");
  } else {
    if (!options.yes && !(await confirm(`Delete the account ${clean(name)}?`))) return 1;
    await api.delete(`/api/auth/viewers/${viewer.id}`);
    console.log(`Deleted ${clean(name)}.`);
  }
  return 0;
}

function showRecoveryKey(key: string) {
  console.log(`\nNew recovery key:\n\n  ${key}\n\nWrite it down now: it isn't shown again.`);
}

// null: not one of these commands.
export async function runSettings(api: Api, command: string, args: string[], options: Options): Promise<number | null> {
  switch (command) {
    case "notifications":
      return notifications(api, args);
    case "backups":
      return backups(api, args, options);
    case "firmware":
      return firmware(api, args, options);
    case "mfa":
      return mfa(api, args);
    case "viewers":
      return viewers(api, args, options);

    case "recovery-key": {
      const currentPassword = await ask("Current password: ", { hidden: true });
      showRecoveryKey((await api.post<{ recoveryKey: string }>("/api/auth/regenerate-recovery-key", { currentPassword })).recoveryKey);
      return 0;
    }
    case "forgot-password": {
      const recoveryKey = await ask("Recovery key: ");
      const res = await api.post<{ newRecoveryKey: string }>("/api/auth/reset-password-with-key", { recoveryKey, newPassword: await askNewPassword() });
      console.log("Password changed. Two-factor login is off now. Log in with: racktemp login");
      showRecoveryKey(res.newRecoveryKey);
      return 0;
    }

    case "prtg": {
      if (options["new-token"]) await api.post("/api/integrations/regenerate-prtg-token");
      const { prtgToken } = await api.get<{ prtgToken: string }>("/api/integrations");
      const { ips, port } = await api.get<{ ips: string[]; port: number }>("/api/system/network-info");
      console.log(`https://${ips[0] ?? "SERVER"}:${port}/api/prtg/all?key=${prtgToken}`);
      return 0;
    }

    case "renew-certificate":
      if (!options.yes && !(await confirm("Sensors that have the old fingerprint stop sending until you change it on each of them. Go on?"))) return 1;
      await api.post("/api/system/https-settings/regenerate-cert");
      console.log("Done. Restart RackTemp to use it. The new fingerprint: racktemp network");
      return 0;

    case "audit": {
      const log = await api.get<{ createdAt: string; action: string; detail: string | null; ip: string | null }[]>("/api/system/audit-log?limit=50");
      print(table(["WHEN", "WHAT", "DETAIL", "FROM"], log.map((l) => [ago(l.createdAt), clean(l.action), clean(l.detail) || "-", clean(l.ip) || "-"])));
      return 0;
    }
  }
  return null;
}
