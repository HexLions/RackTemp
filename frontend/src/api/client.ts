const BASE = "/api";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// What to show the user for anything a request can throw: the server's own
// message when it answered, a plain sentence when it didn't.
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `The server answered with error ${err.status}`;
  if (err instanceof DOMException && err.name === "TimeoutError") return "The server is taking too long to answer";
  return "Can't reach the server";
}

// AuthContext registers here to hear about every 401. Not each of them means
// the session is over (a wrong current password is a 401 too), so the
// listener checks with the server before logging anyone out.
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedListener(listener: (() => void) | null) {
  onUnauthorized = listener;
}

const GET_TIMEOUT_MS = 30_000;

// For what isn't JSON both ways (file upload and download). Everything else
// goes through `api` below.
export async function send(path: string, options: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${BASE}${path}`, { credentials: "include", ...options });
  if (!res.ok) {
    if (res.status === 401) onUnauthorized?.();
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? res.statusText);
  }
  return res;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await send(path, { headers: { "Content-Type": "application/json" }, ...options });
  if (res.status === 204) return undefined as T;
  return res.json();
}

export const api = {
  // Only reads time out: giving up on a write would leave the user not
  // knowing whether it went through, and some (test email) are slow.
  get: <T>(path: string) => request<T>(path, { signal: AbortSignal.timeout(GET_TIMEOUT_MS) }),
  post: <T>(path: string, data?: unknown) =>
    request<T>(path, { method: "POST", body: data !== undefined ? JSON.stringify(data) : undefined }),
  put: <T>(path: string, data?: unknown) =>
    request<T>(path, { method: "PUT", body: data !== undefined ? JSON.stringify(data) : undefined }),
  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
};

export interface Sensor {
  id: string;
  name: string;
  location: string | null;
  staticIp: string | null;
  apiKey: string;
  chipId: string | null;
  keyHandoutUntil: string | null;
  keyHandedOut: boolean;
  firmwareVersion: string | null;
  rebootRequested: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  threshold: Threshold | null;
  readings?: Reading[];
}

export interface Threshold {
  id: string;
  sensorId: string;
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
  id: string;
  sensorId: string;
  temperature: number;
  humidity: number | null;
  rssi: number | null;
  createdAt: string;
}

export interface NotificationLogEntry {
  id: string;
  sensorId: string;
  sensor: { name: string };
  type: string;
  message: string;
  sentAt: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  detail: string | null;
  ip: string | null;
  createdAt: string;
}

export interface NotificationConfig {
  smtpEnabled: boolean;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUser: string | null;
  smtpPass: string | null;
  smtpFrom: string | null;
  smtpTo: string | null;
  emailProvider: "smtp" | "graph";
  graphTenantId: string | null;
  graphClientId: string | null;
  graphClientSecret: string | null;
  graphSenderEmail: string | null;
  telegramEnabled: boolean;
  telegramToken: string | null;
  telegramChatId: string | null;
  unreadableSecrets: ("smtpPass" | "telegramToken" | "graphClientSecret")[];
}

export interface DiscoveredDevice {
  id: string;
  chipId: string;
  ip: string | null;
  firmware: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface IntegrationSettings {
  prtgToken: string;
  portainerWebhookUrl: string | null;
}

export interface UpdateCheck {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  platform: "windows" | "linux" | "docker";
  downloadUrl: string | null;
}

export interface VersionInfo {
  version: string;
  commit: string;
}

export interface FirmwareRelease {
  version: string;
  notes: string | null;
  sha256: string | null;
  // What the firmware's own OTA check actually verifies against
  // (HTTPUpdate.setMD5sum) - sha256 stays informational-only.
  md5: string | null;
  uploadedAt: string;
}

export interface BackupSettings {
  enabled: boolean;
  intervalHours: number;
  retentionCount: number;
  emailOnBackup: boolean;
  lastBackupAt: string | null;
}

export interface BackupFileInfo {
  name: string;
  size: number;
  createdAt: string;
}

export interface TlsCertInfo {
  exists: boolean;
  generatedAt: string | null;
  fingerprint: string | null;
}

export interface NetworkInfo {
  // LAN-reachable IPv4 addresses only, no loopback - see the /network-info
  // route's comment for why this exists (Windows tray WebView2 always shows
  // localhost, which is meaningless off that one machine).
  ips: string[];
  port: number;
}

export type Role = "admin" | "viewer";

export interface ViewerUser {
  id: number;
  username: string;
  createdAt: string;
}

export interface HttpsSettings {
  // Always true - the app is HTTPS-only, no more toggle - kept in the API
  // response instead of removed so an old cached frontend build talking to
  // a new backend (or vice versa) doesn't break on a missing field.
  httpsEnabled: boolean;
  cert: TlsCertInfo;
}
