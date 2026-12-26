import fs from "fs";
import https from "https";
import type { IncomingMessage } from "http";
import os from "os";
import path from "path";
import tls from "tls";
import { X509Certificate } from "crypto";
import { resolveDataDir } from "../services/dbPath";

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

// Where the server keeps its files. The first is right in Docker, the second
// for the Linux package, whose service has the path in its own settings.
export const dataDirs = () => [resolveDataDir(), "/var/lib/racktemp/data"];

function configDir() {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "racktemp");
}

interface Session {
  cookies: Record<string, string>;
  expires: number;
}

export class Api {
  private session: Session = { cookies: {}, expires: 0 };
  private certificate: string | undefined;
  private warned = false;

  constructor(
    readonly port = Number(process.env.PORT) || 7431,
    private readonly dir = configDir(),
    private readonly serverDirs = dataDirs(),
  ) {
    try {
      const saved = JSON.parse(fs.readFileSync(this.sessionFile, "utf8")) as Session;
      if (saved.expires > Date.now()) this.session = saved;
    } catch {
      // No session yet, or an unreadable one: log in again.
    }
  }

  private get sessionFile() {
    return path.join(this.dir, "session.json");
  }
  private get certificateFile() {
    return path.join(this.dir, "server.pem");
  }

  // Never throws: by now the server has done its part, and its answer may hold
  // something shown only once, like a recovery key.
  private write(file: string, content: string) {
    const temporary = `${file}.${process.pid}`;
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.rmSync(temporary, { force: true });
      fs.writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
      // Whole or not at all, and a link in its place is replaced, not followed.
      fs.renameSync(temporary, file);
    } catch (err) {
      if (!this.warned) console.error(`racktemp: can't write in ${this.dir} (${(err as NodeJS.ErrnoException).code}), the login won't be remembered`);
      this.warned = true;
    }
  }

  forget() {
    this.session = { cookies: {}, expires: 0 };
    try {
      fs.rmSync(this.sessionFile, { force: true });
    } catch {
      // The folder can't be written: nothing was saved there either.
    }
  }

  private readCookies(res: IncomingMessage) {
    const received = res.headers["set-cookie"];
    if (!received) return;
    for (const text of received) {
      const [pair, ...attributes] = text.split(";");
      const at = pair.indexOf("=");
      const value = pair.slice(at + 1);
      if (value) this.session.cookies[pair.slice(0, at)] = value;
      else delete this.session.cookies[pair.slice(0, at)];
      const expires = attributes.find((x) => /^\s*expires=/i.test(x));
      if (value && expires) this.session.expires = Date.parse(expires.slice(expires.indexOf("=") + 1));
    }
    this.write(this.sessionFile, JSON.stringify(this.session));
  }

  // While RackTemp is stopped any user of this machine could listen on its port
  // and collect passwords. So nothing is sent before checking the certificate:
  // against the server's own file for those who can read it, else against the
  // one seen the first time.
  private async trusted(): Promise<string> {
    if (this.certificate) return this.certificate;
    for (const file of [...this.serverDirs.map((dir) => path.join(dir, "tls", "cert.pem")), this.certificateFile]) {
      try {
        return (this.certificate = fs.readFileSync(file, "utf8"));
      } catch {
        // Not here, or not ours to read.
      }
    }
    return this.trust();
  }

  // Takes the certificate the server shows now as the right one.
  async trust(): Promise<string> {
    const socket = await this.connect();
    this.certificate = new X509Certificate(socket.getPeerCertificate().raw).toString();
    socket.destroy();
    this.write(this.certificateFile, this.certificate);
    return this.certificate;
  }

  // Opens the connection and sends nothing on it. Node's own check is off
  // because it would also refuse the right certificate once expired: the
  // server keeps using its own until somebody renews it.
  private connect(): Promise<tls.TLSSocket> {
    return new Promise((resolve, reject) => {
      const socket = tls.connect({ host: HOST, port: this.port, rejectUnauthorized: false }, () => {
        socket.setTimeout(0);
        socket.removeAllListeners("error");
        resolve(socket);
      });
      socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("RackTemp took too long to answer")));
      socket.on("error", (err: NodeJS.ErrnoException) =>
        reject(err.code === "ECONNREFUSED" ? new Error(`RackTemp isn't answering on port ${this.port}. Is it running?`) : err),
      );
    });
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
    const cookie = Object.entries(this.session.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.Cookie = cookie;

    const expected = new X509Certificate(await this.trusted()).raw;
    const socket = await this.connect();
    if (!socket.getPeerCertificate().raw.equals(expected)) {
      socket.destroy();
      throw new Error("the server's certificate isn't the expected one, so nothing was sent. If you renewed it, restart RackTemp and run: racktemp trust");
    }
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = https.request(
        { host: HOST, port: this.port, path: url, method, headers, createConnection: () => socket, timeout: TIMEOUT_MS },
        resolve,
      );
      req.on("timeout", () => req.destroy(new Error("RackTemp took too long to answer")));
      req.on("error", reject);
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
