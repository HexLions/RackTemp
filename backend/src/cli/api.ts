import fs from "fs";
import https from "https";
import type { IncomingMessage } from "http";
import os from "os";
import path from "path";

// Talks to the RackTemp server on this same machine through the same API the
// web pages use, so every check and permission stays in one place.
const HOST = "127.0.0.1";
const TIMEOUT_MS = 30_000;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Threshold {
  minTemp: number | null;
  maxTemp: number | null;
  minHumidity: number | null;
  maxHumidity: number | null;
  maxOfflineMin: number;
  hysteresis: number;
  cooldownMin: number;
  enabled: boolean;
  mutedUntil: string | null;
}

export interface Reading {
  temperature: number;
  humidity: number | null;
  rssi: number | null;
  createdAt: string;
}

export interface Sensor {
  id: string;
  name: string;
  location: string | null;
  apiKey?: string; // not sent to viewers
  chipId: string | null;
  firmwareVersion: string | null;
  lastSeenAt: string | null;
  threshold: Threshold | null;
  readings?: Reading[];
}

export interface Device {
  id: string;
  chipId: string;
  ip: string | null;
  firmware: string | null;
  lastSeenAt: string;
}

function sessionFile() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "racktemp", "session.json");
}

export class Api {
  private cookies: Record<string, string> = {};

  constructor(
    readonly port = Number(process.env.PORT) || 7431,
    private readonly file = sessionFile(),
  ) {
    try {
      this.cookies = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      // No session yet, or an unreadable one: log in again.
    }
  }

  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.file, JSON.stringify(this.cookies), { mode: 0o600 });
  }

  forget() {
    this.cookies = {};
    fs.rmSync(this.file, { force: true });
  }

  private readCookies(res: IncomingMessage) {
    const received = res.headers["set-cookie"];
    if (!received) return;
    for (const line of received) {
      const pair = line.split(";")[0];
      const at = pair.indexOf("=");
      const value = pair.slice(at + 1);
      if (value) this.cookies[pair.slice(0, at)] = value;
      else delete this.cookies[pair.slice(0, at)];
    }
    this.save();
  }

  // The answer as it arrives, for downloads. Rejects on an error status.
  async open(method: string, url: string, data?: unknown): Promise<IncomingMessage> {
    const headers: Record<string, string | number> = {};
    let body: Buffer | undefined;
    if (data instanceof FormData) {
      const encoded = new Response(data);
      headers["Content-Type"] = encoded.headers.get("content-type")!;
      body = Buffer.from(await encoded.arrayBuffer());
    } else if (data !== undefined) {
      headers["Content-Type"] = "application/json";
      body = Buffer.from(JSON.stringify(data));
    }
    if (body) headers["Content-Length"] = body.length;
    const cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.Cookie = cookie;

    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = https.request(
        // The certificate is self-signed, and this connection never leaves
        // the machine: there's nobody in between to check for.
        { host: HOST, port: this.port, path: url, method, headers, rejectUnauthorized: false, timeout: TIMEOUT_MS },
        resolve,
      );
      req.on("timeout", () => req.destroy(new Error("RackTemp took too long to answer")));
      req.on("error", (err: NodeJS.ErrnoException) =>
        reject(
          err.code === "ECONNREFUSED"
            ? new Error(`RackTemp isn't answering on port ${this.port}. Is it running?`)
            : err,
        ),
      );
      req.end(body);
    });
    this.readCookies(res);
    const status = res.statusCode ?? 0;
    if (status >= 400) {
      const text = await readAll(res);
      let message = `the server answered ${status}`;
      try {
        message = JSON.parse(text).error ?? message;
      } catch {
        // Not JSON: keep the status.
      }
      throw new ApiError(status, String(message));
    }
    return res;
  }

  async call<T>(method: string, url: string, data?: unknown): Promise<T> {
    const text = await readAll(await this.open(method, url, data));
    return (text ? JSON.parse(text) : undefined) as T;
  }

  get = <T>(url: string) => this.call<T>("GET", url);
  post = <T>(url: string, data?: unknown) => this.call<T>("POST", url, data);
  put = <T>(url: string, data?: unknown) => this.call<T>("PUT", url, data);
  delete = (url: string) => this.call<void>("DELETE", url);
}

async function readAll(res: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
